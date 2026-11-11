'use strict';
// SHO G3-SUI-2 acceptance tests: preview and explicitly adopt a SUI outline
// candidate without touching the source document, and refuse stale revisions.
//
// The candidate envelopes here are built from the documented contract, not from
// the SUI implementation, so this suite also pins the consumer-side contract.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDocument, sha256Hex } = require('../src/g2-document.cjs');
const { extractSelection, buildSelectionEnvelope } = require('../src/sui-selection.cjs');
const {
  CANDIDATE_SCHEMA,
  buildCandidateEnvelope,
  parseCandidateEnvelope,
  verifyCandidatePayload,
  assertLossKinds,
  previewAdoption,
  adoptAsDraft,
  adoptAsPatch,
  HandoffError
} = require('../src/sui-candidate.cjs');

const utf8 = str => Buffer.from(str, 'utf8');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const EMITTED_AT = '2026-11-11T00:00:00.000Z';

function rawDraft() {
  return Buffer.concat([
    BOM,
    utf8('# 起草\r\n'),
    utf8('\r\n'),
    utf8('第一段落です。\n'),
    utf8('- 箇条書きA\r\n'),
    utf8('末尾')
  ]);
}

function setup(t, raw = rawDraft()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-sui-cand-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, raw);
  return { root, doc };
}

const MARKDOWN = [
  '# SUIからのアウトライン候補',
  '',
  '## 見出し候補',
  '',
  '- 記述A',
  '- 記述B',
  '',
  '## 非階層の関係',
  '',
  '- 記述A —(negate)→ 記述B',
  '',
  '## 保留',
  '',
  '- 保留中のCardがあります（本文は投影しない）',
  ''
].join('\n');

const LOSS = [
  { id: 'L1', kind: 'canvas-coordinates', subject: 'structure', reason: 'Canvas座標は文章へ投影しない', recoverable: true },
  { id: 'L2', kind: 'tree-candidate', subject: 'structure', reason: 'Treeは候補overlayでありDocumentV1の親子ではない', recoverable: true },
  { id: 'L3', kind: 'multiple-affiliation', subject: 'card', reason: '複数Island所属は見出しへ還元しない', recoverable: true },
  { id: 'L4', kind: 'contradiction', subject: 'edge', reason: '矛盾は本文でなく独立節に残す', recoverable: true }
];

function roundTrip(t) {
  const { root, doc } = setup(t);
  const session = openDocument({ path: doc });
  const view = session.getText();
  const text = '第一段落です。';
  const start = view.indexOf(text);
  const selection = extractSelection({ session, startUtf16: start, endUtf16: start + text.length });
  const selectionEnvelope = buildSelectionEnvelope({
    session,
    selection,
    disclosure: { scope: 'selection-only', audience: ['sui-sensemaking'], purpose: '限定往復試験' },
    emittedAt: EMITTED_AT
  });
  const candidate = buildCandidateEnvelope({
    markdown: MARKDOWN,
    loss: LOSS,
    structureRevision: 'a'.repeat(64),
    sourceRevision: selectionEnvelope.documentRevision.value,
    selection: {
      byteStart: selectionEnvelope.selection.byteStart,
      byteEnd: selectionEnvelope.selection.byteEnd,
      sha256: selectionEnvelope.selection.sha256
    },
    disclosure: { scope: 'selection-only', audience: ['sho-composer'], purpose: '限定往復試験' },
    purpose: '構造化結果をSHOの別Draftとして受け取る',
    emittedAt: EMITTED_AT
  });
  return { root, doc, session, selectionEnvelope, candidate, start, text };
}

test('S2-0 the contract round-trips and the payload digest is recomputed', t => {
  const { candidate } = roundTrip(t);
  assert.equal(candidate.schema, CANDIDATE_SCHEMA);
  const payload = verifyCandidatePayload(parseCandidateEnvelope(candidate));
  assert.equal(payload.sha256, sha256Hex(utf8(MARKDOWN)));
  assert.equal(payload.byteLength, Buffer.byteLength(MARKDOWN, 'utf8'));
  assertLossKinds(candidate, ['canvas-coordinates', 'tree-candidate', 'multiple-affiliation', 'contradiction']);
});

