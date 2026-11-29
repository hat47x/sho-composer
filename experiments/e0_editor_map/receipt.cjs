'use strict';
// E0-V test-only receipt validation. A receipt is not Owner acceptance.
const assert = require('node:assert/strict');
const requiredTrue = [
  'editorApiObserved', 'selectionChangedRefused', 'multiSelectionRefused',
  'selectionIndependentDiagnostic', 'documentDiagnosticCaptureWithMultipleSelections',
  'nativeDirtyBufferRefused', 'nativeUndoVerified', 'oldCandidateAfterUndoRefused',
  'lateDiagnosticAfterUndoRefused', 'editorTabClosedBeforeSave',
  'diskUnchangedBeforeExplicitSave', 'explicitSaveVerified',
  'independentReadVerified', 'editorReopenVerified'
];
const requiredFalse = ['nativeEditorSaveVerified', 'humanApprovalVerified', 'imeVerified'];
const observed = ['documentDisposedBeforeSave', 'documentObjectReused'];
function validateReceipt(r, expectedVersion) {
  assert.equal(typeof expectedVersion, 'string');
  assert.ok(expectedVersion.length > 0, 'Expected VS Code version required');
  assert.ok(r && typeof r === 'object' && !Array.isArray(r), 'Invalid receipt');
  assert.deepEqual(Object.keys(r).sort(), [
    'probe', 'vscode', 'writer', ...requiredTrue, ...requiredFalse, ...observed
  ].sort(), 'Unexpected or missing receipt fields');
  assert.equal(r.probe, 'SHO-E0-V-selection-save-reopen');
  assert.equal(r.vscode, expectedVersion);
  assert.equal(r.writer, 'SHO DocumentSession');
  for (const key of requiredTrue) assert.equal(r[key], true, key);
  for (const key of requiredFalse) assert.equal(r[key], false, key);
  for (const key of observed) assert.equal(typeof r[key], 'boolean', key);
  if (r.documentObjectReused) assert.equal(r.documentDisposedBeforeSave, false);
}
module.exports = { validateReceipt };
