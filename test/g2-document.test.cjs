'use strict';
// SHO G2 document session acceptance tests.
//
// Independent expectations are written out as explicit byte concatenations or
// explicit literal strings. The implementation's own receipt is never used to
// build the expectation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  openDocument, DocumentError, sha256Hex, MAX_DOCUMENT_BYTES
} = require('../src/g2-document.cjs');

const utf8 = str => Buffer.from(str, 'utf8');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function setup(t, raw) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-doc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, raw);
  return { root, doc };
}

// A raw draft with everything the first cut must not "fix": BOM, mixed
// newline styles, an undefined reference, an HTML comment, an unknown fence,
// multibyte text and no final newline.
function rawDraft() {
  return Buffer.concat([
    BOM,
    utf8('# 起草\r\n\r\n'),
    utf8('<!-- 執筆メモ: 未整理 -->\n'),
    utf8('- [A](a.md) and [missing][no-ref]\r\n'),
    utf8('- 日本語と🐻の行\n'),
    utf8('```graphviz\n'),
    utf8('digraph { a -> b }\n'),
    utf8('```\r\n'),
    utf8('- 同URLの別掲載 [A](a.md)')
  ]);
}

function countingIo(extra = {}) {
  const opened = [];
  const writes = [];
  const io = {
    ...fs,
    constants: fs.constants,
    openSync(file, flags, ...rest) {
      opened.push({ file: String(file), flags });
      return fs.openSync(file, flags, ...rest);
    },
    writeSync(fd, buffer, offset, length, position) {
      writes.push({ bytes: length });
      return fs.writeSync(fd, buffer, offset, length, position);
    }
  };
  return { io, opened, writes, ...extra };
}

test('D01 open -> edit -> save -> close -> reopen keeps the author bytes exact', t => {
  const raw = rawDraft();
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.equal(session.disk.bomPresent, true);
  assert.equal(session.disk.eol.mixed, true);
  assert.equal(session.disk.eol.crlf, 4);
  assert.equal(session.disk.eol.lf, 4);
  assert.equal(session.disk.eol.trailingNewline, false);
  assert.equal(session.textMode, 'utf-8-exact');
  assert.equal(session.isDirty(), false);
  assert.equal(session.disk.revision, 'unknown');

  const edit = session.replaceText({
    oldText: '日本語と🐻の行', newText: '日本語と熊の行'
  });
  assert.equal(edit.occurrenceCount, 1);
  assert.equal(session.isDirty(), true);
  assert.equal(session.bufferGeneration, 1);

  const replaced = utf8('日本語と🐻の行');
  const at = raw.indexOf(replaced);
  assert.equal(at >= 0, true);
  const expected = Buffer.concat([
    raw.subarray(0, at), utf8('日本語と熊の行'), raw.subarray(at + replaced.length)
  ]);
  assert.equal(session.getBytes().equals(expected), true);

  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.reason, 'explicit-save');
  assert.equal(receipt.effect, 'source-file-replaced');
  assert.equal(receipt.readbackVerified, true);
  assert.equal(receipt.writeCount, 1);
  assert.equal(receipt.revision, 'unknown');
  assert.equal(receipt.candidate.sha256, sha256Hex(expected));
  assert.equal(fs.readFileSync(doc).equals(expected), true);

  const closed = session.close();
  assert.equal(closed.dirtyAtClose, false);
  assert.equal(closed.savedSha256, sha256Hex(expected));
  assert.throws(() => session.getText(), { code: 'document-closed' });

  const reopened = openDocument({ path: doc });
  assert.equal(reopened.disk.sha256, sha256Hex(expected));
  assert.equal(reopened.disk.byteLength, expected.length);
  assert.equal(reopened.disk.bomPresent, true);
  assert.equal(reopened.disk.eol.mixed, true);
  assert.equal(reopened.disk.eol.trailingNewline, false);
  assert.equal(reopened.getText().includes('熊の行'), true);
  assert.equal(reopened.getText().includes('🐻'), false);
  reopened.close();
});

test('D02 no-change save performs zero physical writes and leaves the file untouched', t => {
  const raw = rawDraft();
  const { doc, root } = setup(t, raw);
  const before = fs.statSync(doc);
  const { io, writes, opened } = countingIo();
  const session = openDocument({ path: doc, io });
  const receipt = session.save({ reason: 'no-change' });
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.reason, 'no-change');
  assert.equal(receipt.effect, 'no-physical-write');
  assert.equal(receipt.writeCount, 0);
  assert.equal(writes.length, 0);
  assert.equal(opened.filter(x => x.flags !== fs.constants.O_RDONLY &&
    x.flags !== (fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)).length, 0);
  assert.deepEqual(fs.readdirSync(root).sort(), ['note.md']);
  const after = fs.statSync(doc);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.size, before.size);
  session.close();
});

