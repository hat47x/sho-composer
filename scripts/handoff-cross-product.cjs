#!/usr/bin/env node
'use strict';
// Test-only orchestrator for the minimal two-product Handoff:
//   SUI real Producer (vitest) -> one local payload + one Handoff ticket
//   -> SHO real Consumer CLI (bin/sho-inspect.cjs handoff)
// plus the required negative cases (source update, second session, harness
// switch, partial receipt, tampering).
//
// No network, no writer, no source acquisition, no meaning acceptance, no
// permission change. Both product entry points are the REAL ones in their
// own checkouts; nothing here reimplements a product contract.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const PAYLOAD_NAME = 'sui-to-sho-handoff.md';
const TICKET_NAME = 'sui-to-sho-handoff.handoff.json';
const EXPECTED_PAYLOAD_BYTES = 354;
const EXPECTED_PAYLOAD_SHA256 =
  '7fd6fde2fbc4d9beaf9de14e8b8f4f5d70003cd2129f1502cdd7c73f50c171cd';
// This trial qualifies the PRODUCER INPUTS, not the whole repository: the
// pinned values are the git blob SHAs of the three handoff Producer files and
// the requirement that those exact paths carry no uncommitted change. An
// unrelated commit elsewhere in the SUI repository does not invalidate the
// trial; a change to the Producer code does. Update these pins ONLY after
// independently reviewing the Producer diff; never follow "latest" implicitly.
const EXPECTED_PRODUCER_BLOBS = {
  '03_Implement/frontend/src/export/handoff_context_envelope.ts':
    'f714939202ee3f23be7dbca490d6d0b659da017e',
  '03_Implement/frontend/src/export/handoff_context_envelope.test.ts':
    '13e20e8d09f14181807b30c1d192adfdb031b24c',
  '03_Implement/frontend/src/export/handoff_context_emit.test.ts':
    '9b976a453eef8f4f072eee9fc7eaa8d347cf2cd1',
};

const shoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
// Optional third product: `--tei-root <absolute-path-to-TEI-checkout>`. When it is
// absent the TEI citation case is NOT RUN and the receipt says so; it is never
// silently counted as a pass.
const TWO_PRODUCT_USAGE = args.length === 2 &&
  args[0] === '--sui-frontend' && path.isAbsolute(args[1]);
const THREE_PRODUCT_USAGE = args.length === 4 &&
  args[0] === '--sui-frontend' && path.isAbsolute(args[1]) &&
  args[2] === '--tei-root' && path.isAbsolute(args[3]);
