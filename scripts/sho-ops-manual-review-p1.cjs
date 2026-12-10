#!/usr/bin/env node
'use strict';
// Demonstration for review D9 (SHO #61): the Writer-save path of the
// operation-manual loop.
//
//   real SHO document session on a copy of the real walkthrough
//     -> save with an author note (sho-doc save)
//     -> post-save document profile (sho-edit open)
//     -> export + identity receipt (sho-ops-manual-export.cjs)
//     -> real TEI operations-manual
//     -> review record (one revision per review, old records retained)
//
// The save happens on a COPY in a temp directory; the checkout's real
// document is not modified. The record binds both digests, the SHO/TEI
// commits and the run id; it claims no acceptance. Two reviews in one run
// show the retention behavior: the first record stays byte-for-byte when the
// second is written.
//
// Usage:
//   node scripts/sho-ops-manual-review-p1.cjs --tei <absolute-path-to-TEI-checkout>
//        --review-dir <dir> [--recorded-at <date>] [--keep]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const {
  makeReviewRecord, nextRevision, writeReviewRecord
} = require('../src/ops-manual-review-record.cjs');

const shoRoot = path.resolve(__dirname, '..');
const RUNBOOK_REAL = path.join(shoRoot, 'docs', 'sho-authoring-walkthrough-2026-12.md');
const EXPORTER = path.join(shoRoot, 'bin', 'sho-ops-manual-export.cjs');
const MANUAL_ID = 'sho-authoring-walkthrough';
const REVIEW_SCOPE = 'exported manual format and identity digests after Writer save';

const sha256Hex = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const digestOf = bytes => 'sha256:' + sha256Hex(bytes);

function usage() {
  return 'usage: node scripts/sho-ops-manual-review-p1.cjs --tei <absolute-path-to-TEI-checkout> --review-dir <dir> [--recorded-at <date>] [--keep]\n' +
    '\n' +
    'Runs the Writer-save path of the operation-manual loop twice on a copy of\n' +
    'the real walkthrough and keeps one review record per review. No meaning\n' +
    'acceptance, no database, no external action.\n';
}

function parseArgs(argv) {
  const args = { tei: '', reviewDir: '', recordedAt: '', keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tei') {
      if (i + 1 >= argv.length) throw new Error('--tei needs a path');
      args.tei = path.resolve(argv[++i]);
      continue;
    }
    if (arg === '--review-dir') {
      if (i + 1 >= argv.length) throw new Error('--review-dir needs a path');
      args.reviewDir = path.resolve(argv[++i]);
      continue;
    }
    if (arg === '--recorded-at') {
      if (i + 1 >= argv.length) throw new Error('--recorded-at needs a date');
      args.recordedAt = argv[++i];
      continue;
    }
    if (arg === '--keep') { args.keep = true; continue; }
    throw new Error('unknown argument ' + arg);
  }
  if (args.tei === '' || args.reviewDir === '') {
    throw new Error('exactly one --tei and one --review-dir are required');
  }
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

function review(args, teiBinary, revision, note) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-review-p1-'));
  try {
    const documentPath = path.join(tmp, 'runbook.md');
    fs.copyFileSync(RUNBOOK_REAL, documentPath);
    const before = fs.readFileSync(documentPath);

    // 1. Pre-save profile: the document session reads the copied bytes.
    const preProfile = JSON.parse(execute(process.execPath,
      [path.join(shoRoot, 'bin', 'sho-edit.cjs'), 'open', documentPath], shoRoot));
    if (preProfile.kind !== 'sho-g2-document-profile') {
      throw new Error('unexpected profile kind: ' + preProfile.kind);
    }
    if (preProfile.disk.sha256 !== sha256Hex(before)) {
      throw new Error('the pre-save profile does not digest the copied bytes');
    }

    // 2. Writer save with an author note (the note is appended; the generated
    //    structure is untouched).
    const save = JSON.parse(execute(process.execPath,
      [path.join(shoRoot, 'bin', 'sho-doc.cjs'), 'save', documentPath, '--note', note], shoRoot));
    if (save.status !== 'saved') {
      throw new Error('the save did not succeed: ' + JSON.stringify(save).slice(0, 400));
    }
    if (save.claims.teiModelIngested !== false || save.claims.acceptedMeaningUpdated !== false) {
      throw new Error('a save receipt claimed model ingestion or meaning update');
    }

    // 3. Post-save profile: the on-disk bytes changed, and the exporter must
    //    digest exactly those bytes.
    const postProfile = JSON.parse(execute(process.execPath,
      [path.join(shoRoot, 'bin', 'sho-edit.cjs'), 'open', documentPath], shoRoot));
    const savedBytes = fs.readFileSync(documentPath);
    if (postProfile.disk.sha256 !== sha256Hex(savedBytes)) {
      throw new Error('the post-save profile does not digest the saved bytes');
    }
    if (postProfile.disk.sha256 === preProfile.disk.sha256) {
      throw new Error('the save did not change the document; the demonstration proves nothing');
    }

    // 4. Export the saved document with its identity receipt.
    const manualPath = path.join(tmp, 'manual.ops.md');
    const receiptPath = path.join(tmp, 'receipt.json');
    execute(process.execPath, [EXPORTER, documentPath,
      '--out', manualPath, '--receipt', receiptPath], shoRoot);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    if (receipt.runbookDigest !== digestOf(savedBytes)) {
      throw new Error('the receipt runbookDigest does not match the saved bytes');
    }

    // 5. Real TEI read: the artifact digest must answer the receipt.
    const raw = execute(teiBinary, ['operations-manual', '-root', tmp,
      '-workspace', path.join(args.tei, 'reference', 'workspace')], tmp);
    const envelope = JSON.parse(raw);
    if (envelope.ok !== true) throw new Error('TEI did not answer ok: ' + raw.slice(0, 400));
    const manualEntry = envelope.result.reading.manuals[0];
    if (manualEntry.artifactDigest !== receipt.manualDigest) {
      throw new Error('the TEI artifactDigest and the receipt manualDigest differ: ' +
        manualEntry.artifactDigest + ' vs ' + receipt.manualDigest);
    }

    // 6. The review record binds this revision's evidence. Retention is the
    //    point: the previous record file stays byte-for-byte.
    const revisionNumber = nextRevision(args.reviewDir);
    if (revisionNumber !== revision) {
      throw new Error('the review directory holds revision ' + (revisionNumber - 1) +
        ', expected the next revision to be ' + revision);
    }
    const record = makeReviewRecord({
      manual: MANUAL_ID,
      revision: revisionNumber,
      reviewScope: REVIEW_SCOPE,
      shoHead: args.shoHead,
      teiHead: args.teiHead,
      runbookDigest: receipt.runbookDigest,
      manualDigest: receipt.manualDigest,
      artifactDigest: manualEntry.artifactDigest,
      runId: process.env.GITHUB_RUN_ID || undefined,
      recordedAt: args.recordedAt || undefined,
      savedNote: note,
      notRun: [
        'Owner による意味受理',
        '実DB・実Commandの挙動',
        'TEI Studio からの実組込み',
        '複数レビュアーによるレビュー単位の運用'
      ]
    });
    const recordFile = writeReviewRecord(args.reviewDir, record);
    return {
      revision: revisionNumber,
      recordFile,
      runbookDigest: receipt.runbookDigest,
      manualDigest: receipt.manualDigest,
      artifactDigest: manualEntry.artifactDigest,
      preSaveDigest: 'sha256:' + preProfile.disk.sha256,
      postSaveDigest: 'sha256:' + postProfile.disk.sha256
    };
  } finally {
    if (!args.keep) fs.rmSync(tmp, { recursive: true, force: true });
    else process.stderr.write('kept: ' + tmp + '\n');
  }
}

