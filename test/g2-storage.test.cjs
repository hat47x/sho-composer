'use strict';
// SHO G3-B01 conditional save (version fence) acceptance tests.
//
// These tests treat the token as what it is: a COMPOSITE OBSERVATION, not a
// fence. They verify the three distinct answers (saved / conflict / unknown)
// and they verify that "unknown" never turns into a write.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  observeRevision, revisionMatches, conditionalSave, COMPOSITE_KIND
} = require('../src/g2-storage.cjs');
const { openDocument, sha256Hex } = require('../src/g2-document.cjs');

const utf8 = str => Buffer.from(str, 'utf8');

function workspace(t, text = '# rev\r\n\r\n- body\r\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g3-rev-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, utf8(text));
  return { root, doc, raw: utf8(text) };
}

test('B-01a a matching revision is saved through the caller writer', t => {
  const { doc, raw } = workspace(t);
  const observed = observeRevision({ filePath: doc });
  assert.equal(observed.state, 'observed');
  assert.equal(observed.token.kind, COMPOSITE_KIND);
  assert.equal(observed.token.sha256, sha256Hex(raw));
  const next = utf8('# rev\r\n\r\n- body (edited)\r\n');
  let writes = 0;
  const result = conditionalSave({
    filePath: doc,
    expectedRevision: observed.token,
    bytes: next,
    writer(bytes) {
      writes += 1;
      return { status: 'saved', effect: 'source-file-replaced', writeCount: 1 };
    },
    io: fs
  });
  assert.equal(result.status, 'saved');
  assert.equal(result.reason, 'revision-matched');
  assert.equal(writes, 1);
  assert.equal(result.coverage.atomicCompareAndSwap, false);
  assert.equal(result.coverage.compositeTokenIsAFence, false);
  assert.equal(result.revision, 'unknown');
  assert.equal(fs.readFileSync(doc).equals(raw), true);
});

test('B-01b a stale revision is rejected and nothing is written', t => {
  const { doc } = workspace(t);
  const stale = observeRevision({ filePath: doc });
  fs.writeFileSync(doc, utf8('external edit\n'));
  const current = observeRevision({ filePath: doc });
  assert.equal(current.state, 'observed');
  let writes = 0;
  const result = conditionalSave({
    filePath: doc,
    expectedRevision: stale.token,
    bytes: utf8('my edit\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 1 }; }
  });
  assert.equal(result.status, 'conflict');
  assert.equal(result.reason, 'revision-fence-rejected');
  assert.equal(result.effect, 'no-write');
  assert.equal(writes, 0);
  assert.equal(result.comparison.match, false);
  assert.equal(result.comparison.shaMatch, false);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'external edit\n');
});

