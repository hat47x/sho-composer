'use strict';
// C-01 experimental Editor adapter. No VS Code dependency in the headless
// product; actual TextEditor objects are supplied by the optional probe.
// The editor remains read-only here. A working-buffer edit is not a save.
const path = require('node:path');
const { mapEditorSelection, EditorMapError } = require('./map.cjs');

function fail(code, message) { throw new EditorMapError(code, message); }
function equalPosition(a, b) {
  return a && b && a.line === b.line && a.character === b.character;
}
function readEditorDocument(editor, session, bomView) {
  if (bomView !== 'preserve' && bomView !== 'strip-one') {
    fail('invalid-bom-profile', 'Explicit editor BOM view required');
  }
  const doc = editor && editor.document;
  if (!doc || !doc.uri || doc.uri.scheme !== 'file' ||
      typeof doc.uri.fsPath !== 'string' ||
      path.resolve(doc.uri.fsPath) !== path.resolve(session.path)) {
    fail('editor-source-identity-mismatch', 'Editor must name the session file');
  }
  if (doc.isClosed || doc.isDirty || session.isDirty()) {
    fail('editor-not-clean', 'Only a clean editor and clean session are supported by C-01');
  }
  if (!Number.isSafeInteger(doc.version) || doc.version < 0) {
    fail('invalid-editor-version', 'Editor version is required');
  }
  const version = doc.version;
  const uri = doc.uri.toString();
  const captured = session.captureEditBuffer();
  return { doc, version, uri, captured };
}

function assertDocumentStillCurrent(editor, session, observed) {
  const { doc, version, uri, captured } = observed;
  if (editor.document !== doc || doc.uri.toString() !== uri ||
      doc.version !== version || doc.isDirty || doc.isClosed ||
      session.checkEditBufferBasis(captured.basis) !== 'current') {
    fail('stale-editor-selection', 'Editor or session changed during capture');
  }
}

// Document-wide analysis does not need a selected fragment. Reuse the exact
// raw mapping profile with an empty range at the document origin solely to
// prove full-text equality; no Editor selection is read or synthesized.
function captureEditorDocumentBasis(editor, session, { bomView } = {}) {
  const observed = readEditorDocument(editor, session, bomView);
  const { doc, version, uri, captured } = observed;
  const origin = { line: 0, character: 0 };
  mapEditorSelection({
    sourceBytes: captured.bytes, sourceSha256: captured.basis.bufferSha256,
    editorText: doc.getText(), start: origin, end: origin,
    expectedSelectedText: '', bomView
  });
  assertDocumentStillCurrent(editor, session, observed);
  // Deferred work receives the exact captured input, not a later read of
  // the live editor or session. Each consumer gets its own detached copy;
  // mutating it cannot affect another consumer or the working document.
  // This method is local-only, not a serialized request or permission.
  return Object.freeze({
    document: doc, version, uri, basis: captured.basis,
    getSourceBytes: () => Buffer.from(captured.bytes)
  });
}

function readEditor(editor, session, bomView) {
  const observed = readEditorDocument(editor, session, bomView);
  const { doc, version, uri, captured } = observed;
  if (!Array.isArray(editor.selections) || editor.selections.length !== 1 ||
      !editor.selection || !equalPosition(editor.selections[0].start, editor.selection.start) ||
      !equalPosition(editor.selections[0].end, editor.selection.end)) {
    fail('unsupported-editor-selection', 'Exactly one explicit selection is required');
  }
  const selection = editor.selection;
  const mapped = mapEditorSelection({
    sourceBytes: captured.bytes, sourceSha256: captured.basis.bufferSha256,
    editorText: doc.getText(), start: selection.start, end: selection.end,
    expectedSelectedText: doc.getText(selection), bomView
  });
  for (const [position, offset] of [[selection.start, mapped.startUtf16],
                                   [selection.end, mapped.endUtf16]]) {
    if (doc.offsetAt(position) !== offset || !equalPosition(doc.positionAt(offset), position)) {
      fail('editor-position-roundtrip-mismatch', 'Editor position mapping differs from exact mapping');
    }
  }
  assertDocumentStillCurrent(editor, session, observed);
  if (!Array.isArray(editor.selections) || editor.selections.length !== 1 ||
      !editor.selection || !equalPosition(editor.selection.start, selection.start) ||
      !equalPosition(editor.selection.end, selection.end) ||
      !equalPosition(editor.selections[0].start, selection.start) ||
      !equalPosition(editor.selections[0].end, selection.end)) {
    fail('stale-editor-selection', 'Selection changed during capture');
  }
  return {
    document: doc, version, uri, basis: captured.basis,
    start: { line: selection.start.line, character: selection.start.character },
    end: { line: selection.end.line, character: selection.end.character },
    mapped
  };
}

function captureEditorSelection(editor, session, { bomView } = {}) {
  const observed = readEditor(editor, session, bomView);
  return Object.freeze({
    ...observed, start: Object.freeze(observed.start), end: Object.freeze(observed.end),
    mapped: Object.freeze(observed.mapped)
  });
}

// The preview/approval belongs to the caller. Re-observe the same live
// Editor and the same session immediately before touching the buffer.
// Never invoke this from an automatic Editor event.
function applyEditorSelection(editor, session, captured, replacementText) {
  if (!captured || !captured.mapped || !captured.basis ||
      session.checkEditBufferBasis(captured.basis) !== 'current') {
    fail('stale-editor-selection', 'Captured session basis is no longer current');
  }
  const now = readEditor(editor, session, captured.mapped.bomView);
  if (now.document !== captured.document || now.version !== captured.version ||
      now.uri !== captured.uri ||
      !equalPosition(now.start, captured.start) || !equalPosition(now.end, captured.end) ||
      now.mapped.startByte !== captured.mapped.startByte ||
      now.mapped.endByte !== captured.mapped.endByte ||
      !now.mapped.expectedBytes.equals(captured.mapped.expectedBytes)) {
    fail('stale-editor-selection', 'Editor selection or version changed after capture');
  }
  // Reuse the exact text entry (including lossless UTF-8 validation) and
  // its common history. No independent byte conversion or writer.
  return session.splice({
    startUtf16: now.mapped.startUtf16, endUtf16: now.mapped.endUtf16,
    bomView: now.mapped.bomView, text: replacementText
  });
}

// Read-only currency check for a deferred document-level result. Selection
// movement alone is not a document edit. This is an experimental bridge,
// not a plugin/Model/dependency freshness check or an IME observer.
function checkEditorDocumentBasis(editor, session, captured) {
  if (!captured || !captured.document || !captured.basis ||
      typeof captured.uri !== 'string' || !Number.isSafeInteger(captured.version) ||
      captured.version < 0) {
    return 'invalid';
  }
  const doc = editor && editor.document;
  if (!doc || !doc.uri || doc !== captured.document || doc.uri.toString() !== captured.uri) {
    return 'stale';
  }
  const currency = session.checkEditBufferBasis(captured.basis);
  if (currency === 'invalid') return 'invalid';
  if (doc.isClosed || currency === 'closed') return 'closed';
  if (doc.isDirty || session.isDirty()) return 'dirty';
  if (doc.version !== captured.version || currency !== 'current') return 'stale';
  return 'current';
}

module.exports = {
  captureEditorSelection, applyEditorSelection,
  captureEditorDocumentBasis, checkEditorDocumentBasis
};