test('S2-1 a stale source revision is refused with no write', t => {
  const { doc, session, candidate, text } = roundTrip(t);
  const bufferBefore = session.getText();
  fs.writeFileSync(doc, utf8('外部で書き換えた\n'));
  const receipt = adoptAsPatch({ session, envelope: candidate });
  assert.equal(receipt.status, 'stale-revision');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(session.getText(), bufferBefore);
  assert.equal(session.isDirty(), false);
  assert.equal(fs.readFileSync(doc, 'utf8'), '外部で書き換えた\n');
  assert.ok(bufferBefore.includes(text));
});

test('S2-2 A->B->A is adopted on identical bytes but never claimed as unchanged history', t => {
  const { doc, session, candidate } = roundTrip(t);
  const original = fs.readFileSync(doc);
  fs.writeFileSync(doc, utf8('中間状態\n'));
  fs.writeFileSync(doc, original);
  const receipt = adoptAsPatch({ session, envelope: candidate });
  assert.equal(receipt.status, 'adopted');
  assert.equal(receipt.coverage.abaRewriteDetectable, false);
  assert.equal(receipt.coverage.storageVersionFenceProvided, false);
  assert.equal(receipt.coverage.autoAdopt, false);
  assert.ok(!('unchangedSinceSelection' in receipt));
});

test('S2-3 tampered payload, empty loss, unknown schema and missing loss kinds are refused', t => {
  const { candidate } = roundTrip(t);

  const tampered = JSON.parse(JSON.stringify(candidate));
  // Same byte length, different bytes: only the digest can catch this.
  tampered.payload.markdown = candidate.payload.markdown.replace('- 記述A\n', '- 記述Z\n');
  assert.throws(() => parseCandidateEnvelope(tampered),
    error => error.code === 'candidate-digest-mismatch');

  const emptyLoss = JSON.parse(JSON.stringify(candidate));
  emptyLoss.loss = [];
  assert.throws(() => parseCandidateEnvelope(emptyLoss),
    error => error.code === 'candidate-loss-missing');

  const unknownSchema = JSON.parse(JSON.stringify(candidate));
  unknownSchema.schema = 'sui.sho.something-else/v1';
  assert.throws(() => parseCandidateEnvelope(unknownSchema),
    error => error.code === 'candidate-schema-unknown');

  const thinLoss = JSON.parse(JSON.stringify(candidate));
  thinLoss.loss = [LOSS[0]];
  parseCandidateEnvelope(thinLoss); // structurally valid
  assert.throws(() => assertLossKinds(thinLoss),
    error => error.code === 'candidate-loss-kind-missing');

  const admitsUnreviewed = JSON.parse(JSON.stringify(candidate));
  admitsUnreviewed.coverage.unreviewedIncluded = true;
  assert.throws(() => parseCandidateEnvelope(admitsUnreviewed),
    error => error.code === 'candidate-disclosure-violation');
});

test('S2-4 a separate draft never overwrites an existing file', t => {
  const { root, session, candidate } = roundTrip(t);
  const draftPath = path.join(root, 'draft.md');
  const first = adoptAsDraft({ session, envelope: candidate, draftPath });
  assert.equal(first.status, 'adopted');
  assert.equal(fs.readFileSync(draftPath, 'utf8'), MARKDOWN);
  const before = fs.readFileSync(draftPath);
  const second = adoptAsDraft({ session, envelope: candidate, draftPath });
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason, 'draft-exists');
  assert.deepEqual(fs.readFileSync(draftPath), before);
});

test('S2-5 adopting a draft leaves the source document untouched', t => {
  const { root, doc, session, candidate } = roundTrip(t);
  const sourceBefore = fs.readFileSync(doc);
  const statBefore = fs.statSync(doc).mtimeMs;
  const receipt = adoptAsDraft({ session, envelope: candidate, draftPath: path.join(root, 'draft.md') });
  assert.equal(receipt.status, 'adopted');
  assert.equal(receipt.coverage.sourceDocumentOverwritten, false);
  assert.deepEqual(fs.readFileSync(doc), sourceBefore);
  assert.equal(fs.statSync(doc).mtimeMs, statBefore);
  assert.equal(receipt.sourceRevision, candidate.sourceRevision.value);
  assert.equal(receipt.structureRevision, candidate.structureRevision.value);
});