test('D02a one session saves twice, then rejects an external edit', t => {
  const raw = Buffer.concat([BOM, utf8('A\r\n🐻\n末尾')]);
  const b = Buffer.concat([BOM, utf8('BB\r\n🐻\n末尾')]);
  const c = Buffer.concat([BOM, utf8('CCC\r\n🐻\n末尾')]);
  const { doc, root } = setup(t, raw);
  const { io, writes } = countingIo();
  const session = openDocument({ path: doc, io });
  session.replaceText({ oldText: 'A', newText: 'BB' });
  const first = session.save();
  assert.equal(first.status, 'saved');
  assert.equal(first.base.sha256, sha256Hex(raw));
  assert.equal(first.writeBytes, b.length);
  assert.equal(first.createdFiles.length, 1);
  assert.deepEqual(fs.readFileSync(doc), b);
  assert.deepEqual(session.getBaseBytes(), b);
  assert.equal(session.disk.sha256, sha256Hex(b));
  assert.deepEqual(session.disk.fileIdentity, first.publishedFileIdentity);
  assert.equal(session.bufferGeneration, 1);
  assert.equal(session.isDirty(), false);
  const writesBefore = writes.length;
  const noop = session.save();
  assert.equal(noop.status, 'saved');
  assert.equal(noop.effect, 'no-physical-write');
  assert.equal(noop.writeCount, 0);
  assert.deepEqual(noop.createdFiles, []);
  assert.equal(writes.length, writesBefore);
  assert.deepEqual(fs.readdirSync(root), ['note.md']);
  session.replaceText({ oldText: 'BB', newText: 'CCC' });
  assert.equal(session.isDirty(), true);
  assert.deepEqual(session.previewChanges().blocks[0].removedLines, ['\uFEFFBB\r']);
  const second = session.save();
  assert.equal(second.status, 'saved');
  assert.equal(second.base.sha256, sha256Hex(b));
  assert.equal(second.writeBytes, c.length);
  assert.equal(second.createdFiles.length, 1);
  assert.deepEqual(fs.readFileSync(doc), c);
  assert.deepEqual(session.getBaseBytes(), c);
  assert.equal(session.bufferGeneration, 2);
  assert.equal(session.isDirty(), false);
  assert.equal(session.disk.eol.crlf, 1);
  assert.equal(session.disk.eol.lf, 1);
  assert.equal(session.disk.revision, 'unknown');

  const external = utf8('external D');
  fs.writeFileSync(doc, external);
  session.replaceText({ oldText: 'CCC', newText: 'mine' });
  const pending = session.getBytes();
  const conflict = session.save();
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.writeCount, 0);
  assert.deepEqual(fs.readFileSync(doc), external);
  assert.deepEqual(session.getBaseBytes(), c);
  assert.deepEqual(session.getBytes(), pending);
  assert.equal(session.isDirty(), true);
  session.close();
});

test('D02b Save As does not advance the original document base', t => {
  const raw = utf8('A');
  const { doc, root } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'A', newText: 'B' });
  const draft = path.join(root, 'draft.md');
  assert.equal(session.saveDraftAs({ draftPath: draft }).status, 'saved');
  assert.deepEqual(fs.readFileSync(draft), utf8('B'));
  assert.deepEqual(fs.readFileSync(doc), raw);
  assert.deepEqual(session.getBaseBytes(), raw);
  assert.equal(session.isDirty(), true);
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(session.getBaseBytes(), utf8('B'));
  session.close();
});

test('D02c unverified publication does not advance the saved base', t => {
  const raw = utf8('A');
  const { doc } = setup(t, raw);
  let failReadback = false;
  let renamed = false;
  const io = {
    ...fs,
    constants: fs.constants,
    renameSync(from, to) {
      fs.renameSync(from, to);
      renamed = true;
    },
    openSync(file, flags, ...rest) {
      if (failReadback && renamed && path.resolve(String(file)) === path.resolve(doc) &&
          typeof flags === 'number') {
        const error = new Error('injected published readback failure');
        error.code = 'EIO';
        throw error;
      }
      return fs.openSync(file, flags, ...rest);
    }
  };
  const session = openDocument({ path: doc, io });
  session.replaceText({ oldText: 'A', newText: 'B' });
  assert.equal(session.save().status, 'saved');
  session.replaceText({ oldText: 'B', newText: 'C' });
  renamed = false;
  failReadback = true;
  const uncertain = session.save();
  assert.equal(uncertain.status, 'needs-reconciliation');
  assert.equal(uncertain.failedStage, 'published-readback');
  assert.equal(uncertain.base.sha256, sha256Hex(utf8('B')));
  assert.deepEqual(session.getBaseBytes(), utf8('B'));
  assert.deepEqual(session.getBytes(), utf8('C'));
  assert.equal(session.saved.sha256, sha256Hex(utf8('B')));
  assert.equal(session.isDirty(), true);
  assert.equal(session.bufferGeneration, 2);
  assert.deepEqual(fs.readFileSync(doc), utf8('C'));
  failReadback = false;
  const retry = session.save();
  assert.equal(retry.status, 'conflict');
  assert.equal(retry.writeCount, 0);
  assert.deepEqual(session.getBaseBytes(), utf8('B'));
  session.close();
});

