'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  inspectRaw, inspectFences, planFenceBodyEdit, applyFenceBodyEdit, PINNED_PARSER_VERSION, MAX_SOURCE_BYTES
} = require('../src/g1b-reader.cjs');

const fixtureDir = path.resolve(__dirname, '../plan/research/fixtures');
const first = fs.readFileSync(path.join(fixtureDir, 'RI-L0-01.md'));
const second = fs.readFileSync(path.join(fixtureDir, 'RI-L0-02.md'));
const expected = JSON.parse(fs.readFileSync(
  path.join(fixtureDir, 'RI-L0-01.expected.json'), 'utf8'
));
const utf8 = str => Buffer.from(str, 'utf8');

test('F01 fence spans are raw bytes, not normalized parser content', () => {
  const pre = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('# 検査🐻\r\n\r\n')]);
  const example = utf8('````markdown\r\n```tei-table\r\n| no |\r\n```\r\n````\r\n\r\n');
  const opening = utf8('```tei-table\r\n');
  const body = utf8('| 項目 | no |\r| 次 | yes |\n');
  const closing = utf8('```\r\n');
  const tail = utf8('\n~~~unknown\n保留\n');
  const raw = Buffer.concat([pre, example, opening, body, closing, tail]);
  const report = inspectFences(raw);
  assert.equal(report.sourceSha256, crypto.createHash('sha256').update(raw).digest('hex'));
  assert.deepEqual(report.fences.map(f => [f.info, f.status]), [
    ['markdown', 'mapped'], ['tei-table', 'mapped'], ['unknown', 'source-only']
  ]);
  const active = report.fences[1];
  const start = pre.length + example.length;
  assert.deepEqual(active.blockSpan, { startByte: start,
    endByte: start + opening.length + body.length + closing.length });
  assert.deepEqual(active.bodySpan, { startByte: start + opening.length,
    endByte: start + opening.length + body.length });
  assert.deepEqual(raw.subarray(active.bodySpan.startByte, active.bodySpan.endByte), body);
  assert.equal(report.fences[2].reason, 'unclosed-fence');
  assert.equal(report.fences[2].bodySpan, null);
  assert.equal(report.coverage.semanticRoleResolved, false);
  assert.equal(report.coverage.pluginInvoked, false);
  assert.equal(report.coverage.sourceWriterInvoked, false);
});

test('F02 HTML comments and literal code do not create specialized fence candidates', () => {
  const raw = utf8('<!--\n```tei-table\n| hidden |\n```\n-->\n\n' +
    '    ```tei-table\n    literal\n    ```\n\n' +
    '> ```tei-table\n> nested\n> ```\n\n' +
    '  ~~~tei-table\n  indented\n  ~~~\n\n' +
    '~~~tei-table\n~~~');
  const report = inspectFences(raw);
  assert.deepEqual(report.fences.map(f => f.status), ['source-only', 'source-only', 'mapped']);
  assert.equal(report.fences[0].bodySpan, null);
  assert.equal(report.fences[1].bodySpan, null);
  const last = report.fences[2];
  assert.equal(last.bodySpan.startByte, last.bodySpan.endByte);
  assert.equal(last.blockSpan.endByte, raw.length);
});

test('F03 first-line BOM is not included in a block and longer closing markers work', () => {
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const raw = Buffer.concat([bom, utf8('~~~ sql option\rselect 1\r~~~~')]);
  const [f] = inspectFences(raw).fences;
  assert.equal(f.status, 'mapped');
  assert.equal(f.info, 'sql option');
  assert.equal(f.blockSpan.startByte, 3);
  assert.equal(f.blockSpan.endByte, raw.length);
  assert.deepEqual(raw.subarray(f.bodySpan.startByte, f.bodySpan.endByte), utf8('select 1\r'));
});

test('F04 unclosed fences and unsupported possible frontmatter stay outside mapped spans', () => {
  const open = inspectFences(utf8('````tei-table\n```\n'));
  assert.equal(open.fences.length, 1);
  assert.equal(open.fences[0].status, 'source-only');
  assert.equal(open.fences[0].bodySpan, null);
  const fm = inspectFences(utf8('---\ntype: example\n---\n\n```tei-table\nx\n```'));
  assert.equal(fm.status, 'frontmatter-boundary-unsupported');
  assert.deepEqual(fm.fences, []);
  assert.throws(() => inspectFences(Buffer.from([0xff])), { code: 'invalid-utf8' });
  assert.throws(() => inspectFences(Buffer.alloc(9), { maxBytes: 8 }), { code: 'input-too-large' });
});

