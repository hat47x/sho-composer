'use strict';
// SHO G2-A02 candidate recovery: inspect, adopt and discard the temporary
// candidate a failed save left behind.
//
// A failed save reports `needs-reconciliation` with a `candidatePath`. This
// module makes that leftover inspectable and allow a HUMAN explicit decision:
//
//   inspect  - read the candidate, report its digest/length/complete-or-not
//   adopt    - copy it to a NEW path (never over an existing file, never over
//              the source document)
//   discard  - delete it, only with an explicit confirmation flag
//
// Nothing here runs automatically. A candidate is never adopted, deleted,
// retried or rewritten by the save path or by any background step.

const fs = require('node:fs');
const path = require('node:path');
const { readRegularBounded, sha256Hex, DocumentError }
  = require('./g2-document.cjs');

const CANDIDATE_MARKER = '.sho-tmp-';

class RecoveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RecoveryError';
    this.code = code;
  }
}

function isCandidateName(filePath) {
  return path.basename(String(filePath)).includes(CANDIDATE_MARKER);
}

function inspectCandidate({ candidatePath, targetPath = null, expectedSha256 = null, io = fs, maxBytes }) {
  if (typeof candidatePath !== 'string' || !candidatePath) {
    throw new RecoveryError('invalid-path', 'A candidate path is required');
  }
  if (!isCandidateName(candidatePath)) {
    throw new RecoveryError('not-a-candidate',
      'Refusing to treat a normal document as a recovery candidate');
  }
  let read;
  try {
    read = maxBytes === undefined
      ? readRegularBounded(candidatePath, io)
      : readRegularBounded(candidatePath, io, maxBytes);
  } catch (error) {
    throw new RecoveryError(
      error instanceof DocumentError ? error.code : (error.code || 'read-failed'),
      String(error.message || error)
    );
  }
  const observed = sha256Hex(read.bytes);
  const matchesExpected = expectedSha256 === null ? null : observed === expectedSha256;
  let target = null;
  if (targetPath) {
    try {
      const targetRead = maxBytes === undefined
        ? readRegularBounded(targetPath, io)
        : readRegularBounded(targetPath, io, maxBytes);
      target = {
        exists: true,
        sha256: sha256Hex(targetRead.bytes),
        byteLength: targetRead.bytes.length,
        sameBytesAsCandidate: targetRead.bytes.equals(read.bytes)
      };
    } catch (error) {
      target = { exists: false, errorCode: error.code || 'read-failed' };
    }
  }
  return {
    kind: 'sho-g2-candidate-inspection',
    candidatePath,
    state: 'candidate-observed',
    candidate: {
      sha256: observed,
      byteLength: read.bytes.length,
      matchesExpectedSha256: matchesExpected
    },
    target,
    completeness: {
      // A candidate is only "complete" relative to the digest the save
      // intended. Without that digest, completeness stays unknown.
      expectedDigestProvided: expectedSha256 !== null,
      completeRelativeToExpectedDigest: matchesExpected
    },
    revision: 'unknown',
    coverage: {
      adopted: false,
      deleted: false,
      retried: false,
      storageVersionFenceProvided: false
    }
  };
}

