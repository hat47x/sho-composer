'use strict';
// SHO G3-SUI-2: receive a SUI outline candidate, preview the difference against
// the current document, and adopt it only on an explicit request.
//
// Boundaries this module keeps on purpose (see issue #32):
// - The candidate is data from another product. Its declared digest is never
//   trusted: the payload bytes are re-hashed and compared before anything else.
// - A candidate is bound to the SHO raw digest it was built from. If the
//   document changed after the selection, adoption is refused with no write.
//   A->B->A on the same inode remains undetectable, so the receipt says so
//   instead of claiming "unchanged".
// - Adoption into a separate draft never touches the source document. Adoption
//   as a patch edits the in-memory buffer only; the author still saves
//   explicitly.
// - A loss manifest is mandatory. An empty manifest cannot pass as "no loss".
// - No network, no SUI call, no AI. The module works with SUI absent.

const fs = require('node:fs');
const path = require('node:path');
const { readRegularBounded, sha256Hex } = require('./g2-document.cjs');
const {
  DISCLOSURE_SCOPES,
  HandoffError,
  assertNoAuthority,
  requireText,
  requireTextList,
  requireSha256,
  requireScope
} = require('./sui-handoff-common.cjs');

const CANDIDATE_SCHEMA = 'sui.sho.outline-candidate/v1';
const CANDIDATE_RAW_SOURCE_POLICY = 'not-exportable';
const LOSS_KINDS = [
  'canvas-coordinates',
  'tree-candidate',
  'multiple-affiliation',
  'non-hierarchical-relation',
  'contradiction',
  'hold',
  'unresolved',
  'source-unverified'
];
// These two always apply: Canvas coordinates are never projected into prose,
// and the outline tree is a candidate overlay, not the persisted SUI structure.
const ALWAYS_LOSS_KINDS = ['canvas-coordinates', 'tree-candidate'];

function parseJsonInput(input) {
  if (typeof input === 'string') {
    try {
      return JSON.parse(input);
    } catch (error) {
      throw new HandoffError('candidate-invalid-json', 'Candidate envelope is not valid JSON');
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new HandoffError('candidate-invalid-envelope', 'Candidate envelope must be an object');
  }
  return input;
}

function requireSafeSpan(envelope) {
  const selection = envelope.selection;
  if (!selection || typeof selection !== 'object') {
    throw new HandoffError('candidate-missing-selection', 'selection must be present');
  }
  for (const field of ['byteStart', 'byteEnd']) {
    const value = selection[field];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new HandoffError('candidate-invalid-selection',
        'selection.' + field + ' must be a non-negative safe integer');
    }
  }
  if (selection.byteEnd < selection.byteStart) {
    throw new HandoffError('candidate-invalid-selection',
      'selection.byteEnd must not precede byteStart');
  }
  requireSha256(selection.sha256, 'selection.sha256');
  return selection;
}

function requireLossManifest(envelope) {
  if (!Array.isArray(envelope.loss) || envelope.loss.length === 0) {
    throw new HandoffError('candidate-loss-missing',
      'A candidate must carry a non-empty loss manifest; an empty manifest is not "no loss"');
  }
  return envelope.loss.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new HandoffError('candidate-loss-invalid', 'loss[' + index + '] must be an object');
    }
    const kind = requireText(entry.kind, 'loss[' + index + '].kind');
    requireText(entry.reason, 'loss[' + index + '].reason');
    if (!LOSS_KINDS.includes(kind)) {
      throw new HandoffError('candidate-loss-kind-unknown',
        'loss[' + index + '].kind "' + kind + '" is outside the documented set');
    }
    return entry;
  });
}

function requireCoverage(envelope) {
  const coverage = envelope.coverage;
  if (!coverage || typeof coverage !== 'object') {
    throw new HandoffError('candidate-missing-coverage', 'coverage must be present');
  }
  for (const field of ['unreviewedIncluded', 'hiddenCountsIncluded', 'networkUsed', 'aiUsed']) {
    if (coverage[field] !== false) {
      throw new HandoffError('candidate-disclosure-violation',
        'coverage.' + field + ' must be false');
    }
  }
  return coverage;
}

