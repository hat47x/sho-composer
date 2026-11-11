'use strict';
// Input/output contract for `bin/sho-doc.cjs`, the component boundary TEI Studio
// (or any other consumer) reuses.
//
// The TEI repository's cross-repository CI job depends on exactly these strings:
// subcommand names, flag names, the receipt's required keys and the occurrence
// status enum. A breaking change must fail here rather than in the other
// repository's job, where the cause is one step removed.
//
// This test never runs the round trip itself; it pins the boundary.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const shoRoot = path.resolve(__dirname, '..');
const CLI = path.join(shoRoot, 'bin', 'sho-doc.cjs');
const { OccurrenceStatus, allOccurrenceStatuses } = require('../src/document-draft.cjs');

const tmp = name => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sho-doc-')), name);

// A minimal, independently written draft envelope. It is written to disk so the
// CLI is exercised through its real file input path.
function writeDraft(documentPath) {
  const draft = {
    schemaVersion: 'tei.document-draft/v0',
    effect: 'read-only-projection',
    draftId: 'sha256:' + 'a'.repeat(64),
    documentKind: 'element-explanation',
    title: '契約試験',
    model: { modelRevision: 'sha256:' + 'd'.repeat(64) },
    subjects: [{
      subject: { kind: 'semantic-data', id: 'sales.order' },
      sources: [{
        artifactPath: 'semantic/sales/order.tei',
        fingerprint: 'sha256:' + 'e'.repeat(64),
        role: 'definition'
      }]
    }],
    occurrences: [{
      occurrenceId: 'occ-explanation-1',
      kind: 'explanation',
      subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
      generationConditions: {
        generator: 'tei.internal.documentdraft',
        generatorVersion: 'v0',
        rule: 'element-summary-v0',
        inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
      },
      content: { text: 'sales.order は semantic-data として宣言されたデータ要素です。' },
      contentDigest: 'sha256:' + '1'.repeat(64)
    }],
    authorityLimits: ['consumer-save-is-not-tei-model-ingestion']
  };
  fs.writeFileSync(documentPath, JSON.stringify(draft), 'utf8');
  return draft;
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', timeout: 60_000, windowsHide: true, ...options
  });
}

// ---------------------------------------------------------------------------
// Subcommands and flags
// ---------------------------------------------------------------------------

test('the CLI advertises open, save and resume and nothing else', () => {
  const child = run([]);
  assert.equal(child.status, 2);
  const usage = JSON.parse(child.stderr);
  assert.equal(usage.error, 'usage');
  for (const name of ['open', 'save', 'resume']) {
    assert.ok(usage.message.includes(name), 'usage omits ' + name);
  }
});

test('an unknown subcommand is a usage failure', () => {
  const child = run(['inspect', 'x']);
  assert.equal(child.status, 2);
  assert.equal(JSON.parse(child.stderr).error, 'usage');
});

test('open takes exactly two positional arguments', () => {
  const documentPath = tmp('contract.md');
  const draftPath = tmp('draft.json');
  writeDraft(draftPath);
  for (const args of [['open'], ['open', draftPath], ['open', draftPath, documentPath, 'extra']]) {
    const child = run(args);
    assert.equal(child.status, 2, 'argv=' + JSON.stringify(args));
  }
});

test('save takes one positional argument plus --note and --reason', () => {
  const documentPath = tmp('contract-save.md');
  for (const args of [['save'], ['save', documentPath, documentPath], ['save', documentPath, '--unknown', 'x']]) {
    const child = run(args);
    assert.equal(child.status, 2, 'argv=' + JSON.stringify(args));
  }
  // The documented flags are accepted.
  const draftPath = tmp('draft-save.json');
  writeDraft(draftPath);
  assert.equal(run(['open', draftPath, documentPath]).status, 0);
  const saved = run(['save', documentPath, '--note', 'メモ', '--reason', 'explicit-save']);
  assert.equal(saved.status, 0, String(saved.stderr));
});

