'use strict';
// Test-only G2-P: a pure, source-byte-bound edit planner.
// No filesystem read/write, authority, durable Source revision, or publication.
// The caller MUST supply an independently resolved byte span; G1b's block
// line and ordinal are not exact UTF-8 spans or stable Occurrence identities.
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
class PatchPlanError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PatchPlanError';
    this.code = code;
  }
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function decodeStrict(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PatchPlanError('invalid-utf8', 'Invalid UTF-8 source or edit boundary');
  }
}
function planRawPatch({
  sourceBytes,
  baseSha256,
  startByte,
  endByte,
  expectedBytes,
  replacementBytes,
  maxBytes = MAX_SOURCE_BYTES
}) {
  if (!Buffer.isBuffer(sourceBytes) ||
      !Buffer.isBuffer(expectedBytes) || !Buffer.isBuffer(replacementBytes) ||
      typeof baseSha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(baseSha256)) {
    throw new PatchPlanError('invalid-input', 'Require raw Buffers and SHA-256 of actual base');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new PatchPlanError('invalid-limit', 'Bound must be positive safe integer');
  }
  if (sourceBytes.length > maxBytes) {
    throw new PatchPlanError('input-too-large', 'Source exceeds byte limit');
  }
  // Hash validation precedes all operations, including a putative no-op.
  const observedSha256 = sha256(sourceBytes);
  if (baseSha256 !== observedSha256) {
    throw new PatchPlanError('stale-base', 'Expected base differs from actual source');
  }
  if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
      startByte < 0 || endByte < startByte || endByte > sourceBytes.length) {
    throw new PatchPlanError('invalid-span', 'Span must be an exact raw UTF-8 byte range');
  }
  if (endByte - startByte !== expectedBytes.length ||
      !sourceBytes.subarray(startByte, endByte).equals(expectedBytes)) {
    throw new PatchPlanError('fragment-mismatch', 'Selected raw bytes do not match');
  }
  // Validate scalar boundaries, not just whole-file UTF-8. Splitting a
  // multibyte codepoint cannot be silently interpreted as a valid patch.
  decodeStrict(sourceBytes);
  decodeStrict(sourceBytes.subarray(0, startByte));
  decodeStrict(sourceBytes.subarray(startByte, endByte));
  decodeStrict(sourceBytes.subarray(endByte));
  decodeStrict(replacementBytes);
  const resultingSize =
    sourceBytes.length - expectedBytes.length + replacementBytes.length;
  if (!Number.isSafeInteger(resultingSize) || resultingSize > maxBytes) {
    throw new PatchPlanError('output-too-large', 'Candidate exceeds byte limit');
  }
  const changed = !expectedBytes.equals(replacementBytes);
  const candidateBytes = changed
    ? Buffer.concat([
      sourceBytes.subarray(0, startByte),
      replacementBytes,
      sourceBytes.subarray(endByte)
    ], resultingSize)
    : Buffer.from(sourceBytes);
  decodeStrict(candidateBytes);
  return {
    kind: 'test-only-g2-source-patch-plan',
    effect: 'none-planner-only',
    sourceSha256: observedSha256,
    sourceRevision: 'unknown',
    candidateSha256: sha256(candidateBytes),
    changed,
    selectedSpan: { startByte, endByte },
    // No authoring save is performed by this function.
    candidateBytes
  };
}
module.exports = { planRawPatch, PatchPlanError, MAX_SOURCE_BYTES, sha256 };
