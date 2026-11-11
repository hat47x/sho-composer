'use strict';
// SHO G3-SUI-1: turn ONE editor selection inside an open document into a
// minimal, closed handoff envelope for SUI.
//
// Boundaries this module keeps on purpose (see issue #31):
// - The selected raw UTF-8 bytes and their SHA-256 are the only document
//   content that leaves SHO. Bytes outside the selection are never copied.
// - The source is bound to the raw byte digest the document had when it was
//   opened (R0) and to a fresh independent re-read at handoff time. SHO has no
//   Storage revision/fence/CAS, so `storageRevision` stays 'unknown' and an
//   A->B->A rewrite on the same inode cannot be ruled out.
// - No network, no SUI call, no AI, no link following happens here. A handoff
//   envelope is data; it carries no grant or credential.
// - "paragraph"/"bullet" kinds are an approximate line classification, not a
//   Markdown parse and not the author's logical structure.

const fs = require('node:fs');
const { readRegularBounded, sha256Hex, utf16SpanToByteSpan } = require('./g2-document.cjs');
const {
  DISCLOSURE_SCOPES,
  RAW_SOURCE_POLICY,
  TRANSPORT_AUTHORITY,
  HandoffError,
  assertNoAuthority,
  requireText,
  requireTextList,
  requireSha256,
  requireScope
} = require('./sui-handoff-common.cjs');

const SELECTION_SCHEMA = 'sho.sui.selection/v1';

const BLOCK_KINDS = ['heading', 'bullet', 'ordered-bullet', 'quote', 'fence', 'code-fence-content', 'paragraph'];

function hasBom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function countLineBreaks(bytes, endOffset) {
  let count = 0;
  for (let index = 0; index < endOffset; index += 1) {
    if (bytes[index] === 0x0a) count += 1;
  }
  return count;
}

// Approximate line classification only. Fence state is tracked so a bullet
// inside a fenced block is not reported as an author bullet.
function classifyLines(text) {
  const counts = {};
  const kinds = [];
  let fence = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (line.trim() === '') continue;
    let kind;
    const fenceMarker = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMarker) {
      kind = 'fence';
      const token = fenceMarker[1][0];
      if (fence === null) fence = token;
      else if (fence === token) fence = null;
    } else if (fence !== null) {
      kind = 'code-fence-content';
    } else if (/^\s{0,3}#{1,6}\s/.test(line)) {
      kind = 'heading';
    } else if (/^\s{0,3}[-*+]\s/.test(line)) {
      kind = 'bullet';
    } else if (/^\s{0,3}\d+[.)]\s/.test(line)) {
      kind = 'ordered-bullet';
    } else if (/^\s{0,3}>\s?/.test(line)) {
      kind = 'quote';
    } else {
      kind = 'paragraph';
    }
    counts[kind] = (counts[kind] || 0) + 1;
    if (!kinds.includes(kind)) kinds.push(kind);
  }
  return { kinds, counts };
}

function checkBomView(bomView, bytes) {
  if (bomView !== 'preserve' && bomView !== 'strip-one') {
    throw new HandoffError('invalid-bom-profile',
      'bomView must be the explicit preserve or strip-one');
  }
  if (bomView === 'strip-one' && !hasBom(bytes)) {
    throw new HandoffError('invalid-bom-profile', 'Cannot strip a BOM that does not exist');
  }
  return bomView === 'strip-one' ? 3 : 0;
}

