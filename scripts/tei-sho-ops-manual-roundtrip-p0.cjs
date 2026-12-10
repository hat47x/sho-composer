#!/usr/bin/env node
'use strict';
// Test-only orchestrator for the SHO -> TEI operation-manual round trip:
//
//   real SHO exporter on the synthetic runbook fixture
//     -> real TEI `tei operations-manual` on the exported *.ops.md
//     -> the artifactDigest TEI reports is compared with the exporter receipt.
//
// It runs both real product entry points against one ephemeral directory. No
// network, no meaning acceptance, no real runbook (the real walkthrough is not
// on SHO main yet), no database, no SHO Writer save.
//
// Usage:
//   node scripts/tei-sho-ops-manual-roundtrip-p0.cjs --tei <absolute-path-to-TEI-checkout> [--keep]
//
// The TEI checkout must be a git repository whose tracked files are clean, so a
// synthetic checkout cannot be mistaken for the real product.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const shoRoot = path.resolve(__dirname, '..');
const sha256Hex = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digestOf = bytes => 'sha256:' + sha256Hex(bytes);

const RUNBOOK_FIXTURE = path.join(shoRoot, 'test', 'fixtures', 'sho-walkthrough-runbook.md');
const RUNBOOK_REAL = path.join(shoRoot, 'docs', 'sho-authoring-walkthrough-2026-12.md');
const EXPORTER = path.join(shoRoot, 'bin', 'sho-ops-manual-export.cjs');
const MANUAL_ID = 'sho-authoring-walkthrough';

// resolveRunbook uses the real SHO authoring walkthrough when it is on the
// checkout, and the synthetic fixture otherwise. The receipt records which one
// was read, so a partner cannot mistake the fixture for the real document.
function resolveRunbook() {
  if (fs.existsSync(RUNBOOK_REAL)) return { path: RUNBOOK_REAL, kind: 'real' };
  return { path: RUNBOOK_FIXTURE, kind: 'fixture' };
}

function usage() {
  return 'usage: node scripts/tei-sho-ops-manual-roundtrip-p0.cjs --tei <absolute-path-to-TEI-checkout> [--keep]\n' +
    '\n' +
    'Runs the real SHO exporter and the real TEI operations-manual command once and\n' +
    'checks that the manual identity the two products report is the same digest.\n' +
    'The runbook is the REAL authoring walkthrough (docs/sho-authoring-walkthrough-\n' +
    '2026-12.md) when it is on the checkout, and the synthetic fixture otherwise;\n' +
    'the receipt records which one was read (runbookKind). The CI job requires the\n' +
    'real document. The export is a projection: one step per command-bearing\n' +
    'section; prose, conditions and side effects are not exported. No meaning\n' +
    'acceptance, no database, no Writer save.\n';
}

function parseArgs(argv) {
  const args = { tei: '', keep: false };
  let positional = 0;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tei') {
      if (i + 1 >= argv.length) throw new Error('--tei needs a path');
      args.tei = path.resolve(argv[++i]);
      positional++;
      continue;
    }
    if (arg === '--keep') { args.keep = true; continue; }
    throw new Error('unknown argument ' + arg);
  }
  if (positional !== 1 || args.tei === '') throw new Error('exactly one --tei <path> is required');
  return args;
}

function execute(command, commandArgs, cwd, extraEnv = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd, encoding: 'utf8', env: { ...process.env, ...extraEnv }, windowsHide: true,
    maxBuffer: 16 * 1024 * 1024
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('command failed: ' + command + ' ' + commandArgs.join(' ') +
      ' (exit ' + result.status + ')\nstdout: ' + (result.stdout || '').slice(0, 800) +
      '\nstderr: ' + (result.stderr || '').slice(0, 800));
  }
  return result.stdout;
}

