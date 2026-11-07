'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  inspectRaw, PINNED_PARSER_VERSION, MAX_SOURCE_BYTES
} = require('../src/g1b-reader.cjs');

const fixtureDir = path.resolve(__dirname, '../plan/research/fixtures');
const first = fs.readFileSync(path.join(fixtureDir, 'RI-L0-01.md'));
const second = fs.readFileSync(path.join(fixtureDir, 'RI-L0-02.md'));
const expected = JSON.parse(fs.readFileSync(
  path.join(fixtureDir, 'RI-L0-01.expected.json'), 'utf8'
));
const utf8 = str => Buffer.from(str, 'utf8');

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