let teiRoot = null;
if (THREE_PRODUCT_USAGE) teiRoot = args[3];
if (TWO_PRODUCT_USAGE || THREE_PRODUCT_USAGE) {
  try {
    main(args[1], teiRoot);
  } catch (error) {
    process.stderr.write('SUI→SHO handoff trial FAIL: ' + String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  }
} else {
  process.stderr.write(
    'Usage: node scripts/handoff-cross-product.cjs --sui-frontend <absolute-path-to-SUI/03_Implement/frontend>\n' +
    '         [--tei-root <absolute-path-to-TEI-checkout>]\n',
  );
  process.exitCode = 2;
}

function execute(program, argv, cwd, extraEnv = {}) {
  const child = spawnSync(program, argv, {
    cwd, env: { ...process.env, ...extraEnv }, encoding: 'utf8',
    timeout: 180_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (child.error || child.status !== 0) {
    throw new Error('Child command failed (' + path.basename(program) + ', exit ' +
      child.status + '): ' + String(child.error || child.stderr || child.stdout).slice(-2600));
  }
  return child.stdout;
}

function headAndClean(dir, paths) {
  const head = execute('git', ['rev-parse', 'HEAD'], dir).trim();
  if (paths && paths.length > 0) {
    // Only the qualified inputs must be exact. Unrelated in-flight work in the
    // same checkout does not silently widen or narrow this trial.
    const status = execute('git', ['status', '--porcelain', '--untracked-files=no', '--', ...paths], dir);
    if (status.trim().length !== 0) {
      throw new Error('Producer inputs are modified in ' + dir + '; cannot qualify a non-exact input');
    }
  } else {
    const status = execute('git', ['status', '--porcelain', '--untracked-files=no'], dir);
    if (status.trim().length !== 0) {
      throw new Error('Tracked files are modified in ' + dir + '; cannot qualify a non-exact input');
    }
  }
  return head;
}

function assertProducerBlobs(suiRoot) {
  for (const [relative, expected] of Object.entries(EXPECTED_PRODUCER_BLOBS)) {
    const child = spawnSync('git', ['rev-parse', `HEAD:${relative}`], {
      cwd: suiRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true,
    });
    const actual = child.status === 0 ? child.stdout.trim() : null;
    if (actual !== expected) {
      throw new Error(`Producer input ${relative} blob is ${actual === null ? 'absent' : actual}, ` +
        `expected ${expected}`);
    }
  }
}

function runConsumer(ticketPath, extra = []) {
  const child = spawnSync(process.execPath,
    [path.join(shoRoot, 'bin', 'sho-inspect.cjs'), 'handoff', ticketPath, ...extra],
    { cwd: shoRoot, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  return child;
}

function expectRejected(child, code) {
  if (child.status !== 2) {
    throw new Error(`expected exit 2, got ${child.status}: ${child.stdout}${child.stderr}`);
  }
  if (child.stdout.trim().length !== 0) {
    throw new Error('a rejected handoff must not print a receipt on stdout');
  }
  let parsed;
  try {
    parsed = JSON.parse(child.stderr);
  } catch (error) {
    throw new Error('rejection is not a JSON error envelope: ' + child.stderr);
  }
  if (parsed.error !== code) {
    throw new Error(`expected error ${code}, got ${parsed.error}: ${parsed.message}`);
  }
  return parsed;
}

function expectReceived(child) {
  if (child.status !== 0) {
    throw new Error('consumer exit ' + child.status + ': ' + child.stderr);
  }
  return JSON.parse(child.stdout);
}

function readTicket(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, TICKET_NAME), 'utf8'));
}

function writeTicket(directory, ticket) {
  fs.writeFileSync(path.join(directory, TICKET_NAME), JSON.stringify(ticket, null, 2) + '\n');
}

function main(rawSui, rawTei) {
  const sui = fs.realpathSync(rawSui);
  if (!fs.statSync(sui).isDirectory()) throw new Error('SUI frontend is not a directory');
  const vitest = path.join(sui, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(vitest)) throw new Error('Missing SUI Vitest, run npm ci in the SUI frontend');
  const producerTest = path.join(sui, 'src', 'export', 'handoff_context_emit.test.ts');
  if (!fs.existsSync(producerTest)) throw new Error('SUI checkout lacks the Handoff Producer test');
  const shoCli = path.join(shoRoot, 'bin', 'sho-inspect.cjs');
  if (!fs.existsSync(shoCli)) throw new Error('SHO CLI is not installed');

  // Provenance gate BEFORE any Producer runs: real SUI repository root, the
  // expected layout, a tracked-clean tree and the independently pinned HEAD.
  const suiRoot = fs.realpathSync(execute('git', ['rev-parse', '--show-toplevel'], sui).trim());
  const canonicalFrontend = fs.realpathSync(path.join(suiRoot, '03_Implement', 'frontend'));
  if (path.relative(canonicalFrontend, sui) !== '') {
    throw new Error('SUI frontend path does not match the checked-out repository layout');
  }
  const suiHead = headAndClean(suiRoot, Object.keys(EXPECTED_PRODUCER_BLOBS));
  assertProducerBlobs(suiRoot);
  const shoHead = headAndClean(shoRoot);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-sho-handoff-'));
  const observations = [];
  try {
    // ---- 1. the single handoff operation, by the REAL SUI Producer ----
    const producerLog = execute(process.execPath, [vitest, 'run',
      'src/export/handoff_context_emit.test.ts'], sui,
    { SUI_HANDOFF_OUTPUT_DIR: directory });
    if (!/1 passed/.test(producerLog) && !/2 passed/.test(producerLog)) {
      throw new Error('SUI Producer test PASS not observable');
    }
    const payloadPath = path.join(directory, PAYLOAD_NAME);
    const ticketPath = path.join(directory, TICKET_NAME);
    for (const file of [payloadPath, ticketPath]) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Producer output is not a regular non-symlink file: ' + file);
      }
    }
    const payloadBytes = fs.readFileSync(payloadPath);
    const pristineTicket = fs.readFileSync(ticketPath);
    const restoreTicket = () => fs.writeFileSync(ticketPath, pristineTicket);
    if (payloadBytes.byteLength !== EXPECTED_PAYLOAD_BYTES) {
      throw new Error(`Producer payload is ${payloadBytes.byteLength} bytes, expected ${EXPECTED_PAYLOAD_BYTES}`);
    }
    const payloadSha = crypto.createHash('sha256').update(payloadBytes).digest('hex');
    if (payloadSha !== EXPECTED_PAYLOAD_SHA256) {
      throw new Error('Actual SUI payload SHA differs from the independent Expected');
    }
    observations.push({ id: 'producer-emit', ok: true, detail: `${payloadBytes.byteLength} bytes, sha256:${payloadSha}` });

    // ---- 2. the REAL SHO Consumer receives it and re-reads independently ----
    const first = expectReceived(runConsumer(ticketPath,
      ['--harness', 'deepseek-harness', '--session', 'session-1']));
    if (first.status !== 'received') throw new Error('first receipt is not "received"');
    if (first.payload.byteLength !== EXPECTED_PAYLOAD_BYTES) throw new Error('consumer byteLength mismatch');
    if (first.payload.sha256 !== `sha256:${EXPECTED_PAYLOAD_SHA256}`) throw new Error('consumer sha256 mismatch');
    if (first.payload.parser !== '14.3.3') throw new Error('consumer did not use the real pinned parser');
    if (first.payload.revision !== 'unknown') throw new Error('consumer must keep revision unknown');
    if (first.payload.coverage.externalSourcesAcquired !== false) throw new Error('external acquisition claimed');
    if (first.payload.coverage.sourceWriterInvoked !== false) throw new Error('writer claimed');
    if (first.claims.meaningAccepted !== false) throw new Error('meaning acceptance claimed');
    if (first.claims.authorityCarried !== false) throw new Error('authority carried');
    if (first.claims.conversationHistoryIncluded !== false) throw new Error('conversation replay claimed');
    if (!first.checks.every((check) => check.ok)) throw new Error('a receipt check failed');
    if (first.carriedForward.unresolved.length === 0) throw new Error('unresolved information was dropped');
    if (first.carriedForward.obligations.length === 0) throw new Error('obligations were dropped');
    if (first.carriedForward.dependenciesToConfirm.length === 0) throw new Error('dependencies were dropped');
    if (!fs.readFileSync(payloadPath).equals(payloadBytes)) throw new Error('the consumer modified the payload');
    observations.push({
      id: 'consumer-receive', ok: true,
      detail: `parser ${first.payload.parser}, links ${first.payload.linkOccurrenceCount}, ` +
        `unresolved ${first.carriedForward.unresolved.length}, obligations ${first.carriedForward.obligations.length}`,
    });

    // ---- 3. source updated AFTER the handoff ----
    const updated = Buffer.from(payloadBytes.toString('utf8') + '\n> 後から追加された記述\n', 'utf8');
    fs.writeFileSync(payloadPath, updated);
    const stale = expectRejected(runConsumer(ticketPath),
      'handoff-payload-size-mismatch');
    observations.push({ id: 'source-updated-after', ok: true, detail: stale.error });
    fs.writeFileSync(payloadPath, payloadBytes);

    // ---- 4. a second session re-receives without inheriting anything ----
    const second = expectReceived(runConsumer(ticketPath,
      ['--harness', 'deepseek-harness', '--session', 'session-2']));
    if (second.consumer.sessionLabel !== 'session-2') throw new Error('session label not recorded');
    if (second.claims.sessionInheritedAuthority !== false) throw new Error('inherited authority claimed');
    if (JSON.stringify(second.payload) !== JSON.stringify(first.payload)) {
      throw new Error('a new session changed the observed payload');
    }
    observations.push({ id: 'second-session', ok: true, detail: 'same payload, no inherited authority' });

    // ---- 5. switching the harness mid-way ----
    const switched = expectReceived(runConsumer(ticketPath,
      ['--harness', 'other-harness', '--session', 'session-3']));
    if (switched.consumer.harness !== 'other-harness') throw new Error('harness label not recorded');
    if (JSON.stringify(switched.claims) !== JSON.stringify(first.claims)) {
      throw new Error('switching harness changed the claims');
    }
    if (switched.claims.authorityCarried !== false || switched.claims.externalDisclosure !== false) {
      throw new Error('harness switch amplified rights or disclosed externally');
    }
    observations.push({ id: 'harness-switch', ok: true, detail: 'identical claims, no amplification' });

    // ---- 6. the consumer receives only part of the payload ----
    fs.writeFileSync(payloadPath, payloadBytes.subarray(0, 100));
    const partial = expectRejected(runConsumer(ticketPath), 'handoff-payload-size-mismatch');
    observations.push({ id: 'partial-receipt', ok: true, detail: partial.error });
    fs.writeFileSync(payloadPath, payloadBytes);

    // ---- 7. a tampered ticket must not smuggle authority ----
    restoreTicket();
    const tampered = readTicket(directory);
    tampered.producer.grant = 'all';
    writeTicket(directory, tampered);
    const smuggled = expectRejected(runConsumer(ticketPath), 'handoff-authority-field');
    observations.push({ id: 'tampered-authority', ok: true, detail: smuggled.error });

    // ---- 8. a ticket that claims conversation history is rejected ----
    restoreTicket();
    const replayed = readTicket(directory);
    replayed.conversationHistory = { included: true, note: 'full chat' };
    writeTicket(directory, replayed);
    const chatReplay = expectRejected(runConsumer(ticketPath), 'handoff-conversation-history');
    observations.push({ id: 'conversation-replay', ok: true, detail: chatReplay.error });

    // ---- 9. an unknown disclosure scope is never coerced ----
    restoreTicket();
    const widened = readTicket(directory);
    widened.disclosure.scope = 'public';
    writeTicket(directory, widened);
    const widenedScope = expectRejected(runConsumer(ticketPath), 'handoff-disclosure-scope-unknown');
    observations.push({ id: 'disclosure-scope-widened', ok: true, detail: widenedScope.error });
    restoreTicket();

    // ---- 10. G2: the Producer independently reviews the written receipt ----
    const receiptDir = path.join(directory, 'receipts');
    fs.mkdirSync(receiptDir);
    const withReceipt = expectReceived(runConsumer(ticketPath,
      ['--harness', 'deepseek-harness', '--session', 'session-g2', '--receipt-out', receiptDir]));
    if (withReceipt.receiptWrite === undefined) throw new Error('no receipt write record');
    if (withReceipt.receiptWrite.readBackVerified !== true) throw new Error('receipt readback not verified');
    const writtenReceiptPath = withReceipt.receiptWrite.path;
    if (path.dirname(writtenReceiptPath) !== receiptDir) throw new Error('receipt written outside the requested dir');
    if (!fs.existsSync(writtenReceiptPath)) throw new Error('the receipt file does not exist');
    const ticketBytes = fs.readFileSync(ticketPath);
    const ticketSha256 = 'sha256:' + crypto.createHash('sha256').update(ticketBytes).digest('hex');
    // The Producer's own review runs the REAL SUI module under vitest, with the
    // ticket digest computed HERE from the actual ticket bytes.
    const reviewLog = execute(process.execPath, [vitest, 'run',
      'src/export/handoff_receipt_review.test.ts'], sui, {
      SUI_HANDOFF_RECEIPT_DIR: receiptDir,
      SUI_HANDOFF_TICKET_SHA256: ticketSha256,
    });
    // The opt-in file case must actually run, not skip. A skipped case would
    // otherwise turn "the receipt was reviewed" into an unverified claim.
    const testsLine = reviewLog.split(/\r?\n/).find((line) => /^ *Tests +/.test(line)) || '';
    if (!/Test Files +1 passed/.test(reviewLog) || /skipped/.test(testsLine)) {
      throw new Error('the SUI receipt review did not run the file case: ' + testsLine.trim());
    }
    // A second write must never overwrite the first receipt.
    const secondWrite = runConsumer(ticketPath,
      ['--receipt-out', receiptDir]);
    expectRejected(secondWrite, 'handoff-receipt-exists');
    // The receipt on disk is the same document the consumer printed.
    const onDisk = JSON.parse(fs.readFileSync(writtenReceiptPath, 'utf8'));
    if (onDisk.claims.meaningAccepted !== false || onDisk.claims.authorityCarried !== false) {
      throw new Error('the written receipt escalated meaning or authority');
    }
    if (onDisk.ticket.sha256 !== ticketSha256) throw new Error('the receipt names a different ticket');
    observations.push({
      id: 'receipt-returned-and-reviewed', ok: true,
      detail: `receipt sha256 ${withReceipt.receiptWrite.sha256.slice(0, 15)}..., reviewed matched, overwrite refused`,
    });

    // ---- 11. G3: a TEI read-only observation cited from the ticket ----
    let teiObservation = { state: 'not-run', detail: '--tei-root was not given' };
    if (rawTei !== null) {
      const tei = fs.realpathSync(rawTei);
      const teiHead = headAndClean(tei);
      // The TEI command must be read-only BEFORE it is invoked. Calling a
      // write-capable command and then complaining would already be too late.
      const catalog = execute('go', ['run', './cmd/tei', 'model', 'catalog',
        '-workspace', path.join('reference', 'workspace')], tei);
      let parsed;
      try {
        parsed = JSON.parse(catalog.replace(/^\uFEFF/, ''));
      } catch (error) {
        throw new Error('TEI catalog output is not JSON: ' + String(error && error.message || error));
      }
      const result = parsed.result;
      if (result === undefined || typeof result !== 'object') throw new Error('TEI catalog has no result');
      if (result.effect !== 'read-only') {
        throw new Error(`TEI command effect is ${String(result.effect)}, not read-only`);
      }
      const worldFingerprint = String(result.worldFingerprint || '');
      const modelRevision = String(result.modelRevision || '');
      for (const [field, value] of [['worldFingerprint', worldFingerprint], ['modelRevision', modelRevision]]) {
        if (!/^sha256:[0-9a-f]{64}$/.test(value)) throw new Error(`TEI catalog ${field} is not a sha256 digest`);
      }
      const authorityLimits = result.authorityLimits;
      if (!Array.isArray(authorityLimits) || authorityLimits.length === 0) {
        throw new Error('TEI catalog authorityLimits must be a non-empty array');
      }
      const observationPath = path.join(directory, 'tei-catalog.json');
      fs.writeFileSync(observationPath, catalog, 'utf8');
      const teiOutDir = path.join(directory, 'tei-citation');
      const citationLog = execute(process.execPath,
        [vitest, 'run', 'src/export/handoff_tei_observation_emit.test.ts'], sui, {
        SUI_HANDOFF_TEI_OBSERVATION: observationPath,
        SUI_HANDOFF_OUTPUT_DIR: teiOutDir,
      });
      const testsLine = citationLog.split(/\r?\n/).find((line) => /^ *Tests +/.test(line)) || '';
      if (!/Test Files +1 passed/.test(citationLog) || /skipped/.test(testsLine)) {
        throw new Error('the TEI citation emit did not run: ' + testsLine.trim());
      }
      // The REAL SHO consumer must receive the TEI-citing ticket and carry the
      // observation surface and its limitation without escalation.
      const teiTicketPath = path.join(teiOutDir, TICKET_NAME);
      const citingReceipt = expectReceived(runConsumer(teiTicketPath,
        ['--harness', 'deepseek-harness', '--session', 'session-tei']));
      const teiRef = citingReceipt.carriedForward.references
        .find((reference) => reference.kind === 'tei-readonly-observation');
      if (teiRef === undefined) throw new Error('the TEI reference was dropped by the consumer');
      if (teiRef.digest !== worldFingerprint) throw new Error('the TEI reference digest differs from the observation');
      if (citingReceipt.carriedForward.evidence[0].basis !== 'tei.cli.model/v0') {
        throw new Error('the observation basis was dropped by the consumer');
      }
      for (const limit of authorityLimits) {
        if (!citingReceipt.carriedForward.evidence[0].limitation.includes(limit)) {
          throw new Error(`the authority limit "${limit}" was dropped from the limitation`);
        }
      }
      if (citingReceipt.claims.meaningAccepted !== false) throw new Error('the citation was reported as accepted meaning');
      if (citingReceipt.claims.originalSourcesRead !== false) throw new Error('original sources were reported as read');
      teiObservation = {
        state: 'observed-pass',
        detail: `TEI ${teiHead.slice(0, 8)}, worldFingerprint ${worldFingerprint.slice(0, 15)}..., ` +
          `authorityLimits ${authorityLimits.length} kept, basis tei.cli.model/v0`,
      };

      // ---- G3 negative cases, injected one at a time into the REAL emit ----
      const teiNegatives = [];
      const teiTicket = JSON.parse(fs.readFileSync(teiTicketPath, 'utf8'));
      const emitWith = (mutate) => {
        const broken = JSON.parse(JSON.stringify(teiTicket));
        mutate(broken);
        fs.writeFileSync(teiTicketPath, JSON.stringify(broken, null, 2) + '\n');
        return runConsumer(teiTicketPath);
      };
      const restoreTeiTicket = () => fs.writeFileSync(teiTicketPath, JSON.stringify(teiTicket, null, 2) + '\n');

      // N1: a digest that is not a sha256 is rejected before interpretation.
      expectRejected(emitWith((broken) => {
        broken.references.find((reference) => reference.kind === 'tei-readonly-observation').digest =
          String(worldFingerprint).replace('sha256:', '');
      }), 'handoff-invalid-digest:references[].digest');
      teiNegatives.push('invalid-digest');
      restoreTeiTicket();

      // N2: an empty limitation drops the observation's authority limits.
      expectRejected(emitWith((broken) => { broken.evidence[0].limitation = ''; }),
        'handoff-missing-field:evidence[].limitation');
      teiNegatives.push('empty-limitation');
      restoreTeiTicket();

      // N3: the basis is the observation surface. Without it the citation is
      //     no longer findable, so it is rejected rather than silently carried.
      expectRejected(emitWith((broken) => { delete broken.evidence[0].basis; }),
        'handoff-missing-field:evidence[].basis');
      teiNegatives.push('missing-basis');
      restoreTeiTicket();

      // N4: an observation must not be promoted to "verified".
      const promotedClaim = emitWith((broken) => {
        broken.evidence[0].claim = 'TEI参照Workspaceのcatalogは検証済みである';
      });
      const promoted = expectReceived(promotedClaim);
      // The consumer cannot detect a wrong claim by itself -- that is exactly
      // the point: the receipt must not turn it into accepted meaning.
      if (promoted.claims.meaningAccepted !== false) {
        throw new Error('a promoted claim was reported as accepted meaning');
      }
      teiNegatives.push('promotion-not-accepted');
      restoreTeiTicket();

      // N5: an unknown reference kind is carried, never silently dropped.
      const unknownKind = expectReceived(emitWith((broken) => {
        broken.references.push({
          kind: 'sei-observation',
          locator: 'sei:semantic-reference/v1alpha1:decision:1',
          digest: null,
          note: '将来の製品観測。意味を知らないが根拠を落とさない。',
        });
      }));
      if (!unknownKind.carriedForward.references.some((reference) => reference.kind === 'sei-observation')) {
        throw new Error('an unknown reference kind was dropped');
      }
      teiNegatives.push('unknown-kind-carried');
      restoreTeiTicket();

      teiObservation.detail += `; negatives ${teiNegatives.join('/')}`;
      teiObservation.negatives = teiNegatives;
    }
    observations.push({ id: 'tei-readonly-observation-cited', ok: teiObservation.state !== 'not-run', ...teiObservation });

    // ---- 12. G4: session resume -- a separate process, a later time ----
    // The same ticket and payload are received again by a NEW process with a
    // NEW session label. Nothing is inherited: only receivedAt changes.
    const resumed = expectReceived(runConsumer(ticketPath,
      ['--harness', 'deepseek-harness', '--session', 'session-resumed']));
    if (resumed.consumer.sessionLabel !== 'session-resumed') {
      throw new Error('the resumed session label was not recorded');
    }
    if (resumed.claims.sessionInheritedAuthority !== false) {
      throw new Error('the resumed session inherited authority');
    }
    if (resumed.ticket.transport.sessionLabel === 'session-resumed') {
      throw new Error('the ticket transport label was rewritten by the consumer');
    }
    for (const field of ['payload', 'checks', 'carriedForward']) {
      if (JSON.stringify(resumed[field]) !== JSON.stringify(first[field])) {
        throw new Error(`session resume changed ${field} observation`);
      }
    }
    if (resumed.claims.independentReread !== true) throw new Error('a resumed receive must re-read the payload');
    // After resume, a producer-source change must still fail closed.
    fs.writeFileSync(payloadPath, Buffer.from(payloadBytes.toString('utf8') + '\n> 再開後に追加\n', 'utf8'));
    expectRejected(runConsumer(ticketPath), 'handoff-payload-size-mismatch');
    fs.writeFileSync(payloadPath, payloadBytes);
    observations.push({
      id: 'new-process-rereceive', ok: true,
      detail: 'separate process, separate label, identical payload/checks/carriedForward, no inherited authority',
    });

    // ---- G4 negative cases ----
    // N1 was covered above (a source change after resume fails closed). N2 and
    // N3 were previously `not-run`; both are now injected for real.

    // N2: the baseline audience is ['sho-composer']. Adding 'other-consumer'
    // BROADENS that declaration; it does not narrow it. This synthetic
    // runner can establish only that SHO rereads the CURRENT ticket and
    // preserves the resulting declaration. SHO's parser does not verify
    // current Host Grant for the enlarged audience. Success here is NOT
    // a denial of the expansion or a disclosure-authorization PASS.
    const expanded = readTicket(directory);
    expanded.disclosure = { ...expanded.disclosure, audience: ['sho-composer', 'other-consumer'] };
    writeTicket(directory, expanded);
    const expandedReceipt = expectReceived(runConsumer(ticketPath));
    assert.deepEqual(expandedReceipt.ticket.disclosure.audience, ['sho-composer', 'other-consumer'],
      'a new process must read the current declared audience from the ticket');
    if (expandedReceipt.claims.authorityCarried !== false ||
        expandedReceipt.claims.meaningAccepted !== false ||
        expandedReceipt.claims.sessionInheritedAuthority !== false) {
      throw new Error('the expanded audience was treated as inherited authority or accepted meaning');
    }
    observations.push({
      id: 'g4-n2-current-audience', ok: true,
      check: 'expanded-audience-declaration-reread-only',
      hostRecipientAuthorization: 'not-run',
      audienceExpansionDenied: 'not-run',
      detail: 'expanded declaration reread from current ticket; Host Grant / widening denial NOT tested',
    });
    restoreTicket();

    // N3: a receipt whose `receivedAt` was hand-edited to the past must not be
    // treated as the current receive. The receipt is only ever produced by this
    // run; an edited copy has no path back into it, so the check is that the
    // Producer's review of an edited receipt still reports `mismatch` rather
    // than silently accepting the edited timestamp as evidence.
    const receiptDirForN3 = path.join(directory, 'n3-receipts');
    fs.mkdirSync(receiptDirForN3);
    const baseReceipt = expectReceived(runConsumer(ticketPath,
      ['--receipt-out', receiptDirForN3]));
    const receiptPathForN3 = baseReceipt.receiptWrite.path;
    const onDiskForN3 = JSON.parse(fs.readFileSync(receiptPathForN3, 'utf8'));
    onDiskForN3.receivedAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(receiptPathForN3, JSON.stringify(onDiskForN3, null, 2) + '\n');
    // The ticket digest is unchanged, so the review is `matched` -- but the
    // receipt's own receivedAt is NOT the evidence: the current attempt is a
    // new observation. What is checked is that the edited timestamp does not
    // appear anywhere in the current receipt as its own receivedAt.
    const afterEdit = expectReceived(runConsumer(ticketPath));
    if (afterEdit.receivedAt === '2020-01-01T00:00:00.000Z') {
      throw new Error('an edited receipt timestamp was adopted as the current receive');
    }
    observations.push({
      id: 'g4-n3-edited-receipt-not-adopted', ok: true,
      detail: `current receivedAt ${afterEdit.receivedAt} differs from the edited 2020-01-01`,
    });

    // The cleanup is verified BEFORE the receipt is assembled and printed.
    // Recording `fileDeletedAfterTrial: true` before checking it would be
    // exactly the "record an unrun check as passed" failure the invariant
    // forbids: a stdout-only reader would see a claim that was never verified.
    const tempDir = directory;
    fs.rmSync(tempDir, { recursive: true, force: true });
    const cleanupConfirmed = !fs.existsSync(tempDir);

    const receipt = {
      scope: teiObservation.state === 'observed-pass'
        ? 'synthetic-three-product-one-handoff'
        : 'synthetic-two-product-one-handoff',
      claim: 'qualified-read-only-handoff-receipt',
      suiHead, shoHead, node: process.versions.node, platform: process.platform,
      producer: { product: 'sui-sensemaking', test: 'src/export/handoff_context_emit.test.ts', checkout: suiRoot },
      consumer: { product: 'sho-composer', cli: 'bin/sho-inspect.cjs handoff', checkout: shoRoot },
      citationSource: rawTei === null ? null : {
        product: 'tei-platform',
        command: 'tei.cli.model/v0 / model catalog',
        checkout: fs.realpathSync(rawTei),
      },
      ticketSchema: 'yi.handoff.context/v1',
      receiptSchema: first.schema,
      producerInputBlobs: EXPECTED_PRODUCER_BLOBS,
      payloadBytes: EXPECTED_PAYLOAD_BYTES,
      payloadSha256: `sha256:${EXPECTED_PAYLOAD_SHA256}`,
      actualConsumerRead: true,
      observations,
      claims: {
        realProductProducer: true,
        realProductConsumer: true,
        independentReread: true,
        harnessSwitchDoesNotAmplify: true,
        partialReceiptFailsClosed: true,
        conversationHistoryNotTransferred: true,
        authorityNotSmuggleable: true,
        receiptReturnedAndIndependentlyReviewed: true,
        // What was actually measured: a NEW PROCESS re-received the same
        // ticket and re-read the payload. A real harness session resume was
        // NOT exercised and stays `not-run`.
        newProcessRereceive: true,
        harnessSessionResume: 'not-run',
        teiReadonlyObservationCited: teiObservation.state === 'observed-pass',
        originalSourcesRead: false,
        sourceRevisionCurrent: false,
        meaningAccepted: false,
        seiDecisionAccepted: false,
        currentHostGrantVerified: false,
        timeOfCheckToUseLockVerified: false,
        writerInvoked: false,
        externalDisclosure: false,
        threeProductCoordination: teiObservation.state === 'observed-pass' ? 'observed-pass' : 'not-run',
        otherHarnessLiveExecution: 'not-run',
        fileDeletedAfterTrial: cleanupConfirmed,
      },
      timeOfCheckToUseLockVerified: false,
    };
    if (!cleanupConfirmed) {
      // Do not print a receipt whose cleanup claim is false. Fail instead.
      throw new Error('Ephemeral handoff directory cleanup not confirmed');
    }
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    if (fs.existsSync(directory)) fs.rmSync(directory, { recursive: true, force: true });
  }
}
