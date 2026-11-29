'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapEditorSelection } = require('./map.cjs');
const { sha256, planRawPatch } = require('../g2_byte_patch/plan.cjs');
const utf8 = s => Buffer.from(s, 'utf8');
function request(raw, editorText, start, end, expectedSelectedText, other = {}) {
  return { sourceBytes: raw, sourceSha256: sha256(raw),
    editorText, start, end, expectedSelectedText, ...other };
}
test('E01 UTF-16 emoji position maps to a different UTF-8 byte offset', () => {
  const text = '🐻 a日本語';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 0, character: 4 }, { line: 0, character: 7 }, '日本語'));
  assert.equal(x.startUtf16, 4);
  assert.equal(x.endUtf16, 7);
  assert.equal(x.startByte, 6); // 🐻 is 4 UTF-8 bytes but 2 UTF-16 units
  assert.equal(x.endByte, 15);
  assert.deepEqual(raw.subarray(x.startByte, x.endByte), utf8('日本語'));
  assert.equal(x.effect, 'none-mapping-only');
  assert.equal(x.sourceRevision, 'unknown');
});
test('E02 BOM-preserving editor view maps after initial BOM without stripping it', () => {
  const text = '\ufeff# 見出し\r\n- [A](https://example.org/a)\r\n';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 1, character: 2 }, { line: 1, character: 5 }, '[A]'));
  assert.equal(x.bomView, 'preserve');
  assert.equal(x.startByte, raw.indexOf(utf8('[A]')));
  assert.deepEqual(x.expectedBytes, utf8('[A]'));
});
test('E03 explicitly BOM-stripped editor view maps back to original raw bytes', () => {
  const text = '# 見出し\r\n- [A](https://example.org/a)\r\n';
  const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8(text)]);
  const x = mapEditorSelection(request(raw, text,
    { line: 1, character: 2 }, { line: 1, character: 5 }, '[A]',
    { bomView: 'strip-one' }));
  assert.equal(x.startByte, raw.indexOf(utf8('[A]')));
  assert.equal(x.endByte, x.startByte + 3);
  assert.equal(raw.subarray(0, 3).toString('hex'), 'efbbbf');
});
test('E04 mixed CRLF, bare CR and LF map multi-line selected bytes exactly', () => {
  const text = '#\r\nfoo\rbar\nbaz';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 1, character: 1 }, { line: 3, character: 1 },
    'oo\rbar\nb'));
  assert.equal(x.startByte, 4);
  assert.equal(x.endByte, 12);
  assert.equal(raw.subarray(x.startByte, x.endByte).toString(), 'oo\rbar\nb');
});
test('E05 repeated Markdown occurrence is chosen by exact Editor selection, not URL', () => {
  const text = '- [A](u) [A](u)\n';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 0, character: 9 }, { line: 0, character: 15 }, '[A](u)'));
  const p = planRawPatch({
    sourceBytes: raw, baseSha256: x.sourceSha256,
    startByte: x.startByte, endByte: x.endByte,
    expectedBytes: x.expectedBytes, replacementBytes: utf8('[B](v)')
  });
  assert.equal(x.startByte, 9);
  assert.equal(p.candidateBytes.toString(), '- [A](u) [B](v)\n');
  assert.equal(raw.toString(), text);
});
test('E05R Reader independently recognizes the two occurrences after the exact edit', () => {
  // Require the third-party Reader only in this integration test. The
  // explicitly named offline subset never needs npm dependencies; full CI
  // still runs this test and fails if Reader or its dependency is absent.
  const { inspectRaw } = require('../../src/g1b-reader.cjs');
  const text = '- [A](u) [A](u)\n';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 0, character: 9 }, { line: 0, character: 15 }, '[A](u)'));
  const p = planRawPatch({
    sourceBytes: raw, baseSha256: x.sourceSha256,
    startByte: x.startByte, endByte: x.endByte,
    expectedBytes: x.expectedBytes, replacementBytes: utf8('[B](v)')
  });
  assert.equal(inspectRaw(raw).linkOccurrenceCount, 2);
  assert.deepEqual(inspectRaw(p.candidateBytes).linkOccurrences.map(y => y.href),
    ['u', 'v']);
});
test('E06 stale raw base SHA rejects even a nominal no-op selection', () => {
  const text = '# a\n';
  assert.throws(() => mapEditorSelection(request(utf8(text), text,
    { line: 0, character: 0 }, { line: 0, character: 0 }, '',
    { sourceSha256: sha256(utf8('# b\n')) })), { code: 'stale-source' });
});
test('E07 Editor normalized CRLF to LF: do not infer a disk byte span', () => {
  const raw = utf8('A\r\nB\r\n');
  assert.throws(() => mapEditorSelection(request(raw, 'A\nB\n',
    { line: 1, character: 0 }, { line: 1, character: 1 }, 'B')),
  { code: 'editor-source-diverged' });
});
test('E08 Unicode NFD/NFC mismatch is not a license to normalize raw Source', () => {
  const raw = utf8('café\n');
  const editorText = 'cafe\u0301\n';
  assert.throws(() => mapEditorSelection(request(raw, editorText,
    { line: 0, character: 0 }, { line: 0, character: 4 }, 'cafe')),
  { code: 'editor-source-diverged' });
});
test('E09 dirty Editor buffer differs from disk: no raw disk span or patch', () => {
  const raw = utf8('# heading\n- old\n');
  const editorText = '# heading\n- unsaved\n';
  assert.throws(() => mapEditorSelection(request(raw, editorText,
    { line: 1, character: 2 }, { line: 1, character: 9 }, 'unsaved')),
  { code: 'editor-source-diverged' });
});
test('E10 splitting a surrogate pair is rejected before bytes are exposed', () => {
  const text = 'a🐻b';
  const raw = utf8(text);
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 0, character: 2 }, { line: 0, character: 3 }, '\udc3b')),
  { code: 'split-surrogate' });
});
test('E11 invalid line and auto-clamped character cannot silently retarget', () => {
  const text = 'A\r\nB';
  const raw = utf8(text);
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 7, character: 0 }, { line: 7, character: 0 }, '')),
  { code: 'invalid-editor-position' });
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 0, character: 2 }, { line: 0, character: 2 }, '')),
  { code: 'clamped-editor-position' });
});
test('E12 BOM handling must be explicit, and stripping absent BOM is rejected', () => {
  const plain = '# no bom\n', raw = utf8(plain);
  assert.throws(() => mapEditorSelection(request(raw, plain,
    { line: 0, character: 0 }, { line: 0, character: 1 }, '#',
    { bomView: 'strip-one' })), { code: 'invalid-bom-profile' });
  assert.throws(() => mapEditorSelection(request(raw, plain,
    { line: 0, character: 0 }, { line: 0, character: 1 }, '#',
    { bomView: 'guess' })), { code: 'invalid-bom-profile' });
});
test('E13 wrong old selected string is rejected even when link href is unchanged', () => {
  const text = '- [A](u)\n', raw = utf8(text);
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 0, character: 2 }, { line: 0, character: 5 }, '[B]')),
  { code: 'selection-mismatch' });
});
test('E14 malformed Source UTF-8 cannot be decoded with replacement characters', () => {
  const raw = Buffer.from([0xff, 0x61]);
  assert.throws(() => mapEditorSelection(request(raw, 'a',
    { line: 0, character: 0 }, { line: 0, character: 1 }, 'a')),
  { code: 'invalid-utf8' });
});
test('E15 reversed ranges and over-limit source are refused', () => {
  const text = 'abc', raw = utf8(text);
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 0, character: 2 }, { line: 0, character: 1 }, '')),
  { code: 'reverse-selection' });
  assert.throws(() => mapEditorSelection(request(raw, text,
    { line: 0, character: 0 }, { line: 0, character: 1 }, 'a',
    { maxBytes: 2 })), { code: 'input-too-large' });
});
test('E16 no-op selection + G2-P is effect-free, not zero-write product Save', () => {
  const text = '<!-- opaque -->\r\n- 🐻\n';
  const raw = utf8(text);
  const x = mapEditorSelection(request(raw, text,
    { line: 1, character: 2 }, { line: 1, character: 4 }, '🐻'));
  const p = planRawPatch({
    sourceBytes: raw, baseSha256: x.sourceSha256,
    startByte: x.startByte, endByte: x.endByte,
    expectedBytes: x.expectedBytes, replacementBytes: utf8('🐻')
  });
  assert.equal(p.changed, false);
  assert.deepEqual(p.candidateBytes, raw);
  assert.equal(p.effect, 'none-planner-only');
});
test('E17 equal content from two physical origins has no stable identity in mapper', () => {
  const text = '- [link](https://example.org/a)', raw = utf8(text);
  const r = request(raw, text, { line: 0, character: 2 },
    { line: 0, character: 8 }, '[link]');
  const a = mapEditorSelection(r);
  const b = mapEditorSelection({ ...r, sourceBytes: Buffer.from(raw) });
  assert.deepEqual(a, b);
  assert.equal(a.sourceRevision, 'unknown');
  assert.equal(Object.hasOwn(a, 'documentId'), false);
  // Origin/Grant/Editor buffer generation are caller responsibilities.
});