function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(usage());
    return 0;
  }
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(String(error.message) + '\n\n' + usage());
    return 2;
  }
  try {
    if (!fs.existsSync(RUNBOOK_REAL)) throw new Error('the real walkthrough is not on this checkout: ' + RUNBOOK_REAL);
    if (!fs.existsSync(path.join(args.tei, 'cmd', 'tei', 'main.go'))) throw new Error('not a TEI checkout: ' + args.tei);
    const dirty = execute('git', ['-C', args.tei, 'status', '--porcelain'], args.tei).trim();
    if (dirty !== '') throw new Error('the TEI checkout has uncommitted changes; a synthetic checkout proves nothing');
    args.shoHead = execute('git', ['-C', shoRoot, 'rev-parse', 'HEAD'], shoRoot).trim();
    args.teiHead = execute('git', ['-C', args.tei, 'rev-parse', 'HEAD'], args.tei).trim();
    const binary = path.join(os.tmpdir(), 'sho-review-p1-tei',
      process.platform === 'win32' ? 'tei.exe' : 'tei');
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    execute('go', ['build', '-o', binary, './cmd/tei'], args.tei, {
      GOMODCACHE: process.env.GOMODCACHE || '',
      GOPATH: process.env.GOPATH || '',
      GOCACHE: process.env.GOCACHE || '',
      GOTMPDIR: process.env.GOTMPDIR || os.tmpdir()
    });
    // Two reviews: the first note, then a different note. The document bytes
    // change between them, so the two records bind different digests while
    // the first record file stays byte-for-byte.
    const first = review(args, binary, 1, '\n- レビュー記録の保存メモ（第一版）。\n');
    const beforeFirstFile = fs.readFileSync(first.recordFile, 'utf8');
    const second = review(args, binary, 2, '\n- レビュー記録の保存メモ（第二版）。\n');
    const afterFirstFile = fs.readFileSync(first.recordFile, 'utf8');
    if (beforeFirstFile !== afterFirstFile) {
      throw new Error('the first review record was modified when the second was written');
    }
    if (first.runbookDigest === second.runbookDigest) {
      throw new Error('the two saves produced the same runbook digest; the demonstration proves nothing');
    }
    const receipt = {
      kind: 'sho-ops-manual-review-p1-receipt',
      shoHead: args.shoHead,
      teiHead: args.teiHead,
      ...(process.env.GITHUB_RUN_ID ? { runId: process.env.GITHUB_RUN_ID } : {}),
      reviewScope: REVIEW_SCOPE,
      reviews: [first, second].map(r => ({
        revision: r.revision, recordFile: path.relative(shoRoot, r.recordFile) || r.recordFile,
        runbookDigest: r.runbookDigest, manualDigest: r.manualDigest,
        artifactDigest: r.artifactDigest
      })),
      claims: {
        writerSaved: true,
        reviewRecordKept: true,
        meaningAcceptedByOwner: false,
        teiStudioEmbedded: false,
        productE2E: false
      },
      notRun: [
        'Owner による意味受理',
        '実DB・実Commandの挙動',
        'TEI Studio からの実組込み',
        '複数レビュアーによるレビュー単位の運用'
      ]
    };
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    return 0;
  } catch (error) {
    process.stderr.write('review demonstration failed: ' + String(error.message) + '\n');
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { REVIEW_SCOPE };