test('F05 a mapped body range is consumed by the existing captured edit session', t => {
  const { openDocument } = require('../src/g2-document.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-fence-edit-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'note.md');
  const prefix = utf8('```markdown\r\n| no |\r\n```\r\n\r\n```tei-table\r\n');
  const body = utf8('| no |\r\n');
  const suffix = utf8('```\r\n\r\n```unknown\nunfinished');
  const raw = Buffer.concat([prefix, body, suffix]);
  const expected = Buffer.concat([prefix, utf8('| yes |\r\n'), suffix]);
  fs.writeFileSync(doc, raw);
  const session = openDocument({ path: doc });
  const captured = session.captureEditBuffer();
  const report = inspectFences(captured.bytes);
  assert.equal(report.sourceSha256, captured.basis.bufferSha256);
  const selected = report.fences[1];
  assert.equal(selected.info, 'tei-table');
  assert.equal(selected.status, 'mapped');
  assert.deepEqual(selected.bodySpan, { startByte: prefix.length, endByte: prefix.length + body.length });
  // The test supplies the relative cell offset; this is NOT a semantic DSL parser.
  const startByte = selected.bodySpan.startByte + 2;
  session.applyCapturedEdit({ basis: captured.basis, startByte, endByte: startByte + 2,
    expectedBytes: utf8('no'), bytes: utf8('yes') });
  assert.deepEqual(session.getBytes(), expected);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.undo();
  assert.deepEqual(session.getBytes(), raw);
  assert.equal(session.checkEditBufferBasis(captured.basis), 'stale');
  session.redo();
  assert.deepEqual(session.getBytes(), expected);
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(fs.readFileSync(doc), expected);
  session.close();
});

test('F06 explicitly selected metadata envelope isolates header and preserves original bytes', t => {
  const { openDocument } = require('../src/g2-document.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-fence-header-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'concept.md');
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const header = utf8('---\r\ntype: example\r\nunknown: |\r\n  ```tei-table\r\n  | no |\r\n  ```\r\n---\r\n');
  const opening = utf8('```tei-table\r\n');
  const body = utf8('| no |\r\n');
  const closing = utf8('```\r\n');
  const raw = Buffer.concat([bom, header, opening, body, closing]);
  const expected = Buffer.concat([bom, header, opening, utf8('| yes |\r\n'), closing]);
  fs.writeFileSync(doc, raw);
  const session = openDocument({ path: doc });
  const captured = session.captureEditBuffer();
  const unspecified = inspectFences(captured.bytes);
  assert.equal(unspecified.status, 'frontmatter-boundary-unsupported');
  assert.equal(unspecified.frontmatter.status, 'ambiguous');
  const report = inspectFences(captured.bytes, { frontmatter: 'envelope' });
  assert.equal(report.status, 'indexed');
  assert.equal(report.sourceSha256, captured.basis.bufferSha256);
  assert.deepEqual(report.frontmatter, { profile: 'envelope', status: 'envelope-located',
    span: { startByte: bom.length, endByte: bom.length + header.length } });
  assert.equal(report.coverage.frontmatterInterpretation, false);
  assert.equal(report.coverage.semanticRoleResolved, false);
  assert.equal(report.fences.length, 1);
  const selected = report.fences[0];
  assert.equal(selected.startLine, 8);
  assert.equal(selected.endLine, 10);
  const bodyStart = bom.length + header.length + opening.length;
  assert.deepEqual(selected.bodySpan, { startByte: bodyStart, endByte: bodyStart + body.length });
  session.applyCapturedEdit({ basis: captured.basis, startByte: bodyStart + 2,
    endByte: bodyStart + 4, expectedBytes: utf8('no'), bytes: utf8('yes') });
  assert.deepEqual(session.getBytes(), expected);
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(fs.readFileSync(doc), expected);
  session.close();
});

test('F07 explicit envelope never guesses a missing or unsupported boundary', () => {
  for (const raw of ['# ordinary\n```sql\nselect 1\n```',
    '--- \nkey: value\n---\n```sql\nselect 1\n```',
    '---\nkey: value\n```sql\nselect 1\n```']) {
    const r = inspectFences(utf8(raw), { frontmatter: 'envelope' });
    assert.equal(r.status, 'frontmatter-boundary-unsupported');
    assert.deepEqual(r.fences, []);
    assert.equal(r.frontmatter.span, null);
  }
  assert.equal(inspectFences(utf8('---\nkey: value\n'), { frontmatter: 'envelope' }).frontmatter.status, 'unclosed');
  assert.throws(() => inspectFences(utf8('plain'), { frontmatter: 'auto' }), { code: 'invalid-frontmatter-profile' });
});

test('F08 envelope location is not YAML validity or OKF conformance', () => {
  const raw = utf8('---\rnot-valid-yaml: [\r---\r~~~sql\rselect 1\r~~~');
  const r = inspectFences(raw, { frontmatter: 'envelope' });
  assert.equal(r.frontmatter.status, 'envelope-located');
  assert.equal(r.coverage.frontmatterInterpretation, false);
  assert.equal(r.coverage.semanticRoleResolved, false);
  assert.equal(r.fences.length, 1);
  assert.equal(r.fences[0].status, 'mapped');
  assert.equal(r.fences[0].startLine, 4);
  assert.equal(r.fences[0].blockSpan.endByte, raw.length);
  const empty = inspectFences(utf8('---\n---'), { frontmatter: 'envelope' });
  assert.equal(empty.frontmatter.status, 'envelope-located');
  assert.deepEqual(empty.fences, []);
});

test('F09 scoped patch candidate changes one body and consumes the existing session basis', t => {
  const { openDocument } = require('../src/g2-document.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-fence-plan-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'concept.md');
  const prefix = utf8('---\r\ntype: example\r\n---\r\n```markdown\r\n| no |\r\n```\r\n\r\n```tei-table\r\n| ');
  const suffix = utf8(' |\r\n```\r\n\r\n~~~unknown\nunfinished');
  const raw = Buffer.concat([prefix, utf8('no'), suffix]);
  const expected = Buffer.concat([prefix, utf8('yes'), suffix]);
  fs.writeFileSync(doc, raw);
  const session = openDocument({ path: doc });
  const capture = session.captureEditBuffer();
  const plan = planFenceBodyEdit(capture.bytes, {
    sourceSha256: capture.basis.bufferSha256, frontmatter: 'envelope',
    ordinal: 2, expectedInfo: 'tei-table', startByte: prefix.length,
    endByte: prefix.length + 2, expectedBytes: utf8('no'), bytes: utf8('yes')
  });
  assert.equal(plan.effect, 'none-plan-only');
  assert.equal(plan.semanticRoleResolved, false);
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.applyCapturedEdit({ ...plan, basis: capture.basis });
  assert.deepEqual(session.getBytes(), expected);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.undo();
  assert.deepEqual(session.getBytes(), raw);
  assert.throws(() => session.applyCapturedEdit({ ...plan, basis: capture.basis }), { code: 'stale-edit-basis' });
  session.redo();
  assert.deepEqual(session.getBytes(), expected);
  session.close();
});

test('F10 scoped patch rejects a different body, stale selection and delimiter injection', () => {
  const prefix = utf8('---\ntype: example\n---\n```markdown\nno\n```\n\n```tei-table\n');
  const body = utf8('no\n');
  const suffix = utf8('```\n');
  const raw = Buffer.concat([prefix, body, suffix]);
  const args = {
    sourceSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    frontmatter: 'envelope', ordinal: 2, expectedInfo: 'tei-table',
    startByte: prefix.length, endByte: prefix.length + 2,
    expectedBytes: utf8('no'), bytes: utf8('yes')
  };
  const exampleOffset = prefix.indexOf(utf8('no'));
  assert.throws(() => planFenceBodyEdit(raw, { ...args, startByte: exampleOffset,
    endByte: exampleOffset + 2 }), { code: 'outside-fence-body' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, expectedInfo: 'markdown' }), { code: 'unmapped-fence' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, sourceSha256: '0'.repeat(64) }), { code: 'stale-fence-source' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, expectedBytes: utf8('xx') }), { code: 'fragment-mismatch' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, bytes: utf8('```\nno') }), { code: 'fence-boundary-changed' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, startByte: prefix.length + 2,
    endByte: prefix.length + 3, expectedBytes: utf8('\n'), bytes: utf8('') }), { code: 'fence-boundary-changed' });
  assert.throws(() => planFenceBodyEdit(raw, { ...args, bytes: Buffer.from([0xff]) }), { code: 'invalid-utf8' });
  assert.deepEqual(raw, Buffer.concat([prefix, body, suffix]));
});

