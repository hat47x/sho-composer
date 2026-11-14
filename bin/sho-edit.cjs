#!/usr/bin/env node
'use strict';
// Minimal SHO authoring CLI: open one Markdown document, edit its raw bytes,
// save it, close it and reopen it again.
//
// This entry point is deliberately small. It is NOT a finished Composer, an
// Editor host, a Storage transaction, a reference resolver or a delivery path.
// Every command prints a receipt that keeps disk revision, in-edit buffer and
// post-save revision apart, and no command resolves or downloads a reference
// unless it is the explicit `acquire` command.
//
// Exit codes: 0 ok, 2 usage/typed input error, 3 conflict (nothing written),
// 4 needs-reconciliation/indeterminate, 5 read/write failure.
const fs = require('node:fs');
const path = require('node:path');
const {
  openDocument, DocumentError, sha256Hex, readRegularBounded
} = require('../src/g2-document.cjs');
const { createReferenceRegister } = require('../src/g2-references.cjs');
const {
  inspectCandidate, adoptCandidateAs, discardCandidate
} = require('../src/g2-recovery.cjs');
const {
  inspectSaveAsLinkImpact, checkRelativeDocumentPath, RelocationError
} = require('../src/g2-relocation.cjs');
const { createGrant } = require('../src/g2-authorization.cjs');
const { RecoveryError } = require('../src/g2-recovery.cjs');

const EXIT_OK = 0;
const EXIT_USAGE = 2;
const EXIT_CONFLICT = 3;
const EXIT_RECONCILE = 4;
const EXIT_IO = 5;

function fail(code, message, extra = {}) {
  process.stderr.write(JSON.stringify({ error: code, message, ...extra }) + '\n');
  return EXIT_USAGE;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq > 2) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
      continue;
    }
    flags[key] = next;
    i += 1;
  }
  return { positional, flags };
}

function readWholeFile(file) {
  // Bounded regular-file read: the same rule the Reader and the Writer use.
  const read = readRegularBounded(file, fs);
  return read.bytes;
}

function documentProfile(session, extra = {}) {
  return {
    kind: 'sho-g2-document-profile',
    path: session.path,
    disk: session.disk,
    buffer: {
      generation: session.bufferGeneration,
      dirty: session.dirty,
      textMode: session.textMode,
      byteLength: session.getBytes().length,
      sha256: sha256Hex(session.getBytes())
    },
    saved: session.saved,
    effects: { ...session.effects, filesCreated: session.effects.filesCreated.slice() },
    ...extra
  };
}

function commandOpen({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit open <document.md> [--root <dir>] [--require-root]');
  }
  const session = openDocument(withRoot(positional[0], flags));
  const profile = documentProfile(session, {
    authorization: session.grant ? {
      authorizedRootProvided: true,
      authorizationRequired: session.requireAuthorizedRoot,
      authorizedRootReal: session.grant.real,
      resolvedDocumentReal: session.resolvedRealPath
    } : {
      authorizedRootProvided: false,
      authorizationRequired: session.requireAuthorizedRoot
    }
  });
  process.stdout.write(JSON.stringify(profile, null, 2) + '\n');
  session.close();
  return EXIT_OK;
}

function withRoot(documentPath, flags) {
  const root = typeof flags.root === 'string' ? flags.root : null;
  // Decision (Owner proxy, 2026-11-11): a Grant stays OPTIONAL by default, and
  // `--require-root` asks for the hard guarantee instead. Without a root the
  // save is refused with `authorization-missing` before anything is read.
  const requireAuthorizedRoot = flags['require-root'] === true;
  if (requireAuthorizedRoot && root === null) {
    throw new DocumentError('authorization-missing',
      '--require-root needs --root <dir>; an authorized root is required');
  }
  return root
    ? { path: documentPath, authorizedRoot: root, requireAuthorizedRoot }
    : { path: documentPath, requireAuthorizedRoot };
}

