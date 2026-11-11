'use strict';
// Opt-in acceptance for the G3 SHO <-> SUI round trip. The test is skipped in
// ordinary CI because it needs BOTH checkouts and the SUI Producer test runner.
// The runner itself is scripts/sui-sho-roundtrip-p0.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SUI_FRONTEND = process.env.SHO_SUI_ROUNDTRIP_SUI_FRONTEND;

test('SHO<->SUI G3 round-trip opt-in (real Producer + real Consumer)', {
  skip: SUI_FRONTEND ? false : 'SHO_SUI_ROUNDTRIP_SUI_FRONTEND is not set'
}, () => {
  assert.ok(path.isAbsolute(SUI_FRONTEND), 'the SUI frontend path must be absolute');
  const runner = path.join(__dirname, '..', 'scripts', 'sui-sho-roundtrip-p0.cjs');
  const child = spawnSync(process.execPath, [runner, '--sui-frontend', SUI_FRONTEND], {
    encoding: 'utf8', timeout: 240_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true
  });
  assert.equal(child.status, 0, String(child.stderr || child.stdout).slice(-3000));
  const receipt = JSON.parse(child.stdout);
  assert.equal(receipt.kind, 'sho-sui-g3-roundtrip-receipt');
  // Producer and binding checks.
  assert.equal(receipt.checks.producerTestPassed, true);
  assert.equal(receipt.checks.producerNotSkipped, true);
  assert.equal(receipt.checks.candidateDigestRecomputed, true);
  assert.equal(receipt.checks.structureRevisionBound, true);
  assert.equal(receipt.checks.sourceRevisionBound, true);
  assert.equal(receipt.checks.selectionBound, true);
  // Disclosure and loss checks.
  assert.equal(receipt.checks.undisclosedContentAbsent, true);
  assert.equal(receipt.checks.lossManifestComplete, true);
  assert.equal(receipt.checks.emptyLossRefused, true);
  assert.equal(receipt.checks.tamperedPayloadRefused, true);
  // Adoption and stale-revision checks.
  assert.equal(receipt.checks.separateDraftCreated, true);
  assert.equal(receipt.checks.sourceDocumentUnchanged, true);
  assert.equal(receipt.checks.patchAppliedInBufferOnly, true);
  assert.equal(receipt.checks.explicitSaveAndReopen, true);
  assert.equal(receipt.checks.staleRevisionRefusedNoWrite, true);
  // The receipt states what was NOT run; it never claims meaning acceptance.
  assert.ok(receipt.notRun.includes('文書の意味的受理'));
  assert.equal(receipt.disclosureScope, 'selection-only');
  assert.match(receipt.candidateSha256, /^[0-9a-f]{64}$/);
  assert.match(receipt.structureRevision, /^[0-9a-f]{64}$/);
});
