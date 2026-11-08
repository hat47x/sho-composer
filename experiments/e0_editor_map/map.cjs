'use strict';
// E0-MAP: test-only pure mapping from a bounded, EXACT editor text snapshot
// and UTF-16 line/character selection to a raw UTF-8 source byte span.
// This is not a VS Code extension, a source resolver, a writer, or a Grant.
const { TextDecoder } = require('node:util');
const { sha256, MAX_SOURCE_BYTES } = require('../g2_byte_patch/plan.cjs');

class EditorMapError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EditorMapError';
    this.code = code;
  }
}
function validPosition(p) {
  return p && Number.isSafeInteger(p.line) && p.line >= 0 &&
    Number.isSafeInteger(p.character) && p.character >= 0;
}
function linesAndOffsets(text) {
  const lines = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '\r' && text[i] !== '\n') {
      i++; continue;
    }
    lines.push({ start, length: i - start });
    i += text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1;
    start = i;
  }
  lines.push({ start, length: text.length - start });
  return lines;
}
function offsetAtExact(text, lines, position) {
  if (!validPosition(position) || position.line >= lines.length) {
    throw new EditorMapError('invalid-editor-position',
      'Selection line/character must be inside the exact Editor snapshot');
  }
  const line = lines[position.line];
  if (position.character > line.length) {
    throw new EditorMapError('clamped-editor-position',
      'Do not silently clamp a line character beyond its visible text');
  }
  const offset = line.start + position.character;
  // JavaScript strings (like VS Code TextDocument positions) count UTF-16
  // code units. Neither half of a surrogate pair is a legal byte boundary.
  if (offset > 0 && offset < text.length) {
    const left = text.charCodeAt(offset - 1);
    const right = text.charCodeAt(offset);
    if (left >= 0xd800 && left <= 0xdbff &&
        right >= 0xdc00 && right <= 0xdfff) {
      throw new EditorMapError('split-surrogate',
        'Selection bisects one Unicode code point');
    }
  }
  return offset;
}

/**
 * exact raw byte mapping for the documented, immutable single-attempt input.
 * bomView describes what the Editor actually displayed, NOT what an
 * external Parser guessed. CRLF/LF normalization is NOT allowed here.
 */
function mapEditorSelection({
  sourceBytes, sourceSha256, editorText, start, end,
  expectedSelectedText, bomView = 'preserve', maxBytes = MAX_SOURCE_BYTES
}) {
  if (!Buffer.isBuffer(sourceBytes) || typeof sourceSha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(sourceSha256) ||
      typeof editorText !== 'string' ||
      typeof expectedSelectedText !== 'string') {
    throw new EditorMapError('invalid-input',
      'Require source Buffer, SHA-256, Editor snapshot and selected text');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new EditorMapError('invalid-limit', 'Positive safe byte bound required');
  }
  if (sourceBytes.length > maxBytes) {
    throw new EditorMapError('input-too-large', 'Source exceeds byte bound');
  }
  const actualSha = sha256(sourceBytes);
  if (actualSha !== sourceSha256) {
    throw new EditorMapError('stale-source', 'Raw Source differs from base SHA');
  }
  let decoded;
  try {
    // ignoreBOM=true retains the U+FEFF code point in the returned string.
    decoded = new TextDecoder('utf-8', {
      fatal: true, ignoreBOM: true
    }).decode(sourceBytes);
  } catch {
    throw new EditorMapError('invalid-utf8', 'Raw Source is not UTF-8');
  }
  if (!sourceBytes.equals(Buffer.from(decoded, 'utf8'))) {
    throw new EditorMapError('non-roundtrippable-source',
      'Cannot establish exact UTF-8 byte correspondence');
  }
  const hasBom = sourceBytes.length >= 3 &&
    sourceBytes[0] === 0xef && sourceBytes[1] === 0xbb &&
    sourceBytes[2] === 0xbf;
  if (bomView !== 'preserve' && bomView !== 'strip-one') {
    throw new EditorMapError('invalid-bom-profile',
      'Explicit preserve or strip-one view required');
  }
  if (bomView === 'strip-one' && !hasBom) {
    throw new EditorMapError('invalid-bom-profile',
      'Cannot strip a BOM that does not exist');
  }
  const bomBytesExcludedFromEditor = bomView === 'strip-one' ? 3 : 0;
  const view = bomView === 'strip-one' ? decoded.slice(1) : decoded;
  if (view !== editorText) {
    throw new EditorMapError('editor-source-diverged',
      'Editor text differs from the exact raw Source mapping profile');
  }
  const lines = linesAndOffsets(editorText);
  const startUtf16 = offsetAtExact(editorText, lines, start);
  const endUtf16 = offsetAtExact(editorText, lines, end);
  if (endUtf16 < startUtf16) {
    throw new EditorMapError('reverse-selection', 'Selection must be ordered');
  }
  const selected = editorText.slice(startUtf16, endUtf16);
  if (selected !== expectedSelectedText) {
    throw new EditorMapError('selection-mismatch',
      'Selection contents do not equal independently expected text');
  }
  const startByte = bomBytesExcludedFromEditor +
    Buffer.byteLength(editorText.slice(0, startUtf16), 'utf8');
  const endByte = bomBytesExcludedFromEditor +
    Buffer.byteLength(editorText.slice(0, endUtf16), 'utf8');
  const expectedBytes = Buffer.from(expectedSelectedText, 'utf8');
  if (!sourceBytes.subarray(startByte, endByte).equals(expectedBytes)) {
    throw new EditorMapError('raw-fragment-mismatch',
      'Raw Source fragment is not the selected Editor text');
  }
  return {
    kind: 'test-only-e0-exact-editor-byte-map',
    effect: 'none-mapping-only',
    sourceSha256: actualSha,
    sourceRevision: 'unknown',
    bomView,
    startUtf16, endUtf16,
    startByte, endByte,
    expectedBytes,
    // No path, Document identity, line-map inference or permission in output.
    editorPositionProfile: 'exact-UTF16-lines-no-CRLF-normalization'
  };
}
module.exports = {
  mapEditorSelection, EditorMapError, linesAndOffsets, offsetAtExact
};