// ---- A-02 candidate recovery -------------------------------------------
function commandRecover({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage',
      'Usage: sho-edit recover <candidate> [--target <document.md>] [--expect-sha <hex>] ' +
      '[--adopt-as <new.md>] [--discard --confirm]');
  }
  const candidatePath = positional[0];
  const targetPath = typeof flags.target === 'string' ? flags.target : null;
  const expectedSha256 = typeof flags['expect-sha'] === 'string' ? flags['expect-sha'] : null;
  try {
    if (flags.discard === true) {
      const result = discardCandidate({ candidatePath, confirm: flags.confirm === true });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return result.status === 'discarded' || result.status === 'already-absent'
        ? EXIT_OK : EXIT_RECONCILE;
    }
    if (typeof flags['adopt-as'] === 'string') {
      const result = adoptCandidateAs({
        candidatePath, destinationPath: flags['adopt-as'], expectedSha256
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return result.status === 'adopted' ? EXIT_OK :
        (result.status === 'rejected' ? EXIT_CONFLICT : EXIT_RECONCILE);
    }
    const result = inspectCandidate({ candidatePath, targetPath, expectedSha256 });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return EXIT_OK;
  } catch (error) {
    return reportTyped(error);
  }
}

// ---- A-03 Save As link preflight ---------------------------------------
function commandRelocate({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage',
      'Usage: sho-edit relocate <document.md> --from <workspace-relative> --to <workspace-relative> [--root <dir>]');
  }
  if (typeof flags.from !== 'string' || typeof flags.to !== 'string') {
    return fail('usage', 'relocate requires --from and --to workspace-relative paths');
  }
  // Path shapes are validated BEFORE the document is read, so an invalid
  // request cannot report a byte-level outcome.
  try {
    checkRelativeDocumentPath(flags.from, 'source document path');
    checkRelativeDocumentPath(flags.to, 'destination path');
  } catch (error) {
    return reportTyped(error);
  }
  let bytes;
  try {
    bytes = readWholeFile(positional[0]);
  } catch (error) {
    return reportTyped(error);
  }
  let grant = null;
  if (typeof flags.root === 'string') {
    try {
      grant = createGrant(flags.root);
    } catch (error) {
      return reportTyped(error);
    }
  }
  try {
    const result = inspectSaveAsLinkImpact({
      sourceBytes: bytes,
      sourceDocumentPath: flags.from,
      saveAsDocumentPath: flags.to,
      grant
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.destinationAuthorization &&
        result.destinationAuthorization.status !== 'authorized') {
      return EXIT_CONFLICT;
    }
    return EXIT_OK;
  } catch (error) {
    return reportTyped(error);
  }
}

function commandReplace({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit replace <document.md> --old <text> --new <text> [--occurrence N] [--save-as <path>] [--root <dir>] [--require-root]');
  }
  if (typeof flags.old !== 'string' || typeof flags.new !== 'string') {
    return fail('usage', 'replace requires --old and --new text values');
  }
  const occurrence = flags.occurrence === undefined ? null : Number(flags.occurrence);
  const session = openDocument(withRoot(positional[0], flags));
  let edit;
  try {
    edit = session.replaceText({
      oldText: flags.old, newText: flags.new, occurrence
    });
  } catch (error) {
    session.close();
    return reportTyped(error);
  }
  const preview = session.previewChanges();
  if (flags['save-as'] !== undefined && flags['save-as'] !== true) {
    const draft = session.saveDraftAs({ draftPath: String(flags['save-as']) });
    process.stdout.write(JSON.stringify({ edit, preview, draft }, null, 2) + '\n');
    session.close();
    return exitFor(draft);
  }
  const receipt = session.save({ reason: 'cli-replace' });
  process.stdout.write(JSON.stringify({ edit, preview, receipt }, null, 2) + '\n');
  session.close();
  return exitFor(receipt);
}

function commandNoop({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit noop <document.md> [--root <dir>] [--require-root]');
  }
  const session = openDocument(withRoot(positional[0], flags));
  const receipt = session.save({ reason: 'cli-no-change-save' });
  process.stdout.write(JSON.stringify({
    receipt,
    physicalWriteCalls: session.effects.writeCalls,
    filesCreated: session.effects.filesCreated.slice()
  }, null, 2) + '\n');
  session.close();
  return exitFor(receipt);
}

function commandDraft({ positional, flags }) {
  if (positional.length !== 1 || typeof flags.out !== 'string') {
    return fail('usage', 'Usage: sho-edit draft <document.md> --out <new-draft.md> [--root <dir>] [--require-root]');
  }
  const session = openDocument(withRoot(positional[0], flags));
  if (typeof flags.old === 'string' && typeof flags.new === 'string') {
    try {
      session.replaceText({ oldText: flags.old, newText: flags.new });
    } catch (error) {
      session.close();
      return reportTyped(error);
    }
  }
  const receipt = session.saveDraftAs({ draftPath: flags.out });
  process.stdout.write(JSON.stringify({ receipt }, null, 2) + '\n');
  session.close();
  return receipt.status === 'saved' ? EXIT_OK :
    (receipt.status === 'rejected' ? EXIT_CONFLICT : EXIT_RECONCILE);
}

function commandReferences({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit references <document.md> [--root <dir>]');
  }
  const register = createReferenceRegister({ root: flags.root === true ? null : (flags.root || null) });
  const bytes = readWholeFile(positional[0]);
  const collected = register.collect({ bytes, documentPath: positional[0] });
  process.stdout.write(JSON.stringify({
    kind: 'sho-g2-reference-report',
    path: positional[0],
    sourceSha256: sha256Hex(bytes),
    byteLength: bytes.length,
    status: collected.status,
    coverage: collected.coverage,
    summary: register.summary(),
    references: collected.records.map(record => ({
      id: record.id,
      kind: record.kind,
      heavy: record.heavy,
      intended: record.intended,
      label: record.label,
      sourceBlockLine: record.sourceBlockLine,
      resolution: record.resolution,
      fetch: { state: record.fetch.state, reason: record.fetch.reason },
      fingerprint: record.fingerprint,
      review: record.review
    }))
  }, null, 2) + '\n');
  return EXIT_OK;
}

function commandAcquire({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit acquire <document.md> --ordinal N [--root <dir>] [--declared-sha HEX] [--review current|withdrawn]');
  }
  const ordinal = Number(flags.ordinal);
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) {
    return fail('usage', 'acquire requires a positive --ordinal');
  }
  const register = createReferenceRegister({ root: flags.root === true ? null : (flags.root || null) });
  const bytes = readWholeFile(positional[0]);
  const collected = register.collect({ bytes, documentPath: positional[0] });
  const record = collected.records[ordinal - 1];
  if (!record) {
    return fail('unknown-reference', 'No reference candidate at ordinal ' + ordinal, {
      candidateCount: collected.records.length
    });
  }
  if (typeof flags['declared-sha'] === 'string') record.fingerprint.declared = flags['declared-sha'];
  const fetch = register.acquire(record);
  let review = null;
  if (typeof flags.review === 'string') {
    review = register.setReview(record, { status: flags.review, basis: 'cli-explicit' });
  }
  process.stdout.write(JSON.stringify({
    kind: 'sho-g2-reference-acquisition',
    path: positional[0],
    reference: {
      id: record.id,
      kind: record.kind,
      heavy: record.heavy,
      intended: record.intended,
      resolution: record.resolution,
      fetch: {
        state: fetch.state,
        reason: fetch.reason,
        byteLength: fetch.byteLength,
        sha256: fetch.sha256,
        errorCode: fetch.errorCode
      },
      fingerprint: record.fingerprint,
      review: record.review
    },
    reviewAction: review,
    summary: register.summary(),
    note: 'Explicit single-reference acquisition only. The document itself was not opened for writing.'
  }, null, 2) + '\n');
  return fetch.state === 'fetched' ? EXIT_OK :
    (fetch.state === 'failed' ? EXIT_IO : EXIT_RECONCILE);
}

