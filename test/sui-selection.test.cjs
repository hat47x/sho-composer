'use strict';
// SHO G3-SUI-1 acceptance tests: an editor selection becomes a closed SUI
// handoff envelope without network, AI or SUI code.
//
// Independent expectations are explicit literal strings and explicit byte
// concatenations. The module's own receipt is never used to build them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDocument, sha256Hex } = require('../src/g2-document.cjs');

const {
  SELECTION_SCHEMA,
  extractSelection,
  buildSelectionEnvelope,
  serializeSelectionEnvelope,
  validateSelectionEnvelope,
  classifyLines,
  HandoffError
} = require('../src/sui-selection.cjs');

const utf8 = str => Buffer.from(str, 'utf8');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function setup(t, raw) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-sui-sel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  fs.writeFileSync(doc, raw);
  return { root, doc };
}

// BOM + CRLF/LF mix + Japanese + an emoji surrogate pair + no final newline.
function rawDraft() {
  return Buffer.concat([
    BOM,
    utf8('# 起草\r\n'),
    utf8('\r\n'),
    utf8('第一段落です。\n'),
    utf8('- 箇条書きA\r\n'),
    utf8('- 箇条書きB\n'),
    utf8('末尾')
  ]);
}

const disclosure = { scope: 'selection-only', audience: ['sui-sensemaking'], purpose: '限定往復試験' };

function selectText(session, text, bomView = 'preserve') {
  const view = session.getText();
  const start = view.indexOf(text);
  assert.notEqual(start, -1, 'fixture must contain the selected text');
  return { startUtf16: start, endUtf16: start + text.length };
}

test('S1-1 a paragraph selection maps to exact raw UTF-8 bytes', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const span = selectText(session, '第一段落です。');
  const selection = extractSelection({ session, ...span });

  // Independent expectation: BOM (3 bytes) + '# 起草\r\n' + '\r\n'.
  const expectedStart = 3 + Buffer.byteLength('# 起草\r\n\r\n', 'utf8');
  assert.equal(selection.selection.byteStart, expectedStart);
  assert.equal(selection.selection.byteLength, Buffer.byteLength('第一段落です。', 'utf8'));
  assert.equal(selection.selection.sha256, sha256Hex(utf8('第一段落です。')));
  assert.equal(selection.selection.lineStart, 3);
  assert.equal(selection.selection.lineEnd, 3);
  assert.deepEqual(selection.selection.blockKinds, ['paragraph']);
  // The selected bytes on disk really are those bytes.
  const disk = fs.readFileSync(doc);
  assert.deepEqual(
    disk.subarray(selection.selection.byteStart, selection.selection.byteEnd),
    utf8('第一段落です。')
  );
});

test('S1-1b a bullet block is reported as bullets and strip-one BOM shifts by 3 bytes', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const span = selectText(session, '- 箇条書きA\r\n- 箇条書きB');
  const preserved = extractSelection({ session, ...span });
  assert.deepEqual(preserved.selection.blockKinds, ['bullet']);
  assert.equal(preserved.selection.blockCounts.bullet, 2);

  const view = session.getText().slice(1); // editor hides the BOM
  const start = view.indexOf('- 箇条書きA');
  const stripped = extractSelection({
    session, startUtf16: start, endUtf16: start + '- 箇条書きA\r\n- 箇条書きB'.length,
    bomView: 'strip-one'
  });
  assert.equal(stripped.selection.byteStart, preserved.selection.byteStart);
  assert.equal(stripped.selection.sha256, preserved.selection.sha256);
});

test('S1-2 bytes outside the selection never enter the envelope', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const selection = extractSelection({ session, ...selectText(session, '第一段落です。') });
  const envelope = buildSelectionEnvelope({
    session, selection, disclosure, emittedAt: '2026-11-11T00:00:00.000Z'
  });
  const serialized = serializeSelectionEnvelope(envelope);
  assert.ok(!serialized.includes('箇条書きA'));
  assert.ok(!serialized.includes('末尾'));
  assert.ok(serialized.includes('第一段落です。'));
  assert.equal(envelope.coverage.outsideSelectionIncluded, false);
  assert.equal(envelope.coverage.networkUsed, false);
  assert.equal(envelope.coverage.aiUsed, false);
});

