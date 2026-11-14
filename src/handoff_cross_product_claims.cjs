'use strict';

// A claim ceiling for the existing test-only SUI -> SHO orchestrator.
// This is not a grant evaluator, source resolver, or an additional Handoff schema.
function qualifiedClaims(teiState, cleanupConfirmed) {
  if (teiState !== 'observed-pass' && teiState !== 'not-run') {
    throw new TypeError('unexpected TEI citation state: ' + teiState);
  }
  if (typeof cleanupConfirmed !== 'boolean') {
    throw new TypeError('cleanup must have an observed boolean result');
  }
  return {
    realProductProducer: true, // real SUI Producer code with pinned synthetic inputs
    realProductConsumer: true, // real SHO Consumer CLI and payload byte reread
    independentReread: true,
    harnessLabelOnlyConsumerClaimsStable: true,
    harnessSwitchDoesNotAmplify: 'not-proven', // no real second Agent/Tool/Grant
    partialPayloadTruncationRejected: true,
    partialReceiptFailsClosed: 'not-proven', // only truncated payload was injected
    conversationHistoryFieldRejected: true,
    conversationHistoryNotTransferred: 'not-proven', // external Agent history unobserved
    forbiddenTicketGrantFieldRejected: true,
    authorityNotSmuggleable: 'not-proven', // no Host/Provider authority/egress observation
    receiptReturnedAndIndependentlyReviewed: true, // real SUI Producer module reviewed ticket digest
    receiptReviewScope: 'producer-module-ticket-digest-only',
    newProcessRereceive: true,
    harnessSessionResume: 'not-run',
    teiReadonlyObservationCited: teiState === 'observed-pass',
    teiSubjectSourceIndependentlyResolved: 'not-run',
    originalSourcesRead: false,
    sourceRevisionCurrent: false,
    meaningAccepted: false,
    seiDecisionAccepted: false,
    currentHostGrantVerified: 'not-run',
    externalNetworkEgressVerified: 'not-run',
    timeOfCheckToUseLockVerified: false,
    writerInvoked: false,
    externalDisclosure: false, // local Consumer-reported flag; not a Host egress proof
    threeProductCoordination: 'not-proven', // optional TEI catalog is citation, not target rebind
    otherHarnessLiveExecution: 'not-run',
    fileDeletedAfterTrial: cleanupConfirmed,
  };
}
module.exports = { qualifiedClaims };