function adoptCandidateAs({ candidatePath, destinationPath, expectedSha256 = null, io = fs }) {
  if (typeof candidatePath !== 'string' || !candidatePath ||
      typeof destinationPath !== 'string' || !destinationPath) {
    throw new RecoveryError('invalid-path', 'Both candidate and destination paths are required');
  }
  if (!isCandidateName(candidatePath)) {
    throw new RecoveryError('not-a-candidate',
      'Refusing to adopt a normal document as a recovery candidate');
  }
  if (path.resolve(candidatePath) === path.resolve(destinationPath)) {
    throw new RecoveryError('same-target', 'Adoption must create a new file');
  }
  let candidate;
  try {
    candidate = readRegularBounded(candidatePath, io);
  } catch (error) {
    return {
      kind: 'sho-g2-candidate-adoption',
      candidatePath, destinationPath,
      status: 'indeterminate', reason: 'candidate-read-failed',
      errorCode: error.code || 'unknown', effect: 'no-write', revision: 'unknown'
    };
  }
  const digest = sha256Hex(candidate.bytes);
  if (expectedSha256 !== null && digest !== expectedSha256) {
    return {
      kind: 'sho-g2-candidate-adoption',
      candidatePath, destinationPath,
      status: 'rejected', reason: 'candidate-digest-mismatch',
      effect: 'no-write', revision: 'unknown',
      observedSha256: digest, expectedSha256
    };
  }
  let fd;
  try {
    fd = io.openSync(destinationPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      return {
        kind: 'sho-g2-candidate-adoption',
        candidatePath, destinationPath,
        status: 'rejected', reason: 'destination-exists',
        effect: 'existing-destination-not-written', revision: 'unknown'
      };
    }
    return {
      kind: 'sho-g2-candidate-adoption',
      candidatePath, destinationPath,
      status: 'indeterminate', reason: 'destination-open-failed',
      errorCode: error.code || 'unknown',
      effect: 'destination-creation-not-confirmed', revision: 'unknown'
    };
  }
  try {
    let written = 0;
    while (written < candidate.bytes.length) {
      const count = io.writeSync(fd, candidate.bytes, written, candidate.bytes.length - written, null);
      if (!Number.isInteger(count) || count <= 0) {
        throw new RecoveryError('short-write', 'No progress while writing the adopted candidate');
      }
      written += count;
    }
    try { io.fsyncSync(fd); } catch (_) { /* durability is not claimed */ }
    io.closeSync(fd);
    fd = undefined;
    const reread = readRegularBounded(destinationPath, io);
    if (!reread.bytes.equals(candidate.bytes)) {
      return {
        kind: 'sho-g2-candidate-adoption',
        candidatePath, destinationPath,
        status: 'needs-reconciliation', reason: 'adoption-readback-mismatch',
        effect: 'destination-file-may-exist', revision: 'unknown'
      };
    }
    return {
      kind: 'sho-g2-candidate-adoption',
      candidatePath, destinationPath,
      status: 'adopted',
      reason: 'explicit-adoption',
      effect: 'destination-file-created-readback-verified',
      candidateSha256: digest,
      candidateByteLength: candidate.bytes.length,
      revision: 'unknown',
      coverage: {
        sourceDocumentOverwritten: false,
        candidateDeleted: false,
        storageVersionFenceProvided: false
      }
    };
  } catch (error) {
    if (fd !== undefined) {
      try { io.closeSync(fd); } catch (_) { /* uncertain */ }
    }
    return {
      kind: 'sho-g2-candidate-adoption',
      candidatePath, destinationPath,
      status: 'needs-reconciliation', reason: 'adoption-write-failed',
      errorCode: error.code || 'unknown',
      effect: 'destination-file-may-exist', revision: 'unknown'
    };
  }
}

function discardCandidate({ candidatePath, confirm = false, io = fs }) {
  if (typeof candidatePath !== 'string' || !candidatePath) {
    throw new RecoveryError('invalid-path', 'A candidate path is required');
  }
  if (!isCandidateName(candidatePath)) {
    throw new RecoveryError('not-a-candidate',
      'Refusing to delete a normal document');
  }
  if (confirm !== true) {
    throw new RecoveryError('confirmation-required',
      'Discarding a candidate needs confirm:true from a human decision');
  }
  let before = null;
  try {
    const read = readRegularBounded(candidatePath, io);
    before = { sha256: sha256Hex(read.bytes), byteLength: read.bytes.length };
  } catch (error) {
    if (error.code === 'not-found' || error.code === 'ENOENT') {
      return {
        kind: 'sho-g2-candidate-discard',
        candidatePath,
        status: 'already-absent',
        effect: 'no-file-present',
        revision: 'unknown'
      };
    }
    return {
      kind: 'sho-g2-candidate-discard',
      candidatePath,
      status: 'indeterminate',
      reason: 'candidate-read-failed',
      errorCode: error.code || 'unknown',
      effect: 'no-delete-attempted',
      revision: 'unknown'
    };
  }
  try {
    io.unlinkSync(candidatePath);
  } catch (error) {
    return {
      kind: 'sho-g2-candidate-discard',
      candidatePath,
      status: 'indeterminate',
      reason: 'delete-failed',
      errorCode: error.code || 'unknown',
      effect: 'file-may-still-exist',
      revision: 'unknown'
    };
  }
  return {
    kind: 'sho-g2-candidate-discard',
    candidatePath,
    status: 'discarded',
    effect: 'candidate-deleted',
    discarded: before,
    revision: 'unknown',
    note: 'The source document was not touched by this operation.'
  };
}

module.exports = {
  RecoveryError,
  isCandidateName,
  inspectCandidate,
  adoptCandidateAs,
  discardCandidate,
  CANDIDATE_MARKER
};
