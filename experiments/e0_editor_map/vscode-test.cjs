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
    // The host editor is not the writer in this probe. No implicit save,
    // format-on-save, or dirty-buffer conflict is asserted to be solved.
    assert.equal(doc.isDirty, false);
    console.log(JSON.stringify({ probe: 'SHO-E0-V-selection', vscode: vscode.version,
      editorApiObserved: true, bufferOnly: true, diskUnchanged: true,
      editorSaveOrReopenVerified: false }));
  } finally {
    if (session) session.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(root, { recursive: true, force: true });
  }
}
module.exports = { run, activate() {}, deactivate() {} };
