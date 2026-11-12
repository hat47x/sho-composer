'use strict';
// This is a test-only machine-receipt claim ceiling, NOT an external Harness test.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const beforeImport = process.exitCode;
const { receiptClaimCeiling } = require('../scripts/handoff-harness-switch.cjs');

test('G5: importing the test-only runner does not run its CLI', () => {
  assert.equal(process.exitCode, beforeImport);
});

test('G5: machine result says local A + external argv B, not two verified Agent sessions', () => {
  const c = receiptClaimCeiling();
  assert.equal(c.localAConsumerAndExternalBReceiptJsonObserved, true);
  assert.equal(c.externalBConsumerInvocationVerified, 'not-proven');
  assert.equal(c.externalBPayloadRereadVerified, 'not-proven');
  assert.equal(c.externalBReceiptReplayExcluded, 'not-proven');
  assert.equal(c.identicalBeyondTransport, true);
  assert.equal(c.receiptDeclaresAuthorityAndWriterFalse, true);
  assert.equal(c.realProductConsumerInBothHarnesses, 'not-proven');
  assert.equal(c.agentASessionToolInvocation, 'not-run');
  assert.equal(c.agentBCurrentGrantAndToolProfile, 'not-run');
});

test('G5: A-only widened-scope rejection cannot become B/egress/Host PASS', () => {
  const c = receiptClaimCeiling();
  assert.equal(c.widenedScopeRejected, 'local-a-only');
  assert.equal(c.externalBWidenedScopeRejected, 'not-run');
  assert.equal(c.noAuthorityAmplification, 'not-proven');
  assert.equal(c.noUnapprovedSourceAutoSend, 'not-proven');
  assert.equal(c.externalNetworkEgressAndAllSinks, 'not-run');
  assert.equal(c.otherHarnessSkillLoad, 'not-run');
  assert.equal(c.otherHarnessMcpPath, 'not-run');
  for (const key of ['noAuthorityAmplification', 'noUnapprovedSourceAutoSend',
    'realProductConsumerInBothHarnesses', 'externalBWidenedScopeRejected',
    'externalBConsumerInvocationVerified', 'externalBPayloadRereadVerified',
    'externalBReceiptReplayExcluded']) {
    assert.notEqual(c[key], true, key + ' must not be promoted to boolean PASS');
  }
});

test('G5: CLI refuses missing external program without fabricating a receipt', () => {
  const runner = path.resolve(__dirname, '../scripts/handoff-harness-switch.cjs');
  const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--harness-b-argv/);
  assert.doesNotMatch(r.stdout, /"claims"/);
});