test('F11 live fence consumer checks both scope and current buffer before editing', t => {
  const { openDocument } = require('../src/g2-document.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-fence-consumer-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'note.md');
  const prefix = utf8('```markdown\n| no |\n```\n\n```tei-table\n| ');
  const suffix = utf8(' |\n```\n');
  const raw = Buffer.concat([prefix, utf8('no'), suffix]);
  const expected = Buffer.concat([prefix, utf8('yes'), suffix]);
  fs.writeFileSync(doc, raw);
  const session = openDocument({ path: doc });
  const basis = session.captureEditBuffer().basis;
  const edit = { basis, ordinal: 2, expectedInfo: 'tei-table',
    startByte: prefix.length, endByte: prefix.length + 2,
    expectedBytes: utf8('no'), bytes: utf8('yes') };
  const history = session.getEditHistoryState();
  assert.throws(() => applyFenceBodyEdit(session, { ...edit, ordinal: 1 }),
    { code: 'unmapped-fence' });
  assert.throws(() => applyFenceBodyEdit(session, { ...edit, startByte: 14, endByte: 16 }),
    { code: 'outside-fence-body' });
  assert.throws(() => applyFenceBodyEdit(session, { ...edit,
    startByte: prefix.length - 2, endByte: prefix.length + 5,
    expectedBytes: utf8('| no |\n'), bytes: utf8('```\n') }),
    { code: 'fence-boundary-changed' });
  assert.deepEqual(session.getEditHistoryState(), history);
  assert.equal(session.bufferGeneration, 0);
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), raw);

  const outcome = applyFenceBodyEdit(session, edit);
  assert.equal(outcome.effect, 'buffer-only');
  assert.deepEqual(session.getBytes(), expected);
  assert.equal(session.getEditHistoryState().undoCount, 1);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.undo();
  assert.deepEqual(session.getBytes(), raw);
  assert.throws(() => applyFenceBodyEdit(session, edit), { code: 'fence-edit-basis-stale' });
  assert.equal(session.bufferGeneration, 2);
  const other = openDocument({ path: doc });
  assert.throws(() => applyFenceBodyEdit(other, edit), { code: 'fence-edit-basis-stale' });
  other.close();
  session.redo();
  assert.deepEqual(session.getBytes(), expected);
  session.close();
  assert.throws(() => applyFenceBodyEdit(session, edit), { code: 'fence-edit-basis-closed' });
});