test('D03 external editor change between open and save is a conflict with no write', t => {
  const raw = rawDraft();
  const { doc, root } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '同URLの別掲載', newText: '同URLの三掲載' });
  // A second editor rewrites the document on disk.
  fs.writeFileSync(doc, utf8('# 外部エディターの変更\n'));
  const external = fs.readFileSync(doc);
  const { io, writes } = countingIo();
  const receipt = session.save({ reason: 'after-external-change' });
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'source-changed-since-open');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(writes.length, 0);
  assert.equal(fs.readFileSync(doc).equals(external), true);
  assert.deepEqual(fs.readdirSync(root).sort(), ['note.md']);
  // The dirty buffer survives the refused save.
  assert.equal(session.isDirty(), true);
  assert.equal(session.getText().includes('三掲載'), true);
  session.close();
});

test('D04 A-B-A rewrite of the same file is not detected and is not claimed as history', t => {
  const raw = rawDraft();
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const before = fs.readFileSync(doc);
  // Same inode: change and change back before the save re-reads it.
  fs.writeFileSync(doc, utf8('transient external edit'));
  assert.equal(fs.readFileSync(doc).equals(before), false);
  fs.writeFileSync(doc, before);
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.revision, 'unknown');
  assert.equal(receipt.coverage.abaRewriteDetected, false);
  assert.equal(receipt.coverage.storageVersionFenceProvided, false);
  session.close();
});

test('D05 same bytes under a different file identity is refused before any write', t => {
  const raw = rawDraft();
  const { doc, root } = setup(t, raw);
  const session = openDocument({ path: doc });
  const openedIdentity = session.disk.fileIdentity;
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  // The path now names a different regular file with identical bytes.
  const replacement = path.join(root, 'replacement.md');
  fs.renameSync(doc, replacement);
  fs.copyFileSync(replacement, doc);
  const current = fs.statSync(doc, { bigint: true });
  // Identity fields are carried as strings so that Windows inode numbers,
  // which exceed Number.MAX_SAFE_INTEGER, stay exact.
  const distinguishable = openedIdentity !== null &&
    openedIdentity.dev === current.dev.toString() &&
    openedIdentity.ino !== current.ino.toString();
  if (!distinguishable) {
    session.close();
    t.skip('This filesystem does not expose distinguishable stable dev/ino for this case');
    return;
  }
  const receipt = session.save();
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'source-file-identity-changed');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  assert.equal(fs.readFileSync(replacement).equals(raw), true);
  session.close();
});

test('D06 partial write keeps the candidate for reconciliation and never deletes it', t => {
  const raw = rawDraft();
  const { doc, root } = setup(t, raw);
  let writes = 0;
  const io = {
    ...fs,
    constants: fs.constants,
    writeSync(fd, buffer, offset, length, position) {
      writes += 1;
      if (writes === 1) {
        return fs.writeSync(fd, buffer, offset, Math.min(length, 11), position);
      }
      const error = new Error('injected partial write failure');
      error.code = 'EIO';
      throw error;
    }
  };
  const session = openDocument({ path: doc, io });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const expected = session.getBytes();
  const receipt = session.save();
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'io-failed');
  assert.equal(receipt.effect, 'candidate-file-may-exist');
  assert.equal(receipt.errorCode, 'EIO');
  assert.equal(receipt.failedStage, 'write');
  assert.equal(typeof receipt.candidatePath, 'string');
  assert.equal(fs.existsSync(receipt.candidatePath), true);
  assert.equal(fs.readFileSync(receipt.candidatePath).length, 11);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  assert.equal(expected.length > 11, true);
  // No silent cleanup, retry or promotion of the partial file.
  const names = fs.readdirSync(root).sort();
  assert.equal(names.includes(path.basename(receipt.candidatePath)), true);
  assert.equal(names.includes('note.md'), true);
  session.close();
});

test('D07 failed rename keeps the candidate and leaves the source document intact', t => {
  const raw = rawDraft();
  const { doc } = setup(t, raw);
  const io = {
    ...fs,
    constants: fs.constants,
    renameSync(from, to) {
      const error = new Error('injected rename failure');
      error.code = 'EACCES';
      throw error;
    }
  };
  const failing = openDocument({ path: doc, io });
  failing.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const receipt = failing.save();
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'io-failed');
  assert.equal(receipt.failedStage, 'publish-rename');
  assert.equal(receipt.errorCode, 'EACCES');
  assert.equal(fs.existsSync(receipt.candidatePath), true);
  assert.equal(fs.readFileSync(receipt.candidatePath).equals(failing.getBytes()), true);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  failing.close();
});

test('D08 candidate readback mismatch stops publication', t => {
  const raw = rawDraft();
  const { doc } = setup(t, raw);
  let tempOpens = 0;
  const io = {
    ...fs,
    constants: fs.constants,
    openSync(file, flags, ...rest) {
      const fd = fs.openSync(file, flags, ...rest);
      if (String(file).includes('.sho-tmp-')) {
        tempOpens += 1;
        // The independent candidate readback is the second open of that path.
        if (tempOpens === 2) fs.writeFileSync(file, utf8('tampered candidate'));
      }
      return fd;
    }
  };
  const session = openDocument({ path: doc, io });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const receipt = session.save();
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'candidate-readback-mismatch');
  assert.equal(receipt.effect, 'candidate-file-may-exist');
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  assert.equal(fs.readFileSync(receipt.candidatePath, 'utf8'), 'tampered candidate');
  session.close();
});