function verifyCandidatePayload(envelope) {
  const payload = envelope.payload;
  if (!payload || typeof payload !== 'object') {
    throw new HandoffError('candidate-missing-payload', 'payload must be present');
  }
  if (payload.mediaType !== 'text/markdown') {
    throw new HandoffError('candidate-media-type', 'payload.mediaType must be text/markdown');
  }
  if (payload.encoding !== 'utf-8') {
    throw new HandoffError('candidate-encoding', 'payload.encoding must be utf-8');
  }
  const markdown = requireText(payload.markdown, 'payload.markdown');
  const bytes = Buffer.from(markdown, 'utf8');
  if (!Number.isSafeInteger(payload.byteLength) || payload.byteLength !== bytes.length) {
    throw new HandoffError('candidate-length-mismatch',
      'payload.byteLength does not match the carried markdown bytes');
  }
  const declared = requireSha256(payload.sha256, 'payload.sha256');
  const observed = sha256Hex(bytes);
  if (declared !== observed) {
    throw new HandoffError('candidate-digest-mismatch',
      'payload.sha256 does not match the carried markdown bytes');
  }
  return { bytes, sha256: observed, byteLength: bytes.length, markdown };
}

function parseCandidateEnvelope(input) {
  const envelope = parseJsonInput(input);
  if (envelope.schema !== CANDIDATE_SCHEMA) {
    throw new HandoffError('candidate-schema-unknown',
      'schema must be ' + CANDIDATE_SCHEMA);
  }
  requireText(envelope.purpose, 'purpose');
  if (!envelope.structureRevision || typeof envelope.structureRevision !== 'object') {
    throw new HandoffError('candidate-missing-structure-revision',
      'structureRevision must be present');
  }
  requireSha256(envelope.structureRevision.value, 'structureRevision.value');
  if (!envelope.sourceRevision || typeof envelope.sourceRevision !== 'object') {
    throw new HandoffError('candidate-missing-source-revision',
      'sourceRevision must be present');
  }
  requireSha256(envelope.sourceRevision.value, 'sourceRevision.value');
  requireSafeSpan(envelope);
  if (!envelope.disclosure || typeof envelope.disclosure !== 'object') {
    throw new HandoffError('candidate-missing-disclosure', 'disclosure must be present');
  }
  requireScope(envelope.disclosure.scope, 'disclosure.scope');
  requireTextList(envelope.disclosure.audience, 'disclosure.audience');
  requireText(envelope.disclosure.purpose, 'disclosure.purpose');
  if (envelope.disclosure.rawSource !== CANDIDATE_RAW_SOURCE_POLICY) {
    throw new HandoffError('candidate-raw-source-policy',
      'disclosure.rawSource must be "' + CANDIDATE_RAW_SOURCE_POLICY + '"');
  }
  requireLossManifest(envelope);
  requireCoverage(envelope);
  verifyCandidatePayload(envelope);
  assertNoAuthority(envelope);
  return envelope;
}

function assertLossKinds(envelope, requiredKinds = ALWAYS_LOSS_KINDS) {
  const present = new Set(envelope.loss.map(entry => entry.kind));
  const missing = requiredKinds.filter(kind => !present.has(kind));
  if (missing.length > 0) {
    throw new HandoffError('candidate-loss-kind-missing',
      'loss manifest is missing: ' + missing.join(', '));
  }
  return envelope;
}

function buildCandidateEnvelope({
  markdown, loss, structureRevision, sourceRevision, selection,
  disclosure, purpose, emittedAt, producer = null, consumer = null
}) {
  const bytes = Buffer.from(requireText(markdown, 'markdown'), 'utf8');
  const envelope = {
    schema: CANDIDATE_SCHEMA,
    emittedAt: requireText(emittedAt, 'emittedAt'),
    producer: producer || {
      product: 'sui-sensemaking',
      entrypoint: 'src/export/structure_outline_candidate.ts',
      version: 'sui-sensemaking@main'
    },
    consumer: consumer || { product: 'sho-composer', entrypoint: 'src/sui-candidate.cjs' },
    purpose: requireText(purpose, 'purpose'),
    structureRevision: {
      kind: 'sui-structure-draft-sha256',
      value: requireSha256(structureRevision, 'structureRevision')
    },
    sourceRevision: {
      kind: 'sho-raw-sha256',
      value: requireSha256(sourceRevision, 'sourceRevision')
    },
    selection: {
      byteStart: selection.byteStart,
      byteEnd: selection.byteEnd,
      sha256: requireSha256(selection.sha256, 'selection.sha256')
    },
    disclosure: {
      scope: requireScope(disclosure.scope, 'disclosure.scope'),
      audience: requireTextList(disclosure.audience, 'disclosure.audience'),
      purpose: requireText(disclosure.purpose, 'disclosure.purpose'),
      rawSource: CANDIDATE_RAW_SOURCE_POLICY
    },
    loss: loss,
    payload: {
      mediaType: 'text/markdown',
      encoding: 'utf-8',
      sha256: sha256Hex(bytes),
      byteLength: bytes.length,
      markdown
    },
    coverage: {
      structureFlattened: false,
      unreviewedIncluded: false,
      hiddenCountsIncluded: false,
      networkUsed: false,
      aiUsed: false
    }
  };
  return parseCandidateEnvelope(envelope);
}