// C-01 adapter contract tests. These shapes deliberately stand in for the
// VS Code host; actual host observations require the separate vscode-test.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDocument } = require('../../src/g2-document.cjs');
const { captureEditorSelection, applyEditorSelection, captureEditorDocumentBasis, checkEditorDocumentBasis } = require('./vscode-adapter.cjs');
function editorFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-editor-bridge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filename = path.join(root, 'note.md');
  const text = '🐻 no no\r\n末尾';
  const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8(text)]);
  fs.writeFileSync(filename, raw);
  const session = openDocument({ path: filename, authorizedRoot: root, requireAuthorizedRoot: true });
  const selection = { start: { line: 0, character: 6 }, end: { line: 0, character: 8 } };
  const doc = {
    uri: { scheme: 'file', fsPath: filename, toString: () => 'fixture:file:note.md' },
    version: 1, isDirty: false, isClosed: false,
    getText: range => range ? text.slice(range.start.character, range.end.character) : text,
    offsetAt: p => p.character,
    positionAt: offset => ({ line: 0, character: offset })
  };
  return { filename, root, raw, session, doc, editor: { document: doc, selection, selections: [selection] } };
}
test('EV01 exact editor selection reaches one shared buffer edit and undo', t => {
  const f = editorFixture(t);
  const observed = captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  assert.deepEqual([observed.mapped.startByte, observed.mapped.endByte], [11, 13]);
  assert.deepEqual(observed.mapped.expectedBytes, utf8('no'));
  const result = applyEditorSelection(f.editor, f.session, observed, 'yes');
  assert.equal(result.effect, 'buffer-only');
  assert.deepEqual(f.session.getBytes(), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('🐻 no yes\r\n末尾')]));
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  f.session.undo();
  assert.deepEqual(f.session.getBytes(), f.raw);
  assert.throws(() => applyEditorSelection(f.editor, f.session, observed, 'yes'),
    { code: 'stale-editor-selection' });
  f.session.close();
});
test('EV02 dirty, other file, multiple selections and host position disagreement are refused', t => {
  const f = editorFixture(t);
  const capture = () => captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  f.doc.isDirty = true;
  assert.throws(capture, { code: 'editor-not-clean' });
  f.doc.isDirty = false;
  const other = path.join(f.root, 'other.md');
  fs.writeFileSync(other, f.raw);
  f.doc.uri.fsPath = other;
  assert.throws(capture, { code: 'editor-source-identity-mismatch' });
  f.doc.uri.fsPath = f.filename;
  f.editor.selections.push(f.editor.selection);
  assert.throws(capture, { code: 'unsupported-editor-selection' });
  f.editor.selections.pop();
  f.doc.offsetAt = p => p.character + 1;
  assert.throws(capture, { code: 'editor-position-roundtrip-mismatch' });
  assert.equal(f.session.bufferGeneration, 0);
  assert.deepEqual(f.session.getBytes(), f.raw);
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  f.session.close();
});
test('EV03 version or selection change invalidates an otherwise identical buffer', t => {
  const f = editorFixture(t);
  const observed = captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  f.doc.version++;
  assert.throws(() => applyEditorSelection(f.editor, f.session, observed, 'yes'),
    { code: 'stale-editor-selection' });
  const current = captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  const other = { start: { line: 0, character: 3 }, end: { line: 0, character: 5 } };
  f.editor.selection = other;
  f.editor.selections = [other];
  assert.throws(() => applyEditorSelection(f.editor, f.session, current, 'yes'),
    { code: 'stale-editor-selection' });
  assert.equal(f.session.bufferGeneration, 0);
  assert.deepEqual(f.session.getBytes(), f.raw);
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  f.session.close();
});

