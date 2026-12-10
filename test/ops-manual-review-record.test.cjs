'use strict';
// The review record: the durable binding between one review of an exported
// manual and the exact bytes and commits that produced it. The expectations
// are the record contract itself (required evidence, claim ceilings, revision
// retention), hand-written from this module's declared behavior.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  REVIEW_RECORD_SCHEMA, REQUIRED_CLAIMS,
  makeReviewRecord, nextRevision, writeReviewRecord
} = require('../src/ops-manual-review-record.cjs');

const BASE = {
  manual: 'sho-authoring-walkthrough',
  reviewScope: 'exported manual format and identity digests',
  shoHead: 'sha-sho-head',
  teiHead: 'sha-tei-head',
  runbookDigest: 'sha256:aaa',
  manualDigest: 'sha256:bbb',
  artifactDigest: 'sha256:bbb',
  notRun: ['Owner による意味受理', '実DB・実Commandの挙動']
};

test('RRC01 a record carries the identity binding and the claim ceilings', () => {
  const record = makeReviewRecord({ ...BASE, revision: 1, runId: '123', recordedAt: '2026-12-11' });
  assert.equal(record.schemaVersion, REVIEW_RECORD_SCHEMA);
  assert.equal(record.manual, 'sho-authoring-walkthrough');
  assert.equal(record.revision, 1);
  assert.equal(record.shoHead, 'sha-sho-head');
  assert.equal(record.teiHead, 'sha-tei-head');
  assert.equal(record.runbookDigest, 'sha256:aaa');
  assert.equal(record.manualDigest, 'sha256:bbb');
  assert.equal(record.artifactDigest, 'sha256:bbb');
  assert.equal(record.runId, '123');
  assert.equal(record.recordedAt, '2026-12-11');
  assert.deepEqual(record.claims, {
    writerSaved: true, reviewRecordKept: true,
    meaningAcceptedByOwner: false, teiStudioEmbedded: false, productE2E: false
  });
  assert.ok(record.notRun.includes('Owner による意味受理'));
});

test('RRC02 a record without its evidence is refused, not half-written', () => {
  for (const field of ['manual', 'revision', 'reviewScope', 'shoHead', 'teiHead',
    'runbookDigest', 'manualDigest', 'artifactDigest', 'notRun']) {
    const input = { ...BASE, revision: 1 };
    delete input[field];
    assert.throws(() => makeReviewRecord(input), new RegExp('needs ' + field),
      'missing ' + field + ' must be refused');
  }
});

test('RRC03 the claim ceilings cannot be exceeded by a caller', () => {
  for (const name of Object.keys(REQUIRED_CLAIMS)) {
    const input = { ...BASE, revision: 1, claims: { [name]: !REQUIRED_CLAIMS[name] } };
    if (REQUIRED_CLAIMS[name]) {
      // A true-fact ceiling may be reported as false (a weaker claim); the
      // record just carries it.
      const record = makeReviewRecord(input);
      assert.equal(record.claims[name], false, name + ' may be weakened to false');
    } else {
      assert.throws(() => makeReviewRecord(input), new RegExp(name + ' must stay false'),
        name + ' must not become true without an Owner turn');
    }
  }
  // A non-boolean claim value is always refused.
  assert.throws(() => makeReviewRecord({ ...BASE, revision: 1, claims: { writerSaved: 'yes' } }),
    /writerSaved must be a boolean/);
});

test('RRC04 revisions are kept: a new review never overwrites the old record', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-review-record-'));
  try {
    assert.equal(nextRevision(work), 1, 'a fresh directory starts at revision 1');
    const first = makeReviewRecord({ ...BASE, revision: nextRevision(work), runbookDigest: 'sha256:first' });
    const firstFile = writeReviewRecord(work, first);
    assert.equal(first.revision, 1);
    assert.equal(nextRevision(work), 2, 'the kept record raises the next revision');
    // The document changed and a second review happened: the new record is a
    // new revision, and the first record's bytes are untouched.
    const second = makeReviewRecord({ ...BASE, revision: nextRevision(work), runbookDigest: 'sha256:second' });
    const secondFile = writeReviewRecord(work, second);
    assert.equal(second.revision, 2);
    assert.equal(nextRevision(work), 3);
    const firstOnDisk = JSON.parse(fs.readFileSync(firstFile, 'utf8'));
    assert.equal(firstOnDisk.runbookDigest, 'sha256:first', 'the old record is retained as it was');
    assert.notEqual(firstOnDisk.runbookDigest, JSON.parse(fs.readFileSync(secondFile, 'utf8')).runbookDigest);
    assert.throws(() => writeReviewRecord(work, makeReviewRecord({ ...BASE, revision: 1 })),
      /retention forbids overwriting/, 'overwriting revision 1 is refused');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
