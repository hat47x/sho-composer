'use strict';
// G2-W1 test-only working-copy writer.
// A successful receipt proves a separate file's bytes were reread in this
// process. It does NOT prove atomic/durable publication, source fencing,
// filesystem access authorization, or an editor's final Save operation.
const fs = require('node:fs');
const { planRawPatch, sha256, MAX_SOURCE_BYTES } =
  require('../g2_byte_patch/plan.cjs');

class WorkingCopyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkingCopyError';
    this.code = code;
  }
}
function readRegularBounded(filename, io = fs, observedFile = null) {
  const flags = fs.constants.O_RDONLY |
    (process.platform === 'win32' ? 0 : fs.constants.O_NONBLOCK);
  let fd;
  try {
    fd = io.openSync(filename, flags);
    const stat = io.fstatSync(fd);
    if (!stat.isFile()) {
      throw new WorkingCopyError('unsupported-input-type', 'Regular files only');
    }
    // fstat is bound to the opened descriptor, not a second path lookup.
    // This is a narrow path-replacement hint, NOT an authoritative revision.
    if (observedFile) {
      observedFile.dev = stat.dev;
      observedFile.ino = stat.ino;
    }
    const allocated = Buffer.allocUnsafe(MAX_SOURCE_BYTES + 1);
    let length = 0;
    while (length < allocated.length) {
      const count = io.readSync(fd, allocated, length, allocated.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > MAX_SOURCE_BYTES) {
      throw new WorkingCopyError('input-too-large', 'Source exceeds 2 MiB');
    }
    return Buffer.from(allocated.subarray(0, length));
  } finally {
    if (fd !== undefined) io.closeSync(fd);
  }
}

/**
 * Never overwrites the source or a pre-existing destination.
 * Caller supplies an explicit exact byte span; the G1b Reader does not.
 * The returned receipt is NOT a storage transaction or durable Save.
 */
function createWorkingCopy({
  sourcePath, workingCopyPath, baseSha256, startByte, endByte,
  expectedBytes, replacementBytes, io = fs
}) {
  if (typeof sourcePath !== 'string' || !sourcePath ||
      typeof workingCopyPath !== 'string' || !workingCopyPath) {
    throw new WorkingCopyError('invalid-path', 'Source and working copy paths required');
  }
  // Any failure before the output handle opens is a non-write attempt.
  const openedSource = {};
  const sourceRaw = readRegularBounded(sourcePath, io, openedSource);
  const patch = planRawPatch({
    sourceBytes: sourceRaw, baseSha256, startByte, endByte,
    expectedBytes, replacementBytes
  });
  const base = {
    sourceSha256: patch.sourceSha256,
    candidateSha256: patch.candidateSha256,
    sourceRevision: 'unknown',
    candidateChanged: patch.changed
  };
  let fd;
  try {
    fd = io.openSync(workingCopyPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      return { ...base, status: 'rejected', reason: 'output-exists',
        effect: 'existing-output-not-written' };
    }
    return { ...base, status: 'indeterminate', reason: 'output-open-failed',
      effect: 'output-creation-not-confirmed', errorCode: error.code || 'unknown' };
  }
  let stage = 'output-opened';
  try {
    // The initial opened destination identity is NOT a durable Document ID.
    // It is useful only for detecting some output path replacements before
    // the independent readback. Hash equality alone cannot make that claim.
    const outputOpenedStat = io.fstatSync(fd);
    if (!outputOpenedStat.isFile()) {
      throw new WorkingCopyError('unsupported-output-type', 'Regular output file expected');
    }
    const outputOpened = { dev: outputOpenedStat.dev, ino: outputOpenedStat.ino };
    let written = 0;
    while (written < patch.candidateBytes.length) {
      const count = io.writeSync(fd, patch.candidateBytes,
        written, patch.candidateBytes.length - written, null);
      if (!Number.isInteger(count) || count <= 0) {
        throw new WorkingCopyError('short-write', 'No progress while writing');
      }
      written += count;
    }
    stage = 'write-complete';
    io.closeSync(fd);
    fd = undefined;
    stage = 'output-closed';
    const outputReopened = {};
    const saved = readRegularBounded(workingCopyPath, io, outputReopened);
    if (!saved.equals(patch.candidateBytes)) {
      return { ...base, status: 'needs-reconciliation',
        reason: 'readback-mismatch', effect: 'output-created-or-modified' };
    }
    // Compare observed FD identities only when both dev and ino are useful.
    // Even equality does not disprove changes between these observations.
    const outputIdentityComparable = [outputOpened, outputReopened].every(x =>
      Number.isSafeInteger(x.dev) && Number.isSafeInteger(x.ino) && x.ino > 0);
    if (outputIdentityComparable &&
        (outputOpened.dev !== outputReopened.dev ||
         outputOpened.ino !== outputReopened.ino)) {
      return { ...base, status: 'needs-reconciliation',
        reason: 'output-file-identity-changed', effect: 'output-created-or-rebound' };
    }
    stage = 'readback-verified';
    // Detect some source drift, not ABA; no CAS, file lock, atomic rename or fsync.
    const reopenedSource = {};
    const after = readRegularBounded(sourcePath, io, reopenedSource);
    if (sha256(after) !== patch.sourceSha256) {
      return { ...base, status: 'needs-reconciliation',
        reason: 'source-changed-after-read', effect: 'output-created-readback-verified' };
    }
    // If the two opened file descriptors expose distinct identities, do not
    // adopt an equal-content path replacement as an unchanged source.
    // An inode may be reused, absent, or non-authoritative; no ABA proof.
    const observedIdentity = [openedSource, reopenedSource].every(x =>
      Number.isSafeInteger(x.dev) && Number.isSafeInteger(x.ino) && x.ino > 0);
    if (observedIdentity &&
        (openedSource.dev !== reopenedSource.dev ||
         openedSource.ino !== reopenedSource.ino)) {
      return { ...base, status: 'needs-reconciliation',
        reason: 'source-file-identity-changed',
        effect: 'output-created-readback-verified' };
    }
    return { ...base, status: 'working-copy-readback-verified',
      effect: 'output-created-readback-verified',
      outputIdentityComparison: outputIdentityComparable ?
        'same-observed-dev-ino' : 'unknown' };
  } catch (error) {
    if (fd !== undefined) {
      try { io.closeSync(fd); } catch (_) { /* still uncertain */ }
    }
    return { ...base, status: 'needs-reconciliation',
      reason: 'io-failed-after-output-open',
      failedStage: stage, effect: 'output-may-exist-or-be-partial',
      errorCode: error.code || 'unknown' };
  }
}
module.exports = {
  createWorkingCopy, readRegularBounded, WorkingCopyError
};