test('EV04 document diagnostics are independent of selection but expire on a newer editor version', async t => {
  const f = editorFixture(t);
  const observed = captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, observed), 'current');
  const selection = { start: { line: 0, character: 3 }, end: { line: 0, character: 5 } };
  f.editor.selection = selection;
  f.editor.selections = [selection];
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, observed), 'current');
  assert.throws(() => applyEditorSelection(f.editor, f.session, observed, 'yes'),
    { code: 'stale-editor-selection' });
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  const diagnosis = pending.then(() => checkEditorDocumentBasis(f.editor, f.session, observed));
  f.doc.isDirty = true;
  f.doc.version++;
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, observed), 'dirty');
  f.doc.isDirty = false;
  f.doc.version++; // the test host now represents an undo to the same bytes
  deliver();
  assert.equal(await diagnosis, 'stale');
  const current = captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' });
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, current), 'current');
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, null), 'invalid');
  f.session.close();
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, current), 'closed');
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
});

test('EV05 document-wide capture does not depend on editor selection and requires exact full text', t => {
  const f = editorFixture(t);
  // A document diagnostic must not read the selection at all.
  Object.defineProperty(f.editor, 'selection', { get() { throw Error('selection read'); } });
  Object.defineProperty(f.editor, 'selections', { get() { throw Error('selections read'); } });
  const capture = () => captureEditorDocumentBasis(f.editor, f.session, { bomView: 'strip-one' });
  const observed = capture();
  assert.equal(Object.isFrozen(observed), true);
  assert.equal(Object.hasOwn(observed, 'mapped'), false);
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, observed), 'current');
  const oldGetText = f.doc.getText;
  f.doc.getText = () => '🐻 no no\n末尾';
  assert.throws(capture, { code: 'editor-source-diverged' });
  f.doc.getText = oldGetText;
  f.doc.isDirty = true;
  assert.throws(capture, { code: 'editor-not-clean' });
  f.doc.isDirty = false;
  f.doc.version++;
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, observed), 'stale');
  const next = capture();
  f.session.spliceBytes({ startByte: 11, endByte: 13, bytes: utf8('yes'), expectedBytes: utf8('no') });
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, next), 'dirty');
  f.session.undo();
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, next), 'stale');
  assert.deepEqual(f.session.getBytes(), f.raw);
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  f.session.close();
});

