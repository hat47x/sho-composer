'use strict';
// SHO G2 reference register acceptance tests.
//
// The point of every case is the separation the register must keep: the
// intended string, the nominal resolved target, the bytes actually fetched,
// the declared/observed fingerprints and the review currency are never merged
// into a single "reference is fine" flag.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sha256Hex } = require('../src/g2-document.cjs');
const { createReferenceRegister, embedCandidates, looksExternal } =
  require('../src/g2-references.cjs');

const utf8 = str => Buffer.from(str, 'utf8');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-ref-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'requirements.csv'),
    utf8('id,name\nREQ-001,認証\n'));
  return { root, doc, data };
}

function writeDoc(t, text) {
  const { doc } = setup(t);
  fs.writeFileSync(doc, utf8(text));
  return doc;
}

const sample = [
  '# 参照の試験',
  '',
  '- 表: ![[./data/requirements.csv#Sheet1|A1:G5?header=first]]',
  '- 原本: [仕様書](data/requirements.csv)',
  '- 外部: [標準仕様](https://example.org/spec)',
  '- 未定義参照: [見出し][missing-ref]',
  '- 断片: [節](#section)',
  '- 画像: ![図](diagrams/flow.png)',
  ''
].join('\r\n');

test('R01 candidates keep intended, nominal target and coverage apart', t => {
  const doc = writeDoc(t, sample);
  const register = createReferenceRegister({ root: path.dirname(doc) });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  assert.equal(collected.status, 'collected');
  const byIntended = new Map(collected.records.map(r => [r.intended, r]));
  assert.equal(collected.records.length, 4);

  const embed = byIntended.get('./data/requirements.csv#Sheet1|A1:G5?header=first');
  assert.equal(embed.kind, 'mmi-embed');
  assert.equal(embed.heavy, true);
  assert.equal(embed.resolution.state, 'unknown-syntax');
  assert.equal(embed.resolution.reason, 'reference-needs-additional-resolution-profile');
  assert.equal(embed.fetch.state, 'not-fetched');

  const local = byIntended.get('data/requirements.csv');
  assert.equal(local.kind, 'markdown-link');
  assert.equal(local.heavy, true);
  assert.equal(local.resolution.state, 'resolved-nominal');
  assert.equal(local.resolution.nominalPath,
    path.join(path.dirname(doc), 'data', 'requirements.csv'));
  assert.equal(local.fetch.state, 'not-fetched');

  const external = byIntended.get('https://example.org/spec');
  assert.equal(external.kind, 'markdown-link');
  assert.equal(external.heavy, true);
  assert.equal(external.resolution.state, 'external-not-fetched');
  assert.equal(external.resolution.url, 'https://example.org/spec');
  assert.equal(external.fetch.state, 'not-fetched');

  const fragment = byIntended.get('#section');
  assert.equal(fragment.resolution.state, 'unknown-syntax');
  assert.equal(fragment.resolution.reason, 'document-local-fragment-needs-document-scope-review');

  // The undefined reference is NOT enumerated; the register says so instead of
  // claiming the document has exactly four references.
  assert.equal([...byIntended.keys()].includes('missing-ref'), false);
  assert.equal(collected.coverage.undefinedReferenceCandidatesEvaluated, false);
  assert.equal(collected.coverage.allDocumentReferencesEnumerated, false);
  assert.equal(collected.coverage.externalSourcesAcquired, false);
  assert.equal(collected.coverage.automaticAcquisitionPerformed, false);
  // Image grammar is outside the first scope and is not silently included.
  assert.equal([...byIntended.keys()].includes('diagrams/flow.png'), false);
  assert.equal(collected.coverage.imageAndNonLinkGrammarEnumerated, false);
});

test('R02 an explicit local acquisition records the real bytes and fingerprint', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = collected.records.find(r => r.intended === 'data/requirements.csv');
  const expected = fs.readFileSync(path.join(root, 'data', 'requirements.csv'));
  const fetch = register.acquire(local);
  assert.equal(fetch.state, 'fetched');
  assert.equal(fetch.byteLength, expected.length);
  assert.equal(fetch.sha256, sha256Hex(expected));
  assert.equal(local.fingerprint.observed, sha256Hex(expected));
  assert.equal(local.fingerprint.comparison, 'observed-only');
  assert.equal(local.fetch.bytes, null);
  assert.equal(register.summary().explicitAcquisitions, 1);
  assert.equal(register.summary().coverage.externalSourcesAcquired, true);
});

test('R03 a lost reference target is recorded and never blocks the document', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = collected.records.find(r => r.intended === 'data/requirements.csv');
  fs.rmSync(path.join(root, 'data'), { recursive: true, force: true });
  const fetch = register.acquire(local);
  assert.equal(fetch.state, 'failed');
  assert.equal(fetch.errorCode, 'not-found');
  assert.equal(fetch.reason, 'reference-target-missing');
  assert.equal(local.resolution.state, 'unresolved');
  assert.equal(local.fingerprint.observed, null);
  // The document itself is untouched and still readable.
  assert.equal(fs.existsSync(doc), true);
  assert.equal(fs.readFileSync(doc).toString('utf8').includes('未定義参照'), true);
});