test('S2-6 a dirty buffer is refused, and normal saving still works', t => {
  const { doc, session, candidate } = roundTrip(t);
  session.replaceText({ oldText: '末尾', newText: '末尾。' });
  const receipt = adoptAsPatch({ session, envelope: candidate });
  assert.equal(receipt.status, 'rejected');
  assert.equal(receipt.reason, 'dirty-buffer');
  assert.equal(receipt.effect, 'no-write');
  const saved = session.save();
  assert.equal(saved.status, 'saved');
  assert.ok(fs.readFileSync(doc, 'utf8').includes('末尾。'));
});

test('S2-7 preview shows the replacement without mutating the buffer', t => {
  const { session, candidate, text } = roundTrip(t);
  const before = session.getText();
  const preview = previewAdoption({ session, envelope: candidate });
  assert.equal(preview.status, 'preview');
  assert.equal(preview.effect, 'no-write');
  assert.equal(preview.diff.changed, true);
  assert.equal(preview.diff.blocks[0].removedLines.includes(text), true);
  assert.equal(preview.diff.blocks[0].addedLines.includes('- 記述A'), true);
  assert.equal(preview.diff.removedLines, 1);
  assert.ok(preview.diff.addedLines > 1);
  assert.equal(session.getText(), before);
  assert.equal(session.isDirty(), false);
  assert.equal(preview.structureRevision, candidate.structureRevision.value);
  assert.equal(preview.loss.length, LOSS.length);
});

test('S2-8 an explicit patch replaces exactly the selected span and preserves the rest', t => {
  const { doc, session, candidate } = roundTrip(t);
  const receipt = adoptAsPatch({ session, envelope: candidate });
  assert.equal(receipt.status, 'adopted');
  assert.equal(receipt.effect, 'buffer-only');
  assert.equal(receipt.requiresExplicitSave, true);
  const text = session.getText();
  assert.ok(text.startsWith('\uFEFF# 起草\r\n\r\n'));
  assert.ok(text.includes(MARKDOWN));
  assert.ok(text.endsWith('- 箇条書きA\r\n末尾'));
  assert.equal(session.isDirty(), true);
  assert.deepEqual(fs.readFileSync(doc), rawDraft(), 'disk is untouched before an explicit save');
  const saved = session.save();
  assert.equal(saved.status, 'saved');
  const reopened = openDocument({ path: doc });
  assert.equal(reopened.getText(), text);
});

test('S2-9 a mismatched selection fragment is refused, not guessed', t => {
  const { session, candidate } = roundTrip(t);
  const tampered = JSON.parse(JSON.stringify(candidate));
  tampered.selection.sha256 = 'b'.repeat(64);
  const receipt = adoptAsPatch({ session, envelope: tampered });
  assert.equal(receipt.status, 'rejected');
  assert.equal(receipt.reason, 'selection-fragment-mismatch');
  assert.equal(receipt.effect, 'no-write');
});

test('S2-10 the consumer module performs no network or AI call', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sui-candidate.cjs'), 'utf8');
  assert.ok(!/require\(['"](?:node:)?(?:net|http|https|dns|child_process)['"]\)/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source));
  assert.ok(!/openai|anthropic|llm/i.test(source));
});

test('S2-11 errors are typed and carry a code', t => {
  const { session, candidate } = roundTrip(t);
  try {
    parseCandidateEnvelope('not json');
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(error instanceof HandoffError);
    assert.equal(error.code, 'candidate-invalid-json');
  }
  const broken = JSON.parse(JSON.stringify(candidate));
  broken.selection.byteEnd = broken.selection.byteStart - 1;
  assert.throws(() => adoptAsPatch({ session, envelope: broken }),
    error => error.code === 'candidate-invalid-selection');
});
