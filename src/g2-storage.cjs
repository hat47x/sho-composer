'use strict';
// SHO G3-B01 storage revision token: a minimal, honest conditional-write seam.
//
// What this is: a way for a caller to say "save over this document only if the
// disk still holds the revision I looked at". It returns one of three answers,
// never two:
//
//   success        - the revision token matched and the write happened
//   fence-rejected - the token did not match; nothing was written
//   unknown        - no reliable token could be obtained; nothing was written
//
// What this is NOT: an atomic compare-and-swap, a filesystem lock, a durable
// commit receipt, or a guarantee that A->B->A did not happen. The local
// filesystem token is a COMPOSITE OBSERVATION (mtime + digest + observed
// file identity) and the receipt always says so. An environment that can
// supply a real version fence should replace `localFileRevision` instead of
// extending it here.

const fs = require('node:fs');
const path = require('node:path');
const {
  readRegularBounded, sha256Hex, DocumentError
} = require('./g2-document.cjs');

class StorageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

const COMPOSITE_KIND = 'composite-observation-not-a-fence';

/**
 * Observe a would-be revision token for one path.
 *
 * Returns `{ state: 'observed', token }` or `{ state: 'unknown', reason }`.
 * `unknown` is the honest answer when the file is missing, unreadable, or when
 * the platform cannot expose a usable identity.
 */
function observeRevision({ filePath, io = fs } = {}) {
  if (typeof filePath !== 'string' || !filePath) {
    throw new StorageError('invalid-path', 'A document path is required');
  }
  let stat;
  try {
    // bigint:true keeps Windows inode values exact; they exceed
    // Number.MAX_SAFE_INTEGER and would otherwise lose precision.
    stat = io.statSync(filePath, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { state: 'unknown', reason: 'target-missing', errorCode: 'ENOENT' };
    }
    return {
      state: 'unknown', reason: 'target-stat-failed', errorCode: error.code || 'unknown'
    };
  }
  if (!stat.isFile()) {
    return { state: 'unknown', reason: 'target-not-a-regular-file' };
  }
  let read;
  try {
    read = readRegularBounded(filePath, io);
  } catch (error) {
    return {
      state: 'unknown',
      reason: error instanceof DocumentError ? error.code : 'target-read-failed',
      errorCode: error.code || 'unknown'
    };
  }
  const identity = { dev: stat.dev.toString(), ino: stat.ino.toString() };
  const identityUsable = identity.ino !== '0';
  return {
    state: 'observed',
    token: {
      kind: COMPOSITE_KIND,
      sha256: sha256Hex(read.bytes),
      byteLength: read.bytes.length,
      size: Number(stat.size),
      mtimeMs: Number(stat.mtimeMs),
      // `identity` is a narrow observation hint, never a Document ID.
      identity: identityUsable ? identity : null,
      identityComparable: identityUsable
    }
  };
}

function revisionMatches(expected, observed) {
  if (!expected || !observed) return { comparable: false, match: false };
  const comparable = expected.kind === COMPOSITE_KIND &&
    observed.kind === COMPOSITE_KIND &&
    typeof expected.sha256 === 'string' && typeof observed.sha256 === 'string';
  if (!comparable) return { comparable: false, match: false };
  const shaMatch = expected.sha256 === observed.sha256;
  const sizeMatch = expected.byteLength === observed.byteLength;
  const identityComparison = expected.identity && observed.identity
    ? (expected.identity.dev === observed.identity.dev &&
       expected.identity.ino === observed.identity.ino)
    : null;
  return {
    comparable: true,
    // The digest is the primary signal; the identity breaks a same-bytes
    // tie only when both sides can expose one.
    match: shaMatch && sizeMatch &&
      (identityComparison === null || identityComparison === true),
    shaMatch,
    sizeMatch,
    identityMatch: identityComparison
  };
}

/**
 * Save `bytes` over `filePath` only when the observed revision matches
 * `expectedRevision`.
 *
 * The write itself is delegated to the caller's writer so this module stays
 * about the DECISION, not about publication mechanics. `writer(bytes)` must
 * perform the write and return a receipt.
 */
function conditionalSave({ filePath, expectedRevision, bytes, writer, io = fs } = {}) {
  if (typeof filePath !== 'string' || !filePath) {
    throw new StorageError('invalid-path', 'A document path is required');
  }
  if (!Buffer.isBuffer(bytes)) {
    throw new StorageError('invalid-input', 'bytes must be a Buffer');
  }
  if (typeof writer !== 'function') {
    throw new StorageError('invalid-writer', 'A writer function is required');
  }
  const observed = observeRevision({ filePath, io });
  const base = {
    kind: 'sho-g3-conditional-save',
    path: filePath,
    expectedRevisionKind: expectedRevision ? expectedRevision.kind || 'unknown' : 'none',
    observedRevisionKind: observed.state === 'observed' ? observed.token.kind : 'unknown',
    revision: 'unknown',
    writeCount: 0,
    coverage: {
      atomicCompareAndSwap: false,
      filesystemLock: false,
      durableCommitReceipt: false,
      abaRewriteDetected: false,
      compositeTokenIsAFence: false
    }
  };
  if (observed.state !== 'observed') {
    return {
      ...base,
      status: 'indeterminate',
      reason: 'revision-unknown',
      detail: observed.reason,
      effect: 'no-write'
    };
  }
  if (!expectedRevision) {
    return {
      ...base,
      status: 'indeterminate',
      reason: 'revision-unknown',
      detail: 'no expected revision was supplied',
      effect: 'no-write'
    };
  }
  const comparison = revisionMatches(expectedRevision, observed.token);
  if (!comparison.comparable) {
    return {
      ...base,
      status: 'indeterminate',
      reason: 'revision-unknown',
      detail: 'the supplied token is not a composite observation',
      effect: 'no-write'
    };
  }
  if (!comparison.match) {
    return {
      ...base,
      status: 'conflict',
      reason: 'revision-fence-rejected',
      effect: 'no-write',
      comparison,
      observedToken: observed.token
    };
  }
  const written = writer(bytes);
  return {
    ...base,
    status: written && written.status === 'saved' ? 'saved' : 'needs-reconciliation',
    reason: written && written.status === 'saved' ? 'revision-matched' : 'writer-not-saved',
    effect: written && written.effect ? written.effect : 'unknown',
    comparison,
    writeCount: written && Number.isSafeInteger(written.writeCount) ? written.writeCount : null,
    writerReceipt: written || null
  };
}

module.exports = {
  StorageError,
  observeRevision,
  revisionMatches,
  conditionalSave,
  COMPOSITE_KIND
};
