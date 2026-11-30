#!/usr/bin/env node
'use strict';
// Test-only cross-repository comparison. No product Host or new Writer.
// The fixture supplies independent editor positions; Preview does NOT
// expose a cell range. Never infer a production edit address from its digest.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mapEditorSelection } = require('../experiments/e0_editor_map/map.cjs');
const { planRawPatch, sha256 } = require('../experiments/g2_byte_patch/plan.cjs');
const { openDocument } = require('../src/g2-document.cjs');
const TEI_PIN = '7ec3c9377f5c82b743a85d73a8fb8ffd066a4cd5';
const sourceRel = 'semantic/studio/inspection-response.tei.md';
const manifest = 'workspace: studio_reader\nformatVersion: 1\nsources:\n  - semantic\nlanguages:\n  - tei.authoring/v1\n';
// Independent literal copy of the pinned TEI requiredAuthoringWorkspace test.
const before = '# Authoring Studio model\n\n' +
  'The word no in this documentation must survive exactly.\n\n' +
  '<!-- tei: data InspectionResponse in studio -->\n' +
  '| attribute | type | required | display |\n' +
  '| --- | --- | --- | --- |\n' +
  '| schemaVersion | std.text | yes | Schema |\n' +
  '| snapshotFingerprint | std.text | no | Snapshot |\n' +
  '\nUnmarked table (not a declaration):\n\n| required | other |\n| --- | --- |\n| no | preserved |\n';
const expected = '# Authoring Studio model\n\n' +
  'The word no in this documentation must survive exactly.\n\n' +
  '<!-- tei: data InspectionResponse in studio -->\n' +
  '| attribute | type | required | display |\n' +
  '| --- | --- | --- | --- |\n' +
  '| schemaVersion | std.text | yes | Schema |\n' +
  '| snapshotFingerprint | std.text | yes | Snapshot |\n' +
  '\nUnmarked table (not a declaration):\n\n| required | other |\n| --- | --- |\n| no | preserved |\n';