test('EV06 document or selection changes during capture cannot produce a current basis', t => {
  const f = editorFixture(t);
  const original = f.doc.getText;
  f.doc.getText = range => {
    f.editor.document = { ...f.doc };
    return original(range);
  };
  assert.throws(() => captureEditorDocumentBasis(f.editor, f.session, { bomView: 'strip-one' }),
    { code: 'stale-editor-selection' });
  f.editor.document = f.doc;
  f.doc.getText = range => {
    const other = { start: { line: 0, character: 3 }, end: { line: 0, character: 5 } };
    f.editor.selection = other;
    f.editor.selections = [other];
    return original(range);
  };
  assert.throws(() => captureEditorSelection(f.editor, f.session, { bomView: 'strip-one' }),
    { code: 'stale-editor-selection' });
  assert.equal(f.session.bufferGeneration, 0);
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  f.session.close();
});

test('EV07 deferred consumers get independent captured bytes, never the live buffer', async t => {
  const f = editorFixture(t);
  const captured = captureEditorDocumentBasis(f.editor, f.session, { bomView: 'strip-one' });
  const first = captured.getSourceBytes();
  assert.deepEqual(first, f.raw);
  assert.equal(require('node:crypto').createHash('sha256').update(first).digest('hex'),
    captured.basis.bufferSha256);
  first.fill(0);
  assert.deepEqual(captured.getSourceBytes(), f.raw);
  assert.deepEqual(f.session.getBytes(), f.raw);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const result = pending.then(() => ({
    input: captured.getSourceBytes(),
    status: checkEditorDocumentBasis(f.editor, f.session, captured)
  }));
  f.session.spliceBytes({ startByte: 11, endByte: 13, bytes: utf8('yes'), expectedBytes: utf8('no') });
  release();
  const late = await result;
  assert.deepEqual(late.input, f.raw);
  assert.equal(late.status, 'dirty');
  assert.deepEqual(f.session.getBytes(), Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]), utf8('🐻 no yes\r\n末尾')
  ]));
  f.session.undo();
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, captured), 'stale');
  assert.deepEqual(fs.readFileSync(f.filename), f.raw);
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, { ...captured, version: -1 }), 'invalid');
  assert.equal(checkEditorDocumentBasis(f.editor, f.session, { ...captured, basis: {} }), 'invalid');
  f.session.close();
});

