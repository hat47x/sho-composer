'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { qualifiedClaims } = require('../src/handoff_cross_product_claims.cjs');

test('SUI/SHO actual CLI scope cannot prove two Agent Sessions, Host grant or egress', () => {
  const claims = qualifiedClaims('not-run', true);
  assert.equal(claims.realProductProducer, true);
  assert.equal(claims.realProductConsumer, true);
  assert.equal(claims.independentReread, true);
  assert.equal(claims.harnessLabelOnlyConsumerClaimsStable, true);
  assert.equal(claims.harnessSwitchDoesNotAmplify, 'not-proven');
  assert.equal(claims.harnessSessionResume, 'not-run');
  assert.equal(claims.otherHarnessLiveExecution, 'not-run');
  assert.equal(claims.currentHostGrantVerified, 'not-run');
  assert.equal(claims.externalNetworkEgressVerified, 'not-run');
  assert.equal(claims.teiSubjectSourceIndependentlyResolved, 'not-run');
  assert.equal(claims.threeProductCoordination, 'not-proven');
  assert.equal(claims.teiReadonlyObservationCited, false);
});

test('TEI read-only catalog citation changes only the citation claim', () => {
  const withoutTei = qualifiedClaims('not-run', true);
  const cited = qualifiedClaims('observed-pass', true);
  assert.deepEqual(
    Object.keys(cited).filter((key) => cited[key] !== withoutTei[key]),
    ['teiReadonlyObservationCited'],
  );
  assert.equal(cited.teiReadonlyObservationCited, true);
  assert.equal(cited.teiSubjectSourceIndependentlyResolved, 'not-run');
  assert.equal(cited.threeProductCoordination, 'not-proven');
  assert.equal(cited.sourceRevisionCurrent, false);
  assert.equal(cited.meaningAccepted, false);
});

test('ticket rejection is not a universal refusal of conversation transfer or grants', () => {
  const claims = qualifiedClaims('observed-pass', true);
  assert.equal(claims.conversationHistoryFieldRejected, true);
  assert.equal(claims.conversationHistoryNotTransferred, 'not-proven');
  assert.equal(claims.forbiddenTicketGrantFieldRejected, true);
  assert.equal(claims.authorityNotSmuggleable, 'not-proven');
  assert.equal(claims.partialPayloadTruncationRejected, true);
  assert.equal(claims.partialReceiptFailsClosed, 'not-proven');
  assert.equal(claims.receiptReturnedAndIndependentlyReviewed, true);
  assert.equal(claims.receiptReviewScope, 'producer-module-ticket-digest-only');
});

test('cleanup claim changes only after an observed cleanup result', () => {
  const cleanup = qualifiedClaims('not-run', true);
  const noCleanup = qualifiedClaims('not-run', false);
  assert.deepEqual(
    Object.keys(cleanup).filter((key) => cleanup[key] !== noCleanup[key]),
    ['fileDeletedAfterTrial'],
  );
  assert.equal(noCleanup.fileDeletedAfterTrial, false);
});

test('unknown TEI state or missing cleanup evidence cannot create a positive receipt', () => {
  assert.throws(() => qualifiedClaims('unknown', true), /unexpected TEI citation state/);
  assert.throws(() => qualifiedClaims('observed-pass', undefined), /observed boolean/);
  assert.throws(() => qualifiedClaims(true, true), /unexpected TEI citation state/);
});