test('R04 acquisition outside the authorized root is refused, not attempted', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-ref-root-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, utf8('- 外部: [原本](../outside/target.md)\n'));
  fs.mkdirSync(path.join(root, '..', 'sho-g2-ref-outside-target'), { recursive: true });
  const outsideTarget = path.join(root, '..', 'outside', 'target.md');
  fs.mkdirSync(path.dirname(outsideTarget), { recursive: true });
  fs.writeFileSync(outsideTarget, utf8('outside bytes'));
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const escaping = collected.records.find(r => r.intended === '../outside/target.md');
  assert.equal(escaping.resolution.state, 'outside-root');
  const fetch = register.acquire(escaping);
  assert.equal(fetch.state, 'refused');
  assert.equal(fetch.reason, 'nominal-target-outside-authorized-root');
  assert.equal(escaping.fingerprint.observed, null);
  assert.equal(fs.readFileSync(outsideTarget, 'utf8'), 'outside bytes');
});

test('R05 external references are only acquired through an explicit fetcher', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const withoutFetcher = createReferenceRegister({ root });
  const collected = withoutFetcher.collect({
    bytes: fs.readFileSync(doc), documentPath: doc
  });
  const external = collected.records.find(r => r.intended === 'https://example.org/spec');
  const refused = withoutFetcher.acquire(external);
  assert.equal(refused.state, 'refused');
  assert.equal(refused.reason, 'no-fetcher-configured-external-acquisition-is-explicit-only');
  assert.equal(external.fetch.state, 'refused');

  const calls = [];
  const withFetcher = createReferenceRegister({
    root,
    fetcher: ({ url, maxBytes }) => {
      calls.push({ url, maxBytes });
      return utf8('remote bytes');
    }
  });
  const again = withFetcher.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const same = again.records.find(r => r.intended === 'https://example.org/spec');
  const fetched = withFetcher.acquire(same, { maxBytes: 1024 });
  assert.equal(fetched.state, 'fetched');
  assert.equal(fetched.sha256, sha256Hex(utf8('remote bytes')));
  assert.deepEqual(calls, [{ url: 'https://example.org/spec', maxBytes: 1024 }]);
  assert.equal(withFetcher.summary().byFetchState.fetched, 1);
});

test('R06 declared and observed fingerprints are compared, never merged', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const bytes = fs.readFileSync(path.join(root, 'data', 'requirements.csv'));
  const declared = createReferenceRegister({ root });
  const collected = declared.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = collected.records.find(r => r.intended === 'data/requirements.csv');
  assert.equal(declared.setDeclaredFingerprint(local, sha256Hex(bytes)), 'declared-only');
  declared.acquire(local);
  assert.equal(local.fingerprint.comparison, 'match');

  const other = collected.records.find(r => r.intended === 'https://example.org/spec');
  assert.equal(declared.setDeclaredFingerprint(other, 'f'.repeat(64)), 'declared-only');
  assert.equal(other.fingerprint.observed, null);

  const mismatch = createReferenceRegister({ root });
  const second = mismatch.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const target = second.records.find(r => r.intended === 'data/requirements.csv');
  mismatch.setDeclaredFingerprint(target, '0'.repeat(64));
  mismatch.acquire(target);
  assert.equal(target.fingerprint.comparison, 'mismatch');
  assert.equal(target.fingerprint.observed, sha256Hex(bytes));
  assert.equal(target.fingerprint.declared, '0'.repeat(64));
});

test('R07 review currency goes stale on new bytes and withdrawal is sticky', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const target = path.join(root, 'data', 'requirements.csv');
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = collected.records.find(r => r.intended === 'data/requirements.csv');
  register.acquire(local);
  const first = sha256Hex(fs.readFileSync(target));
  register.setReview(local, { status: 'current', basis: 'author-2026-11-11' });
  assert.equal(local.review.status, 'current');
  assert.equal(local.review.appliesToFingerprint, first);

  fs.writeFileSync(target, utf8('id,name\nREQ-002,認可\n'));
  register.acquire(local);
  assert.equal(local.fingerprint.observed !== first, true);
  assert.equal(local.review.status, 'stale');

  register.setReview(local, { status: 'withdrawn', note: '根拠を撤回' });
  assert.equal(local.review.status, 'withdrawn');
  assert.equal(local.review.withdrawnSticky, true);
  // Bytes return to the reviewed value: the review does NOT come back.
  fs.writeFileSync(target, utf8('id,name\nREQ-001,認証\n'));
  register.acquire(local);
  assert.equal(local.fingerprint.observed, first);
  assert.equal(local.review.status, 'withdrawn');
  register.setReview(local, { status: 'current' });
  assert.equal(local.review.status, 'withdrawn');
  assert.equal(register.summary().byReviewStatus.withdrawn, 1);
});

