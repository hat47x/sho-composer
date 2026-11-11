'use strict';
// Opt-in acceptance for the TEI → SHO document draft round trip. The test is
// skipped in ordinary CI because it needs the TEI checkout and a Go toolchain.
// The runner itself is scripts/tei-sho-draft-roundtrip-p0.cjs.
//
// A green job from this test is NOT the cross-repository CI evidence: the CI
// round trip lives in the TEI repository and pins a SHO SHA. This test proves
// the runner works against whichever checkout a developer points it at.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TEI_CHECKOUT = process.env.SHO_TEI_ROUNDTRIP_TEI;

test('TEI→SHO draft round-trip opt-in (real draft producer + real consumer)', {
  skip: TEI_CHECKOUT ? false : 'SHO_TEI_ROUNDTRIP_TEI is not set'
}, () => {
  assert.ok(path.isAbsolute(TEI_CHECKOUT), 'the TEI checkout path must be absolute');
  const runner = path.join(__dirname, '..', 'scripts', 'tei-sho-draft-roundtrip-p0.cjs');
  const child = spawnSync(process.execPath, [runner, '--tei', TEI_CHECKOUT], {
    encoding: 'utf8', timeout: 420_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true
  });
  assert.equal(child.status, 0, String(child.stderr || child.stdout).slice(-3000));
  const receipt = JSON.parse(child.stdout);
  assert.equal(receipt.kind, 'sho-tei-draft-roundtrip-receipt');
  // The local runner reads this checkout, so the identity is a git HEAD and the
  // tracked tree is clean. A CI tarball reports the pinned SHA instead.
  assert.equal(typeof receipt.shoCheckoutIsGitRepository, 'boolean');
  assert.equal(receipt.shoCheckoutIsGitRepository, true);
  assert.equal(receipt.shoWorktreeClean, true);
  // Draft production on the TEI side.
  assert.equal(receipt.checks.teiElementDraftProduced, true);
  assert.equal(receipt.checks.teiCRUDDraftProduced, true);
  // Document consumption on the SHO side.
  assert.equal(receipt.checks.shoOpenCreatedDocument, true);
  assert.equal(receipt.checks.shoSaveWithAuthorNote, true);
  assert.equal(receipt.checks.shoResumeAllOccurrencesIntact, true);
  // The save receipt must not claim ingestion or meaning.
  assert.equal(receipt.checks.saveClaimedNoModelIngestion, true);
  // Reconciliation before and after a model change.
  assert.equal(receipt.checks.reconcileCurrentBeforeChange, true);
  assert.equal(receipt.checks.reconcileStaleAfterChange, true);
  assert.equal(receipt.checks.matrixReportedContentChange, true);
  assert.equal(receipt.checks.authorNoteSurvivedModelChange, true);
  // Nothing was rewritten that should not be.
  assert.equal(receipt.checks.storedDraftNotRewritten, true);
  assert.equal(receipt.checks.semanticSourceUnchanged, true);
  // The receipt states what was NOT run; it never claims acceptance or E2E.
  for (const notRun of ['Owner による意味受理', 'TEI Studio からの実組込み']) {
    assert.ok(receipt.notRun.includes(notRun), 'notRun is missing ' + notRun);
  }
  assert.equal(receipt.claims.teiModelIngested, false);
  assert.equal(receipt.claims.acceptedMeaningUpdated, false);
  assert.equal(receipt.claims.ownerAcceptance, false);
  assert.equal(receipt.claims.productE2E, false);
  assert.match(receipt.teiHead, /^[0-9a-f]{40}$/);
  assert.match(receipt.shoHead, /^[0-9a-f]{40}$/);
});

// The runner's grammar is a negative case in its own right: a relative path, a
// missing value, or a non-git SHO directory without a pin must be a usage
// failure, not a run against a guessed path.
test('the round-trip runner refuses a relative or missing TEI path', () => {
  const runner = path.join(__dirname, '..', 'scripts', 'tei-sho-draft-roundtrip-p0.cjs');
  for (const argv of [[], ['--tei'], ['--tei', '.'], ['--tei', '--sho-head']]) {
    const child = spawnSync(process.execPath, [runner, ...argv], {
      encoding: 'utf8', timeout: 60_000, windowsHide: true
    });
    assert.equal(child.status, 2, 'argv=' + JSON.stringify(argv) + ' stderr=' + child.stderr);
    assert.match(child.stderr, /Usage: node scripts\/tei-sho-draft-roundtrip-p0\.cjs/);
  }
});

// A TEI path that is not a TEI checkout is a run failure, not a usage failure:
// the runner starts and refuses before producing anything.
test('the round-trip runner refuses a path that is not a TEI checkout', () => {
  const runner = path.join(__dirname, '..', 'scripts', 'tei-sho-draft-roundtrip-p0.cjs');
  const notTei = fs.mkdtempSync(path.join(os.tmpdir(), 'not-tei-'));
  const child = spawnSync(process.execPath, [runner, '--tei', notTei], {
    encoding: 'utf8', timeout: 60_000, windowsHide: true
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /TEI checkout lacks cmd\/tei/);
});