function commandVerify({ positional, flags }) {
  if (positional.length !== 1) {
    return fail('usage', 'Usage: sho-edit verify <document.md> [--expect-sha HEX] [--expect-bytes N]');
  }
  let bytes;
  try {
    bytes = readWholeFile(positional[0]);
  } catch (error) {
    const code = error instanceof DocumentError ? error.code :
      (error.code === 'ENOENT' ? 'not-found' :
        (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' : 'read-failed'));
    return reportTyped(new DocumentError(code, String(error.message || error)));
  }
  const actualSha = sha256Hex(bytes);
  const expectedSha = typeof flags['expect-sha'] === 'string' ? flags['expect-sha'] : null;
  const expectedBytes = flags['expect-bytes'] === undefined ? null : Number(flags['expect-bytes']);
  const matches = {
    sha256: expectedSha === null ? null : actualSha === expectedSha,
    byteLength: expectedBytes === null ? null : bytes.length === expectedBytes
  };
  const ok = matches.sha256 !== false && matches.byteLength !== false;
  process.stdout.write(JSON.stringify({
    kind: 'sho-g2-reopen-verification',
    path: positional[0],
    actual: { sha256: actualSha, byteLength: bytes.length },
    expected: { sha256: expectedSha, byteLength: expectedBytes },
    matches,
    status: ok ? 'reopened' : 'reopened-mismatch',
    revision: 'unknown',
    note: 'A separate read of the file on disk. It is not a Storage version, a durable commit receipt or an external recipient read.'
  }, null, 2) + '\n');
  return ok ? EXIT_OK : EXIT_RECONCILE;
}

// Codes that mean "the request itself is wrong" are usage errors. Codes that
// mean "the file system or the document could not be read" are IO failures.
const TYPED_INPUT_CODES = new Set([
  'invalid-input', 'invalid-path', 'invalid-limit', 'invalid-span', 'invalid-bom-profile',
  'invalid-occurrence', 'fragment-not-found', 'fragment-mismatch', 'ambiguous-occurrence',
  'split-surrogate', 'non-roundtrippable-edit', 'text-view-unavailable', 'document-closed',
  'same-target', 'output-too-large', 'invalid-utf8', 'unsupported-input-type',
  'input-too-large', 'invalid-snapshot', 'unknown-reference', 'invalid-fingerprint',
  'invalid-root', 'invalid-fetcher', 'invalid-review-status',
  // A-01/A-02/A-03 typed codes.
  'root-not-found', 'root-not-directory', 'root-resolve-failed',
  'outside-authorized-root', 'authorization-indeterminate', 'authorization-missing',
  'invalid-grant',
  'invalid-document-path', 'not-a-candidate', 'confirmation-required',
  'invalid-fetch-result', 'candidate-digest-mismatch'
]);

function reportTyped(error) {
  const code = error instanceof DocumentError || error instanceof RecoveryError ||
    error instanceof RelocationError ? error.code : (error.code || 'invalid-input');
  process.stderr.write(JSON.stringify({
    error: code, message: String(error.message || error)
  }) + '\n');
  return TYPED_INPUT_CODES.has(code) ? EXIT_USAGE : EXIT_IO;
}

function exitFor(receipt) {
  if (receipt.status === 'saved') return EXIT_OK;
  if (receipt.status === 'conflict') return EXIT_CONFLICT;
  if (receipt.status === 'rejected') return EXIT_CONFLICT;
  if (receipt.status === 'needs-reconciliation' || receipt.status === 'indeterminate') {
    return EXIT_RECONCILE;
  }
  return EXIT_IO;
}

function main(argv) {
  if (argv.length === 0) {
    return fail('usage',
      'Usage: sho-edit <open|replace|noop|draft|references|acquire|verify|recover|relocate> ...');
  }
  const [command, ...rest] = argv;
  const parsed = parseArgs(rest);
  try {
    switch (command) {
      case 'open': return commandOpen(parsed);
      case 'replace': return commandReplace(parsed);
      case 'noop': return commandNoop(parsed);
      case 'draft': return commandDraft(parsed);
      case 'references': return commandReferences(parsed);
      case 'acquire': return commandAcquire(parsed);
      case 'verify': return commandVerify(parsed);
      case 'recover': return commandRecover(parsed);
      case 'relocate': return commandRelocate(parsed);
      default:
        return fail('usage', 'Unknown command: ' + command);
    }
  } catch (error) {
    if (error instanceof DocumentError || error instanceof RelocationError) {
      return reportTyped(error);
    }
    const code = error.code === 'ENOENT' ? 'not-found' :
      (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' : 'read-failed');
    process.stderr.write(JSON.stringify({
      error: code, message: String(error.message || error)
    }) + '\n');
    return EXIT_IO;
  }
}

process.exitCode = main(process.argv.slice(2));