// countManualRows counts the tei-ops-step table rows and subtracts the header
// and divider of every fence, so the number of steps is derived from the
// exported bytes rather than from the exporter's own report.
function countSteps(manual) {
  const blocks = (manual.match(/```tei-ops-step/g) || []).length;
  const rows = (manual.match(/^\| /gm) || []).length;
  return { blocks, steps: rows - 2 * blocks };
}

function roundTrip(args) {
  const tei = args.tei;
  if (!fs.existsSync(path.join(tei, 'cmd', 'tei', 'main.go'))) throw new Error('not a TEI checkout: ' + tei);
  const teiHead = execute('git', ['-C', tei, 'rev-parse', 'HEAD'], tei).trim();
  const dirty = execute('git', ['-C', tei, 'status', '--porcelain'], tei).trim();
  if (dirty !== '') throw new Error('the TEI checkout has uncommitted changes; a synthetic checkout proves nothing');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-tei-ops-manual-'));
  // The SHO side of the pair is this checkout's exact HEAD, recorded so the
  // CI job can bind the receipt to the code that produced it.
  const shoHead = execute('git', ['-C', shoRoot, 'rev-parse', 'HEAD'], shoRoot).trim();
  try {
    // ---- 1. Real SHO exporter: runbook -> manual + identity receipt -------
    const runbook = resolveRunbook();
    const manualPath = path.join(tmp, 'manual.ops.md');
    const receiptPath = path.join(tmp, 'receipt.json');
    // No --verified-at: the exporter records a verification date only when the
    // caller supplies one backed by real verification evidence, and this
    // attempt produces none.
    execute(process.execPath, [EXPORTER, runbook.path,
      '--out', manualPath, '--receipt', receiptPath], shoRoot);
    const manual = fs.readFileSync(manualPath, 'utf8');
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    const runbookBytes = fs.readFileSync(runbook.path);
    if (receipt.schemaVersion !== 'sho.ops-manual.export-receipt/v1') {
      throw new Error('unexpected receipt schema: ' + receipt.schemaVersion);
    }
    if (receipt.manual !== MANUAL_ID) throw new Error('unexpected manual id: ' + receipt.manual);
    if (receipt.manualDigest !== digestOf(Buffer.from(manual, 'utf8'))) {
      throw new Error('the receipt manualDigest does not match the exported manual bytes');
    }
    if (receipt.runbookDigest !== digestOf(runbookBytes)) {
      throw new Error('the receipt runbookDigest does not match the runbook bytes');
    }
    const manualCount = countSteps(manual);
    if (manualCount.blocks !== manualCount.steps) {
      throw new Error('the exported manual is not one step per fence: ' +
        JSON.stringify(manualCount));
    }

    // ---- 2. Real TEI CLI: read the exported manual -------------------------
    const binary = path.join(tmp, process.platform === 'win32' ? 'tei.exe' : 'tei');
    execute('go', ['build', '-o', binary, './cmd/tei'], tei, {
      GOMODCACHE: process.env.GOMODCACHE || '',
      GOPATH: process.env.GOPATH || '',
      GOCACHE: process.env.GOCACHE || '',
      GOTMPDIR: process.env.GOTMPDIR || os.tmpdir()
    });
    const raw = execute(binary, ['operations-manual', '-root', tmp,
      '-workspace', path.join(tei, 'reference', 'workspace')], tmp);
    let envelope;
    try { envelope = JSON.parse(raw); } catch (error) {
      throw new Error('TEI did not answer JSON: ' + raw.slice(0, 800));
    }
    if (envelope.ok !== true) throw new Error('TEI operations-manual did not answer ok: ' + raw.slice(0, 800));
    const consistency = envelope.result && envelope.result.consistency;
    if (!consistency) throw new Error('the envelope has no consistency result');
    const reading = envelope.result.reading;
    if (!reading || reading.manuals.length !== 1) {
      throw new Error('TEI read ' + (reading ? reading.manuals.length : 'no') + ' manuals, want 1');
    }
    const manualEntry = reading.manuals[0];
    if (manualEntry.id !== MANUAL_ID) {
      throw new Error('TEI read manual ' + manualEntry.id + ', want ' + MANUAL_ID);
    }
    if (manualEntry.steps.length !== manualCount.steps) {
      throw new Error('TEI read ' + manualEntry.steps.length + ' steps, the bytes have ' + manualCount.steps);
    }
    if (manualEntry.artifactDigest !== receipt.manualDigest) {
      throw new Error('the TEI artifactDigest and the SHO receipt manualDigest differ: ' +
        manualEntry.artifactDigest + ' vs ' + receipt.manualDigest);
    }
    // The exporter writes no application; TEI must state that rather than
    // resolve it silently.
    const stated = consistency.checks.some(check => check.code === 'manual-without-application');
    if (!stated) throw new Error('TEI did not state the missing application');

    return {
      kind: 'sho-tei-ops-manual-roundtrip-receipt',
      teiHead,
      shoHead,
      ...(process.env.GITHUB_RUN_ID ? { runId: process.env.GITHUB_RUN_ID } : {}),
      shoRunbook: path.relative(shoRoot, runbook.path),
      runbookKind: runbook.kind,
      manualId: MANUAL_ID,
      manualDigest: receipt.manualDigest,
      runbookDigest: receipt.runbookDigest,
      teiReportedArtifactDigest: manualEntry.artifactDigest,
      stepCount: manualCount.steps,
      checks: {
        shoExportProducedManual: manualCount.steps > 0,
        receiptDigestsMatchBytes: true,
        teiReadManual: reading.manuals.length === 1,
        teiStepCountMatchesBytes: manualEntry.steps.length === manualCount.steps,
        teiArtifactDigestMatchesReceipt: manualEntry.artifactDigest === receipt.manualDigest,
        teiStatedManualWithoutApplication: stated
      },
      claims: {
        realRunbookUsed: runbook.kind === 'real',
        shoWriterSaved: false,
        meaningAcceptedByOwner: false,
        teiStudioEmbedded: false,
        productE2E: false
      },
      notRun: [
        ...(runbook.kind === 'fixture'
          ? ['実手順書（docs/sho-authoring-walkthrough-2026-12.md は origin/main 未統合）']
          : []),
        'SHO Writer での保存とレビュー単位',
        '実DB・実Commandの挙動',
        'Owner による意味受理'
      ]
    };
  } finally {
    if (!args.keep) fs.rmSync(tmp, { recursive: true, force: true });
    else process.stderr.write('kept: ' + tmp + '\n');
  }
}

function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) { process.stdout.write(usage()); return 0; }
  let args;
  try { args = parseArgs(argv); } catch (error) {
    process.stderr.write(String(error.message) + '\n\n' + usage());
    return 2;
  }
  try {
    const receipt = roundTrip(args);
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    return 0;
  } catch (error) {
    process.stderr.write('roundtrip failed: ' + String(error.message) + '\n');
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { countSteps };