// TEI stage-required-source-accept.test.mjs (blob b8757a48...) baseline.
// A fixed regression copy, not a TEI parser or a live Reader response.
const teiCellPrefix = [
  '# Studio response', '',
  '<!-- tei: data InspectionResponse in studio -->',
  '| attribute | type | required | display |',
  '| --- | --- | --- | --- |',
  '| schemaVersion | std.text | yes | Schema |', ''
].join('\n');
const teiOldRow = '| snapshotFingerprint | std.text | no | Snapshot |\n';
const teiNewRow = '| snapshotFingerprint | std.text | yes | Snapshot |\n';
const teiBaseline = teiCellPrefix + teiOldRow;
const teiExpected = teiCellPrefix + teiNewRow;
function planTeiCell(raw, view, line, bomView = 'preserve') {
  const mapped = mapEditorSelection(request(raw, view,
    { line, character: 35 }, { line, character: 37 }, 'no', { bomView }));
  const plan = planRawPatch({ sourceBytes: raw, baseSha256: mapped.sourceSha256,
    startByte: mapped.startByte, endByte: mapped.endByte,
    expectedBytes: mapped.expectedBytes, replacementBytes: utf8('yes') });
  return { mapped, plan };
}
test('ET01 TEI reference baseline: one exact required cell is mapped and planned', () => {
  const raw = utf8(teiBaseline);
  const { mapped, plan } = planTeiCell(raw, teiBaseline, 6);
  assert.deepEqual([mapped.startByte, mapped.endByte], [Buffer.byteLength(teiCellPrefix) + 35, Buffer.byteLength(teiCellPrefix) + 37]);
  assert.deepEqual(plan.candidateBytes, utf8(teiExpected));
  assert.deepEqual(raw, utf8(teiBaseline));
  assert.equal(plan.effect, 'none-planner-only');
});
test('ET02 BOM CRLF and Japanese example: target and non-target bytes stay distinct', () => {
  const example = '# 説明🐻\n\n```markdown\n' + teiOldRow + '```\n\n';
  const view = (example + teiBaseline).replaceAll('\n', '\r\n');
  const expected = (example + teiExpected).replaceAll('\n', '\r\n');
  const raw = utf8('\ufeff' + view);
  const { plan } = planTeiCell(raw, view, 12, 'strip-one');
  assert.deepEqual(plan.candidateBytes, utf8('\ufeff' + expected));
  assert.deepEqual(raw, utf8('\ufeff' + view));
  assert.equal(plan.candidateBytes.subarray(0, 3).toString('hex'), 'efbbbf');
});
test('ET03 mapper alone does not distinguish an example from a definition', () => {
  const example = '```markdown\n' + teiOldRow + '```\n\n';
  const view = example + teiBaseline;
  const { plan } = planTeiCell(utf8(view), view, 1);
  // Deliberately demonstrate the limit: exact range is not a semantic Role.
  assert.deepEqual(plan.candidateBytes, utf8('```markdown\n' + teiNewRow + '```\n\n' + teiBaseline));
  assert.notDeepEqual(plan.candidateBytes, utf8(example + teiExpected));
});
test('ET04 normalized editor view cannot silently map CRLF TEI source', () => {
  assert.throws(() => planTeiCell(utf8(teiBaseline.replaceAll('\n', '\r\n')), teiBaseline, 6),
    { code: 'editor-source-diverged' });
});
test('ET05 old exact byte span and digest cannot be reused after source change', () => {
  const raw = utf8(teiBaseline);
  const { mapped } = planTeiCell(raw, teiBaseline, 6);
  const changed = utf8(teiBaseline.replace('InspectionResponse', 'InspectionResult'));
  assert.throws(() => planRawPatch({ sourceBytes: changed,
    baseSha256: mapped.sourceSha256, startByte: mapped.startByte,
    endByte: mapped.endByte, expectedBytes: mapped.expectedBytes,
    replacementBytes: utf8('yes') }), { code: 'stale-base' });
});

test('ET06 same-byte sources produce the same plan; path identity is outside the planner', () => {
  const rawA = utf8(teiBaseline);
  const rawB = Buffer.from(rawA);
  const a = planTeiCell(rawA, teiBaseline, 6).plan;
  const b = planTeiCell(rawB, teiBaseline, 6).plan;
  assert.deepEqual(a, b);
  assert.equal(Object.hasOwn(a, 'path'), false);
  assert.equal(Object.hasOwn(a, 'documentId'), false);
  assert.equal(a.sourceRevision, 'unknown');
});
test('ET07 identical selected bytes do not imply identical planned document digest', () => {
  const example = '```markdown\n' + teiOldRow + '```\n\n';
  const view = example + teiBaseline;
  const raw = utf8(view);
  const wrong = planTeiCell(raw, view, 1).plan;
  const intended = planTeiCell(raw, view, 10).plan;
  const expected = utf8(example + teiExpected);
  assert.equal(wrong.sourceSha256, intended.sourceSha256);
  assert.notEqual(wrong.candidateSha256, sha256(expected));
  assert.equal(intended.candidateSha256, sha256(expected));
  assert.deepEqual(intended.candidateBytes, expected);
});
