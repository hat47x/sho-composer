'use strict';
// SHO G2-A01..A03 CLI acceptance tests.
//
// The CLI is the entry a later Editor host can shell out to, so the new
// authorization, recovery and relocation commands must hold at that boundary,
// not only inside the library.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sha256Hex } = require('../src/g2-document.cjs');

const CLI = path.resolve(__dirname, '../bin/sho-edit.cjs');
const utf8 = str => Buffer.from(str, 'utf8');

function run(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-authcli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'docs'));
  const doc = path.join(root, 'docs', 'note.md');
  fs.writeFileSync(doc, utf8('# 認可\r\n\r\n- 本文\r\n'));
  return { root, doc };
}

test('C15 open with a root reports the resolved authorization, and writes nothing', t => {
  const { root, doc } = workspace(t);
  const before = fs.statSync(doc);
  const result = run(['open', doc, '--root', root]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.authorization.authorizedRootReal, fs.realpathSync(root));
  assert.equal(parsed.authorization.resolvedDocumentReal, fs.realpathSync(doc));
  assert.equal(fs.statSync(doc).mtimeMs, before.mtimeMs);
});

test('C16 open outside the root is a typed usage error, not a write', t => {
  const { root } = workspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-authcli-out-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const outsideDoc = path.join(outside, 'x.md');
  fs.writeFileSync(outsideDoc, utf8('外\n'));
  const result = run(['open', outsideDoc, '--root', root]);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).error, 'outside-authorized-root');
  assert.equal(fs.readFileSync(outsideDoc, 'utf8'), '外\n');
});

test('C17 replace with a root saves inside, and refuses a draft outside', t => {
  const { root, doc } = workspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-authcli-dr-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const ok = run(['replace', doc, '--old', '本文', '--new', '本文（追記）', '--root', root]);
  assert.equal(ok.status, 0, ok.stderr);
  const receipt = JSON.parse(ok.stdout).receipt;
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.coverage.authorizedRootProvided, true);
  const expected = utf8('# 認可\r\n\r\n- 本文（追記）\r\n');
  assert.equal(fs.readFileSync(doc).equals(expected), true);

  const draftTarget = path.join(outside, 'draft.md');
  const refused = run(['replace', doc, '--old', '本文（追記）', '--new', 'x',
    '--save-as', draftTarget, '--root', root]);
  assert.equal(refused.status, 3, refused.stderr);
  const draft = JSON.parse(refused.stdout).draft;
  assert.equal(draft.status, 'conflict');
  assert.equal(draft.reason, 'target-outside-authorized-root');
  assert.equal(fs.existsSync(draftTarget), false);
  assert.equal(fs.readFileSync(doc).equals(expected), true);
});

test('C18 recover inspects, adopts and discards a real candidate from the CLI', t => {
  const { root, doc } = workspace(t);
  const candidate = path.join(root, 'docs', 'note.md.sho-tmp-9999-0');
  const partial = utf8('# 認可\r\n\r\n- 本文（途中');
  fs.writeFileSync(candidate, partial);

  const inspected = run(['recover', candidate, '--target', doc]);
  assert.equal(inspected.status, 0, inspected.stderr);
  const inspection = JSON.parse(inspected.stdout);
  assert.equal(inspection.state, 'candidate-observed');
  assert.equal(inspection.candidate.sha256, sha256Hex(partial));
  assert.equal(inspection.completeness.completeRelativeToExpectedDigest, null);
  assert.equal(inspection.coverage.adopted, false);
  assert.equal(inspection.coverage.deleted, false);

  const adoptedPath = path.join(root, 'docs', 'recovered.md');
  const adopted = run(['recover', candidate, '--adopt-as', adoptedPath]);
  assert.equal(adopted.status, 0, adopted.stderr);
  const adoption = JSON.parse(adopted.stdout);
  assert.equal(adoption.status, 'adopted');
  assert.equal(fs.readFileSync(adoptedPath).equals(partial), true);
  assert.equal(fs.existsSync(candidate), true);

  const noConfirm = run(['recover', candidate, '--discard']);
  assert.equal(noConfirm.status, 2, noConfirm.stderr);
  assert.equal(JSON.parse(noConfirm.stderr).error, 'confirmation-required');
  assert.equal(fs.existsSync(candidate), true);

  const discarded = run(['recover', candidate, '--discard', '--confirm']);
  assert.equal(discarded.status, 0, discarded.stderr);
  assert.equal(JSON.parse(discarded.stdout).status, 'discarded');
  assert.equal(fs.existsSync(candidate), false);
  assert.equal(fs.readFileSync(doc, 'utf8'), '# 認可\r\n\r\n- 本文\r\n');
});

