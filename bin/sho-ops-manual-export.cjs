#!/usr/bin/env node
'use strict';
// Export the SHO authoring walkthrough as an operation manual in the TEI
// `*.ops.md` format.
//
// WHY THIS EXISTS
// ---------------
// SHO's docs/sho-authoring-walkthrough-2026-12.md is an executable runbook:
// test/runbook.test.cjs runs every step and checks each step's claim. TEI's
// `tei operations-manual` reads the same runbook as a knowledge asset when it
// is written in the `*.ops.md` format (frontmatter + `tei-ops-step` tables),
// compares it with the declared TEI meaning and reports what the design does
// not model.
//
// This exporter is the bridge: it reads the runbook and writes the `*.ops.md`
// form. It derives ONE step per section from the commands the section shows,
// and declares the action kind each command belongs to. It does not translate
// SHO practice into TEI meaning, and it does not write the runbook itself.
//
// WHAT IT DOES NOT DO
// -------------------
// - It does not execute anything; it reads one Markdown file and writes text.
// - It does not claim the exported manual is reviewed, accepted, current, or
//   complete. `verified-by` names the runbook test that executes the original
//   steps; `verified-at` is the caller's date, not a claim the exporter made.
// - It does not copy prose into step notes. Prose is not interpreted; the step
//   table carries only the action the section's commands perform.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const EXIT_OK = 0;
const EXIT_USAGE = 2;
const EXIT_IO = 5;

const MANUAL_ID = 'sho-authoring-walkthrough';
const RECEIPT_SCHEMA = 'sho.ops-manual.export-receipt/v1';
const STEP_HEADER = '| step id | action | expect | note |';
const STEP_DIVIDER = '| --- | --- | --- | --- |';

// Command verb -> action kind. Only these kinds are emitted: manual, screen,
// ui, job. They are the kinds TEI declares as operation practice it does not
// model, so the TEI reader reports them as specification candidates rather
// than silently treating them as declared operations.
const VERBS = {
  'sho-doc': { open: 'manual', resume: 'manual' },
  'sho-edit': {
    open: 'manual', replace: 'manual', 'apply-key': 'manual',
    regions: 'screen', locate: 'screen', resolve: 'screen',
    display: 'ui', recover: 'job'
  }
};

function usage() {
  return 'usage: node bin/sho-ops-manual-export.cjs <runbook.md> [--verified-at <date>] [--out <path>] [--receipt <path>]\n' +
    '\n' +
    'Reads one SHO runbook and writes the TEI *.ops.md operation-manual form.\n' +
    'The export is a projection: one step per section that names a SHO or TEI\n' +
    'command (the section\'s last mapped command wins); prose, conditions and\n' +
    'side effects are not exported, and sections without a mapped command are\n' +
    'named on stderr. No command in the runbook is executed and no meaning is\n' +
    'accepted.\n' +
    '--receipt writes the identity mapping between the exported manual bytes and\n' +
    'the runbook bytes that were read: manualDigest and runbookDigest. It names\n' +
    'the producing tool, not a reviewer.\n';
}

function parseArgs(argv) {
  const args = { runbook: '', verifiedAt: '', out: '', receipt: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--verified-at') {
      if (i + 1 >= argv.length) throw new UsageError('--verified-at needs a value');
      args.verifiedAt = argv[++i];
      continue;
    }
    if (arg === '--out') {
      if (i + 1 >= argv.length) throw new UsageError('--out needs a path');
      args.out = argv[++i];
      continue;
    }
    if (arg === '--receipt') {
      if (i + 1 >= argv.length) throw new UsageError('--receipt needs a path');
      args.receipt = argv[++i];
      continue;
    }
    if (arg.startsWith('--')) throw new UsageError('unknown flag ' + arg);
    if (args.runbook !== '') throw new UsageError('exactly one runbook path is expected');
    args.runbook = arg;
  }
  if (args.runbook === '') throw new UsageError('a runbook path is required');
  return args;
}

class UsageError extends Error {}

class InputError extends Error {}

// The action a section's commands perform. The last mapped command in the
// section wins: a section that first shows a display then a locate performs the
// locate, and naming the earlier read would make the exported step describe a
// different action than the section's working command.
function actionForSection(commands) {
  let action = null;
  for (const command of commands) {
    const mapped = mapCommand(command);
    if (mapped !== null) action = mapped;
  }
  return action;
}

