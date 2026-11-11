#!/usr/bin/env node
'use strict';
// Test-only orchestrator for the minimal SHO <-> SUI round trip:
//
//   SHO selection envelope -> real SUI Producer -> structure draft + outline
//   candidate -> SHO preview / separate-draft adoption / explicit patch.
//
// It runs both real product test/producer entry points against ONE ephemeral
// directory. No network, no auto-apply, no source-document overwrite, no
// meaning acceptance. A failed attempt keeps the directory for inspection.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const {
  openDocument, sha256Hex
} = require('../src/g2-document.cjs');
const {
  extractSelection, buildSelectionEnvelope, serializeSelectionEnvelope
} = require('../src/sui-selection.cjs');
const {
  parseCandidateEnvelope, assertLossKinds, adoptAsDraft, adoptAsPatch, LOSS_KINDS
} = require('../src/sui-candidate.cjs');

const shoRoot = path.resolve(__dirname, '..');
const FIXED_TIME = '2026-11-11T00:00:00.000Z';
const SELECTED_TEXT = '第一段落です。この段落をSUIで構造化します。';
const SOURCE_DOCUMENT = [
  '# 往復試験',
  '',
  SELECTED_TEXT,
  '',
  '- 箇条書きA',
  '- 箇条書きB',
  '',
  '末尾の段落。'
].join('\n');
const LEAK_PROBES = [
  '非公開の本文',
  '選択外の本文',
  '未レビューの島題名',
  'SECRET-TITLE',
  '保留中の本文',
  'sui-g3-roundtrip-synthetic',
  '往復試験のDocument題名'
];

const args = process.argv.slice(2);
const keepIndex = args.indexOf('--keep');
const keep = keepIndex >= 0;
const positional = keep ? args.filter((_, index) => index !== keepIndex) : args;
if (positional.length !== 2 || positional[0] !== '--sui-frontend' ||
    !path.isAbsolute(positional[1])) {
  process.stderr.write(
    'Usage: node scripts/sui-sho-roundtrip-p0.cjs --sui-frontend <absolute-path-to-SUI/03_Implement/frontend> [--keep]\n'
  );
  process.exitCode = 2;
} else {
  try {
    main(positional[1]);
  } catch (error) {
    process.stderr.write('G3 SHO<->SUI round-trip FAIL: ' + String(error.message || error) + '\n');
    process.exitCode = 1;
  }
}

function execute(program, argv, cwd, extraEnv = {}) {
  const child = spawnSync(program, argv, {
    cwd, env: { ...process.env, ...extraEnv }, encoding: 'utf8',
    timeout: 180_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true
  });
  if (child.error || child.status !== 0) {
    throw new Error('Child command failed (' + path.basename(program) + ', exit ' +
      child.status + '): ' + String(child.error || child.stderr || child.stdout).slice(-2200));
  }
  return child.stdout;
}

function headAndClean(dir) {
  const head = execute('git', ['rev-parse', 'HEAD'], dir).trim();
  const status = execute('git', ['status', '--porcelain', '--untracked-files=no'], dir);
  if (status.trim().length !== 0) {
    throw new Error('Tracked files are modified in ' + dir + '; cannot qualify an exact input');
  }
  return head;
}

function expectRejection(action, expectedCode, label) {
  try {
    action();
  } catch (error) {
    if (error.code !== expectedCode) {
      throw new Error(label + ' was rejected with ' + error.code + ', expected ' + expectedCode);
    }
    return;
  }
  throw new Error(label + ' was accepted; the negative case did not hold');
}