test('S1-3 unknown scope, unknown disclosure field and credential markers are refused', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const selection = extractSelection({ session, ...selectText(session, '第一段落です。') });

  assert.throws(() => buildSelectionEnvelope({
    session, selection,
    disclosure: { scope: 'public', audience: ['sui-sensemaking'], purpose: 'x' }
  }), error => error.code === 'handoff-disclosure-scope-unknown');

  assert.throws(() => buildSelectionEnvelope({
    session, selection,
    disclosure: { scope: 'selection-only', audience: ['sui-sensemaking'], purpose: 'x', token: 'abc' }
  }), error => error.code === 'disclosure-unknown-field');

  assert.throws(() => buildSelectionEnvelope({
    session, selection,
    disclosure: { scope: 'selection-only', audience: ['sui-sensemaking'], purpose: 'Bearer abc123' }
  }), error => error.code === 'handoff-authority-marker');
});

test('S1-4 the same selection and time produce deterministic bytes', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const selection = extractSelection({ session, ...selectText(session, '第一段落です。') });
  const options = { session, selection, disclosure, emittedAt: '2026-11-11T00:00:00.000Z' };
  const first = serializeSelectionEnvelope(buildSelectionEnvelope(options));
  const second = serializeSelectionEnvelope(buildSelectionEnvelope(options));
  assert.equal(first, second);
  assert.equal(sha256Hex(utf8(first)), sha256Hex(utf8(second)));
});

test('S1-5 a dirty buffer or a changed source is refused before an envelope exists', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '末尾', newText: '末尾。' });
  assert.throws(
    () => extractSelection({ session, ...selectText(session, '第一段落です。') }),
    error => error.code === 'dirty-buffer'
  );
});

test('S1-5b an external edit after the selection blocks the handoff', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const selection = extractSelection({ session, ...selectText(session, '第一段落です。') });
  fs.writeFileSync(doc, Buffer.from('外部で変更された\n', 'utf8'));
  assert.throws(() => buildSelectionEnvelope({
    session, selection, disclosure, emittedAt: '2026-11-11T00:00:00.000Z'
  }), error => error.code === 'stale-source');
});

test('S1-6 the document session does not depend on SUI modules', () => {
  const documentModule = require.cache[require.resolve('../src/g2-document.cjs')];
  const children = documentModule.children.map(child => child.filename);
  const suiChildren = children.filter(entry => /[\\/]sui-[^\\/]+\.cjs$/.test(entry));
  assert.deepEqual(suiChildren, [], 'g2-document must not require SUI modules');
  // The selection module itself performs no network or process I/O.
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sui-selection.cjs'), 'utf8');
  assert.ok(!/require\(['"](?:node:)?(?:net|http|https|dns|child_process)['"]\)/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source));
});

test('S1-7 the consumer-side validator recomputes the digest from the text', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  const selection = extractSelection({ session, ...selectText(session, '第一段落です。') });
  const envelope = buildSelectionEnvelope({
    session, selection, disclosure, emittedAt: '2026-11-11T00:00:00.000Z'
  });
  assert.equal(validateSelectionEnvelope(envelope).schema, SELECTION_SCHEMA);

  const tampered = JSON.parse(JSON.stringify(envelope));
  tampered.selection.text = '改ざん';
  assert.throws(() => validateSelectionEnvelope(tampered),
    error => error.code === 'selection-length-mismatch');

  const fakeRevision = JSON.parse(JSON.stringify(envelope));
  fakeRevision.documentRevision.storageRevision = 'rev-42';
  assert.throws(() => validateSelectionEnvelope(fakeRevision),
    error => error.code === 'invalid-revision');
});

test('S1-8 line classification is approximate and fence-aware', () => {
  const inside = classifyLines('```\n- not a bullet\n```\n- bullet\n## heading');
  assert.equal(inside.counts.bullet, 1);
  assert.equal(inside.counts.heading, 1);
  assert.equal(inside.counts['code-fence-content'], 1);
  assert.equal(inside.counts.fence, 2);
});

test('S1-9 errors are typed and carry a code', t => {
  const { doc } = setup(t, rawDraft());
  const session = openDocument({ path: doc });
  try {
    buildSelectionEnvelope({ session, selection: { schema: 'nope' }, disclosure });
    assert.fail('expected a rejection');
  } catch (error) {
    assert.ok(error instanceof HandoffError);
    assert.equal(error.code, 'invalid-selection');
  }
});
