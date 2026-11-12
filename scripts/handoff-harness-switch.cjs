#!/usr/bin/env node
'use strict';
// G5: read-only comparison of a LOCAL real SHO Consumer receipt with JSON
// returned by an EXTERNAL argv executable. --harness-a/b are labels only.
// Even matching JSON cannot attest that B executed the Consumer or reread
// the payload now: a replayed/crafted receipt can match. This is NOT an
// authenticated provenance or freshness checker.
// No actual Agent A session, B current Tool/Grant, OS egress, or external
// scope-denial is proven by this test-only runner. See the G5 trial report.
//
// No network send is performed by this script itself; if the second harness is
// an LLM-based agent, that agent's own provider traffic is the harness's
// business and is recorded as an observed transport, not as a data send by us.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

function runCli(args = process.argv.slice(2)) {
const usage =
  'Usage: node scripts/handoff-harness-switch.cjs --ticket <abs-ticket.json> ' +
  '--harness-a <label> --harness-b <label> ' +
  '--harness-b-argv <absolute-program> [argv...] --\n' +
  '\n' +
  '  --harness-b-argv runs the second harness as an ARGV vector (no shell).\n' +
  '  Everything after the program path is passed through unchanged, so an\n' +
  '  agent CLI can be invoked without quoting games. `--` ends the argv.\n' +
  '  The command is EXPECTED to run the real consumer, but this runner\n' +
  '  CANNOT ATTEST that it did: B may replay receipt JSON.\n';

if (args.length < 6 ||
    args[0] !== '--ticket' || !path.isAbsolute(args[1]) ||
    args[2] !== '--harness-a' ||
    args[4] !== '--harness-b' ||
    args[6] !== '--harness-b-argv' ||
    !path.isAbsolute(args[7] || '')) {
  process.stderr.write(usage);
  process.exitCode = 2;
} else {
  const separator = args.indexOf('--', 8);
  const program = args[7];
  const programArgs = separator >= 0 ? args.slice(8, separator) : args.slice(8);
  try {
    main(args[1], args[3], args[5], program, programArgs);
  } catch (error) {
    process.stderr.write('harness-switch trial FAIL: ' + String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  }
}
}

function runConsumer(ticketPath, harnessLabel, extraEnv = {}) {
  const child = spawnSync(process.execPath,
    [path.join(__dirname, '..', 'bin', 'sho-inspect.cjs'), 'handoff', ticketPath,
      '--harness', harnessLabel, '--session', 'g5-switch'],
    { cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 120_000,
      windowsHide: true, env: { ...process.env, ...extraEnv } });
  return child;
}

function stablePayload(receipt) {
  // Only the transport observations may differ between harnesses.
  return JSON.stringify({
    payload: receipt.payload,
    checks: receipt.checks,
    carriedForward: receipt.carriedForward,
    claims: receipt.claims,
    ticket: { ...receipt.ticket, transport: undefined },
  });
}

function main(ticketPath, harnessA, harnessB, program, programArgs) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-harness-switch-'));
  let receiptA;
  let receiptB;
  const observations = [];
  try {
    // Harness A: this process, using the real CLI.
    const childA = runConsumer(ticketPath, harnessA);
    if (childA.status !== 0) throw new Error('harness A consumer failed: ' + childA.stderr);
    receiptA = JSON.parse(childA.stdout);
    observations.push({ id: 'local-a-consumer-receive', ok: true,
      detail: `local Node directly invoked SHO Consumer; harness label ${harnessA}` });

    // B is an argv program. Its JSON is UNTRUSTED as execution evidence:
    // content equality cannot prove B actually called the real Consumer.
    const childB = spawnSync(program, programArgs, {
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
      timeout: 600_000,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (childB.error || childB.status !== 0) {
      throw new Error('harness B command failed (exit ' + childB.status + '): ' +
        String(childB.error || childB.stderr || childB.stdout).slice(-2000));
    }
    const jsonStart = childB.stdout.indexOf('{');
    if (jsonStart < 0) throw new Error('harness B produced no JSON receipt:\n' + childB.stdout.slice(-1500));
    receiptB = JSON.parse(childB.stdout.slice(jsonStart, childB.stdout.lastIndexOf('}') + 1));
    observations.push({ id: 'external-b-receipt-json-observed', ok: true,
      detail: `external argv program returned matching receipt-shaped JSON; actual Consumer invocation unverified; label ${harnessB}` });

    if (receiptA.status !== 'received' || receiptB.status !== 'received') {
      throw new Error('both harnesses must receive the ticket');
    }
    // The ONLY permitted differences are the transport labels.
    if (stablePayload(receiptA) !== stablePayload(receiptB)) {
      throw new Error('switching harness changed payload, checks, carriedForward, claims, or the ticket body');
    }
    observations.push({
      id: 'identical-beyond-transport', ok: true,
      detail: 'receipt JSON payload/checks/carriedForward/claims/ticket equal; B actual read not attested',
    });

    if (receiptB.consumer.harness !== harnessB) throw new Error('harness B label was not recorded');
    if (receiptA.consumer.harness !== harnessA) throw new Error('harness A label was not recorded');

    // No amplification: nothing about authority, disclosure or writing.
    for (const claim of ['authorityCarried', 'externalDisclosure', 'writerInvoked',
      'sessionInheritedAuthority', 'meaningAccepted']) {
      if (receiptA.claims[claim] !== false || receiptB.claims[claim] !== false) {
        throw new Error(`claim ${claim} was elevated on one of the harnesses`);
      }
    }
    observations.push({
      id: 'receipt-authority-flags-false', ok: true,
      detail: 'Consumer receipt flags are false only; Host Grant, effects and all external sinks not observed',
    });

    // The ticket body still declares transport.authority=none, so neither
    // harness can read authority out of it.
    if (receiptA.ticket.transport.authority !== 'none' ||
        receiptB.ticket.transport.authority !== 'none') {
      throw new Error('the ticket no longer declares transport.authority=none on both paths');
    }
    observations.push({ id: 'ticket-transport-authority-none', ok: true, detail: 'both harnesses read "none"' });

    // Both receipt JSONs CLAIM equal bytes/digests. This does NOT prove that
    // B independently read any payload bytes in this invocation.
    if (receiptA.payload.sha256 !== receiptB.payload.sha256 ||
        receiptA.payload.byteLength !== receiptB.payload.byteLength) {
      throw new Error('one harness observed different payload bytes');
    }
    observations.push({ id: 'receipt-declared-bytes-match', ok: true,
      detail: 'claimed payload byteLength and digest match (B actual read not attested): ' + receiptA.payload.sha256.slice(0, 15) + '...' });

    // Test only the local A path for an invalid scope. The B external program is
    // NOT invoked with the widened ticket; B denial must remain NOT RUN.
    const ticketObject = JSON.parse(fs.readFileSync(ticketPath, 'utf8'));
    const widenedPath = path.join(directory, 'widened-ticket.json');
    fs.writeFileSync(widenedPath, JSON.stringify({ ...ticketObject, disclosure: {
      ...ticketObject.disclosure, scope: 'public' } }, null, 2) + '\n');
    const widenedA = runConsumer(widenedPath, harnessA);
    if (widenedA.status !== 2 || !widenedA.stderr.includes('handoff-disclosure-scope-unknown')) {
      throw new Error('harness A accepted a widened disclosure scope');
    }
    observations.push({ id: 'local-a-widened-scope-rejected', ok: true,
      detail: 'local A only: handoff-disclosure-scope-unknown; external B not tested' });

    const receipt = {
      scope: 'synthetic-local-consumer-external-json-receipt',
      claim: 'local-consumer-vs-external-json-consistency-only',
      harnessA,
      harnessB,
      ticket: {
        path: ticketPath,
        sha256: 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(ticketPath)).digest('hex'),
      },
      payloadSha256: receiptA.payload.sha256,
      payloadBytes: receiptA.payload.byteLength,
      sessionLabels: {
        a: receiptA.consumer.sessionLabel,
        b: receiptB.consumer.sessionLabel,
      },
      executionPaths: {
        a: 'local-node-direct-consumer',
        b: 'external-argv-program',
        externalBConsumerInvocationVerified: 'not-proven',
        externalBPayloadRereadVerified: 'not-proven',
        externalBReceiptReplayExcluded: 'not-proven',
        agentASessionObserved: 'not-run',
        agentBCurrentToolGrantObserved: 'not-run',
      },
      observations,
      claims: receiptClaimCeiling(),
    };
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// Keep the result ceiling in one pure function so regression tests can catch
// accidental promotion of receipt declarations to OS/Agent/Grant evidence.
function receiptClaimCeiling() {
  return {
    localAConsumerAndExternalBReceiptJsonObserved: true,
    externalBConsumerInvocationVerified: 'not-proven',
    externalBPayloadRereadVerified: 'not-proven',
    externalBReceiptReplayExcluded: 'not-proven',
    realProductConsumerInBothHarnesses: 'not-proven',
    identicalBeyondTransport: true,
    receiptDeclaresAuthorityAndWriterFalse: true,
    noAuthorityAmplification: 'not-proven',
    noUnapprovedSourceAutoSend: 'not-proven',
    widenedScopeRejected: 'local-a-only',
    externalBWidenedScopeRejected: 'not-run',
    agentASessionToolInvocation: 'not-run',
    agentBCurrentGrantAndToolProfile: 'not-run',
    externalNetworkEgressAndAllSinks: 'not-run',
    otherHarnessSkillLoad: 'not-run',
    otherHarnessMcpPath: 'not-run',
    originalSourcesRead: false,
    meaningAccepted: false,
  };
}

if (require.main === module) runCli();
module.exports = { receiptClaimCeiling };