test('resume takes exactly one positional argument', () => {
  for (const args of [['resume'], ['resume', 'a', 'b']]) {
    const child = run(args);
    assert.equal(child.status, 2, 'argv=' + JSON.stringify(args));
  }
});

// ---------------------------------------------------------------------------
// Receipt shape
// ---------------------------------------------------------------------------

test('open writes one JSON object with the required keys', () => {
  const documentPath = tmp('contract-open.md');
  const draftPath = tmp('draft-open.json');
  writeDraft(draftPath);
  const child = run(['open', draftPath, documentPath]);
  assert.equal(child.status, 0, String(child.stderr));
  const receipt = JSON.parse(child.stdout);
  for (const key of ['kind', 'status', 'effect', 'path', 'draftId', 'documentKind',
    'occurrenceCount', 'sha256', 'byteLength', 'claims']) {
    assert.ok(Object.prototype.hasOwnProperty.call(receipt, key),
      'open receipt omits ' + key);
  }
  assert.equal(receipt.kind, 'sho-draft-open');
  assert.equal(receipt.status, 'created');
  // The claims a consumer must be able to read without parsing prose.
  assert.equal(receipt.claims.teiModelIngested, false);
  assert.equal(receipt.claims.acceptedMeaningUpdated, false);
  assert.equal(receipt.claims.referencesResolved, false);
});

test('save writes one JSON object whose document report uses the status enum', () => {
  const documentPath = tmp('contract-save2.md');
  const draftPath = tmp('draft-save2.json');
  writeDraft(draftPath);
  assert.equal(run(['open', draftPath, documentPath]).status, 0);
  const child = run(['save', documentPath, '--note', '\n- メモ\n']);
  assert.equal(child.status, 0, String(child.stderr));
  const receipt = JSON.parse(child.stdout);
  for (const key of ['kind', 'status', 'effect', 'path', 'base', 'candidate',
    'writeCount', 'createdFiles', 'revision', 'coverage', 'document', 'claims']) {
    assert.ok(Object.prototype.hasOwnProperty.call(receipt, key),
      'save receipt omits ' + key);
  }
  assert.equal(receipt.kind, 'sho-draft-save');
  // The no-ingestion claims survive a save.
  assert.equal(receipt.claims.teiModelIngested, false);
  assert.equal(receipt.claims.acceptedMeaningUpdated, false);
  const allowed = new Set(allOccurrenceStatuses());
  for (const occurrence of receipt.document.occurrences) {
    assert.ok(allowed.has(occurrence.status),
      'document report status ' + occurrence.status + ' is outside the closed set');
  }
});

test('resume writes one JSON object with the model reference recorded, not verified', () => {
  const documentPath = tmp('contract-resume.md');
  const draftPath = tmp('draft-resume.json');
  writeDraft(draftPath);
  assert.equal(run(['open', draftPath, documentPath]).status, 0);
  const child = run(['resume', documentPath]);
  assert.equal(child.status, 0, String(child.stderr));
  const receipt = JSON.parse(child.stdout);
  for (const key of ['kind', 'status', 'effect', 'path', 'sha256', 'byteLength',
    'header', 'expectedOccurrences', 'occurrences', 'missingOccurrences',
    'unexpectedOccurrences', 'authorEditedGeneratedBlocks', 'authorByteLength',
    'lineCount', 'claims']) {
    assert.ok(Object.prototype.hasOwnProperty.call(receipt, key),
      'resume receipt omits ' + key);
  }
  assert.equal(receipt.kind, 'sho-draft-resume');
  assert.equal(receipt.status, 'read');
  // The model reference is reported as recorded. It is never claimed verified.
  assert.equal(receipt.claims.modelReferenceVerified, false);
  assert.equal(receipt.claims.teiModelIngested, false);
  assert.equal(receipt.claims.acceptedMeaningUpdated, false);
  assert.equal(receipt.header.id, 'sha256:' + 'a'.repeat(64));
  assert.equal(receipt.header.modelRevision, 'sha256:' + 'd'.repeat(64));
});