// Extract the exact raw byte range the editor selection covers.
//
// The editor view is the strict UTF-8 text of the in-edit buffer (R1). The
// selection is refused when the buffer is dirty, because then the selected
// bytes are not the bytes on disk and the later adoption fence could not tell
// which document revision the selection came from.
function extractSelection({ session, startUtf16, endUtf16, bomView = 'preserve' }) {
  if (!session || typeof session.getText !== 'function') {
    throw new HandoffError('invalid-session', 'An open DocumentSession is required');
  }
  if (session.isDirty()) {
    throw new HandoffError('dirty-buffer',
      'Save or discard the buffer before handing a selection to SUI');
  }
  const view = session.getText();
  const buffer = session.getBytes();
  const bomOffset = checkBomView(bomView, buffer);
  const editorView = bomOffset ? view.slice(1) : view;
  const span = utf16SpanToByteSpan(editorView, startUtf16, endUtf16);
  const startByte = span.startByte + bomOffset;
  const endByte = span.endByte + bomOffset;
  const selectedBytes = buffer.subarray(startByte, endByte);
  const selectedText = editorView.slice(startUtf16, endUtf16);
  if (!Buffer.from(selectedText, 'utf8').equals(selectedBytes)) {
    throw new HandoffError('selection-bytes-mismatch',
      'Selection text and raw bytes disagree; the editor view is not exact');
  }
  const lines = classifyLines(selectedText);
  const bufferSha256 = sha256Hex(buffer);
  return {
    kind: 'sho-sui-selection',
    schema: SELECTION_SCHEMA,
    documentPath: session.path,
    buffer: {
      sha256: bufferSha256,
      byteLength: buffer.length,
      generation: session.bufferGeneration,
      dirty: session.isDirty()
    },
    disk: {
      sha256: session.disk.sha256,
      byteLength: session.disk.byteLength,
      fileIdentity: session.disk.fileIdentity
    },
    selection: {
      byteStart: startByte,
      byteEnd: endByte,
      sha256: sha256Hex(selectedBytes),
      byteLength: selectedBytes.length,
      lineStart: countLineBreaks(buffer, startByte) + 1,
      lineEnd: countLineBreaks(buffer, endByte) + 1,
      blockKinds: lines.kinds,
      blockCounts: lines.counts,
      text: selectedText
    },
    coverage: {
      selectedBytesOnly: true,
      outsideSelectionIncluded: false,
      markdownStructureParsed: 'approximate-line-classification',
      linksResolved: false,
      sourcesRead: false,
      networkUsed: false,
      aiUsed: false
    }
  };
}

// Build the envelope that SUI receives. The caller must state the disclosure
// explicitly; there is no default scope that silently widens exposure.
function buildSelectionEnvelope({
  session, selection, disclosure, purpose, emittedAt = null, io = fs
}) {
  if (!session || typeof session.path !== 'string') {
    throw new HandoffError('invalid-session', 'An open DocumentSession is required');
  }
  if (!selection || selection.schema !== SELECTION_SCHEMA) {
    throw new HandoffError('invalid-selection', 'selection must come from extractSelection');
  }
  if (selection.documentPath !== session.path) {
    throw new HandoffError('selection-session-mismatch',
      'selection belongs to a different document');
  }
  if (selection.buffer.dirty) {
    throw new HandoffError('dirty-buffer',
      'A dirty buffer has no stable source revision for a handoff');
  }
  if (selection.buffer.sha256 !== selection.disk.sha256) {
    throw new HandoffError('buffer-disk-diverged',
      'The buffer no longer equals the opened disk revision');
  }
  if (!disclosure || typeof disclosure !== 'object') {
    throw new HandoffError('missing-disclosure', 'disclosure must be stated explicitly');
  }
  const unknownFields = Object.keys(disclosure)
    .filter(key => !['scope', 'audience', 'purpose'].includes(key));
  if (unknownFields.length > 0) {
    throw new HandoffError('disclosure-unknown-field',
      'disclosure carries unsupported fields: ' + unknownFields.join(', '));
  }
  const scope = requireScope(disclosure.scope, 'disclosure.scope');
  const audience = requireTextList(disclosure.audience, 'disclosure.audience');
  const statedPurpose = requireText(purpose === undefined ? disclosure.purpose : purpose, 'purpose');

  // Independent re-read: the document must still hold exactly the bytes the
  // selection was taken from. A changed file is refused, never patched later.
  let observed;
  try {
    observed = readRegularBounded(session.path, io);
  } catch (error) {
    throw new HandoffError('source-unreadable',
      'The source document could not be re-read: ' + String(error.message || error));
  }
  const observedSha256 = sha256Hex(observed.bytes);
  if (observedSha256 !== selection.disk.sha256) {
    throw new HandoffError('stale-source',
      'The source document changed after the selection was taken');
  }

  const observedAt = emittedAt === null ? new Date().toISOString() : requireText(emittedAt, 'emittedAt');
  const envelope = {
    schema: SELECTION_SCHEMA,
    emittedAt: observedAt,
    producer: {
      product: 'sho-composer',
      entrypoint: 'src/sui-selection.cjs',
      version: 'sho-composer@0.0.0-g1b'
    },
    consumer: { product: 'sui-sensemaking', entrypoint: null },
    purpose: statedPurpose,
    source: {
      documentPath: session.path,
      rawSha256: selection.disk.sha256,
      byteLength: selection.disk.byteLength,
      observedFileIdentity: selection.disk.fileIdentity,
      observedAt
    },
    documentRevision: {
      kind: 'raw-sha256',
      value: selection.disk.sha256,
      observedAt,
      storageRevision: 'unknown',
      fileIdentityObserved: selection.disk.fileIdentity !== null,
      abaRewriteDetectable: false
    },
    selection: {
      byteStart: selection.selection.byteStart,
      byteEnd: selection.selection.byteEnd,
      sha256: selection.selection.sha256,
      byteLength: selection.selection.byteLength,
      lineStart: selection.selection.lineStart,
      lineEnd: selection.selection.lineEnd,
      blockKinds: selection.selection.blockKinds,
      blockCounts: selection.selection.blockCounts,
      text: selection.selection.text
    },
    disclosure: {
      scope,
      audience,
      purpose: statedPurpose,
      rawSource: RAW_SOURCE_POLICY
    },
    coverage: {
      selectedBytesOnly: true,
      outsideSelectionIncluded: false,
      markdownStructureParsed: 'approximate-line-classification',
      linksResolved: false,
      sourcesRead: false,
      networkUsed: false,
      aiUsed: false
    },
    transport: { harness: 'none', authority: TRANSPORT_AUTHORITY }
  };
  assertNoAuthority(envelope);
  return envelope;
}

