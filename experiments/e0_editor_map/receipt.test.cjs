'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateReceipt } = require('./receipt.cjs');
// Independent literal expected observation; do not import the validator's key lists.
const good = Object.freeze({
  probe: 'SHO-E0-V-selection-save-reopen', vscode: '1.144.0',
  writer: 'SHO DocumentSession', editorApiObserved: true,
  selectionChangedRefused: true, multiSelectionRefused: true,
  selectionIndependentDiagnostic: true, documentDiagnosticCaptureWithMultipleSelections: true,
  nativeDirtyBufferRefused: true, nativeUndoVerified: true,
  oldCandidateAfterUndoRefused: true, lateDiagnosticAfterUndoRefused: true,
  editorTabClosedBeforeSave: true, diskUnchangedBeforeExplicitSave: true,
  explicitSaveVerified: true, independentReadVerified: true, editorReopenVerified: true,
  documentDisposedBeforeSave: false, documentObjectReused: true,
  nativeEditorSaveVerified: false, humanApprovalVerified: false, imeVerified: false
});
const verify = r => validateReceipt(r, '1.144.0');
test('ER01 exact receipt and allowed document lifetimes', () => {
  verify(good);
  verify({ ...good, documentObjectReused: false });
  verify({ ...good, documentObjectReused: false, documentDisposedBeforeSave: true });
});
test('ER02 each omitted field is refused', () => {
  for (const key of Object.keys(good)) {
    const r = { ...good }; delete r[key];
    assert.throws(() => verify(r), { name: 'AssertionError' }, key);
  }
});
test('ER03 unexpected field or invalid receipt shape is refused', () => {
  for (const r of [null, [], { ...good, ownerAccepted: true }]) assert.throws(() => verify(r));
});
test('ER04 wrong observation, scope or nonboolean is refused', () => {
  for (const [key, value] of Object.entries(good)) {
    if (typeof value !== 'boolean') continue;
    assert.throws(() => verify({ ...good, [key]: String(value) }), { name: 'AssertionError' }, key);
    if (key !== 'documentDisposedBeforeSave' && key !== 'documentObjectReused') {
      assert.throws(() => verify({ ...good, [key]: !value }), { name: 'AssertionError' }, key);
    }
  }
});
test('ER05 wrong version, probe, writer or contradictory lifetime is refused', () => {
  for (const r of [
    { ...good, vscode: 'other' }, { ...good, probe: 'other' },
    { ...good, writer: 'other' }, { ...good, documentDisposedBeforeSave: true }
  ]) assert.throws(() => verify(r));
  assert.throws(() => validateReceipt(good, undefined));
});