test('F12 test-only typed operation adapter keeps explanation and definition separate', t => {
  // A synthetic format adapter, NOT the production TEI resolver/parser.
  // The single operation mirrors the existing TEI Reference test
  // set-attribute-required, but uses an ordinary Markdown scratch document.
  const { openDocument } = require('../src/g2-document.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-typed-fixture-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const doc = path.join(tmp, 'note.md');
  const row = '| snapshotFingerprint | std.text | no | Snapshot |';
  const prefix = utf8('```markdown\r\n' + row + '\r\n```\r\n\r\n```tei-table\r\n');
  const body = utf8(row + '\r\n');
  const suffix = utf8('```\r\n');
  const raw = Buffer.concat([prefix, body, suffix]);
  const expected = Buffer.concat([prefix,
    utf8('| snapshotFingerprint | std.text | yes | Snapshot |\r\n'), suffix]);
  fs.writeFileSync(doc, raw);
  const session = openDocument({ path: doc });
  const capture = session.captureEditBuffer();
  const report = inspectFences(capture.bytes);
  const selected = report.fences[1];
  assert.deepEqual(selected.bodySpan, { startByte: prefix.length, endByte: prefix.length + body.length });
  const pin = Object.freeze({
    languageID: 'fixture.table', contractVersion: '1',
    contractFingerprint: 'fixture-contract-1', implementationID: 'fixture-parser',
    implementationFingerprint: 'fixture-implementation-1'
  });
  const fields = Object.keys(pin);
  const binding = Object.freeze({ role: 'definition', pin });
  // A current resolver result is supplied by the test. Never infer it from
  // the fence info string, nor treat this as a real authority check.
  function applyTypedFixture(operation, current) {
    if (!current || current.role !== binding.role || !current.pin ||
        fields.some(k => current.pin[k] !== pin[k])) return 'unavailable';
    if (!operation || operation.op !== 'set-attribute-required' ||
        operation.id !== 'studio.inspection_response.snapshot_fingerprint' ||
        typeof operation.required !== 'boolean') return 'invalid-operation';
    const startByte = selected.bodySpan.startByte +
      utf8('| snapshotFingerprint | std.text | ').length;
    return applyFenceBodyEdit(session, {
      basis: capture.basis, ordinal: selected.ordinal, expectedInfo: selected.info,
      startByte, endByte: startByte + 2, expectedBytes: utf8('no'),
      bytes: utf8(operation.required ? 'yes' : 'no')
    });
  }
  const op = { op: 'set-attribute-required',
    id: 'studio.inspection_response.snapshot_fingerprint', required: true };
  assert.equal(applyTypedFixture(op, null), 'unavailable');
  assert.equal(applyTypedFixture(op, { ...binding, role: 'example' }), 'unavailable');
  assert.equal(applyTypedFixture(op, { ...binding,
    pin: { ...pin, implementationFingerprint: 'fixture-implementation-2' } }), 'unavailable');
  assert.equal(applyTypedFixture({ ...op, required: 'yes' }, binding), 'invalid-operation');
  assert.equal(session.bufferGeneration, 0);
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), raw);
  assert.equal(applyTypedFixture(op, binding).effect, 'buffer-only');
  assert.deepEqual(session.getBytes(), expected);
  assert.deepEqual(fs.readFileSync(doc), raw);
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(fs.readFileSync(doc), expected);
  session.close();
});