// Line diff with a common prefix/suffix block. It is a preview, not a full
// LCS diff and not a rendering.
function lineDiff(beforeText, afterText, contextLines = 2) {
  const before = beforeText.split('\n');
  const after = afterText.split('\n');
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const removed = before.slice(head, before.length - tail);
  const added = after.slice(head, after.length - tail);
  return {
    changed: removed.length > 0 || added.length > 0,
    diffKind: 'prefix-suffix-block',
    startLine: head + 1,
    addedLines: added.length,
    removedLines: removed.length,
    blocks: [{
      startLine: head + 1,
      contextBefore: before.slice(Math.max(0, head - contextLines), head),
      removedLines: removed,
      addedLines: added,
      contextAfter: before.slice(before.length - tail, before.length - tail + contextLines)
    }]
  };
}

function checkSelectionAgainstBuffer(session, envelope) {
  const buffer = session.getBytes();
  const { byteStart, byteEnd, sha256 } = envelope.selection;
  if (byteEnd > buffer.length) {
    return { ok: false, reason: 'selection-outside-buffer' };
  }
  const observed = sha256Hex(buffer.subarray(byteStart, byteEnd));
  if (observed !== sha256) {
    return { ok: false, reason: 'selection-fragment-mismatch', observed };
  }
  return { ok: true };
}

// Show what adoption WOULD do, without touching the buffer or the disk.
function previewAdoption({ session, envelope }) {
  const parsed = parseCandidateEnvelope(envelope);
  const payload = verifyCandidatePayload(parsed);
  if (session.isDirty()) {
    return {
      status: 'rejected',
      reason: 'dirty-buffer',
      effect: 'no-write',
      guidance: 'Save or discard the buffer before previewing an adoption.'
    };
  }
  const check = checkSelectionAgainstBuffer(session, parsed);
  if (!check.ok) {
    return { status: 'rejected', reason: check.reason, effect: 'no-write' };
  }
  const before = session.getText();
  const beforeBytes = session.getBytes();
  const afterBytes = Buffer.concat([
    beforeBytes.subarray(0, parsed.selection.byteStart),
    payload.bytes,
    beforeBytes.subarray(parsed.selection.byteEnd)
  ]);
  const after = afterBytes.toString('utf8');
  const diff = lineDiff(before, after);
  return {
    status: 'preview',
    effect: 'no-write',
    diff,
    candidateSha256: payload.sha256,
    candidateByteLength: payload.byteLength,
    structureRevision: parsed.structureRevision.value,
    sourceRevision: parsed.sourceRevision.value,
    disclosureScope: parsed.disclosure.scope,
    loss: parsed.loss
  };
}

function writeDraft({ draftPath, bytes, io, maxBytes }) {
  let fd;
  try {
    fd = io.openSync(draftPath, 'wx');
  } catch (error) {
    return {
      ok: false,
      reason: error.code === 'EEXIST' ? 'draft-exists' : 'draft-open-failed',
      code: error.code || 'unknown'
    };
  }
  try {
    let written = 0;
    while (written < bytes.length) {
      const count = io.writeSync(fd, bytes, written, bytes.length - written, null);
      if (!Number.isInteger(count) || count <= 0) {
        return { ok: false, reason: 'short-write', code: 'short-write' };
      }
      written += count;
    }
    try { io.fsyncSync(fd); } catch (_) { /* reported through readback */ }
    io.closeSync(fd);
    fd = undefined;
    const reread = readRegularBounded(draftPath, io, maxBytes);
    if (!reread.bytes.equals(bytes)) {
      return { ok: false, reason: 'draft-readback-mismatch', code: 'readback' };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'draft-write-failed', code: error.code || 'unknown' };
  } finally {
    if (fd !== undefined) {
      try { io.closeSync(fd); } catch (_) { /* the effect stays uncertain */ }
    }
  }
}