function run(command, args, cwd) {
  const p = spawnSync(command, args, { cwd, encoding: 'utf8',
    timeout: 300000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (p.error || p.status !== 0) throw Error(command + ' failed: ' +
    String(p.error || p.stderr || p.stdout).slice(-4000));
  return p.stdout;
}
const digest = bytes => 'sha256:' + sha256(bytes);
function tree(dir, prefix = '') {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix + e.name;
    if (e.isDirectory()) Object.assign(out, tree(path.join(dir, e.name), rel + '/'));
    else { assert.ok(e.isFile()); out[rel] = digest(fs.readFileSync(path.join(dir, e.name))); }
  }
  return out;
}
function plan(raw, line, start, end) {
  const m = mapEditorSelection({sourceBytes: raw, sourceSha256: sha256(raw),
    editorText: before, start: {line, character: start}, end: {line, character: end},
    expectedSelectedText: 'no', bomView: 'preserve'});
  return planRawPatch({sourceBytes: raw, baseSha256: m.sourceSha256,
    startByte: m.startByte, endByte: m.endByte,
    expectedBytes: m.expectedBytes, replacementBytes: Buffer.from('yes')});
}
function main() {
  assert.equal(process.argv.length, 3, 'Usage: node script <absolute TEI checkout>');
  assert.ok(path.isAbsolute(process.argv[2]));
  const tei = fs.realpathSync(process.argv[2]);
  assert.equal(run('git', ['rev-parse', 'HEAD'], tei).trim(), TEI_PIN);
  assert.equal(run('git', ['status', '--porcelain', '--untracked-files=no'], tei).trim(), '');
  const sho = path.resolve(__dirname, '..');
  const shoHead = run('git', ['rev-parse', 'HEAD'], sho).trim();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-tei-required-preview-'));
  let session;
  try {
    const root = path.join(tmp, 'workspace');
    const source = path.join(root, sourceRel);
    fs.mkdirSync(path.dirname(source), {recursive: true});
    fs.writeFileSync(source, before);
    fs.writeFileSync(path.join(root, 'tei.workspace.yaml'), manifest);
    const baseline = tree(root);
    const binary = path.join(tmp, process.platform === 'win32' ? 'acceptance.exe' : 'acceptance');
    run('go', ['build', '-o', binary, './tools/reference-shared-acceptance'], tei);
    const revision = () => JSON.parse(run(binary, ['revision', '-workspace', root], tmp)).modelRevision;
    const rev = revision();
    assert.match(rev, /^sha256:[0-9a-f]{64}$/);
    const candidatePath = path.join(tmp, 'candidate.json');
    fs.writeFileSync(candidatePath, JSON.stringify({
      schema: 'tei.reference.change-candidate/v0', id: 'studio-required-change',
      baseModelRevision: rev, origin: {kind: 'studio', actor: 'test'},
      intent: 'Change the required property of the existing Data attribute without touching other Source',
      delta: [{op: 'set-attribute-required', id: 'studio.inspection_response.snapshot_fingerprint', required: true}]
    }));
    const preview = JSON.parse(run(binary, ['preview', '-workspace', root, '-candidate', candidatePath], tmp));
    assert.equal(preview.schema, 'tei.reference.change-preview/v0');
    assert.equal(preview.acceptable, true);
    assert.equal(preview.baseModelRevision, rev);
    assert.equal(preview.currentModelRevision, rev);
    assert.notEqual(preview.modelRevisionAfter, rev);
    assert.match(preview.modelRevisionAfter, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(preview.changedCollections, ['semantics']);
    assert.equal(preview.sourceEdits.length, 1);
    const edit = preview.sourceEdits[0];
    assert.equal(edit.path, sourceRel);
    assert.equal(edit.created || false, false);
    assert.equal(edit.removedText, 'no');
    assert.equal(edit.insertedText, 'yes');
    const raw = Buffer.from(before);
    const local = plan(raw, 8, 35, 37);
    const wrong = plan(raw, 2, 9, 11);
    assert.deepEqual(local.candidateBytes, Buffer.from(expected));
    assert.equal(edit.beforeFingerprint, digest(raw));
    assert.equal(edit.afterFingerprint, 'sha256:' + local.candidateSha256);
    assert.notEqual(edit.afterFingerprint, 'sha256:' + wrong.candidateSha256);
    session = openDocument({path: source, authorizedRoot: root, requireAuthorizedRoot: true});
    const captured = session.captureEditBuffer();
    assert.deepEqual(captured.bytes, raw);
    const {startByte, endByte} = local.selectedSpan;
    session.applyCapturedEdit({basis: captured.basis, startByte, endByte,
      bytes: Buffer.from('yes'), expectedBytes: Buffer.from('no')});
    assert.deepEqual(session.getBytes(), Buffer.from(expected));
    assert.equal(digest(session.getBytes()), edit.afterFingerprint);
    session.undo();
    assert.deepEqual(session.getBytes(), raw);
    assert.equal(session.checkEditBufferBasis(captured.basis), 'stale');
    assert.deepEqual(tree(root), baseline);
    assert.equal(revision(), rev);
    console.log(JSON.stringify({
      kind: 'sho-tei-required-preview-p0', teiHead: TEI_PIN, shoHead,
      source: sourceRel, beforeFingerprint: edit.beforeFingerprint,
      afterFingerprint: edit.afterFingerprint, wrongPositionRejectedByDigest: true,
      localUndoInvalidatesOldBasis: true, workspaceUnchanged: true,
      // This is independent fixture mapping, not a TEI-supplied cell span.
      teiCellRangeReceived: false, formalAcceptCalled: false,
      sourceWriteAuthorized: false, productHostIntegrated: false
    }, null, 2));
  } finally {
    if (session) session.close();
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}
main();
