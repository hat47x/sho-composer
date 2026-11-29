'use strict';
// Optional real VS Code Extension Host probe, not a shipped extension.
// Run via --extensionDevelopmentPath and --extensionTestsPath. Only a
// private temporary Markdown fixture is opened; no workspace source writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { openDocument } = require('../../src/g2-document.cjs');
const { captureEditorSelection, applyEditorSelection } = require('./vscode-adapter.cjs');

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
    editor.selection = new vscode.Selection(0, 6, 0, 8);
    const selected = captureEditorSelection(editor, session, { bomView: 'strip-one' });
    assert.equal(applyEditorSelection(editor, session, selected, 'yes').effect, 'buffer-only');
    assert.deepEqual(session.getBytes(), expected);
    assert.deepEqual(fs.readFileSync(filename), raw);
    session.undo();
    assert.deepEqual(session.getBytes(), raw);
    session.redo();
    assert.deepEqual(session.getBytes(), expected);
    // The test author explicitly accepts the independently expected change.
    // Close the clean VS Code view before the existing SHO writer publishes.
    // This does NOT claim a native VS Code edit/save or a human approval.
    assert.equal(doc.isDirty, false);
    assert.deepEqual(fs.readFileSync(filename), raw);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const deadline = Date.now() + 10000;
    while (!doc.isClosed && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(doc.isClosed, true, 'Require actual close before explicit SHO save');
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
    assert.notEqual(reopened, doc);
    await vscode.window.showTextDocument(reopened, { preview: false });
    assert.equal(reopened.isDirty, false);
    assert.equal(reopened.getText(), '🐻 no yes\r\n末尾');
    const evidence = { probe: 'SHO-E0-V-selection-save-reopen', vscode: vscode.version,
      editorApiObserved: true, selectionChangedRefused: true,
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
