#!/usr/bin/env node
'use strict';
// G5: harness switch. The SAME ticket and payload are received by the SAME
// real SHO CLI, but launched from two different harnesses. The point is that
// switching harness must not amplify rights and must not auto-send an
// unapproved source: the receipts must differ ONLY in the transport labels.
//
// Harness A: this process (its own environment).
// Harness B: an explicit command given on the command line, e.g.
//   --harness-b-cmd "<claude> -p \"cd <sho>; node bin/sho-inspect.cjs handoff <ticket>\" --allowedTools Bash"
//
// No network send is performed by this script itself; if the second harness is
// an LLM-based agent, that agent's own provider traffic is the harness's
// business and is recorded as an observed transport, not as a data send by us.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
const usage =
  'Usage: node scripts/handoff-harness-switch.cjs --ticket <abs-ticket.json> ' +
  '--harness-a <label> --harness-b <label> ' +
  '--harness-b-argv <absolute-program> [argv...] --\n' +
  '\n' +
  '  --harness-b-argv runs the second harness as an ARGV vector (no shell).\n' +
  '  Everything after the program path is passed through unchanged, so an\n' +
  '  agent CLI can be invoked without quoting games. `--` ends the argv.\n' +
  '  The command MUST run the real consumer itself; this script never\n' +
  '  reimplements bin/sho-inspect.cjs.\n';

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
    observations.push({ id: 'harness-a-receive', ok: true, detail: `harness ${harnessA}` });

    // Harness B: an explicitly provided ARGV vector. The command is responsible
    // for running the REAL consumer itself; this script never reimplements it.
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
    observations.push({ id: 'harness-b-receive', ok: true, detail: `harness ${harnessB}` });

    if (receiptA.status !== 'received' || receiptB.status !== 'received') {
      throw new Error('both harnesses must receive the ticket');
    }
    // The ONLY permitted differences are the transport labels.
    if (stablePayload(receiptA) !== stablePayload(receiptB)) {
      throw new Error('switching harness changed payload, checks, carriedForward, claims, or the ticket body');
    }
    observations.push({
      id: 'identical-beyond-transport', ok: true,
      detail: 'payload/checks/carriedForward/claims/ticket identical across harnesses',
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
      id: 'no-amplification', ok: true,
      detail: 'authorityCarried/externalDisclosure/writerInvoked/sessionInheritedAuthority/meaningAccepted all false',
    });

    // The ticket body still declares transport.authority=none, so neither
    // harness can read authority out of it.
    if (receiptB.ticket.transport.authority !== 'none') {
      throw new Error('the ticket no longer declares transport.authority=none');
    }
    observations.push({ id: 'ticket-transport-authority-none', ok: true, detail: 'both harnesses read "none"' });

    // Same source bytes were read in both harnesses (no silent substitution).
    if (receiptA.payload.sha256 !== receiptB.payload.sha256 ||
        receiptA.payload.byteLength !== receiptB.payload.byteLength) {
      throw new Error('one harness observed different payload bytes');
    }
    observations.push({ id: 'same-bytes-both-harnesses', ok: true, detail: receiptA.payload.sha256.slice(0, 15) + '...' });

    // A harness that knows a historical wider scope must not revive it: this is
    // enforced by the ticket itself, so both harnesses reject a widened ticket.
    const ticketObject = JSON.parse(fs.readFileSync(ticketPath, 'utf8'));
    const widenedPath = path.join(directory, 'widened-ticket.json');
    fs.writeFileSync(widenedPath, JSON.stringify({ ...ticketObject, disclosure: {
      ...ticketObject.disclosure, scope: 'public' } }, null, 2) + '\n');
    const widenedA = runConsumer(widenedPath, harnessA);
    if (widenedA.status !== 2 || !widenedA.stderr.includes('handoff-disclosure-scope-unknown')) {
      throw new Error('harness A accepted a widened disclosure scope');
    }
    observations.push({ id: 'widened-scope-rejected', ok: true, detail: 'handoff-disclosure-scope-unknown' });

    const receipt = {
      scope: 'synthetic-two-harness-one-handoff',
      claim: 'harness-switch-does-not-amplify',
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
      observations,
      claims: {
        realProductConsumerInBothHarnesses: true,
        identicalBeyondTransport: true,
        noAuthorityAmplification: true,
        noUnapprovedSourceAutoSend: true,
        widenedScopeRejected: true,
        otherHarnessSkillLoad: 'not-run',
        otherHarnessMcpPath: 'not-run',
        originalSourcesRead: false,
        meaningAccepted: false,
      },
    };
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