// mapCommand returns { kind, target } for a command line that names a SHO or
// TEI command, or null for anything else (assignments, directory setup, prose).
function mapCommand(line) {
  const trimmed = line.trim();
  if (trimmed === '') return null;
  const nodeCommand = trimmed.match(/^node\s+(?:\.\/)?bin\/(sho-doc|sho-edit)\.cjs\s+([a-z][a-z-]*)/);
  if (nodeCommand !== null) {
    const cli = nodeCommand[1];
    const verb = nodeCommand[2];
    const table = VERBS[cli] || {};
    const kind = table[verb];
    if (kind === undefined) return null;
    return { kind, target: cli + '-' + verb };
  }
  const teiCommand = trimmed.match(/^(?:&\s+|)["']?[^"']*\btei\.exe["']?\s+(.*)$/);
  if (teiCommand !== null) {
    // Only the leading grammar words name the operation; a flag and its value
    // are arguments, and a path must not become part of the action id.
    const words = [];
    for (const word of teiCommand[1].split(/\s+/)) {
      if (word === '' || word.startsWith('-') || !/^[A-Za-z0-9_-]+$/.test(word)) break;
      words.push(word.toLowerCase());
    }
    if (words.length === 0) return null;
    return { kind: 'manual', target: 'tei-' + words.join('-') };
  }
  return null;
}

// parseRunbook returns the title, the sections that have at least one mapped
// command, and the total number of sections. Sections without a mapped command
// are not exported: a section that only explains a limitation states no
// operation. The caller reports the projection loss (totalSections minus the
// exported sections) so a reader cannot mistake the manual for the whole
// runbook.
function parseRunbook(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const sections = [];
  let totalSections = 0;
  let section = null;
  let fence = null;
  let commands = [];
  let fenceStarted = false;
  const finishSection = () => {
    if (section === null) return;
    const action = actionForSection(commands);
    if (action !== null) sections.push({ title: section, action });
    section = null;
    commands = [];
    fenceStarted = false;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (fence === null && /^(`{3,}|~{3,})/.test(trimmed)) {
      const marker = trimmed.match(/^(`{3,}|~{3,})/)[1][0];
      const length = trimmed.match(/^(`{3,}|~{3,})/)[1].length;
      fence = { marker, length };
      fenceStarted = true;
      continue;
    }
    if (fence !== null) {
      const closing = trimmed.match(/^(`{3,}|~{3,})/);
      if (closing !== null && closing[1][0] === fence.marker && closing[1].length >= fence.length && trimmed === closing[1]) {
        fence = null;
        continue;
      }
      commands.push(line);
      continue;
    }
    if (trimmed.startsWith('# ') && title === '' && sections.length === 0 && section === null) {
      title = trimmed.slice(2).trim();
      continue;
    }
    if (trimmed.startsWith('## ')) {
      finishSection();
      section = trimmed.slice(3).trim();
      totalSections++;
      continue;
    }
  }
  finishSection();
  return { title, sections, totalSections };
}

// exportManual renders the manual. The output is deterministic: the same input
// and flags produce the same bytes, so a checked-in export can be compared.
function exportManual(runbook, options) {
  const { title, sections } = parseRunbook(runbook);
  if (title === '') throw new InputError('the runbook has no H1 title');
  if (sections.length === 0) throw new InputError('no section carries a SHO or TEI command');
  const frontmatter = ['---', 'manual: ' + MANUAL_ID, 'title: ' + title, 'status: exported'];
  if (options.verifiedAt !== '') frontmatter.push('verified-at: ' + options.verifiedAt);
  frontmatter.push('---', '');
  const body = [];
  body.push('# ' + title, '');
  body.push('SHO の手順書 `docs/sho-authoring-walkthrough-2026-12.md` から書き出した運用手順書である。');
  body.push('SHO の操作は TEI がモデル化しないため、`manual`・`screen`・`ui`・`job` の運用として記録する。');
  body.push('');
  const used = new Map();
  for (const section of sections) {
    let stepID = section.action.target;
    const count = used.get(stepID) || 0;
    used.set(stepID, count + 1);
    if (count > 0) stepID = stepID + '-' + String(count + 1);
    body.push('## ' + section.title, '');
    body.push('```tei-ops-step');
    body.push(STEP_HEADER);
    body.push(STEP_DIVIDER);
    body.push('| ' + stepID + ' | ' + section.action.kind + ':' + section.action.target + ' | - | - |');
    body.push('```', '');
  }
  return frontmatter.join('\n') + body.join('\n');
}