// ---------------------------------------------------------------------------
// Exit codes
// ---------------------------------------------------------------------------

test('the documented exit codes hold: 0 success, 1 domain failure, 2 argument failure', () => {
  const documentPath = tmp('contract-exit.md');
  const draftPath = tmp('draft-exit.json');
  writeDraft(draftPath);
  // 0: a successful open.
  assert.equal(run(['open', draftPath, documentPath]).status, 0);
  // 1: a domain failure (the document does not exist).
  const missing = run(['resume', tmp('missing.md')]);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).reason, 'not-found');
  // 1: refusing to overwrite an existing document.
  const again = run(['open', draftPath, documentPath]);
  assert.equal(again.status, 1);
  assert.equal(JSON.parse(again.stdout).status, 'rejected');
  // 2: an argument failure.
  assert.equal(run(['open', 'only-one-argument']).status, 2);
});

test('a failure writes JSON on stdout and a diagnostic on stderr, never both mixed', () => {
  const missing = run(['resume', tmp('missing2.md')]);
  assert.equal(missing.status, 1);
  // stdout carries the machine-readable receipt.
  assert.doesNotThrow(() => JSON.parse(missing.stdout));
  // stderr is empty for a domain failure: the receipt is the whole answer.
  assert.equal(missing.stderr, '');
});

test('an unreadable draft is a decode failure with exit 2', () => {
  const draftPath = tmp('broken.json');
  fs.writeFileSync(draftPath, '{ not json', 'utf8');
  const child = run(['open', draftPath, tmp('never.md')]);
  assert.equal(child.status, 2);
  assert.equal(JSON.parse(child.stderr).error, 'draft-decode-failed');
});

test('a draft that is not this contract is refused, not completed', () => {
  const draftPath = tmp('foreign.json');
  fs.writeFileSync(draftPath, JSON.stringify({
    schemaVersion: 'some.other.contract/v1', effect: 'read-only-projection'
  }), 'utf8');
  const child = run(['open', draftPath, tmp('never2.md')]);
  assert.equal(child.status, 2);
  assert.equal(JSON.parse(child.stderr).error, 'invalid-draft');
});

// ---------------------------------------------------------------------------
// Occurrence status enum (the cross-repo contract)
// ---------------------------------------------------------------------------

test('the occurrence status enum matches the values the CLI emits', () => {
  // These strings are the cross-repository contract: the TEI reconcile compares
  // against exactly this set. Changing one is a breaking change.
  assert.deepEqual(allOccurrenceStatuses().sort(), [
    'authorEditedGeneratedBlock',
    'intact',
    'mismatched-end-marker',
    'unterminated-end-without-begin',
    'unterminated-occurrence'
  ].sort());
  assert.equal(OccurrenceStatus.INTACT, 'intact');
  assert.equal(OccurrenceStatus.AUTHOR_EDITED, 'authorEditedGeneratedBlock');
});

test('an author edit inside a generated block is reported through the CLI', () => {
  const documentPath = tmp('contract-edit.md');
  const draftPath = tmp('draft-edit.json');
  writeDraft(draftPath);
  assert.equal(run(['open', draftPath, documentPath]).status, 0);
  const text = fs.readFileSync(documentPath, 'utf8');
  fs.writeFileSync(documentPath, text.replace(
    'sales.order は semantic-data として宣言されたデータ要素です。',
    'sales.order は受注ヘッダである。'), 'utf8');
  const child = run(['resume', documentPath]);
  assert.equal(child.status, 0, String(child.stderr));
  const receipt = JSON.parse(child.stdout);
  const explanation = receipt.occurrences.find(o => o.id === 'occ-explanation-1');
  assert.equal(explanation.status, OccurrenceStatus.AUTHOR_EDITED);
  assert.deepEqual(receipt.authorEditedGeneratedBlocks, ['occ-explanation-1']);
});