// Adopt the candidate as a separate draft file. The source document is never
// written and an existing destination is never overwritten.
function adoptAsDraft({ session, envelope, draftPath, io = fs, maxBytes = 2 * 1024 * 1024 }) {
  const parsed = parseCandidateEnvelope(envelope);
  const payload = verifyCandidatePayload(parsed);
  if (typeof draftPath !== 'string' || draftPath.length === 0) {
    throw new HandoffError('invalid-path', 'An explicit draft path is required');
  }
  if (path.resolve(draftPath) === path.resolve(session.path)) {
    throw new HandoffError('same-target', 'A draft must be a distinct path');
  }
  const result = writeDraft({ draftPath, bytes: payload.bytes, io, maxBytes });
  if (!result.ok) {
    return {
      kind: 'sho-sui-candidate-adopt',
      mode: 'separate-draft',
      status: result.reason === 'draft-exists' ? 'rejected' : 'needs-reconciliation',
      reason: result.reason,
      errorCode: result.code,
      effect: result.reason === 'draft-exists' ? 'existing-draft-not-written' : 'draft-file-may-exist',
      sourcePath: session.path,
      sourceSha256: session.disk.sha256,
      structureRevision: parsed.structureRevision.value,
      sourceRevision: parsed.sourceRevision.value,
      coverage: {
        sourceDocumentOverwritten: false,
        autoAdopt: false,
        semanticAcceptance: false,
        storageVersionFenceProvided: false
      }
    };
  }
  return {
    kind: 'sho-sui-candidate-adopt',
    mode: 'separate-draft',
    status: 'adopted',
    effect: 'draft-file-created-readback-verified',
    draftPath,
    draftSha256: payload.sha256,
    draftByteLength: payload.byteLength,
    sourcePath: session.path,
    sourceSha256: session.disk.sha256,
    structureRevision: parsed.structureRevision.value,
    sourceRevision: parsed.sourceRevision.value,
    disclosureScope: parsed.disclosure.scope,
    loss: parsed.loss,
    coverage: {
      sourceDocumentOverwritten: false,
      autoAdopt: false,
      semanticAcceptance: false,
      storageVersionFenceProvided: false
    }
  };
}

// Adopt the candidate by replacing exactly the bytes the author selected.
// Refused when the source revision moved or the selection no longer matches.
function adoptAsPatch({ session, envelope, io = fs }) {
  const parsed = parseCandidateEnvelope(envelope);
  const payload = verifyCandidatePayload(parsed);
  const expectedSource = parsed.sourceRevision.value;
  let observed;
  try {
    observed = readRegularBounded(session.path, io);
  } catch (error) {
    return {
      kind: 'sho-sui-candidate-adopt',
      mode: 'in-place-patch',
      status: 'indeterminate',
      reason: 'source-unreadable',
      effect: 'no-write',
      errorCode: error.code || 'read-failed',
      expectedSourceRevision: expectedSource
    };
  }
  const observedSha256 = sha256Hex(observed.bytes);
  if (observedSha256 !== expectedSource || session.disk.sha256 !== expectedSource) {
    return {
      kind: 'sho-sui-candidate-adopt',
      mode: 'in-place-patch',
      status: 'stale-revision',
      reason: 'source-changed-since-selection',
      effect: 'no-write',
      expectedSourceRevision: expectedSource,
      observedSourceRevision: observedSha256,
      guidance: 'Re-run the SUI round trip against the current document revision.'
    };
  }
  if (session.isDirty()) {
    return {
      kind: 'sho-sui-candidate-adopt',
      mode: 'in-place-patch',
      status: 'rejected',
      reason: 'dirty-buffer',
      effect: 'no-write'
    };
  }
  const check = checkSelectionAgainstBuffer(session, parsed);
  if (!check.ok) {
    return {
      kind: 'sho-sui-candidate-adopt',
      mode: 'in-place-patch',
      status: 'rejected',
      reason: check.reason,
      effect: 'no-write'
    };
  }
  const before = session.getBytes();
  const expectedBytes = before.subarray(parsed.selection.byteStart, parsed.selection.byteEnd);
  const edit = session.spliceBytes({
    startByte: parsed.selection.byteStart,
    endByte: parsed.selection.byteEnd,
    bytes: payload.bytes,
    expectedBytes
  });
  return {
    kind: 'sho-sui-candidate-adopt',
    mode: 'in-place-patch',
    status: 'adopted',
    effect: 'buffer-only',
    requiresExplicitSave: true,
    baseSha256: session.disk.sha256,
    candidateSha256: payload.sha256,
    structureRevision: parsed.structureRevision.value,
    sourceRevision: parsed.sourceRevision.value,
    disclosureScope: parsed.disclosure.scope,
    loss: parsed.loss,
    span: edit.span,
    bufferGeneration: edit.bufferGeneration,
    dirty: edit.dirty,
    coverage: {
      sourceDocumentOverwritten: false,
      autoAdopt: false,
      semanticAcceptance: false,
      storageVersionFenceProvided: false,
      abaRewriteDetectable: false
    }
  };
}

module.exports = {
  CANDIDATE_SCHEMA,
  CANDIDATE_RAW_SOURCE_POLICY,
  LOSS_KINDS,
  ALWAYS_LOSS_KINDS,
  DISCLOSURE_SCOPES,
  buildCandidateEnvelope,
  parseCandidateEnvelope,
  verifyCandidatePayload,
  assertLossKinds,
  previewAdoption,
  adoptAsDraft,
  adoptAsPatch,
  lineDiff,
  HandoffError
};