// digestOf returns the sha256 digest of the bytes, in the TEI spelling.
function digestOf(bytes) {
  return 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
}

// buildReceipt maps the exported manual bytes to the runbook bytes that were
// read. The two digests are the identity mapping: the runbook digest is the one
// a SHO document revision records for the same Source, and the manual digest is
// what TEI's `tei operations-manual` reports as artifactDigest. Both digests
// are computed from the raw bytes as they are on disk, so a non-UTF-8 byte
// sequence still digests to the file's own content. The receipt claims no
// acceptance: producedBy names the tool that wrote the receipt, not a
// reviewer, and verified-at is carried verbatim only when the caller supplies a
// date that is backed by real verification evidence.
function buildReceipt(runbookBytes, manual, options) {
  const receipt = {
    schemaVersion: RECEIPT_SCHEMA,
    manual: MANUAL_ID,
    manualDigest: digestOf(Buffer.from(manual, 'utf8')),
    runbookDigest: digestOf(runbookBytes),
    producedBy: 'sho-ops-manual-exporter'
  };
  if (options.verifiedAt !== '') receipt.verifiedAt = options.verifiedAt;
  return receipt;
}

function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(usage());
    return EXIT_OK;
  }
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(String(error.message) + '\n\n' + usage());
    return EXIT_USAGE;
  }
  let runbookBytes;
  try {
    runbookBytes = fs.readFileSync(args.runbook);
  } catch (error) {
    process.stderr.write('io: the runbook could not be read\n');
    return EXIT_IO;
  }
  // The digest is taken from the raw bytes as they are on disk; the text is
  // only the parser's view. A file that is not valid UTF-8 still digests to
  // its own content.
  const runbook = runbookBytes.toString('utf8');
  let manual;
  try {
    manual = exportManual(runbook, args);
  } catch (error) {
    process.stderr.write('invalid-input: ' + String(error.message) + '\n');
    return EXIT_USAGE;
  }
  // The export is a projection: one step per section that names a SHO or TEI
  // command (the section's last mapped command wins). Prose, conditions and
  // side effects inside the runbook are not exported, and the loss is named so
  // a reader cannot mistake the manual for the whole runbook.
  const parsed = parseRunbook(runbook);
  const unmapped = parsed.totalSections - parsed.sections.length;
  if (unmapped > 0) {
    process.stderr.write('note: ' + unmapped + ' of ' + parsed.totalSections +
      ' sections name no SHO/TEI command; their prose is not exported\n');
  }
  if (args.out === '') {
    process.stdout.write(manual);
  } else {
    try {
      fs.writeFileSync(args.out, manual, 'utf8');
    } catch (error) {
      process.stderr.write('io: the output could not be written\n');
      return EXIT_IO;
    }
    process.stdout.write('wrote ' + path.basename(args.out) + '\n');
  }
  if (args.receipt === '') return EXIT_OK;
  let receiptText;
  try {
    receiptText = JSON.stringify(buildReceipt(runbookBytes, manual, args), null, 2) + '\n';
  } catch (error) {
    process.stderr.write('io: the receipt could not be built\n');
    return EXIT_IO;
  }
  try {
    fs.writeFileSync(args.receipt, receiptText, 'utf8');
  } catch (error) {
    process.stderr.write('io: the receipt could not be written\n');
    return EXIT_IO;
  }
  // The manual itself owns standard output; a receipt written beside it is
  // announced on standard error so a caller that pipes stdout to a file still
  // receives exactly the manual bytes.
  process.stderr.write('wrote ' + path.basename(args.receipt) + '\n');
  return EXIT_OK;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { exportManual, mapCommand, parseRunbook, buildReceipt, digestOf, MANUAL_ID, RECEIPT_SCHEMA, STEP_HEADER, STEP_DIVIDER };


