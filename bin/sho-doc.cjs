#!/usr/bin/env node
'use strict';
// SHO draft document CLI: the document-editing component boundary TEI Studio (or
// any other consumer) reuses. It reads a `tei model document-draft` projection,
// renders a working Markdown document, saves author edits through the G2
// document session and resumes a saved document.
//
// This entry point is a candidate component boundary, not a finished product
// CLI. Saving a document proves the author's Markdown bytes were written; it
// does not prove TEI model ingestion, Accepted Meaning, reference resolution or
// delivery.

const fs = require('node:fs');
const path = require('node:path');
const {
  DraftDocumentError, parseDraft, openDraft, saveDocument, resumeDocument,
  DRAFT_SCHEMA
} = require('../src/document-draft.cjs');

function fail(error, code) {
  process.stderr.write(JSON.stringify({
    error: code || (error instanceof DraftDocumentError ? error.code : 'failed'),
    message: String(error && error.message || error)
  }) + '\n');
  return 2;
}

function readDraft(draftPath) {
  const flags = process.platform === 'win32' ? 'r' :
    (fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const fd = fs.openSync(draftPath, flags);
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new DraftDocumentError('unsupported-input-type', 'Expected a regular file');
    }
    const allocated = Buffer.allocUnsafe(2 * 1024 * 1024 + 1);
    let used = 0;
    while (used < allocated.length) {
      const count = fs.readSync(fd, allocated, used, allocated.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > 2 * 1024 * 1024) {
      throw new DraftDocumentError('input-too-large', 'Draft exceeds 2 MiB');
    }
    return Buffer.from(allocated.subarray(0, used)).toString('utf8').replace(/^\uFEFF/, '');
  } finally {
    fs.closeSync(fd);
  }
}

function usage() {
  process.stderr.write(JSON.stringify({
    error: 'usage',
    message: 'Usage: node bin/sho-doc.cjs <open|save|resume> ...\n' +
      '  open <draft.json> <document.md>\n' +
      '  save <document.md> [--note "author text"] [--reason explicit-save]\n' +
      '  resume <document.md>\n' +
      `Draft contract: ${DRAFT_SCHEMA}`
  }) + '\n');
  return 2;
}

function parseFlags(args, names) {
  const values = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      if (!names.includes(name)) {
        throw new DraftDocumentError('invalid-argument', `unknown flag --${name}`);
      }
      if (i + 1 >= args.length) {
        throw new DraftDocumentError('invalid-argument', `--${name} needs a value`);
      }
      values[name] = args[i + 1];
      i += 1;
      continue;
    }
    positional.push(arg);
  }
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(values, name) && values[name] === undefined) {
      throw new DraftDocumentError('invalid-argument', `--${name} needs a value`);
    }
  }
  return { values, positional };
}

function main(args) {
  if (args.length === 0) return usage();
  const command = args[0];
  if (command === 'open') {
    const { positional } = parseFlags(args.slice(1), []);
    if (positional.length !== 2) {
      return fail(new DraftDocumentError('invalid-argument',
        'open requires exactly <draft.json> <document.md>'));
    }
    const [draftPath, documentPath] = positional.map(value => path.resolve(value));
    let draft;
    try {
      draft = parseDraft(readDraft(draftPath));
    } catch (error) {
      return fail(error);
    }
    const receipt = openDraft({ draft, documentPath });
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    return receipt.status === 'created' ? 0 : 1;
  }
  if (command === 'save') {
    let values;
    let positional;
    try {
      ({ values, positional } = parseFlags(args.slice(1), ['note', 'reason']));
    } catch (error) {
      return fail(error);
    }
    if (positional.length !== 1) {
      return fail(new DraftDocumentError('invalid-argument',
        'save requires exactly one <document.md>'));
    }
    const documentPath = path.resolve(positional[0]);
    const receipt = saveDocument({
      documentPath,
      note: values.note === undefined ? null : values.note,
      reason: values.reason || 'explicit-save'
    });
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    return receipt.status === 'saved' ? 0 : 1;
  }
  if (command === 'resume') {
    let positional;
    try {
      ({ positional } = parseFlags(args.slice(1), []));
    } catch (error) {
      return fail(error);
    }
    if (positional.length !== 1) {
      return fail(new DraftDocumentError('invalid-argument',
        'resume requires exactly one <document.md>'));
    }
    const receipt = resumeDocument({ documentPath: path.resolve(positional[0]) });
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
    return receipt.status === 'read' ? 0 : 1;
  }
  return usage();
}

process.exitCode = main(process.argv.slice(2));