test('D09 a deleted reference target never blocks saving the working document', t => {
  const raw = Buffer.concat([
    utf8('# 参照\r\n\r\n- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]\r\n'),
    utf8('- リンク: [原本](source/original.md)\r\n')
  ]);
  const { doc, root } = setup(t, raw);
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'original.md'), utf8('原本'));
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'リンク:', newText: '参照リンク:' });
  // Both reference targets disappear before the save.
  fs.rmSync(source, { recursive: true, force: true });
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(fs.readFileSync(doc).toString('utf8').includes('参照リンク:'), true);
  session.close();
});

test('D10 open, edit and save never open a reference target', t => {
  const raw = Buffer.concat([
    utf8('# 参照\r\n\r\n- 表: ![[./data/requirements.csv#Sheet1|A1:G5]]\r\n'),
    utf8('- リンク: [原本](source/original.md)\r\n'),
    utf8('- 外部: [仕様](https://example.org/spec)\r\n')
  ]);
  const { doc, root } = setup(t, raw);
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'original.md'), utf8('原本'));
  const { io, opened } = countingIo();
  const session = openDocument({ path: doc, io });
  session.replaceText({ oldText: '表:', newText: '参照表:' });
  session.replaceText({ oldText: '外部:', newText: '外部リンク:' });
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  const touched = opened.map(x => x.file);
  assert.equal(touched.includes(path.join(source, 'original.md')), false);
  assert.equal(touched.some(f => f.includes('requirements.csv')), false);
  assert.equal(touched.some(f => f.includes('example.org')), false);
  session.close();
});

test('D11 BOM survives an edit and the editor BOM view is explicit', t => {
  const raw = Buffer.concat([BOM, utf8('# 題\r\n\r\n本文\r\n')]);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.equal(session.disk.bomOffsetBytes, 3);
  const expected = Buffer.concat([BOM, utf8('# 題\r\n\r\n追記本文\r\n')]);
  // The editor view keeps the BOM code point, so '本' is UTF-16 index 8.
  session.splice({ startUtf16: 8, endUtf16: 8, text: '追記' });
  assert.equal(session.getBytes().equals(expected), true);
  session.save();
  assert.equal(fs.readFileSync(doc).equals(expected), true);

  const stripped = openDocument({ path: doc });
  // strip-one maps an editor that does not display the BOM: the same document
  // bytes, a view without the BOM code point, and its own UTF-16 offsets.
  const expectedStripped = Buffer.concat([BOM, utf8('# 題\r\n\r\n追記->本文\r\n')]);
  stripped.splice({
    startUtf16: 9, endUtf16: 9, text: '->', bomView: 'strip-one'
  });
  assert.equal(stripped.getBytes().equals(expectedStripped), true);
  stripped.close();

  const noBomRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-nobom-'));
  t.after(() => fs.rmSync(noBomRoot, { recursive: true, force: true }));
  const noBom = path.join(noBomRoot, 'plain.md');
  fs.writeFileSync(noBom, utf8('plain\n'));
  assert.throws(() => openDocument({ path: noBom }).splice({
    startUtf16: 0, endUtf16: 0, text: 'x', bomView: 'strip-one'
  }), { code: 'invalid-bom-profile' });
});

test('D12 mixed newline styles and a missing final newline are not normalized', t => {
  const raw = utf8('a\r\nb\nc\rd');
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'b', newText: 'B' });
  const expected = utf8('a\r\nB\nc\rd');
  assert.equal(session.getBytes().equals(expected), true);
  session.save();
  assert.equal(fs.readFileSync(doc).equals(expected), true);
  assert.equal(fs.readFileSync(doc).toString('utf8').endsWith('d'), true);
  session.close();
});

test('D13 non UTF-8 documents stay editable as raw byte spans only', t => {
  const raw = Buffer.concat([utf8('ok\n'), Buffer.from([0xff, 0xfe, 0x00]), utf8('tail')]);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.equal(session.textMode, 'raw-bytes-only');
  assert.equal(session.disk.utf8Strict, false);
  assert.throws(() => session.getText(), { code: 'text-view-unavailable' });
  session.spliceBytes({
    startByte: 3, endByte: 6, bytes: Buffer.from([0x80]), expectedBytes: raw.subarray(3, 6)
  });
  const expected = Buffer.concat([utf8('ok\n'), Buffer.from([0x80]), utf8('tail')]);
  assert.equal(session.getBytes().equals(expected), true);
  session.save();
  assert.equal(fs.readFileSync(doc).equals(expected), true);
  session.close();
});