test('C19 recover refuses a normal document as a candidate', t => {
  const { doc } = workspace(t);
  const result = run(['recover', doc]);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).error, 'not-a-candidate');
  assert.equal(fs.existsSync(doc), true);
});

test('C20 relocate reports nominal link impact without touching any file', t => {
  const { root, doc } = workspace(t);
  const moved = run(['relocate', doc, '--from', 'docs/note.md', '--to', 'drafts/copy.md',
    '--root', root]);
  assert.equal(moved.status, 0, moved.stderr);
  const parsed = JSON.parse(moved.stdout);
  assert.equal(parsed.kind, 'sho-g2-save-as-link-preflight');
  assert.equal(parsed.effect, 'preflight-only');
  assert.equal(parsed.coverage.linkAutoRepairPerformed, false);
  assert.equal(parsed.coverage.actualTargetFilesOpened, false);
  assert.equal(parsed.coverage.documentIdentityTransferred, false);
  assert.equal(Array.isArray(parsed.summaryLines), true);
  assert.equal(parsed.summaryLines.length, 3);
  assert.equal(parsed.destinationAuthorization.status, 'authorized');
  assert.equal(fs.existsSync(path.join(root, 'drafts')), false);
});

test('C21 relocate refuses invalid relative paths before reading links', t => {
  const { doc } = workspace(t);
  const result = run(['relocate', doc, '--from', '../escape.md', '--to', 'drafts/x.md']);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).error, 'invalid-document-path');
});

// ---- Decision (Owner proxy, 2026-11-11): the Grant is optional by default.

test('C22 --require-root without --root is a typed usage error and writes nothing', t => {
  const { doc } = workspace(t);
  const before = fs.statSync(doc);
  for (const args of [
    ['open', doc, '--require-root'],
    ['replace', doc, '--old', '本文', '--new', 'x', '--require-root'],
    ['noop', doc, '--require-root'],
    ['draft', doc, '--out', path.join(path.dirname(doc), 'd.md'), '--require-root']
  ]) {
    const result = run(args);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(JSON.parse(result.stderr).error, 'authorization-missing');
  }
  assert.equal(fs.statSync(doc).mtimeMs, before.mtimeMs);
  assert.equal(fs.readFileSync(doc, 'utf8'), '# 認可\r\n\r\n- 本文\r\n');
  assert.deepEqual(fs.readdirSync(path.dirname(doc)).sort(), ['note.md']);
});

test('C23 --require-root with --root behaves like the plain root mode', t => {
  const { root, doc } = workspace(t);
  const opened = run(['open', doc, '--root', root, '--require-root']);
  assert.equal(opened.status, 0, opened.stderr);
  const profile = JSON.parse(opened.stdout);
  assert.equal(profile.authorization.authorizedRootProvided, true);
  assert.equal(profile.authorization.authorizationRequired, true);
  assert.equal(profile.authorization.authorizedRootReal, fs.realpathSync(root));
  const saved = run(['replace', doc, '--old', '本文', '--new', '本文（必須）',
    '--root', root, '--require-root']);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).receipt.coverage.authorizationRequired, true);
  assert.equal(fs.readFileSync(doc, 'utf8'), '# 認可\r\n\r\n- 本文（必須）\r\n');
});

test('C24 the default CLI mode still needs no root and says so', t => {
  const { doc } = workspace(t);
  const opened = run(['open', doc]);
  assert.equal(opened.status, 0, opened.stderr);
  const parsed = JSON.parse(opened.stdout);
  assert.equal(parsed.authorization.authorizedRootProvided, false);
  const saved = run(['replace', doc, '--old', '本文', '--new', '本文（既定）']);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).receipt.coverage.authorizationRequired, false);
  assert.equal(fs.readFileSync(doc, 'utf8'), '# 認可\r\n\r\n- 本文（既定）\r\n');
});
