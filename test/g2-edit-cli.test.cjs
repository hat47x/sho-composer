'use strict';
// SHO G2 authoring CLI acceptance tests.
//
// These run the real CLI in separate processes so that "open -> edit -> save
// -> close -> reopen" is exercised across process boundaries, which is the
// restart case. Expectations are built from independent byte literals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sha256Hex, openDocument } = require('../src/g2-document.cjs');

const CLI = path.resolve(__dirname, '../bin/sho-edit.cjs');
const HOOK = path.resolve(__dirname, 'helpers/cli-io-hook.cjs');
const utf8 = str => Buffer.from(str, 'utf8');

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// Runs the real CLI with the test-only fs preload so that a concurrent
// external editor, a partial write or a failed rename can be injected at the
// exact moment the CLI reaches it. The product code has no test hook.
function runWithHook(hook, doc, args) {
  const result = spawnSync(process.execPath, [
    '--require', HOOK, CLI, ...args
  ], {
    encoding: 'utf8',
    env: { ...process.env, SHO_TEST_HOOK: hook, SHO_TEST_TARGET: doc }
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function setup(t, text) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, utf8(text));
  return { root, doc };
}

const draft = [
  '# 起草\r',
  '\r',
  '<!-- コメント -->\n',
  '- [A](a.md) and [missing][no-ref]\r',
  '- 日本語と🐻の行\n',
  '```graphviz',
  'digraph { a -> b }',
  '```\r',
  '- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]'
].join('\n');

test('C01 open prints a profile and writes nothing', t => {
  const { doc, root } = setup(t, draft);
  const before = fs.statSync(doc);
  const result = run(['open', doc]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.disk.sha256, sha256Hex(utf8(draft)));
  assert.equal(parsed.disk.bomPresent, false);
  assert.equal(parsed.disk.eol.mixed, true);
  assert.equal(parsed.buffer.dirty, false);
  assert.equal(parsed.disk.revision, 'unknown');
  assert.deepEqual(fs.readdirSync(root).sort(), ['note.md']);
  assert.equal(fs.statSync(doc).mtimeMs, before.mtimeMs);
});

test('C02 replace -> verify in a fresh process keeps the exact bytes', t => {
  const { doc } = setup(t, draft);
  const replaced = utf8('日本語と🐻の行');
  const at = utf8(draft).indexOf(replaced);
  assert.equal(at >= 0, true);
  const expected = Buffer.concat([
    utf8(draft).subarray(0, at), utf8('日本語と熊の行'), utf8(draft).subarray(at + replaced.length)
  ]);
  const first = run(['replace', doc, '--old', '日本語と🐻の行', '--new', '日本語と熊の行']);
  assert.equal(first.status, 0, first.stderr);
  const receipt = JSON.parse(first.stdout).receipt;
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.effect, 'source-file-replaced');
  assert.equal(receipt.readbackVerified, true);
  assert.equal(receipt.saved.sha256, sha256Hex(expected));
  assert.equal(fs.readFileSync(doc).equals(expected), true);

  const second = run(['verify', doc, '--expect-sha', receipt.saved.sha256,
    '--expect-bytes', String(receipt.saved.byteLength)]);
  assert.equal(second.status, 0, second.stderr);
  const verified = JSON.parse(second.stdout);
  assert.equal(verified.status, 'reopened');
  assert.equal(verified.matches.sha256, true);
  assert.equal(verified.revision, 'unknown');
});

test('C03 a no-change save reports zero physical writes', t => {
  const { doc, root } = setup(t, draft);
  const before = fs.statSync(doc);
  const result = run(['noop', doc]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.receipt.status, 'saved');
  assert.equal(parsed.receipt.reason, 'no-change');
  assert.equal(parsed.receipt.effect, 'no-physical-write');
  assert.equal(parsed.physicalWriteCalls, 0);
  assert.deepEqual(parsed.filesCreated, []);
  assert.deepEqual(fs.readdirSync(root).sort(), ['note.md']);
  assert.equal(fs.statSync(doc).mtimeMs, before.mtimeMs);
});

test('C04 a reopen that does not match the expectation is a reconciliation exit', t => {
  const { doc } = setup(t, draft);
  const result = run(['verify', doc, '--expect-sha', 'a'.repeat(64)]);
  assert.equal(result.status, 4);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, 'reopened-mismatch');
  assert.equal(parsed.matches.sha256, false);
});