test('D14 ambiguous and missing text fragments are refused, never guessed', t => {
  const raw = utf8('- [A](x)\r\n- [A](x)\r\n');
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.throws(() => session.replaceText({ oldText: '[A](x)', newText: '[B](y)' }),
    { code: 'ambiguous-occurrence' });
  assert.throws(() => session.replaceText({ oldText: 'nope', newText: 'x' }),
    { code: 'fragment-not-found' });
  assert.throws(() => session.replaceText({ oldText: '[A](x)', newText: '[B](y)', occurrence: 3 }),
    { code: 'invalid-occurrence' });
  session.replaceText({ oldText: '[A](x)', newText: '[B](y)', occurrence: 2 });
  const expected = utf8('- [A](x)\r\n- [B](y)\r\n');
  assert.equal(session.getBytes().equals(expected), true);
  session.save();
  assert.equal(fs.readFileSync(doc).equals(expected), true);
  session.close();
});

test('D15 a selection that bisects a surrogate pair is rejected', t => {
  const raw = utf8('🐻a');
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.throws(() => session.splice({ startUtf16: 0, endUtf16: 1, text: 'x' }),
    { code: 'split-surrogate' });
  assert.equal(session.getBytes().equals(raw), true);
  session.close();
});

test('D15a negative UTF-16 offsets never change the editing buffer or disk', t => {
  const raw = Buffer.concat([BOM, utf8('A🐻Z')]);
  const { doc, root } = setup(t, raw);
  const { io, writes } = countingIo();
  const session = openDocument({ path: doc, io });
  for (const bomView of ['preserve', 'strip-one']) {
    for (const [startUtf16, endUtf16] of [[-1, -1], [-99, -99], [-1, 0]]) {
      assert.throws(() => session.splice({
        startUtf16, endUtf16, text: 'x', bomView
      }), { code: 'invalid-span' });
      assert.deepEqual(session.getBytes(), raw);
      assert.equal(session.bufferGeneration, 0);
      assert.equal(session.isDirty(), false);
      assert.deepEqual(fs.readFileSync(doc), raw);
      assert.deepEqual(fs.readdirSync(root), ['note.md']);
      assert.equal(writes.length, 0);
    }
  }
  // Legitimate boundaries remain usable in either explicitly selected view.
  session.splice({ startUtf16: 0, endUtf16: 0, text: '前', bomView: 'strip-one' });
  session.splice({ startUtf16: 6, endUtf16: 6, text: '後', bomView: 'preserve' });
  assert.deepEqual(session.getBytes(), Buffer.concat([BOM, utf8('前A🐻Z後')]));
  assert.equal(session.bufferGeneration, 2);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.close();
});

test('D15b negative positions in an empty document are refused; zero is valid', t => {
  const { doc } = setup(t, Buffer.alloc(0));
  const session = openDocument({ path: doc });
  assert.throws(() => session.splice({ startUtf16: -1, endUtf16: -1, text: 'x' }),
    { code: 'invalid-span' });
  assert.equal(session.bufferGeneration, 0);
  assert.equal(session.isDirty(), false);
  assert.deepEqual(session.getBytes(), Buffer.alloc(0));
  session.splice({ startUtf16: 0, endUtf16: 0, text: 'x' });
  assert.deepEqual(session.getBytes(), utf8('x'));
  assert.equal(session.bufferGeneration, 1);
  assert.deepEqual(fs.readFileSync(doc), Buffer.alloc(0));
  session.close();
});

test('D21 captured edit changes only the selected block and not its example', t => {
  const prefix = Buffer.concat([BOM, utf8('# 検査🔎\r\n\r\n```markdown\r\n| no |\r\n```\r\n\r\n```tei-table\r\n| ')]);
  const suffix = utf8(' |\r\n```\r\n\r\n```unknown\n保留\n');
  const raw = Buffer.concat([prefix, utf8('no'), suffix]);
  const expected = Buffer.concat([prefix, utf8('yes'), suffix]);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  const captured = session.captureEditBuffer();
  assert.deepEqual(captured.bytes, raw);
  assert.equal(captured.basis.bufferSha256, sha256Hex(raw));
  captured.bytes.fill(0);
  assert.deepEqual(session.getBytes(), raw);
  const patch = {
    basis: captured.basis, startByte: prefix.length, endByte: prefix.length + 2,
    expectedBytes: utf8('no'), bytes: utf8('yes')
  };
  const result = session.applyCapturedEdit(patch);
  assert.equal(result.effect, 'buffer-only');
  assert.equal(result.bufferGeneration, 1);
  assert.deepEqual(session.getBytes(), expected);
  assert.deepEqual(fs.readFileSync(doc), raw);
  assert.throws(() => session.applyCapturedEdit(patch), { code: 'stale-edit-basis' });
  assert.deepEqual(session.getBytes(), expected);
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(fs.readFileSync(doc), expected);
  session.close();
});

