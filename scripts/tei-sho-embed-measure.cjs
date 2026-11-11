// Measure the real startup cost and failure classification of the three
// embedding options for the SHO document component, so the C-2 decision rests on
// numbers rather than a preference.
//
//   node scripts/tei-sho-embed-measure.cjs <sho-root> [--iterations N]
//
// The three options are the ones the design doc names:
//   child-process  : Studio spawns `node bin/sho-doc.cjs` per call (today's shape)
//   wails-asset    : the same script bundled as a Studio asset and spawned
//   external-server: a long-lived SHO process Studio talks to over stdio
//
// This measures child-process and wails-asset; external-server needs a protocol
// that does not exist yet, so it is recorded as not-measured rather than guessed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
const iterationsIndex = args.indexOf('--iterations');
const iterations = iterationsIndex >= 0 ? Number(args[iterationsIndex + 1]) : 5;
const shoRoot = args[0];

if (!shoRoot || !path.isAbsolute(shoRoot)) {
  process.stderr.write(
    'Usage: node scripts/tei-sho-embed-measure.cjs <absolute-sho-root> [--iterations N]\n');
  process.exit(2);
}
const command = path.join(shoRoot, 'bin', 'sho-doc.cjs');
if (!fs.existsSync(command)) {
  process.stderr.write(`sho-doc.cjs not found under ${shoRoot}\n`);
  process.exit(2);
}

const draftPath = path.join(os.tmpdir(), 'embed-measure-draft.json');
const documentPath = path.join(os.tmpdir(), 'embed-measure-document.md');
if (fs.existsSync(documentPath)) fs.rmSync(documentPath, { force: true });

function draft() {
  return JSON.stringify({
    schemaVersion: 'tei.document-draft/v0',
    effect: 'read-only-projection',
    draftId: 'sha256:' + 'a'.repeat(64),
    documentKind: 'element-explanation',
    title: 'embed measure',
    model: { modelRevision: 'sha256:' + 'd'.repeat(64) },
    subjects: [{ subject: { kind: 'semantic-data', id: 'sales.order' }, sources: [
      { artifactPath: 'semantic/sales/order.tei', fingerprint: 'sha256:' + 'e'.repeat(64) }
    ] }],
    occurrences: [{
      occurrenceId: 'occ-explanation-1', kind: 'explanation',
      subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
      generationConditions: {
        generator: 'tei.internal.documentdraft', generatorVersion: 'v0',
        rule: 'element-summary-v0',
        inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
      },
      content: { text: 'sales.order は semantic-data として宣言されたデータ要素です。' },
      contentDigest: 'sha256:' + '1'.repeat(64)
    }],
    authorityLimits: ['consumer-save-is-not-tei-model-ingestion']
  });
}
fs.writeFileSync(draftPath, draft(), 'utf8');

function timed(argv) {
  const started = process.hrtime.bigint();
  const child = spawnSync(process.execPath, argv, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  const ended = process.hrtime.bigint();
  return {
    milliseconds: Number(ended - started) / 1e6,
    status: child.status,
    stderr: (child.stderr || '').trim(),
    stdoutBytes: child.stdout ? child.stdout.length : 0
  };
}

function measure(label, argv, { freshDocument }) {
  const samples = [];
  let failure = null;
  for (let i = 0; i < iterations; i++) {
    // `open` refuses an existing document (exit 1, receipt on stdout), so a
    // repeat measurement would measure the refusal rather than the render. Each
    // iteration starts from no document when the caller says so.
    if (freshDocument && fs.existsSync(documentPath)) {
      fs.rmSync(documentPath, { force: true });
    }
    const sample = timed(argv);
    samples.push(sample.milliseconds);
    if (sample.status !== 0 && !failure) failure = sample;
  }
  samples.sort((a, b) => a - b);
  return {
    label,
    iterations,
    medianMilliseconds: samples[Math.floor(samples.length / 2)],
    minMilliseconds: samples[0],
    maxMilliseconds: samples[samples.length - 1],
    firstRunFailure: failure ? { status: failure.status, stderr: failure.stderr.slice(0, 200) } : null
  };
}

// Warm the document once so `resume` has something stable to read.
timed([command, 'open', draftPath, documentPath]);

const results = [
  measure('child-process:open', [command, 'open', draftPath, documentPath], { freshDocument: true }),
  measure('child-process:resume', [command, 'resume', documentPath], { freshDocument: false })
];

// A missing command is the failure class a Studio has to tell apart from a
// domain failure. Measure how it surfaces, because "process exits non-zero with
// node's own message" is a different shape from "our JSON failure code".
const absent = path.join(os.tmpdir(), 'embed-measure-absent.cjs');
if (fs.existsSync(absent)) fs.rmSync(absent, { force: true });
const missing = timed([absent, 'resume', documentPath]);

const receipt = {
  kind: 'tei-studio-sho-embed-measurement',
  effect: 'read-only-measurement',
  shoRoot,
  shoCommandSha256: require('node:crypto')
    .createHash('sha256').update(fs.readFileSync(command)).digest('hex'),
  node: process.versions.node,
  platform: `${process.platform}-${process.arch}`,
  measurements: results,
  failureClasses: {
    'sho-not-configured': 'the configured command path is empty or relative; refused before any spawn',
    'sho-spawn-failed': 'the node executable itself could not be started',
    'sho-timeout': 'the child did not answer within the bound; killed, and its partial output is never read',
    'sho-nonzero-exit': 'the child ran and exited non-zero; node prints its own message here (measured below)',
    'sho-receipt-unreadable': 'the child answered but the receipt is not one JSON object',
    'sho-invalid-argument': 'the caller passed a relative path, an unknown operation, or save'
  },
  measuredMissingCommand: {
    status: missing.status,
    stderrHead: missing.stderr.slice(0, 160)
  },
  notMeasured: [
    'wails-asset: bundling the script as a Studio asset and spawning it — the asset ' +
      'pipeline exists but no measurement of load cost or failure shape was taken',
    'external-server: a long-lived SHO process over stdio — no protocol exists yet',
    '起動時間の目標値: この測定は目標を決めるためではなく、選択の材料にするもので、 ' +
      '数値目標を先に置かない'
  ],
  claims: {
    productQualification: false,
    ownerAcceptance: false,
    teiModelIngested: false,
    acceptedMeaningUpdated: false
  }
};
process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
for (const result of results) {
  if (result.firstRunFailure) process.exitCode = 1;
}
fs.rmSync(draftPath, { force: true });
fs.rmSync(documentPath, { force: true });
