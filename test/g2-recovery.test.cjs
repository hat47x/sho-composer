'use strict';
// SHO G2-A02 candidate recovery acceptance tests.
//
// The candidate that a failed save leaves behind must be inspectable, and a
// HUMAN must be able to adopt it to a new path or discard it with an explicit
// confirmation. Nothing here may happen automatically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sha256Hex, openDocument } = require('../src/g2-document.cjs');
const {
  inspectCandidate, adoptCandidateAs, discardCandidate, isCandidateName, RecoveryError
} = require('../src/g2-recovery.cjs');

const utf8 = str => Buffer.from(str, 'utf8');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-rec-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = path.join(root, 'note.md');
  const raw = utf8('# 回収\r\n\r\n- 本文\r\n');
  fs.writeFileSync(doc, raw);
  const candidate = path.join(root, 'note.md.sho-tmp-1234-0');
  const candidateBytes = utf8('# 回収\r\n\r\n- 本文（途中まで');
  fs.writeFileSync(candidate, candidateBytes);
  return { root, doc, raw, candidate, candidateBytes };
}

test('A-02a inspection reports the real bytes of a partial candidate', t => {
  const { candidate, candidateBytes, doc } = setup(t);
  const result = inspectCandidate({
    candidatePath: candidate, targetPath: doc,
    expectedSha256: sha256Hex(utf8('the intended full candidate'))
  });
  assert.equal(result.state, 'candidate-observed');
  assert.equal(result.candidate.sha256, sha256Hex(candidateBytes));
  assert.equal(result.candidate.byteLength, candidateBytes.length);
  assert.equal(result.completeness.expectedDigestProvided, true);
  assert.equal(result.completeness.completeRelativeToExpectedDigest, false);
  assert.equal(result.target.exists, true);
  assert.equal(result.target.sameBytesAsCandidate, false);
  assert.equal(result.coverage.adopted, false);
  assert.equal(result.coverage.deleted, false);
  assert.equal(result.revision, 'unknown');
});

test('A-02a2 inspection without an expected digest keeps completeness unknown', t => {
  const { candidate } = setup(t);
  const result = inspectCandidate({ candidatePath: candidate });
  assert.equal(result.completeness.completeRelativeToExpectedDigest, null);
  assert.equal(result.completeness.expectedDigestProvided, false);
  assert.equal(result.target, null);
});

test('A-02a3 a normal document is never treated as a recovery candidate', t => {
  const { doc } = setup(t);
  assert.throws(() => inspectCandidate({ candidatePath: doc }),
    { name: 'RecoveryError', code: 'not-a-candidate' });
  assert.throws(() => adoptCandidateAs({ candidatePath: doc, destinationPath: doc + '.adopted' }),
    { name: 'RecoveryError', code: 'not-a-candidate' });
  assert.throws(() => discardCandidate({ candidatePath: doc, confirm: true }),
    { name: 'RecoveryError', code: 'not-a-candidate' });
  assert.equal(fs.existsSync(doc), true);
});

test('A-02b adoption creates a new file and never overwrites anything', t => {
  const { root, candidate, candidateBytes, doc } = setup(t);
  const destination = path.join(root, 'recovered.md');
  const result = adoptCandidateAs({ candidatePath: candidate, destinationPath: destination });
  assert.equal(result.status, 'adopted');
  assert.equal(result.effect, 'destination-file-created-readback-verified');
  assert.equal(result.candidateSha256, sha256Hex(candidateBytes));
  assert.equal(fs.readFileSync(destination).equals(candidateBytes), true);
  assert.equal(result.coverage.sourceDocumentOverwritten, false);
  assert.equal(result.coverage.candidateDeleted, false);
  // The candidate stays available for a second look.
  assert.equal(fs.existsSync(candidate), true);

  const existing = path.join(root, 'already-there.md');
  fs.writeFileSync(existing, utf8('protected'));
  const second = adoptCandidateAs({ candidatePath: candidate, destinationPath: existing });
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason, 'destination-exists');
  assert.equal(fs.readFileSync(existing, 'utf8'), 'protected');
  assert.equal(fs.readFileSync(doc).equals(utf8('# 回収\r\n\r\n- 本文\r\n')), true);
});