test('D22 unchanged target bytes and A-B-A do not revive a captured edit', t => {
  const raw = utf8('```tei-table\n| no |\n```\n');
  const changed = utf8('```txt-table\n| no |\n```\n');
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  const { basis } = session.captureEditBuffer();
  const patch = { basis, startByte: 15, endByte: 17,
    bytes: utf8('yes'), expectedBytes: utf8('no') };
  assert.deepEqual(raw.subarray(15, 17), utf8('no'));
  session.replaceText({ oldText: 'tei-table', newText: 'txt-table' });
  assert.deepEqual(session.getBytes(), changed);
  assert.deepEqual(changed.subarray(15, 17), utf8('no'));
  assert.throws(() => session.applyCapturedEdit(patch), { code: 'stale-edit-basis' });
  assert.deepEqual(session.getBytes(), changed);
  assert.equal(session.bufferGeneration, 1);
  session.replaceText({ oldText: 'txt-table', newText: 'tei-table' });
  assert.deepEqual(session.getBytes(), raw);
  assert.equal(session.isDirty(), false);
  assert.equal(session.bufferGeneration, 2);
  assert.throws(() => session.applyCapturedEdit(patch), { code: 'stale-edit-basis' });
  assert.equal(session.bufferGeneration, 2);
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.close();
});

test('D23 capture from another session or a mismatched fragment is rejected', t => {
  const raw = utf8('no');
  const { doc, root } = setup(t, raw);
  const other = path.join(root, 'other.md');
  fs.writeFileSync(other, raw);
  const first = openDocument({ path: doc });
  const second = openDocument({ path: other });
  const reopened = openDocument({ path: doc });
  const patch = { basis: first.captureEditBuffer().basis,
    startByte: 0, endByte: 2, bytes: utf8('yes'), expectedBytes: raw };
  for (const session of [second, reopened]) {
    assert.throws(() => session.applyCapturedEdit(patch), { code: 'stale-edit-basis' });
    assert.equal(session.bufferGeneration, 0);
    assert.deepEqual(session.getBytes(), raw);
    session.close();
  }
  assert.throws(() => first.applyCapturedEdit({ ...patch, expectedBytes: utf8('xx') }),
    { code: 'fragment-mismatch' });
  assert.throws(() => first.applyCapturedEdit({ ...patch, expectedBytes: null }),
    { code: 'invalid-edit-basis' });
  assert.deepEqual(first.getBytes(), raw);
  assert.equal(first.bufferGeneration, 0);
  assert.equal(first.isDirty(), false);
  assert.deepEqual(fs.readFileSync(doc), raw);
  assert.deepEqual(fs.readFileSync(other), raw);
  first.close();
  assert.throws(() => first.applyCapturedEdit(patch), { code: 'document-closed' });
});

test('D24 buffer basis remains current after a verified save without editing', t => {
  const { doc } = setup(t, utf8('A'));
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'A', newText: 'B' });
  const { basis } = session.captureEditBuffer();
  assert.equal(session.save().status, 'saved');
  assert.equal(session.bufferGeneration, 1);
  session.applyCapturedEdit({ basis, startByte: 0, endByte: 1,
    bytes: utf8('C'), expectedBytes: utf8('B') });
  assert.deepEqual(session.getBytes(), utf8('C'));
  assert.deepEqual(fs.readFileSync(doc), utf8('B'));
  assert.deepEqual(session.getBaseBytes(), utf8('B'));
  assert.equal(session.bufferGeneration, 2);
  assert.equal(session.isDirty(), true);
  session.close();
});

test('D25 deferred diagnostics use the same read-only buffer currency check', async t => {
  const { doc } = setup(t, utf8('A'));
  const session = openDocument({ path: doc });
  const other = openDocument({ path: doc });
  const old = session.captureEditBuffer();
  let deliver;
  const pending = new Promise(resolve => { deliver = resolve; });
  const result = pending.then(() => session.checkEditBufferBasis(old.basis));
  assert.equal(session.checkEditBufferBasis(old.basis), 'current');
  assert.equal(other.checkEditBufferBasis(old.basis), 'stale');
  assert.equal(session.checkEditBufferBasis(null), 'invalid');
  assert.equal(session.checkEditBufferBasis({ ...old.basis, bufferSha256: '0'.repeat(64) }), 'stale');
  session.replaceText({ oldText: 'A', newText: 'B' });
  session.undo();
  assert.deepEqual(session.getBytes(), utf8('A'));
  deliver();
  assert.equal(await result, 'stale');
  const current = session.captureEditBuffer().basis;
  assert.equal(session.checkEditBufferBasis(current), 'current');
  assert.equal(session.bufferGeneration, 2);
  assert.equal(session.isDirty(), false);
  assert.deepEqual(fs.readFileSync(doc), utf8('A'));
  other.close();
  session.close();
  assert.equal(session.checkEditBufferBasis(current), 'closed');
});