test('PS-S01 actual Parser import matches declared exact version', () => {
  assert.equal(require('markdown-it/package.json').version, PINNED_PARSER_VERSION);
  assert.equal(PINNED_PARSER_VERSION, '14.3.3');
});

test('G1R independent expected order/href/label/line/containment', () => {
  const result = inspectRaw(first);
  assert.equal(result.linkOccurrenceCount, expected.linkOccurrenceCount);
  assert.equal(result.distinctHrefCandidates.length, expected.targetCandidateCount);
  for (let i = 0; i < expected.linkOccurrences.length; i++) {
    const e = expected.linkOccurrences[i];
    const a = result.linkOccurrences[i];
    assert.equal(a.href, e.resolvedHref);
    assert.equal(a.label, e.label);
    assert.equal(a.blockStartLine, e.line);
    assert.equal(a.parentListItemStartLine, e.parentListItemLine);
    assert.equal(a.listItemStartLine, e.listItemLine);
  }
  assert.equal(result.linkOccurrences[0].headingPath[0], expected.heading);
  assert.equal(result.coverage.allDocumentReferencesEnumerated, false);
});

test('same URL has separate snapshot-local link occurrences', () => {
  const r = inspectRaw(first);
  assert.equal(r.linkOccurrences[0].href, r.linkOccurrences[2].href);
  assert.notEqual(r.linkOccurrences[0].ordinal, r.linkOccurrences[2].ordinal);
});

test('reference definition changes href while inline line remains identical', () => {
  const raw = first.toString('utf8');
  const updated = raw.replace(
    '[paper-b]: https://example.org/b "補足文献"',
    '[paper-b]: https://example.org/new-b "補足文献"'
  );
  assert.notEqual(updated, raw);
  assert.equal(inspectRaw(utf8(updated)).linkOccurrences[1].href, 'https://example.org/new-b');
  assert.equal(inspectRaw(first).linkOccurrences[1].href, 'https://example.org/b');
});

test('duplicate ignored definition changes digest but not effective href', () => {
  const updated = first.toString('utf8').replace(
    'https://example.org/other-b', 'https://example.org/other-new'
  );
  assert.deepEqual(
    inspectRaw(utf8(updated)).linkOccurrences.map(x => x.href),
    inspectRaw(first).linkOccurrences.map(x => x.href)
  );
  assert.notEqual(inspectRaw(utf8(updated)).source.sha256, inspectRaw(first).source.sha256);
});