function serializeSelectionEnvelope(envelope) {
  return JSON.stringify(envelope, null, 2) + '\n';
}

// Consumer-side validation, used by tests and by the round-trip runner. It
// recomputes the digest from the carried text instead of trusting the field.
function validateSelectionEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') {
    throw new HandoffError('invalid-envelope', 'envelope must be an object');
  }
  if (envelope.schema !== SELECTION_SCHEMA) {
    throw new HandoffError('unknown-schema', 'schema must be ' + SELECTION_SCHEMA);
  }
  requireSha256(envelope.source && envelope.source.rawSha256, 'source.rawSha256');
  requireSha256(envelope.documentRevision && envelope.documentRevision.value,
    'documentRevision.value');
  if (envelope.documentRevision.storageRevision !== 'unknown') {
    throw new HandoffError('invalid-revision',
      'storageRevision must stay unknown while no storage fence exists');
  }
  const text = requireText(envelope.selection && envelope.selection.text, 'selection.text');
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length !== envelope.selection.byteLength) {
    throw new HandoffError('selection-length-mismatch',
      'selection.byteLength does not match the carried text');
  }
  if (sha256Hex(bytes) !== envelope.selection.sha256) {
    throw new HandoffError('selection-digest-mismatch',
      'selection.sha256 does not match the carried text');
  }
  if (!envelope.disclosure || typeof envelope.disclosure !== 'object') {
    throw new HandoffError('missing-disclosure', 'disclosure must be present');
  }
  requireScope(envelope.disclosure.scope, 'disclosure.scope');
  requireTextList(envelope.disclosure.audience, 'disclosure.audience');
  requireText(envelope.disclosure.purpose, 'disclosure.purpose');
  if (envelope.disclosure.rawSource !== RAW_SOURCE_POLICY) {
    throw new HandoffError('raw-source-policy',
      'disclosure.rawSource must be "' + RAW_SOURCE_POLICY + '"');
  }
  if (envelope.transport && envelope.transport.authority !== TRANSPORT_AUTHORITY) {
    throw new HandoffError('transport-authority',
      'transport.authority must be "' + TRANSPORT_AUTHORITY + '"');
  }
  assertNoAuthority(envelope);
  return envelope;
}

module.exports = {
  SELECTION_SCHEMA,
  BLOCK_KINDS,
  DISCLOSURE_SCOPES,
  extractSelection,
  buildSelectionEnvelope,
  serializeSelectionEnvelope,
  validateSelectionEnvelope,
  classifyLines,
  HandoffError
};