test('D26 undo and redo share raw and captured edit history across a verified save', t => {
  const raw = Buffer.concat([BOM, utf8('A🐻\r\n| no |\n')]);
  const b = Buffer.concat([BOM, utf8('B🐻\r\n| no |\n')]);
  const c = Buffer.concat([BOM, utf8('B🐻\r\n| yes |\n')]);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  const start = Buffer.concat([BOM, utf8('B🐻\r\n| ')]).length;
  assert.equal(session.undo(), null);
  session.splice({ startUtf16: 1, endUtf16: 2, text: 'B' });
  const captured = session.captureEditBuffer();
  session.applyCapturedEdit({ basis: captured.basis, startByte: start, endByte: start + 2,
    bytes: utf8('yes'), expectedBytes: utf8('no') });
  assert.deepEqual(session.getBytes(), c);
  assert.equal(session.getEditHistoryState().undoCount, 2);
  assert.equal(session.getEditHistoryState().retainedBytes, 7);
  assert.equal(session.save().status, 'saved');
  const savedBasis = session.captureEditBuffer().basis;
  assert.equal(session.undo().historyAction, 'undo');
  assert.deepEqual(session.getBytes(), b);
  assert.equal(session.isDirty(), true);
  assert.equal(session.checkEditBufferBasis(savedBasis), 'stale');
  assert.equal(session.undo().historyAction, 'undo');
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), c);
  assert.equal(session.undo(), null);
  assert.equal(session.redo().historyAction, 'redo');
  assert.deepEqual(session.getBytes(), b);
  assert.equal(session.redo().historyAction, 'redo');
  assert.deepEqual(session.getBytes(), c);
  assert.equal(session.isDirty(), false);
  assert.equal(session.bufferGeneration, 6);
  assert.equal(session.checkEditBufferBasis(savedBasis), 'stale');
  assert.equal(session.redo(), null);
  assert.equal(session.save().effect, 'no-physical-write');
  assert.equal(session.getEditHistoryState().retainedBytes, 7);
  session.undo();
  assert.equal(session.save().status, 'saved');
  assert.deepEqual(fs.readFileSync(doc), b);
  assert.equal(session.redo().historyAction, 'redo');
  assert.deepEqual(session.getBytes(), c);
  assert.equal(session.isDirty(), true);
  assert.deepEqual(fs.readFileSync(doc), b);
  session.close();
});

test('D27 new changes discard redo, but rejected and byte-identical edits do not', t => {
  const { doc } = setup(t, utf8('A'));
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'A', newText: 'BB' });
  session.undo();
  const before = session.getEditHistoryState();
  assert.equal(before.redoCount, 1);
  assert.throws(() => session.spliceBytes({ startByte: 0, endByte: 1,
    bytes: utf8('X'), expectedBytes: utf8('Z') }), { code: 'fragment-mismatch' });
  assert.deepEqual(session.getEditHistoryState(), before);
  session.spliceBytes({ startByte: 0, endByte: 1, bytes: utf8('A') });
  assert.deepEqual(session.getEditHistoryState(), before);
  session.replaceText({ oldText: 'A', newText: 'C' });
  assert.equal(session.redo(), null);
  assert.equal(session.getEditHistoryState().retainedBytes, 2);
  session.undo();
  assert.deepEqual(session.getBytes(), utf8('A'));
  assert.deepEqual(fs.readFileSync(doc), utf8('A'));
  session.close();
});

test('D28 local history bounds retain only a contiguous reversible suffix', t => {
  const { doc } = setup(t, Buffer.alloc(0));
  const session = openDocument({ path: doc });
  for (let i = 0; i < 130; i++) {
    session.spliceBytes({ startByte: i, endByte: i, bytes: utf8('x') });
  }
  const state = session.getEditHistoryState();
  assert.equal(state.undoCount, 128);
  assert.equal(state.retainedBytes, 128);
  assert.equal(state.truncated, true);
  for (let i = 0; i < 128; i++) assert.equal(session.undo().historyAction, 'undo');
  assert.deepEqual(session.getBytes(), utf8('xx'));
  assert.equal(session.undo(), null);
  assert.equal(session.getEditHistoryState().redoCount, 128);
  assert.deepEqual(fs.readFileSync(doc), Buffer.alloc(0));
  session.close();
});

test('D29 history byte budget cannot skip an oversized change and undo older offsets', t => {
  const raw = Buffer.alloc(3 * 1024 * 1024, 0x61);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc, maxBytes: raw.length });
  session.spliceBytes({ startByte: 0, endByte: 1, bytes: utf8('b') });
  const replacement = Buffer.alloc(raw.length, 0x63);
  session.spliceBytes({ startByte: 0, endByte: raw.length, bytes: replacement });
  assert.equal(session.getEditHistoryState().undoCount, 0);
  assert.equal(session.getEditHistoryState().retainedBytes, 0);
  assert.equal(session.getEditHistoryState().truncated, true);
  assert.equal(session.undo(), null);
  assert.deepEqual(session.getBytes(), replacement);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.close();
});

test('D30 raw-byte undo and redo preserve invalid UTF-8 exactly', t => {
  const raw = Buffer.from([0xff, 0x00, 0xfe]);
  const changed = Buffer.from([0xff, 0x80, 0x81, 0xfe]);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  const replacement = Buffer.from([0x80, 0x81]);
  session.spliceBytes({ startByte: 1, endByte: 2, bytes: replacement });
  replacement.fill(0);
  assert.deepEqual(session.getBytes(), changed);
  session.undo();
  assert.deepEqual(session.getBytes(), raw);
  assert.equal(session.isDirty(), false);
  session.redo();
  assert.deepEqual(session.getBytes(), changed);
  assert.equal(session.isDirty(), true);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.close();
});