function main(rawSui) {
  const sui = fs.realpathSync(rawSui);
  if (!fs.statSync(sui).isDirectory()) throw new Error('SUI frontend is not a directory');
  const vitest = path.join(sui, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(vitest)) throw new Error('Missing SUI Vitest, run npm ci in the SUI frontend');
  const producerTest = path.join(sui, 'src', 'export', 'g3_roundtrip_producer.test.ts');
  if (!fs.existsSync(producerTest)) {
    throw new Error('SUI checkout lacks the G3 round-trip Producer test');
  }
  const suiRoot = fs.realpathSync(execute('git', ['rev-parse', '--show-toplevel'], sui).trim());
  const canonicalFrontend = fs.realpathSync(path.join(suiRoot, '03_Implement', 'frontend'));
  if (path.relative(canonicalFrontend, sui) !== '') {
    throw new Error('SUI frontend path does not match the checked-out repository layout');
  }
  const suiHead = headAndClean(suiRoot);
  // The SHO worktree may hold an unrelated author change. Record it instead of
  // refusing to run; the files this runner uses are read from this checkout.
  const shoHead = execute('git', ['rev-parse', 'HEAD'], shoRoot).trim();
  const shoStatus = execute('git', ['status', '--porcelain', '--untracked-files=no'], shoRoot).trim();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-sui-g3-'));
  let completed = false;
  try {
    // ---- 1. SHO: selection envelope -------------------------------------
    const sourcePath = path.join(tmp, 'sho-source.md');
    fs.writeFileSync(sourcePath, Buffer.from(SOURCE_DOCUMENT, 'utf8'));
    const session = openDocument({ path: sourcePath });
    const view = session.getText();
    const start = view.indexOf(SELECTED_TEXT);
    if (start < 0) throw new Error('Synthetic selection text is missing from the source document');
    const selection = extractSelection({
      session, startUtf16: start, endUtf16: start + SELECTED_TEXT.length
    });
    const selectionEnvelope = buildSelectionEnvelope({
      session,
      selection,
      disclosure: {
        scope: 'selection-only',
        audience: ['sui-sensemaking'],
        purpose: 'G3最小往復試験'
      },
      emittedAt: FIXED_TIME
    });
    fs.writeFileSync(
      path.join(tmp, 'sho-selection.json'),
      serializeSelectionEnvelope(selectionEnvelope),
      { flag: 'wx', mode: 0o600 }
    );
    const sourceBytesBefore = fs.readFileSync(sourcePath);
    const sourceShaBefore = sha256Hex(sourceBytesBefore);

    // ---- 2. SUI: real Producer test -------------------------------------
    const producerLog = execute(
      process.execPath,
      [vitest, 'run', 'src/export/g3_roundtrip_producer.test.ts'],
      sui,
      { SUI_G3_ROUNDTRIP_DIR: tmp }
    );
    if (!/1 passed/.test(producerLog) || /1 skipped/.test(producerLog)) {
      throw new Error('SUI G3 Producer test PASS was not observable (skip is not a pass)');
    }

    // ---- 3. SHO: receive and validate -----------------------------------
    const candidateRaw = fs.readFileSync(path.join(tmp, 'sui-outline-candidate.json'), 'utf8');
    const draftRaw = JSON.parse(fs.readFileSync(path.join(tmp, 'sui-structure-draft.json'), 'utf8'));
    const candidate = parseCandidateEnvelope(candidateRaw);
    if (candidate.structureRevision.value !== draftRaw.structureRevision) {
      throw new Error('Candidate structureRevision does not match the emitted structure draft');
    }
    if (candidate.sourceRevision.value !== selectionEnvelope.documentRevision.value) {
      throw new Error('Candidate sourceRevision does not match the SHO selection envelope');
    }
    if (candidate.selection.byteStart !== selectionEnvelope.selection.byteStart ||
        candidate.selection.byteEnd !== selectionEnvelope.selection.byteEnd ||
        candidate.selection.sha256 !== selectionEnvelope.selection.sha256) {
      throw new Error('Candidate selection does not match the SHO selection envelope');
    }
    assertLossKinds(candidate);
    const lossKinds = new Set(candidate.loss.map((entry) => entry.kind));
    for (const kind of LOSS_KINDS) {
      if (!lossKinds.has(kind)) throw new Error('Loss manifest is missing the fixture kind: ' + kind);
    }
    const markdown = candidate.payload.markdown;
    for (const probe of LEAK_PROBES) {
      if (markdown.includes(probe) || candidateRaw.includes(probe)) {
        throw new Error('Undisclosed content leaked into the candidate: ' + probe);
      }
    }
    for (const forbiddenId of ['"c3"', '"c5"']) {
      if (candidateRaw.includes(forbiddenId)) {
        throw new Error('Unselected card id leaked into the candidate envelope: ' + forbiddenId);
      }
    }
    if (markdown.includes('c3') || markdown.includes('c5')) {
      throw new Error('Unselected card id leaked into the candidate markdown');
    }

    // ---- 4. SHO: separate-draft adoption --------------------------------
    const draftPath = path.join(tmp, 'sho-draft.md');
    const draftReceipt = adoptAsDraft({ session, envelope: candidate, draftPath });
    if (draftReceipt.status !== 'adopted') {
      throw new Error('Separate-draft adoption did not succeed: ' + draftReceipt.reason);
    }
    if (!fs.readFileSync(draftPath).equals(Buffer.from(markdown, 'utf8'))) {
      throw new Error('Adopted draft bytes differ from the candidate payload');
    }
    if (sha256Hex(fs.readFileSync(sourcePath)) !== sourceShaBefore) {
      throw new Error('Separate-draft adoption changed the source document');
    }

    // ---- 5. SHO: explicit patch on a copy -------------------------------
    const patchPath = path.join(tmp, 'patch-target.md');
    fs.copyFileSync(sourcePath, patchPath);
    const patchSession = openDocument({ path: patchPath });
    const patchReceipt = adoptAsPatch({ session: patchSession, envelope: candidate });
    if (patchReceipt.status !== 'adopted' || patchReceipt.effect !== 'buffer-only') {
      throw new Error('Explicit patch adoption did not succeed: ' + patchReceipt.status);
    }
    if (!patchSession.getText().includes(markdown)) {
      throw new Error('Patched buffer does not contain the candidate markdown');
    }
    if (!patchSession.getText().includes('- 箇条書きA') ||
        !patchSession.getText().includes('末尾の段落。')) {
      throw new Error('Patched buffer lost text outside the selection');
    }
    if (fs.readFileSync(patchPath).equals(Buffer.from(patchSession.getText(), 'utf8'))) {
      throw new Error('Patch adoption wrote to disk before an explicit save');
    }
    const saved = patchSession.save();
    if (saved.status !== 'saved') throw new Error('Explicit save after patch failed: ' + saved.reason);
    const reopened = openDocument({ path: patchPath });
    if (!reopened.getText().includes(markdown)) {
      throw new Error('Reopened patched document does not contain the candidate markdown');
    }

    // ---- 6. Negative: stale revision ------------------------------------
    const stalePath = path.join(tmp, 'stale-target.md');
    fs.copyFileSync(sourcePath, stalePath);
    const staleSession = openDocument({ path: stalePath });
    fs.writeFileSync(stalePath, Buffer.from('外部で変更された\n', 'utf8'));
    const staleReceipt = adoptAsPatch({ session: staleSession, envelope: candidate });
    if (staleReceipt.status !== 'stale-revision' || staleReceipt.effect !== 'no-write') {
      throw new Error('Stale-revision patch was not refused with no write');
    }
    if (fs.readFileSync(stalePath, 'utf8') !== '外部で変更された\n') {
      throw new Error('Stale-revision refusal still wrote to the source document');
    }

    // ---- 7. Negative: hidden loss and tampered payload -------------------
    const emptyLoss = JSON.parse(JSON.stringify(candidate));
    emptyLoss.loss = [];
    expectRejection(() => parseCandidateEnvelope(emptyLoss),
      'candidate-loss-missing', 'Empty loss manifest');

    const thinLoss = JSON.parse(JSON.stringify(candidate));
    thinLoss.loss = [candidate.loss.find((entry) => entry.kind === 'canvas-coordinates')];
    expectRejection(() => assertLossKinds(thinLoss),
      'candidate-loss-kind-missing', 'Loss manifest missing tree-candidate');

    const tampered = JSON.parse(JSON.stringify(candidate));
    tampered.payload.markdown = markdown.replace('観測A', '観測Z');
    expectRejection(() => parseCandidateEnvelope(tampered),
      'candidate-digest-mismatch', 'Tampered payload');

    const receipt = {
      kind: 'sho-sui-g3-roundtrip-receipt',
      shoHead,
      suiHead,
      shoWorktreeClean: shoStatus.length === 0,
      suiFrontend: sui,
      sourceSha256: sourceShaBefore,
      selectionSha256: selectionEnvelope.selection.sha256,
      structureRevision: candidate.structureRevision.value,
      sourceRevision: candidate.sourceRevision.value,
      candidateSha256: candidate.payload.sha256,
      candidateByteLength: candidate.payload.byteLength,
      lossKinds: [...lossKinds].sort(),
      disclosureScope: candidate.disclosure.scope,
      checks: {
        producerTestPassed: true,
        producerNotSkipped: true,
        candidateDigestRecomputed: true,
        structureRevisionBound: true,
        sourceRevisionBound: true,
        selectionBound: true,
        undisclosedContentAbsent: true,
        lossManifestComplete: true,
        separateDraftCreated: true,
        sourceDocumentUnchanged: true,
        patchAppliedInBufferOnly: true,
        explicitSaveAndReopen: true,
        staleRevisionRefusedNoWrite: true,
        emptyLossRefused: true,
        tamperedPayloadRefused: true
      },
      notRun: [
        '製品UIのE2E',
        '外部公開・二次配布',
        '文書の意味的受理',
        'TEIモデル候補への接続',
        'Storage version fence / 3-way merge'
      ]
    };
    completed = true;
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    if (completed && !keep) {
      fs.rmSync(tmp, { recursive: true, force: true });
    } else if (!completed) {
      process.stderr.write('Attempt directory kept for inspection: ' + tmp + '\n');
    } else {
      process.stderr.write('Attempt directory kept (--keep): ' + tmp + '\n');
    }
  }
}
