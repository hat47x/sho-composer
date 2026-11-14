'use strict';
// SHO G3-B02 publication / durability LIMIT MEASUREMENT.
//
// These tests do not add a guarantee. They fix what the current implementation
// actually reaches: which stage a failure interrupts, what survives, and which
// claims stay false. Every receipt assertion below is about the LIMIT.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDocument } = require('../src/g2-document.cjs');
const { inspectCandidate } = require('../src/g2-recovery.cjs');

const CLI = path.resolve(__dirname, '../bin/sho-edit.cjs');
const HOOK = path.resolve(__dirname, 'helpers/cli-io-hook.cjs');
const utf8 = str => Buffer.from(str, 'utf8');
const DRAFT = [
  '# 耐久\r',
  '\r',
  '- 本文\r',
  '- ```graphviz',
  'digraph { a -> b }',
  '```\r',
  '- 末尾'
].join('\n');

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g3-dur-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, utf8(DRAFT));
  return { root, doc, raw: utf8(DRAFT) };
}

function runWithHook(hook, doc, args) {
  const result = spawnSync(process.execPath, ['--require', HOOK, CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SHO_TEST_HOOK: hook, SHO_TEST_TARGET: doc }
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('B-02a an interruption before publish leaves the source unchanged and the candidate present', t => {
  const { doc, raw } = workspace(t);
  // A failed rename is the last pre-publish stage: the rename itself.
  const result = runWithHook('rename-fail', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.failedStage, 'publish-rename');
  assert.equal(receipt.effect, 'candidate-file-may-exist');
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  const candidate = inspectCandidate({ candidatePath: receipt.candidatePath, targetPath: doc });
  assert.equal(candidate.state, 'candidate-observed');
  assert.equal(candidate.target.sameBytesAsCandidate, false);
});

test('B-02b a failure after the rename is reported as unverified, not as a clean save', t => {
  const { doc, raw } = workspace(t);
  const state = { renamed: false };
  const io = {
    ...fs,
    constants: fs.constants,
    renameSync(from, to, ...rest) {
      fs.renameSync(from, to, ...rest);
      state.renamed = true;
    },
    openSync(file, flags, ...rest) {
      // Break the readback that follows the publish rename.
      if (state.renamed && path.resolve(String(file)) === path.resolve(doc) &&
          typeof flags === 'number') {
        const error = new Error('injected post-rename read failure');
        error.code = 'EIO';
        throw error;
      }
      return fs.openSync(file, flags, ...rest);
    }
  };
  const failing = openDocument({ path: doc, io });
  failing.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const expected = failing.getBytes();
  const receipt = failing.save();
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.failedStage, 'published-readback');
  assert.equal(receipt.effect, 'source-file-replaced-content-unverified');
  assert.equal(receipt.coverage.durabilityVerified, false);
  assert.equal(receipt.readbackVerified === undefined || receipt.readbackVerified !== true, true);
  failing.close();
  // The rename already happened, so the disk may hold the candidate bytes.
  // The receipt refuses to call that a verified save, and nothing claims the
  // old bytes are still there.
  assert.equal(fs.existsSync(doc), true);
  const onDisk = fs.readFileSync(doc);
  assert.equal(onDisk.equals(raw) || onDisk.equals(expected), true);
  assert.equal(receipt.revision, 'unknown');
});

test('B-02c directory fsync is reported as performed, unsupported or failed, never inferred', t => {
  const { doc } = workspace(t);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const receipt = session.save();
  session.close();
  assert.equal(receipt.status, 'saved');
  assert.equal(['performed', 'unsupported', 'failed'].includes(receipt.directoryFsync), true);
  // Durability is never claimed from the fsync attempt alone.
  assert.equal(receipt.coverage.durabilityVerified, false);
  assert.equal(receipt.coverage.atomicReplaceGuaranteed, false);
});

test('B-02d a candidate left by an interrupted CLI process is inspectable afterwards', t => {
  const { doc, raw } = workspace(t);
  const result = runWithHook('partial-write', doc,
    ['replace', doc, '--old', 'digraph { a -> b }', '--new', 'digraph { a -> c }']);
  assert.equal(result.status, 4, result.stderr);
  const receipt = JSON.parse(result.stdout).receipt;
  assert.equal(receipt.status, 'needs-reconciliation');
  // The child process is gone; the candidate still exists on disk exactly as
  // the child left it, and a later process can judge it independently.
  assert.equal(fs.existsSync(receipt.candidatePath), true);
  const bytes = fs.readFileSync(receipt.candidatePath);
  const inspected = inspectCandidate({ candidatePath: receipt.candidatePath, targetPath: doc });
  assert.equal(inspected.candidate.byteLength, bytes.length);
  assert.equal(inspected.candidate.sha256, require('../src/g2-document.cjs').sha256Hex(bytes));
  assert.equal(inspected.completeness.completeRelativeToExpectedDigest, null);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
});

test('B-02e the receipt never claims more than it measured', t => {
  const { doc } = workspace(t);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const receipt = session.save();
  session.close();
  assert.deepEqual(receipt.coverage, {
    storageVersionFenceProvided: false,
    atomicReplaceGuaranteed: false,
    durabilityVerified: false,
    concurrentWriterFence: false,
    abaRewriteDetected: false,
    referenceOrMeaningQualification: false,
    authorizedRootProvided: false,
    authorizationRequired: false,
    authorizationBasis: 'not-asserted-by-caller',
    osPermissionModelDelegated: true
  });
  assert.equal(receipt.revision, 'unknown');
});