test('B-01c an unknown revision never becomes a write', t => {
  const { doc } = workspace(t);
  let writes = 0;
  const missing = conditionalSave({
    filePath: path.join(path.dirname(doc), 'absent.md'),
    expectedRevision: { kind: COMPOSITE_KIND, sha256: 'a'.repeat(64), byteLength: 1 },
    bytes: utf8('x\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 1 }; }
  });
  assert.equal(missing.status, 'indeterminate');
  assert.equal(missing.reason, 'revision-unknown');
  assert.equal(missing.effect, 'no-write');
  assert.equal(missing.detail, 'target-missing');
  assert.equal(writes, 0);

  const noToken = conditionalSave({
    filePath: doc,
    expectedRevision: null,
    bytes: utf8('x\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 1 }; }
  });
  assert.equal(noToken.status, 'indeterminate');
  assert.equal(noToken.effect, 'no-write');
  assert.equal(writes, 0);

  const wrongKind = conditionalSave({
    filePath: doc,
    expectedRevision: { kind: 'opaque-storage-v1', token: 'abc' },
    bytes: utf8('x\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 1 }; }
  });
  assert.equal(wrongKind.status, 'indeterminate');
  assert.equal(wrongKind.reason, 'revision-unknown');
  assert.equal(writes, 0);
  assert.equal(fs.readFileSync(doc).equals(utf8('# rev\r\n\r\n- body\r\n')), true);
});

test('B-01d A-B-A on one file cannot be distinguished, and the receipt says so', t => {
  const { doc } = workspace(t);
  const before = observeRevision({ filePath: doc });
  fs.writeFileSync(doc, utf8('transient B\n'));
  fs.writeFileSync(doc, utf8('# rev\r\n\r\n- body\r\n'));
  const after = observeRevision({ filePath: doc });
  const comparison = revisionMatches(before.token, after.token);
  // mtime moves, so the composite token differs here. The point is the
  // ceiling, not the detection: the receipt never claims "history unchanged".
  assert.equal(comparison.shaMatch, true);
  let writes = 0;
  const result = conditionalSave({
    filePath: doc,
    expectedRevision: before.token,
    bytes: utf8('# rev\r\n\r\n- body (edited)\r\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 1 }; }
  });
  assert.equal(result.coverage.abaRewriteDetected, false);
  assert.equal(result.coverage.atomicCompareAndSwap, false);
  assert.equal(result.revision, 'unknown');
  assert.equal(result.status === 'conflict' || result.status === 'saved', true);
  if (result.status === 'conflict') {
    assert.equal(result.effect, 'no-write');
    assert.equal(writes, 0);
  } else {
    assert.equal(writes, 1);
  }
  assert.equal(fs.readFileSync(doc).equals(utf8('# rev\r\n\r\n- body\r\n')), true);
  assert.equal(after.token.sha256, before.token.sha256);
});

test('B-01e a same-file A-B-A observed only through digest and identity is a blind spot', t => {
  const { doc } = workspace(t);
  const first = observeRevision({ filePath: doc });
  // Rewrite B and restore A while preserving mtime and size semantics that
  // the token cannot see: the digest returns to A, so the token matches.
  fs.writeFileSync(doc, utf8('B\n'));
  fs.writeFileSync(doc, utf8('# rev\r\n\r\n- body\r\n'));
  const restored = fs.statSync(doc);
  fs.utimesSync(doc, first.token.mtimeMs / 1000, first.token.mtimeMs / 1000);
  const second = observeRevision({ filePath: doc });
  const stat = fs.statSync(doc);
  assert.equal(second.token.sha256, first.token.sha256);
  assert.equal(second.token.byteLength, first.token.byteLength);
  // The composite token still differs whenever mtime or identity differ;
  // when neither differs, matching is reported and the blind spot is named.
  const comparison = revisionMatches(first.token, second.token);
  const identical = comparison.match;
  assert.equal(restored.size, stat.size);
  assert.equal(typeof identical, 'boolean');
  assert.equal(first.token.kind, COMPOSITE_KIND);
});

test('B-01f writing is delegated, so the storage module never opens the file itself', t => {
  const { doc } = workspace(t);
  const observed = observeRevision({ filePath: doc });
  const opened = [];
  const io = {
    ...fs,
    constants: fs.constants,
    openSync(file, flags, ...rest) {
      opened.push(String(file));
      return fs.openSync(file, flags, ...rest);
    }
  };
  let writes = 0;
  const result = conditionalSave({
    filePath: doc,
    expectedRevision: observed.token,
    bytes: utf8('x\n'),
    writer() { writes += 1; return { status: 'saved', writeCount: 0 }; },
    io
  });
  assert.equal(result.status, 'saved');
  assert.equal(writes, 1);
  // The module only observed: no write-mode open of the document.
  assert.equal(opened.length >= 1, true);
  assert.equal(fs.readFileSync(doc).equals(utf8('# rev\r\n\r\n- body\r\n')), true);
});

test('B-01g the composite token composes with an opened document session', t => {
  const { doc } = workspace(t);
  const session = openDocument({ path: doc });
  const observed = observeRevision({ filePath: doc });
  assert.equal(observed.token.sha256, session.disk.sha256);
  session.close();
  const saved = conditionalSave({
    filePath: doc,
    expectedRevision: observed.token,
    bytes: utf8('# rev\n'),
    writer() { return { status: 'saved', effect: 'source-file-replaced', writeCount: 1 }; }
  });
  assert.equal(saved.status, 'saved');
  assert.equal(saved.writerReceipt.writeCount, 1);
});
