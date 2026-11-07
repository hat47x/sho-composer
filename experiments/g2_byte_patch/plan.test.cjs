'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planRawPatch, PatchPlanError, sha256, MAX_SOURCE_BYTES } =
  require('./plan.cjs');

const fixture = fs.readFileSync(path.resolve(
  __dirname, '../../plan/research/fixtures/RI-L0-01.md'));
const utf8 = text => Buffer.from(text, 'utf8');
function patch(raw, selected, replacement, extra = {}) {
  const original = utf8(selected);
  const at = raw.indexOf(original);
  assert.notEqual(at, -1, 'test fixture must contain selected fragment');
  return planRawPatch({
    sourceBytes: raw, baseSha256: sha256(raw),
    startByte: at, endByte: at + original.length,
    expectedBytes: original, replacementBytes: utf8(replacement), ...extra
  });
}
test('P01 independent expected: edit only second occurrence annotation, preserve other URL', () => {
  const original = '別の観点から再掲', updated = '別の観点から追記';
  assert.equal(fixture.toString('utf8').split(original).length, 2);
  const p = patch(fixture, original, updated);
  const expected = utf8(fixture.toString('utf8').replace(original, updated));
  assert.equal(p.effect, 'none-planner-only');
  assert.equal(p.changed, true);
  assert.deepEqual(p.candidateBytes, expected);
  assert.equal(p.candidateSha256, sha256(expected));
  assert.equal(p.sourceSha256, sha256(fixture));
  assert.equal(p.sourceRevision, 'unknown');
  assert.equal(fixture.toString('utf8').includes(original), true);
  assert.equal(expected.toString('utf8').includes('重みの定義'), true);
});
test('P02 explicit byte-span chooses just the second identical fragment', () => {
  const b = utf8('A [same](x) and [same](x)!\n');
  const selected = utf8('[same](x)');
  const first = b.indexOf(selected), second = b.indexOf(selected, first + 1);
  assert(second > first);
  const p = planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: second, endByte: second + selected.length,
    expectedBytes: selected, replacementBytes: utf8('[different](y)')
  });
  assert.equal(p.candidateBytes.toString(), 'A [same](x) and [different](y)!\n');
  assert.equal(b.toString(), 'A [same](x) and [same](x)!\n');
});
test('P03 no-op candidate is byte-identical and planner never touches saved file', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, 'source.md');
  fs.writeFileSync(src, fixture);
  const before = fs.statSync(src);
  const p = patch(fs.readFileSync(src), '別の観点から再掲', '別の観点から再掲');
  const after = fs.statSync(src);
  assert.equal(p.changed, false);
  assert.deepEqual(p.candidateBytes, fixture);
  assert.equal(p.candidateSha256, p.sourceSha256);
  assert.equal(p.effect, 'none-planner-only');
  assert.deepEqual(fs.readFileSync(src), fixture);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.deepEqual(fs.readdirSync(root), ['source.md']);
  // Does NOT prove a product Save zero-write; this is a no-I/O planner.
});
test('P04 BOM, mixed EOL, opaque comment, unknown fence and no final newline survive', () => {
  const b = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    utf8('# 日本語\r\n<!-- unchanged -->\n~~~anything\r\nx\n~~~\r\n'),
    utf8('- [同一](https://example.org) — 🐻 以前\n'),
    utf8('last line without newline')
  ]);
  const p = patch(b, '以前', '更新');
  const expected = Buffer.from(b.toString('utf8').replace('以前', '更新'), 'utf8');
  assert.deepEqual(p.candidateBytes, expected);
  assert.equal(p.candidateBytes.subarray(0, 3).equals(b.subarray(0, 3)), true);
  assert.equal(p.candidateBytes.at(-1), 'e'.charCodeAt(0));
  assert(b.includes(utf8('以前')));
});
test('P05 UTF-8 byte offsets are not JS UTF-16 code-unit offsets', () => {
  const b = utf8('🐻 [論文](https://example.org/a) メモ');
  const start = b.indexOf(utf8('メモ'));
  const characterStart = b.toString('utf8').indexOf('メモ');
  assert.notEqual(start, characterStart);
  const p = planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: start, endByte: start + utf8('メモ').length,
    expectedBytes: utf8('メモ'), replacementBytes: utf8('改訂')
  });
  assert.equal(p.candidateBytes.toString(), '🐻 [論文](https://example.org/a) 改訂');
});
test('P06 half of emoji cannot be an editable range', () => {
  const b = utf8('🐻a');
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 1, endByte: 4,
    expectedBytes: b.subarray(1, 4), replacementBytes: utf8('x')
  }), { code: 'invalid-utf8' });
});
test('P07 stale Source base rejected before a nominal no-op', () => {
  const a = utf8('- [A](https://example.org/a)\n');
  const b = utf8('- [B](https://example.org/b)\n');
  const frag = utf8('[');
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(a), startByte: 2, endByte: 3,
    expectedBytes: frag, replacementBytes: frag
  }), { code: 'stale-base' });
});
test('P08 correct SHA with a wrong selected fragment rejected', () => {
  assert.throws(() => planRawPatch({
    sourceBytes: fixture, baseSha256: sha256(fixture),
    startByte: 0, endByte: 4,
    expectedBytes: utf8('XXXX'), replacementBytes: utf8('test')
  }), { code: 'fragment-mismatch' });
});
test('P09 invalid byte range and zero-length insertion at exact boundary', () => {
  const b = utf8('a\n');
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 3, endByte: 3, expectedBytes: Buffer.alloc(0),
    replacementBytes: utf8('!')
  }), { code: 'invalid-span' });
  const p = planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 1, endByte: 1,
    expectedBytes: Buffer.alloc(0), replacementBytes: utf8('!')
  });
  assert.equal(p.candidateBytes.toString(), 'a!\n');
});
test('P10 malformed UTF-8 source rejected without guessing an encoding', () => {
  const b = Buffer.from([0xff, 0xfe, 0x61]);
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 2, endByte: 3,
    expectedBytes: utf8('a'), replacementBytes: utf8('b')
  }), { code: 'invalid-utf8' });
});
test('P11 bounded input and output reject memory growth', () => {
  const b = utf8('abcdef');
  assert.equal(MAX_SOURCE_BYTES, 2 * 1024 * 1024);
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 0, endByte: 1, expectedBytes: utf8('a'),
    replacementBytes: utf8('Z'), maxBytes: 5
  }), { code: 'input-too-large' });
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: 0, endByte: 1, expectedBytes: utf8('a'),
    replacementBytes: utf8('ZZ'), maxBytes: 6
  }), { code: 'output-too-large' });
});
test('P12 parser block line and ordinal are not accepted as source byte-span', () => {
  const b = utf8('- [A](https://example.org/a)\n');
  assert.throws(() => planRawPatch({
    sourceBytes: b, baseSha256: sha256(b),
    startByte: undefined, endByte: undefined,
    expectedBytes: utf8('[A]'), replacementBytes: utf8('[B]')
  }), { code: 'invalid-span' });
});
test('P13 source content equality does NOT promise no A->B->A intervening history', () => {
  const b = utf8('unchanged');
  const original = sha256(b);
  const intermediate = utf8('something else');
  assert.notEqual(original, sha256(intermediate));
  assert.equal(original, sha256(Buffer.from(b)));
  const p = patch(b, 'unchanged', 'revised');
  assert.equal(p.sourceRevision, 'unknown');
  assert.equal(p.effect, 'none-planner-only');
  // This deliberately tests the claim ceiling, not ABA prevention.
});
test('P14 type and input failures remain typed rather than being silently patched', () => {
  assert.throws(() => planRawPatch({
    sourceBytes: 'not a buffer', baseSha256: sha256(utf8('hi')),
    startByte: 0, endByte: 0, expectedBytes: Buffer.alloc(0),
    replacementBytes: utf8('hi')
  }), { code: 'invalid-input' });
  assert.throws(() => planRawPatch({
    sourceBytes: utf8('hi'), baseSha256: sha256(utf8('hi')),
    startByte: 0, endByte: 1, expectedBytes: utf8('h'),
    replacementBytes: utf8('hey'), maxBytes: 0
  }), { code: 'invalid-limit' });
});
