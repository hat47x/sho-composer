'use strict';
// Optional real VS Code Extension Host probe, not a shipped extension.
// Run via --extensionDevelopmentPath and --extensionTestsPath. Only a
// private temporary Markdown fixture is opened; no workspace source writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openDocument } = require('../../src/g2-document.cjs');
const { captureEditorSelection, applyEditorSelection, captureEditorDocumentBasis, checkEditorDocumentBasis } = require('./vscode-adapter.cjs');

async function run() {
  const vscode = require('vscode');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-vscode-probe-'));
  const filename = path.join(root, 'note.md');
  const raw = Buffer.from('\uFEFF🐻 no no\r\n末尾', 'utf8');
  const expected = Buffer.from('\uFEFF🐻 no yes\r\n末尾', 'utf8');
  let session;
  try {
    fs.writeFileSync(filename, raw);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filename));
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    session = openDocument({ path: doc.uri.fsPath, authorizedRoot: root, requireAuthorizedRoot: true });
    // The actual host must expose this explicit BOM/EOL profile. A host
    // with different behavior must fail rather than be silently normalized.
    assert.equal(doc.getText(), '🐻 no no\r\n末尾');
    assert.equal(doc.isDirty, false);
    editor.selection = new vscode.Selection(0, 6, 0, 8);
    const captured = captureEditorSelection(editor, session, { bomView: 'strip-one' });
    assert.deepEqual([captured.mapped.startByte, captured.mapped.endByte], [11, 13]);
    assert.equal(doc.getText(editor.selection), 'no');
    editor.selection = new vscode.Selection(0, 3, 0, 5);
    assert.throws(() => applyEditorSelection(editor, session, captured, 'yes'),
      { code: 'stale-editor-selection' });
    assert.equal(session.bufferGeneration, 0);
    // Document-wide diagnostics survive mere selection movement, unlike a
    // selected-fragment edit. They cannot survive a real document change.
    assert.equal(checkEditorDocumentBasis(editor, session, captured), 'current');
    editor.selections = [new vscode.Selection(0, 3, 0, 5), new vscode.Selection(0, 6, 0, 8)];
    assert.throws(() => captureEditorSelection(editor, session, { bomView: 'strip-one' }),
      { code: 'unsupported-editor-selection' });
    const documentBasis = captureEditorDocumentBasis(editor, session, { bomView: 'strip-one' });
    assert.equal(checkEditorDocumentBasis(editor, session, documentBasis), 'current');
    assert.equal(Object.hasOwn(documentBasis, 'mapped'), false);
    editor.selection = new vscode.Selection(0, 6, 0, 8);
    const beforeNativeEdit = captureEditorSelection(editor, session, { bomView: 'strip-one' });
    let deliverDiagnostic;
    const pending = new Promise(resolve => { deliverDiagnostic = resolve; });
    const diagnostic = pending.then(() => checkEditorDocumentBasis(editor, session, documentBasis));

    // Real VS Code buffer mutation; not a simulated keyboard or IME event.
    assert.equal(await editor.edit(edit => edit.replace(
      new vscode.Range(0, 6, 0, 8), 'native')), true);
    assert.equal(doc.getText(), '🐻 no native\r\n末尾');
    assert.equal(doc.isDirty, true);
    assert.ok(doc.version > beforeNativeEdit.version);
    assert.equal(checkEditorDocumentBasis(editor, session, beforeNativeEdit), 'dirty');
    assert.throws(() => captureEditorSelection(editor, session, { bomView: 'strip-one' }),
      { code: 'editor-not-clean' });
    assert.throws(() => applyEditorSelection(editor, session, beforeNativeEdit, 'yes'),
      { code: 'editor-not-clean' });
    assert.deepEqual(fs.readFileSync(filename), raw);
    assert.deepEqual(session.getBytes(), raw);

    const nativeEditVersion = doc.version;
    await vscode.commands.executeCommand('undo');
    const undoDeadline = Date.now() + 10000;
    while ((doc.isDirty || doc.getText() !== '🐻 no no\r\n末尾') &&
           Date.now() < undoDeadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(doc.getText(), '🐻 no no\r\n末尾');
    assert.equal(doc.isDirty, false);
    assert.ok(doc.version > nativeEditVersion);
    editor.selection = new vscode.Selection(0, 6, 0, 8);
    deliverDiagnostic();
    assert.equal(await diagnostic, 'stale');
    assert.throws(() => applyEditorSelection(editor, session, beforeNativeEdit, 'yes'),
      { code: 'stale-editor-selection' });
    assert.equal(session.bufferGeneration, 0);
    assert.deepEqual(session.getBytes(), raw);
    assert.deepEqual(fs.readFileSync(filename), raw);
    const selected = captureEditorSelection(editor, session, { bomView: 'strip-one' });
    assert.equal(checkEditorDocumentBasis(editor, session, selected), 'current');
    assert.equal(applyEditorSelection(editor, session, selected, 'yes').effect, 'buffer-only');
    assert.deepEqual(session.getBytes(), expected);
    assert.deepEqual(fs.readFileSync(filename), raw);
    session.undo();
    assert.deepEqual(session.getBytes(), raw);
    session.redo();
    assert.deepEqual(session.getBytes(), expected);
    // The test author explicitly accepts the independently expected change.
    // Close the exact clean tab before the SHO writer publishes. VS Code owns
    // TextDocument lifetime: closing a tab need not dispose its document.
    // This does NOT claim a native VS Code edit/save or a human approval.
    assert.equal(doc.isDirty, false);
    assert.deepEqual(fs.readFileSync(filename), raw);
    const uri = doc.uri.toString();
    const originalText = doc.getText();
    const originalVersion = doc.version;
    const targetTabs = () => vscode.window.tabGroups.all.flatMap(g => g.tabs)
      .filter(tab => tab.input instanceof vscode.TabInputText &&
        tab.input.uri.toString() === uri);
    const visibleTarget = () => vscode.window.visibleTextEditors.some(e =>
      e.document.uri.toString() === uri);
    const waitUntil = async predicate => {
      const deadline = Date.now() + 10000;
      while (!predicate() && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return predicate();
    };
    const tabs = targetTabs();
    assert.equal(tabs.length, 1, 'Exactly one fixture tab must be open');
    assert.equal(visibleTarget(), true);
    assert.equal(await vscode.window.tabGroups.close(tabs[0], true), true);
    assert.equal(await waitUntil(() => targetTabs().length === 0 && !visibleTarget()), true,
      'Require the actual fixture tab and visible editor to close before SHO save');
    const documentDisposedBeforeSave = doc.isClosed;
    if (!documentDisposedBeforeSave) {
      assert.equal(doc.isDirty, false);
      assert.equal(doc.version, originalVersion);
      assert.equal(doc.getText(), originalText);
    }
    console.log(JSON.stringify({ stage: 'editor-tab-closed', documentDisposedBeforeSave }));
    assert.deepEqual(fs.readFileSync(filename), raw);
    const receipt = session.save();
    assert.equal(receipt.status, 'saved');
    assert.deepEqual(fs.readFileSync(filename), expected);
    assert.equal(session.isDirty(), false);
    session.close();
    session = undefined;

    // An independent SHO read and a real newly opened VS Code document must
    // agree with the literal expected fixture, not with a generated receipt.
    session = openDocument({ path: filename, authorizedRoot: root, requireAuthorizedRoot: true });
    assert.deepEqual(session.getBytes(), expected);
    const reopened = await vscode.workspace.openTextDocument(vscode.Uri.file(filename));
    const reopenedEditor = await vscode.window.showTextDocument(reopened, { preview: false });
    assert.equal(reopenedEditor.document, reopened);
    assert.equal(reopened.uri.toString(), uri);
    assert.equal(await waitUntil(() => visibleTarget() && targetTabs().length === 1), true);
    assert.equal(await waitUntil(() => !reopened.isDirty &&
      reopened.getText() === '🐻 no yes\r\n末尾'), true,
      'Reopened view must actually observe the saved bytes');
    const documentObjectReused = reopened === doc;
    if (documentObjectReused) {
      assert.equal(documentDisposedBeforeSave, false);
      assert.ok(reopened.version > originalVersion, 'Reused document must observe a newer version');
    }
    assert.deepEqual(fs.readFileSync(filename), expected);
    const evidence = { probe: 'SHO-E0-V-selection-save-reopen', vscode: vscode.version,
      editorApiObserved: true, selectionChangedRefused: true,
      multiSelectionRefused: true, selectionIndependentDiagnostic: true,
      documentDiagnosticCaptureWithMultipleSelections: true,
      nativeDirtyBufferRefused: true, nativeUndoVerified: true,
      oldCandidateAfterUndoRefused: true, lateDiagnosticAfterUndoRefused: true,
      editorTabClosedBeforeSave: true, documentDisposedBeforeSave, documentObjectReused,
      diskUnchangedBeforeExplicitSave: true, writer: 'SHO DocumentSession',
      explicitSaveVerified: true, independentReadVerified: true,
      editorReopenVerified: true, nativeEditorSaveVerified: false,
      humanApprovalVerified: false, imeVerified: false };
    if (process.env.SHO_E0_RECEIPT_PATH) {
      fs.writeFileSync(process.env.SHO_E0_RECEIPT_PATH, JSON.stringify(evidence) + '\n', { flag: 'wx' });
    }
    console.log(JSON.stringify(evidence));
  } finally {
    if (session) session.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(root, { recursive: true, force: true });
  }
}
module.exports = { run, activate() {}, deactivate() {} };