test('R08 collecting references performs no file read of any target', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const opened = [];
  const io = {
    ...fs,
    constants: fs.constants,
    openSync(file, flags, ...rest) {
      opened.push(String(file));
      return fs.openSync(file, flags, ...rest);
    }
  };
  const register = createReferenceRegister({ root, io });
  register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  assert.equal(opened.includes(path.join(root, 'data', 'requirements.csv')), false);
  assert.equal(opened.some(f => f.includes('example.org')), false);
  assert.equal(register.summary().automaticAcquisitionPerformed, false);
});

test('R09 heavy references are marked and never expanded while collecting', t => {
  const raw = [
    '- 表: ![[./book.xlsx#Sheet1|A1:B2]]',
    '- PDF: [帳票](reports/2026.pdf)',
    '- Web: [仕様](https://example.org/spec)',
    '- 画像: ![図](diagrams/flow.png)',
    '- テキスト: [メモ](notes.txt)'
  ].join('\n');
  const doc = writeDoc(t, raw);
  const register = createReferenceRegister({ root: path.dirname(doc) });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const heavy = collected.records.filter(r => r.heavy).map(r => r.intended).sort();
  assert.deepEqual(heavy, [
    './book.xlsx#Sheet1|A1:B2', 'https://example.org/spec', 'reports/2026.pdf'
  ]);
  const text = collected.records.find(r => r.intended === 'notes.txt');
  assert.equal(text.heavy, false);
  assert.equal(collected.records.every(r => r.fetch.state === 'not-fetched'), true);
  assert.equal(register.summary().heavyReferenceCount, 3);
});

test('R10 an MMI embed inside a fenced block is not collected', t => {
  const raw = [
    '本文',
    '',
    '```md',
    '- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]',
    '```',
    '',
    '- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]'
  ].join('\n');
  const doc = writeDoc(t, raw);
  const register = createReferenceRegister({ root: path.dirname(doc) });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const embeds = collected.records.filter(r => r.kind === 'mmi-embed');
  assert.equal(embeds.length, 1);
  assert.equal(embeds[0].sourceBlockLine, 7);
  assert.equal(collected.coverage.mmiEmbedScanApproximateFenceTrackingOnly, true);
});

test('R11 a register snapshot restores without losing review state', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = collected.records.find(r => r.intended === 'data/requirements.csv');
  register.acquire(local);
  register.setReview(local, { status: 'current', basis: 'author' });
  const snapshot = JSON.parse(JSON.stringify(register.snapshot()));
  assert.equal(snapshot.revision, 'unknown');
  assert.equal(snapshot.records.every(r => r.fetch.bytes === undefined), true);

  const restored = createReferenceRegister({ root });
  assert.equal(restored.restore(snapshot).restored, register.list().length);
  const back = restored.list().find(r => r.intended === 'data/requirements.csv');
  assert.equal(back.review.status, 'current');
  assert.equal(back.fingerprint.observed, local.fingerprint.observed);
  assert.equal(back.resolution.state, 'resolved-nominal');
});

test('R12 reference syntax helpers classify without resolving', () => {
  assert.equal(looksExternal('https://example.org/spec'), true);
  assert.equal(looksExternal('mailto:a@example.org'), true);
  assert.equal(looksExternal('//example.org/x'), true);
  assert.equal(looksExternal('./data/x.csv'), false);
  assert.equal(looksExternal('#section'), false);
  const embeds = embedCandidates('- a ![[x#A1:B2]] b ![[y]]\n```\n![[z]]\n```\n');
  assert.deepEqual(embeds.map(e => e.intended), ['x#A1:B2', 'y']);
  assert.equal(embeds[0].sourceBlockLine, 1);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-ref-syntax-'));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, utf8([
    '- [絶対](C:/data/x.csv)',
    '- [root外](/etc/passwd)',
    '- [pct](a%20b.md)',
    '- [q](a.md?x=1)'
  ].join('\n')));
  const register = createReferenceRegister({ root });
  const collected = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const byIntended = new Map(collected.records.map(r => [r.intended, r]));
  assert.equal(byIntended.get('C:/data/x.csv').resolution.state, 'unknown-syntax');
  assert.equal(byIntended.get('C:/data/x.csv').resolution.reason,
    'drive-letter-path-needs-additional-resolution-profile');
  assert.equal(byIntended.get('/etc/passwd').resolution.state, 'unknown-syntax');
  assert.equal(byIntended.get('a%20b.md').resolution.state, 'unknown-syntax');
  assert.equal(byIntended.get('a.md?x=1').resolution.state, 'unknown-syntax');
  assert.equal(collected.records.every(r => r.fetch.state === 'not-fetched'), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('R13 re-collecting the same document keeps the recorded review state', t => {
  const doc = writeDoc(t, sample);
  const root = path.dirname(doc);
  const register = createReferenceRegister({ root });
  const first = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const local = first.records.find(r => r.intended === 'data/requirements.csv');
  register.acquire(local);
  register.setReview(local, { status: 'current', basis: 'author' });
  const second = register.collect({ bytes: fs.readFileSync(doc), documentPath: doc });
  const again = second.records.find(r => r.intended === 'data/requirements.csv');
  assert.equal(again.id, local.id);
  assert.equal(again.review.status, 'current');
  assert.equal(again.fetch.state, 'fetched');
  assert.equal(register.list().length, 4);
});