test('A-02b2 adoption refuses a candidate whose digest is not the expected one', t => {
  const { root, candidate } = setup(t);
  const result = adoptCandidateAs({
    candidatePath: candidate,
    destinationPath: path.join(root, 'wrong.md'),
    expectedSha256: 'a'.repeat(64)
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'candidate-digest-mismatch');
  assert.equal(fs.existsSync(path.join(root, 'wrong.md')), false);
});

test('A-02c discard requires explicit confirmation, then deletes only the candidate', t => {
  const { candidate, doc, raw } = setup(t);
  assert.throws(() => discardCandidate({ candidatePath: candidate }),
    { name: 'RecoveryError', code: 'confirmation-required' });
  assert.equal(fs.existsSync(candidate), true);
  const result = discardCandidate({ candidatePath: candidate, confirm: true });
  assert.equal(result.status, 'discarded');
  assert.equal(result.effect, 'candidate-deleted');
  assert.equal(fs.existsSync(candidate), false);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  const again = discardCandidate({ candidatePath: candidate, confirm: true });
  assert.equal(again.status, 'already-absent');
});

test('A-02d an adopted candidate can be verified as a real file', t => {
  const { root, candidate, candidateBytes } = setup(t);
  const destination = path.join(root, 'recovered.md');
  const adopted = adoptCandidateAs({ candidatePath: candidate, destinationPath: destination });
  assert.equal(adopted.status, 'adopted');
  // The adopted file is an ordinary document, not a candidate: recovery
  // refuses to inspect or delete it, and the session reads it normally.
  assert.throws(() => inspectCandidate({ candidatePath: destination }),
    { name: 'RecoveryError', code: 'not-a-candidate' });
  assert.throws(() => discardCandidate({ candidatePath: destination, confirm: true }),
    { name: 'RecoveryError', code: 'not-a-candidate' });
  const session = openDocument({ path: destination });
  assert.equal(session.disk.sha256, sha256Hex(candidateBytes));
  assert.equal(session.isDirty(), false);
  session.close();
  assert.equal(fs.readFileSync(destination).equals(candidateBytes), true);
});

test('A-02e a candidate left by a real failed save is recoverable end to end', t => {
  const { root, doc } = setup(t);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '本文', newText: '本文（更新）' });
  const expected = session.getBytes();
  let writes = 0;
  const io = {
    ...fs,
    constants: fs.constants,
    writeSync(fd, buffer, offset, length, position) {
      writes += 1;
      if (writes === 1) {
        return fs.writeSync(fd, buffer, offset, Math.min(length, 9), position);
      }
      const error = new Error('injected partial write failure');
      error.code = 'EIO';
      throw error;
    }
  };
  const failing = openDocument({ path: doc, io });
  failing.replaceText({ oldText: '本文', newText: '本文（更新）' });
  const receipt = failing.save();
  assert.equal(receipt.status, 'needs-reconciliation');
  const candidatePath = receipt.candidatePath;
  assert.equal(typeof candidatePath, 'string');
  assert.equal(isCandidateName(candidatePath), true);

  const inspected = inspectCandidate({
    candidatePath, targetPath: doc, expectedSha256: sha256Hex(expected)
  });
  assert.equal(inspected.completeness.completeRelativeToExpectedDigest, false);
  assert.equal(inspected.target.exists, true);

  const adopted = adoptCandidateAs({
    candidatePath, destinationPath: path.join(root, 'recovered.md')
  });
  assert.equal(adopted.status, 'adopted');
  assert.equal(adopted.coverage.sourceDocumentOverwritten, false);

  const discarded = discardCandidate({ candidatePath, confirm: true });
  assert.equal(discarded.status, 'discarded');
  failing.close();
});