test('C05 references are reported without acquiring anything', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-cli-ref-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'requirements.csv'), utf8('id,name\nREQ-001,認証\n'));
  const bytes = Buffer.concat([
    utf8('- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]\r\n'),
    utf8('- 原本: [仕様書](data/requirements.csv)\r\n'),
    utf8('- 外部: [標準仕様](https://example.org/spec)\r\n')
  ]);
  fs.writeFileSync(doc, bytes);
  const targetMtime = fs.statSync(path.join(data, 'requirements.csv')).mtimeMs;
  const result = run(['references', doc, '--root', root]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, 'collected');
  assert.equal(parsed.references.length, 3);
  assert.equal(parsed.references.every(r => r.fetch.state === 'not-fetched'), true);
  assert.equal(parsed.summary.byFetchState['not-fetched'], 3);
  assert.equal(parsed.coverage.automaticAcquisitionPerformed, false);
  const external = parsed.references.find(r => r.intended === 'https://example.org/spec');
  assert.equal(external.resolution.state, 'external-not-fetched');
  assert.equal(external.heavy, true);
  assert.equal(fs.statSync(path.join(data, 'requirements.csv')).mtimeMs, targetMtime);
});

test('C06 acquire reads exactly one reference and records its fingerprint', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-cli-acq-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const target = path.join(data, 'requirements.csv');
  fs.writeFileSync(target, utf8('id,name\nREQ-001,認証\n'));
  fs.writeFileSync(doc, utf8('- 原本: [仕様書](data/requirements.csv)\n'));
  const expected = fs.readFileSync(target);
  const result = run(['acquire', doc, '--ordinal', '1', '--root', root]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.reference.fetch.state, 'fetched');
  assert.equal(parsed.reference.fetch.byteLength, expected.length);
  assert.equal(parsed.reference.fetch.sha256, sha256Hex(expected));
  assert.equal(parsed.reference.fingerprint.comparison, 'observed-only');
  assert.equal(parsed.summary.explicitAcquisitions, 1);

  const missing = run(['acquire', doc, '--ordinal', '9', '--root', root]);
  assert.equal(missing.status, 2);
  assert.equal(JSON.parse(missing.stderr).error, 'unknown-reference');
});

test('C07 an explicit draft is a new file and an existing draft is never overwritten', t => {
  const { doc, root } = setup(t, draft);
  const draftPath = path.join(root, 'draft.md');
  const first = run(['draft', doc, '--out', draftPath, '--old', 'digraph { a -> b }',
    '--new', 'digraph { a -> c }']);
  assert.equal(first.status, 0, first.stderr);
  const receipt = JSON.parse(first.stdout).receipt;
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.coverage.sourceDocumentOverwritten, false);
  const expected = utf8(draft.replace('digraph { a -> b }', 'digraph { a -> c }'));
  assert.equal(fs.readFileSync(draftPath).equals(expected), true);
  assert.equal(fs.readFileSync(doc).equals(utf8(draft)), true);

  const second = run(['draft', doc, '--out', draftPath]);
  assert.equal(second.status, 3);
  const rejected = JSON.parse(second.stdout).receipt;
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reason, 'draft-exists');
  assert.equal(fs.readFileSync(draftPath).equals(expected), true);
});

test('C08 open and replace never read a reference target', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-cli-hot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const target = path.join(data, 'requirements.csv');
  fs.writeFileSync(target, utf8('id,name\nREQ-001,認証\n'));
  fs.writeFileSync(doc, Buffer.concat([
    utf8('- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]\r\n'),
    utf8('- 原本: [仕様書](data/requirements.csv)\r\n'),
    utf8('- 外部: [標準仕様](https://example.org/spec)\r\n')
  ]));
  const before = fs.statSync(target);
  assert.equal(run(['open', doc]).status, 0);
  const replaced = run(['replace', doc, '--old', '表:', '--new', '参照表:']);
  assert.equal(replaced.status, 0, replaced.stderr);
  const after = fs.statSync(target);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.size, before.size);
});