test('reindent changes parent with the same href sequence', () => {
  const changed = first.toString('utf8').replace('    - [補足B]', '  - [補足B]');
  assert.deepEqual(
    inspectRaw(utf8(changed)).linkOccurrences.map(x => x.href),
    inspectRaw(first).linkOccurrences.map(x => x.href)
  );
  assert.equal(inspectRaw(utf8(changed)).linkOccurrences[1].parentListItemStartLine, 3);
});

test('fenced code, missing link and ignored duplicate are not indexed links', () => {
  const links = inspectRaw(first).linkOccurrences;
  assert(!links.some(x => x.href.includes('fake') || x.href.includes('other-b')));
  assert.equal(links.length, 5);
});

test('RI-L0-02 indexes only Markdown link grammar', () => {
  const result = inspectRaw(second);
  assert.deepEqual(result.linkOccurrences.map(x => x.href), [
    'https://example.org/md', 'https://example.org/angle'
  ]);
  assert.equal(result.coverage.renderedAnchorsObserved, false);
});

test('equal index can have different LF/CRLF source bytes', () => {
  const lf = utf8('# Heading\n- [A](https://example.org/a)\n');
  const crlf = utf8('# Heading\r\n- [A](https://example.org/a)\r\n');
  assert.deepEqual(inspectRaw(lf).linkOccurrences, inspectRaw(crlf).linkOccurrences);
  assert.notEqual(inspectRaw(lf).source.sha256, inspectRaw(crlf).source.sha256);
});

test('zero scoped links is a successful empty result, not a global none claim', () => {
  const result = inspectRaw(utf8('# No references\nA note without links.\n'));
  assert.equal(result.status, 'indexed');
  assert.equal(result.linkOccurrenceCount, 0);
  assert.equal(result.coverage.allDocumentReferencesEnumerated, false);
});

test('raw UTF-8 BOM presence is recorded without normalizing source bytes', () => {
  const raw = utf8('# 資料\r\n- [リンク](https://example.org/a)\r\n');
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), raw]);
  const plain = inspectRaw(raw);
  const marked = inspectRaw(bom);
  assert.equal(plain.source.encoding, 'utf-8');
  assert.equal(marked.source.utf8DecodeMode, 'strict');
  assert.equal(plain.source.utf8BomPresent, false);
  assert.equal(marked.source.utf8BomPresent, true);
  assert.equal(marked.source.byteLength, plain.source.byteLength + 3);
  assert.notEqual(marked.source.sha256, plain.source.sha256);
  assert.deepEqual(marked.linkOccurrences, plain.linkOccurrences);
  assert.equal(marked.coverage.unresolvedReferenceCandidatesEvaluated, false);
});

test('invalid UTF-8 is rejected before parsing', () => {
  assert.throws(() => inspectRaw(Buffer.from([0xff, 0xfe])), { code: 'invalid-utf8' });
});

test('oversized input is rejected', () => {
  assert.throws(() => inspectRaw(Buffer.alloc(33), { maxBytes: 32 }), { code: 'input-too-large' });
  assert.equal(MAX_SOURCE_BYTES, 2 * 1024 * 1024);
});

test('CLI consumes real disk bytes and does not rewrite the input', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g1b-'));
  const file = path.join(tmp, 'index.md');
  try {
    fs.writeFileSync(file, first);
    const before = fs.statSync(file);
    const result = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect', file
    ], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr);
    const index = JSON.parse(result.stdout);
    assert.equal(index.source.sha256, crypto.createHash('sha256').update(first).digest('hex'));
    assert.equal(index.source.byteLength, first.length);
    assert.equal(index.source.requestedPath, file);
    assert.deepEqual(fs.readFileSync(file), first);
    assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
    assert.equal(index.coverage.sourceWriterInvoked, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI rejects oversized file before whole-file read and preserves source', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g1b-large-'));
  const file = path.join(tmp, 'oversized.md');
  const bytes = Buffer.alloc(MAX_SOURCE_BYTES + 1, 0x61);
  try {
    fs.writeFileSync(file, bytes);
    const result = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect', file
    ], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stderr).error, 'input-too-large');
    assert.equal(result.stdout, '');
    assert.deepEqual(fs.readFileSync(file), bytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('missing file is distinct from zero-link document', () => {
  const result = spawnSync(process.execPath, [
    path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect',
    path.join(os.tmpdir(), 'sho-g1b-no-such-file-' + process.pid + '.md')
  ], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stderr).error, 'not-found');
  assert.equal(result.stdout, '');
});