test('D31 invalid UTF-16 replacements never become silent U+FFFD edits', t => {
  const raw = Buffer.concat([BOM, utf8('A🐻\r\n末尾')]);
  const { doc, root } = setup(t, raw);
  const { io, writes } = countingIo();
  const session = openDocument({ path: doc, io });
  const captured = session.captureEditBuffer();
  const history = session.getEditHistoryState();
  for (const invalid of ['\uD800', '\uDC00', 'x\uD800y', '\uDC00\uD800']) {
    assert.throws(() => session.splice({ startUtf16: 1, endUtf16: 2, text: invalid }),
      { code: 'non-roundtrippable-edit' });
    assert.throws(() => session.replaceText({ oldText: 'A', newText: invalid }),
      { code: 'non-roundtrippable-edit' });
    assert.deepEqual(session.getBytes(), raw);
    assert.equal(session.bufferGeneration, 0);
    assert.equal(session.checkEditBufferBasis(captured.basis), 'current');
    assert.deepEqual(session.getEditHistoryState(), history);
    assert.equal(session.isDirty(), false);
    assert.deepEqual(fs.readFileSync(doc), raw);
    assert.equal(writes.length, 0);
    assert.deepEqual(fs.readdirSync(root), ['note.md']);
  }
  // A complete supplementary scalar and an intentionally typed replacement
  // character are valid input. Neither is automatically normalized away.
  session.splice({ startUtf16: 0, endUtf16: 1, bomView: 'strip-one', text: '🔎\uFFFD' });
  const expected = Buffer.concat([BOM, utf8('🔎\uFFFD🐻\r\n末尾')]);
  assert.deepEqual(session.getBytes(), expected);
  assert.equal(session.getEditHistoryState().undoCount, 1);
  session.undo();
  assert.deepEqual(session.getBytes(), raw);
  assert.deepEqual(fs.readFileSync(doc), raw);
  session.close();
});

test('D16 the edited document is bounded before any candidate file is created', t => {
  const raw = Buffer.alloc(MAX_DOCUMENT_BYTES, 0x61);
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  assert.throws(() => session.spliceBytes({
    startByte: 0, endByte: 1, bytes: utf8('bb'), expectedBytes: raw.subarray(0, 1)
  }), { code: 'output-too-large' });
  assert.equal(session.isDirty(), false);
  assert.deepEqual(fs.readdirSync(path.dirname(doc)).sort(), ['note.md']);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  session.close();
});

test('D17 a writer-less FIFO is rejected without waiting for a writer', {
  skip: process.platform === 'win32'
}, t => {
  const { doc, root } = setup(t, utf8('x'));
  const fifo = path.join(root, 'input.pipe');
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  assert.throws(() => openDocument({ path: fifo }), { code: 'unsupported-input-type' });
  assert.equal(fs.existsSync(doc), true);
});

test('D18 explicit draft save-as creates a new file and never touches the source', t => {
  const raw = rawDraft();
  const { doc, root } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: 'digraph { a -> b }', newText: 'digraph { a -> c }' });
  const draft = path.join(root, 'draft.md');
  const receipt = session.saveDraftAs({ draftPath: draft });
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.effect, 'draft-file-created-readback-verified');
  assert.equal(receipt.coverage.sourceDocumentOverwritten, false);
  assert.equal(fs.readFileSync(draft).equals(session.getBytes()), true);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  const second = session.saveDraftAs({ draftPath: draft });
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason, 'draft-exists');
  assert.equal(fs.readFileSync(draft).equals(session.getBytes()), true);
  assert.throws(() => session.saveDraftAs({ draftPath: doc }), { code: 'same-target' });
  session.close();
});

test('D19 typed open failures are distinct', t => {
  const { root } = setup(t, utf8('x'));
  assert.throws(() => openDocument({ path: path.join(root, 'missing.md') }),
    { code: 'not-found' });
  assert.throws(() => openDocument({ path: root }), { code: 'unsupported-input-type' });
  assert.throws(() => openDocument({}), { code: 'invalid-path' });
  assert.throws(() => openDocument({ path: 'x', maxBytes: 0 }), { code: 'invalid-limit' });
});

test('D20 a separate process reopens the saved document with the saved digest', t => {
  const raw = rawDraft();
  const { doc } = setup(t, raw);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '日本語と🐻の行', newText: '日本語と熊の行' });
  const receipt = session.save();
  session.close();
  const cli = path.resolve(__dirname, '../bin/sho-edit.cjs');
  const result = spawnSync(process.execPath, [
    cli, 'verify', doc,
    '--expect-sha', receipt.saved.sha256,
    '--expect-bytes', String(receipt.saved.byteLength)
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, 'reopened');
  assert.equal(parsed.matches.sha256, true);
  assert.equal(parsed.matches.byteLength, true);
  assert.equal(parsed.revision, 'unknown');
});