test('C09 usage and typed input errors are distinct from IO failures', t => {
  const { doc } = setup(t, draft);
  const usage = run([]);
  assert.equal(usage.status, 2);
  assert.equal(JSON.parse(usage.stderr).error, 'usage');
  const missingOld = run(['replace', doc, '--old', '存在しない文字列', '--new', 'x']);
  assert.equal(missingOld.status, 2);
  assert.equal(JSON.parse(missingOld.stderr).error, 'fragment-not-found');
  const missingFile = run(['open', path.join(path.dirname(doc), 'absent.md')]);
  assert.equal(missingFile.status, 5);
  assert.equal(JSON.parse(missingFile.stderr).error, 'not-found');
  const unknown = run(['frobnicate', doc]);
  assert.equal(unknown.status, 2);
  assert.equal(JSON.parse(unknown.stderr).error, 'usage');
});

// ---- Fault injection through the CLI process boundary --------------------
// These cover the same negatives as D03/D05/D06, but through the real CLI, so
// that a future Editor host that shells out to the CLI inherits the contract.

test('C10 the CLI refuses to overwrite an externally changed document', t => {
  const { doc, root } = setup(t, draft);
  const external = utf8('外部エディターによる同時変更\n');
  const result = runWithHook('conflict-content', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  assert.equal(result.status, 3, result.stderr);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'source-changed-since-open');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(receipt.writeCount, 0);
  assert.equal(fs.readFileSync(doc).equals(external), true);
  assert.deepEqual(fs.readdirSync(root).filter(n => n.includes('.sho-tmp-')), []);
});

test('C11 the CLI refuses to publish over a rebound identical-byte path', t => {
  const { doc, root } = setup(t, draft);
  const result = runWithHook('conflict-identity', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  // The hook moves the original file to `<doc>.previous-inode` and copies it
  // back. Whether the CLI could notice the swap depends only on whether the
  // two files are distinguishable to it, so that condition is decided from
  // the two real files rather than from a timing-dependent snapshot.
  const previousPath = doc + '.previous-inode';
  assert.equal(fs.existsSync(previousPath), true);
  const original = fs.statSync(previousPath, { bigint: true });
  const rebound = fs.statSync(doc, { bigint: true });
  const distinguishable = original.ino !== rebound.ino || original.dev !== rebound.dev;
  if (!distinguishable) {
    // Same dev/ino means the platform reused the identity, which is the
    // documented blind spot of this check. A saved result here must NOT be
    // read as a claim that the path was unchanged history.
    assert.equal(result.status, 0, result.stderr);
    t.skip('The filesystem reused the observed dev/ino for the rebound path');
    return;
  }
  assert.equal(result.status, 3, result.stderr);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'source-file-identity-changed');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(fs.readFileSync(doc).equals(utf8(draft)), true);
  assert.equal(fs.readFileSync(previousPath).equals(utf8(draft)), true);
  assert.deepEqual(fs.readdirSync(root).filter(n => n.includes('.sho-tmp-')), []);
});

test('C12 a partial write through the CLI keeps the candidate for reconciliation', t => {
  const { doc, root } = setup(t, draft);
  const result = runWithHook('partial-write', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  assert.equal(result.status, 4, result.stderr);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.effect, 'candidate-file-may-exist');
  assert.equal(receipt.errorCode, 'EIO');
  assert.equal(typeof receipt.candidatePath, 'string');
  assert.equal(fs.readFileSync(doc).equals(utf8(draft)), true);
  assert.equal(fs.readFileSync(receipt.candidatePath).length, 11);
  // The candidate is reported, never deleted or promoted.
  assert.equal(fs.readdirSync(root).includes(path.basename(receipt.candidatePath)), true);
});

test('C13 a failed publish rename through the CLI keeps the candidate and the source', t => {
  const { doc } = setup(t, draft);
  const result = runWithHook('rename-fail', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  assert.equal(result.status, 4, result.stderr);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.failedStage, 'publish-rename');
  assert.equal(receipt.errorCode, 'EACCES');
  assert.equal(fs.existsSync(receipt.candidatePath), true);
  assert.equal(fs.readFileSync(doc).equals(utf8(draft)), true);
});

test('C14 the CLI hook stays inactive without its environment variable', t => {
  const { doc } = setup(t, draft);
  const plain = run(['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  assert.equal(plain.status, 0, plain.stderr);
  const expected = utf8(draft.replace('digraph { a -> b }', 'digraph { a -> c }'));
  assert.equal(fs.readFileSync(doc).equals(expected), true);
});