test('R17-03 POSIX FIFO and FIFO symlink are bounded rejects before reading', {
  skip: process.platform !== 'linux',
}, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g1b-fifo-'));
  const fifo = path.join(tmp, 'pipe.md');
  const link = path.join(tmp, 'link-to-pipe.md');
  try {
    const made = spawnSync('mkfifo', [fifo], {
      encoding: 'utf8', timeout: 3_000
    });
    assert.equal(made.error, undefined, String(made.error));
    assert.equal(made.status, 0, made.stderr);
    fs.symlinkSync(fifo, link);
    assert.equal(fs.lstatSync(fifo).isFIFO(), true);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);

    for (const filename of [fifo, link]) {
      const result = spawnSync(process.execPath, [
        path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect', filename
      ], { encoding: 'utf8', timeout: 3_000 });
      assert.equal(result.error, undefined,
        'open must not time out: ' + filename + ' ' + String(result.error));
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(JSON.parse(result.stderr).error, 'unsupported-input-type');
    }
    assert.equal(fs.lstatSync(fifo).isFIFO(), true);
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// SHO-SUI-P0-CONSUMER-V1 (SUI #3397 exact Producer bytes; no shared runtime).
// Expected digest was independently pinned before using SHO's parser output.
test('SUI P0 Markdown bytes are read unchanged, with honest limited reference coverage', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures/sui-to-sho-p0.md'));
  const expectSha = '7fd6fde2fbc4d9beaf9de14e8b8f4f5d70003cd2129f1502cdd7c73f50c171cd';
  assert.equal(raw.length, 354);
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), expectSha);
  const index = inspectRaw(raw, { requestedPath: 'synthetic:SUI-P0' });
  assert.equal(index.status, 'indexed');
  assert.equal(index.source.sha256, expectSha);
  assert.equal(index.source.byteLength, raw.length);
  assert.equal(index.source.revision, 'unknown');
  assert.equal(index.source.utf8BomPresent, false);
  assert.equal(index.parser.exactVersion, '14.3.3');
  assert.equal(index.linkOccurrenceCount, 0);
  assert.deepEqual(index.linkOccurrences, []);
  assert.deepEqual(index.distinctHrefCandidates, []);
  // A zero-link result is neither Source absence nor an exhaustive document scan.
  assert.equal(index.coverage.parsedMarkdownLinkTokens, true);
  assert.equal(index.coverage.allDocumentReferencesEnumerated, false);
  assert.equal(index.coverage.unresolvedReferenceCandidatesEvaluated, false);
  assert.equal(index.coverage.externalSourcesAcquired, false);
  assert.equal(index.coverage.sourceWriterInvoked, false);
  assert.equal(raw.includes(Buffer.from('hidden:original-A')), false);
  assert.equal(raw.includes(Buffer.from('secret island A')), false);
});

test('SUI P0 positive control: without literal escaping the same link is indexed', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures/sui-to-sho-p0.md'));
  const escaped = String.raw`> \[出典らしい記述\]\(https://example\.invalid/ref\)`;
  const unescaped = '> [出典らしい記述](https://example.invalid/ref)';
  const original = raw.toString('utf8');
  assert.equal(original.includes(escaped), true);
  const changed = original.replace(escaped, unescaped);
  assert.notEqual(changed, original);
  const index = inspectRaw(Buffer.from(changed, 'utf8'));
  assert.equal(index.linkOccurrenceCount, 1);
  assert.equal(index.linkOccurrences[0].href, 'https://example.invalid/ref');
  assert.equal(index.coverage.externalSourcesAcquired, false);
});


