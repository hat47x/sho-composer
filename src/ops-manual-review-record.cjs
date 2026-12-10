'use strict';
// The operation-manual review record: the durable record that binds one review
// of an exported manual to the exact bytes and commits that produced it.
//
// A record carries the identity mapping (runbookDigest, manualDigest,
// artifactDigest), the SHO and TEI commits, the run id that produced it, and
// the review scope. It claims no acceptance: meaningAcceptedByOwner stays
// false unless an Owner turn sets it, and the record's own claims surface is
// fixed by REQUIRED_FALSE_CLAIMS so a future change cannot quietly turn a
// limitation into a success.
//
// Revision retention is the point of the record: when the document changes and
// a new review happens, the previous record file is kept as its own revision,
// not overwritten.

const fs = require('node:fs');
const path = require('node:path');

const REVIEW_RECORD_SCHEMA = 'sho.ops-manual.review-record/v0';

// The claims a review record must carry, and the ceiling each one may reach
// without an Owner turn. writerSaved and reviewRecordKept are facts this
// flow itself establishes; the rest stay false in this demonstration.
const REQUIRED_CLAIMS = {
  writerSaved: true,
  reviewRecordKept: true,
  meaningAcceptedByOwner: false,
  teiStudioEmbedded: false,
  productE2E: false
};

// makeReviewRecord builds one record from the evidence. It throws when a
// required piece of evidence is missing, so a half-bound record cannot be
// written.
function makeReviewRecord(input) {
  const required = ['manual', 'revision', 'reviewScope', 'shoHead', 'teiHead',
    'runbookDigest', 'manualDigest', 'artifactDigest', 'notRun'];
  for (const field of required) {
    if (input[field] === undefined || input[field] === null || input[field] === '') {
      throw new Error('the review record needs ' + field);
    }
  }
  const claims = { ...REQUIRED_CLAIMS, ...(input.claims || {}) };
  for (const [name, ceiling] of Object.entries(REQUIRED_CLAIMS)) {
    if (typeof claims[name] !== 'boolean') {
      throw new Error('claim ' + name + ' must be a boolean');
    }
    // A claim may only exceed its ceiling through an explicit Owner turn,
    // which this module never performs: an over-ceiling value is refused.
    if (!ceiling && claims[name] !== false) {
      throw new Error('claim ' + name + ' must stay false in this record');
    }
  }
  const record = {
    schemaVersion: REVIEW_RECORD_SCHEMA,
    manual: input.manual,
    revision: input.revision,
    reviewScope: input.reviewScope,
    shoHead: input.shoHead,
    teiHead: input.teiHead,
    runbookDigest: input.runbookDigest,
    manualDigest: input.manualDigest,
    artifactDigest: input.artifactDigest,
    claims,
    notRun: input.notRun
  };
  if (input.runId) record.runId = String(input.runId);
  if (input.recordedAt) record.recordedAt = input.recordedAt;
  if (input.savedNote) record.savedNote = input.savedNote;
  return record;
}

// nextRevision returns the next revision number for a review directory: one
// more than the highest revision already kept there, or 1 for a fresh
// directory. Records are named review-<rev>.json, so the numbering and the
// file set stay in step.
function nextRevision(dir) {
  let highest = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    return 1;
  }
  for (const entry of entries) {
    const match = entry.match(/^review-(\d+)\.json$/);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

// writeReviewRecord writes one record file. It refuses to overwrite an
// existing revision: retention means the old review stays exactly as it was.
function writeReviewRecord(dir, record) {
  const file = path.join(dir, 'review-' + String(record.revision) + '.json');
  if (fs.existsSync(file)) {
    throw new Error('review record ' + file + ' already exists; retention forbids overwriting it');
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return file;
}

module.exports = {
  REVIEW_RECORD_SCHEMA,
  REQUIRED_CLAIMS,
  makeReviewRecord,
  nextRevision,
  writeReviewRecord
};
