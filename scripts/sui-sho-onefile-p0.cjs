#!/usr/bin/env node
'use strict';
// Test-only orchestrator. One explicitly provided SUI checkout, one SHO checkout,
// one ephemeral local file, two real product test runners and SHO's real CLI.
// No network, no writer adoption, no source/meaning/owner attestation.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const EXPECTED_SHA = '7fd6fde2fbc4d9beaf9de14e8b8f4f5d70003cd2129f1502cdd7c73f50c171cd';
const EXPECTED_SIZE = 354;
// This P0 interop trial is reviewed against one concrete SUI Producer snapshot.
// A Git checkout at an arbitrary absolute path is not provenance by itself.
const EXPECTED_SUI_HEAD = '0bc63b944c6f18e0fc8693bd05092ad031997c11';
const shoRoot = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--sui-frontend' || !path.isAbsolute(args[1])) {
  process.stderr.write('Usage: node scripts/sui-sho-onefile-p0.cjs --sui-frontend <absolute-path-to-SUI/03_Implement/frontend>\n');
  process.exitCode = 2;
} else {
  try {
    main(args[1]);
  } catch (error) {
    process.stderr.write('SUI→SHO same-file trial FAIL: ' + String(error.message || error) + '\n');
    process.exitCode = 1;
  }
}

function execute(program, argv, cwd, extraEnv = {}) {
  const child = spawnSync(program, argv, {
    cwd, env: { ...process.env, ...extraEnv }, encoding: 'utf8',
    timeout: 120_000, maxBuffer: 12 * 1024 * 1024, windowsHide: true,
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
    throw new Error('Tracked files are modified in ' + dir + '; cannot qualify a non-exact input');
  }
  return head;
}

function main(rawSui) {
  const sui = fs.realpathSync(rawSui);
  if (!fs.statSync(sui).isDirectory()) throw new Error('SUI frontend is not a directory');
  const vitest = path.join(sui, 'node_modules', 'vitest', 'vitest.mjs');
  if (!fs.existsSync(vitest)) throw new Error('Missing SUI Vitest, run npm ci in the SUI frontend');
  const testPath = path.join(sui, 'src', 'export', 'context_projection_markdown_handoff.test.ts');
  if (!fs.existsSync(testPath)) throw new Error('SUI checkout lacks the opt-in synthetic Producer test');
  const shoTest = path.join(shoRoot, 'test', 'g1b-reader.test.cjs');
  const shoCli = path.join(shoRoot, 'bin', 'sho-inspect.cjs');
  if (!fs.existsSync(shoTest) || !fs.existsSync(shoCli)) throw new Error('SHO Reader/CLI is not installed');
  // git status from the frontend subdirectory misses tracked changes elsewhere
  // in the SUI repo. Verify the real checkout root, the expected layout, and
  // the independently pinned Producer commit BEFORE any Producer is executed.
  const suiRoot = fs.realpathSync(execute('git',
    ['rev-parse', '--show-toplevel'], sui).trim());
  const canonicalFrontend = fs.realpathSync(path.join(suiRoot, '03_Implement', 'frontend'));
  // path.relative handles Windows case-insensitive path spellings; raw string
  // equality can reject one real directory with differing Git/Node casing.
  if (path.relative(canonicalFrontend, sui) !== '') {
    throw new Error('SUI frontend path does not match the checked-out repository layout');
  }
  const suiHead = headAndClean(suiRoot);
  if (suiHead !== EXPECTED_SUI_HEAD) {
    throw new Error('SUI Producer HEAD is not the independently pinned P0 commit');
  }
  const shoHead = headAndClean(shoRoot);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-sho-p0-'));
  const actualFile = path.join(tmp, 'producer-output.md');
  let receipt;
  try {
    // The file MUST be created by the actual SUI Producer test under this attempt.
    const producerLog = execute(process.execPath, [vitest, 'run',
      'src/export/context_projection_markdown_handoff.test.ts'], sui,
    { SUI_SHO_P0_OUTPUT: actualFile });
    if (!/1 passed/.test(producerLog)) throw new Error('SUI 1/1 Producer test PASS not observable');
    const stat = fs.lstatSync(actualFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== EXPECTED_SIZE) {
      throw new Error('Producer output is not the required regular file of 354 bytes');
    }
    const before = fs.readFileSync(actualFile);
    const sha = crypto.createHash('sha256').update(before).digest('hex');
    if (sha !== EXPECTED_SHA) throw new Error('Actual SUI output SHA differs from independent Expected');

    // Runs SHO's real test; the test itself invokes SHO's real CLI on this path.
    const consumerLog = execute(process.execPath,
      ['--test', '--test-name-pattern',
        'SUI→SHO opt-in one-real-file producer/CLI consumer handoff', shoTest], shoRoot,
      { SHO_SUI_P0_INPUT: actualFile });
    if (!/# pass 1\b/.test(consumerLog) || !/# fail 0\b/.test(consumerLog) ||
      !/ok \d+ - SUI→SHO opt-in one-real-file producer\/CLI consumer handoff\s/.test(consumerLog) ||
      /ok \d+ - SUI→SHO opt-in one-real-file producer\/CLI consumer handoff # SKIP/.test(consumerLog)) {
      throw new Error('The exact SHO one-file opt-in test was not independently PASS');
    }

    // Re-open the SAME path directly in the real SHO CLI for a structured receipt.
    const parsed = JSON.parse(execute(process.execPath,
      [shoCli, 'inspect', actualFile], shoRoot));
    if (parsed.status !== 'indexed' || parsed.source.byteLength !== EXPECTED_SIZE ||
      parsed.source.sha256 !== EXPECTED_SHA || parsed.source.revision !== 'unknown' ||
      parsed.parser.exactVersion !== '14.3.3' || parsed.linkOccurrenceCount !== 0 ||
      parsed.coverage.allDocumentReferencesEnumerated !== false ||
      parsed.coverage.unresolvedReferenceCandidatesEvaluated !== false ||
      parsed.coverage.externalSourcesAcquired !== false ||
      parsed.coverage.sourceWriterInvoked !== false ||
      !fs.readFileSync(actualFile).equals(before)) {
      throw new Error('SHO actual CLI receipt or original producer bytes differ from Expected');
    }
    receipt = {
      scope: 'synthetic-one-local-file-only', claim: 'qualified-raw-reader-handoff',
      suiHead, shoHead, node: process.versions.node, platform: process.platform,
      actualInputPath: actualFile, inputBytes: before.length, inputSha256: sha,
      parser: parsed.parser.exactVersion, parserScopedMarkdownLinks: parsed.linkOccurrenceCount,
      allDocumentReferencesEnumerated: false, originalSourcesRead: false,
      actualConsumerRead: true, shoWriterInvoked: false, externalDisclosure: false,
      originalSuiSourceOrGraphVerified: false, seiDecisionAccepted: false,
      sourceRevision: 'unknown', currentHostGrantVerified: false,
      timeOfCheckToUseLockVerified: false, fileDeletedAfterTrial: true,
    };
  } finally {
    // The only filesystem changes are the temp file/dir from this attempt.
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (fs.existsSync(tmp)) throw new Error('Ephemeral source file cleanup not confirmed');
  process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
}