// Explicit two-repository *local* probe. The SUI Producer must first write
// exactly this one file via SUI_SHO_P0_OUTPUT. No copying fixtures, network,
// hidden data, or test-only SHO parser is involved. No env means NOT RUN.
test('SUI→SHO opt-in one-real-file producer/CLI consumer handoff', {
  skip: !process.env.SHO_SUI_P0_INPUT,
}, () => {
  const filename = process.env.SHO_SUI_P0_INPUT;
  assert.equal(path.isAbsolute(filename), true, 'an explicit absolute path is required');
  const metadata = fs.statSync(filename);
  assert.equal(metadata.isFile(), true, 'only a regular synthetic file is allowed');
  assert.equal(metadata.size, 354, 'do not accept an unbounded or transformed payload');
  const expectedSha = '7fd6fde2fbc4d9beaf9de14e8b8f4f5d70003cd2129f1502cdd7c73f50c171cd';
  const actual = fs.readFileSync(filename);
  assert.equal(crypto.createHash('sha256').update(actual).digest('hex'), expectedSha);
  const before = fs.statSync(filename);
  const child = spawnSync(process.execPath, [
    path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect', filename
  ], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.error, undefined, String(child.error));
  assert.equal(child.status, 0, child.stderr);
  const index = JSON.parse(child.stdout);
  assert.equal(index.source.requestedPath, path.resolve(filename));
  assert.equal(index.source.byteLength, 354);
  assert.equal(index.source.sha256, expectedSha);
  assert.equal(index.source.revision, 'unknown');
  assert.equal(index.parser.exactVersion, '14.3.3');
  assert.equal(index.linkOccurrenceCount, 0);
  assert.equal(index.coverage.allDocumentReferencesEnumerated, false);
  assert.equal(index.coverage.unresolvedReferenceCandidatesEvaluated, false);
  assert.equal(index.coverage.externalSourcesAcquired, false);
  assert.equal(index.coverage.sourceWriterInvoked, false);
  assert.deepEqual(fs.readFileSync(filename), actual);
  assert.equal(fs.statSync(filename).mtimeMs, before.mtimeMs);
});


test('one-file local runner is opt-in and syntactically valid', () => {
  const helper = path.resolve(__dirname, '../scripts/sui-sho-onefile-p0.cjs');
  const check = spawnSync(process.execPath, ['--check', helper], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(check.status, 0, check.stderr);
  for (const args of [[], ['--sui-frontend', 'relative-not-absolute']]) {
    const denied = spawnSync(process.execPath, [helper, ...args], {
      encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(denied.status, 2, denied.stderr);
    assert.match(denied.stderr, /Usage: node scripts\/sui-sho-onefile-p0\.cjs/);
    assert.equal(denied.stdout, '');
  }
});

test('synthetic checkout cannot impersonate the pinned SUI Producer', () => {
  const helper = path.resolve(__dirname, '../scripts/sui-sho-onefile-p0.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-sui-imposter-'));
  const frontend = path.join(tmp, '03_Implement', 'frontend');
  const producerTest = path.join(frontend, 'src', 'export',
    'context_projection_markdown_handoff.test.ts');
  const fakeVitest = path.join(frontend, 'node_modules', 'vitest', 'vitest.mjs');
  const marker = path.join(tmp, 'fake-producer-ran.txt');
  try {
    fs.mkdirSync(path.dirname(producerTest), { recursive: true });
    fs.mkdirSync(path.dirname(fakeVitest), { recursive: true });
    fs.writeFileSync(producerTest, '// Synthetic checkout, not the real SUI Producer.\n');
    fs.writeFileSync(fakeVitest,
      'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "ran");\n');

    const git = (argv) => spawnSync('git', argv, {
      cwd: tmp, encoding: 'utf8', timeout: 10_000,
    });
    for (const command of [
      ['init', '-q'],
      ['add', '03_Implement/frontend/src/export/context_projection_markdown_handoff.test.ts'],
      ['-c', 'user.name=SHO CI', '-c', 'user.email=sho-ci@example.invalid',
        'commit', '-q', '-m', 'synthetic imposter checkout'],
    ]) {
      const done = git(command);
      assert.equal(done.error, undefined, String(done.error));
      assert.equal(done.status, 0, done.stderr);
    }

    const result = spawnSync(process.execPath,
      [helper, '--sui-frontend', frontend], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8', timeout: 15_000,
      });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /SUI Producer HEAD is not the independently pinned P0 commit|SUI frontend path does not match the checked-out repository layout/,
      'either independent pre-execution provenance gate must reject an imposter checkout');
    assert.equal(result.stdout, '');
    assert.equal(fs.existsSync(marker), false,
      'a synthetic or stale SUI checkout must be rejected before Producer execution');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
