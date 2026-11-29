'use strict';
// SHO G2 document session: open ONE local Markdown document, edit the author's
// raw bytes, save, close and reopen it again.
//
// Boundaries this module keeps on purpose (see plan/design/
// SHO_G2_W2_DOCUMENT_SESSION_MIN_2026-11.md):
// - The Markdown raw bytes are the editing source of truth. Nothing here
//   reformats, completes, normalizes or regenerates the document. Incomplete
//   Markdown, undefined references, BOM, CRLF/LF/CR mixes, unknown fences,
//   HTML comments and a missing final newline survive a save untouched.
// - Disk revision (R0), the in-edit dirty buffer (R1) and the post-save
//   revision are three separate fields. A storage version/fence/CAS is NOT
//   implemented: `revision` stays the string 'unknown' everywhere.
// - Concurrent external modification is detected before publication by an
//   independent re-read plus observed file identity, and the save is refused
//   without writing. A→B→A on the same inode remains undetectable.
// - A failed save never silently rolls back and never deletes a partial
//   candidate: it reports `needs-reconciliation` with the retained path.
// - No reference acquisition, network, parser, preview or AI call happens in
//   open/edit/save. Those are separate, explicit operations.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const {
  createGrant, evaluateTarget, realPathChanged, AuthorizationError
} = require('./g2-authorization.cjs');

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const TEMP_PREFIX = '.sho-tmp-';
const TEMP_ATTEMPTS = 8;
// Provisional local history budget; no persistence or GUI grouping yet.
const MAX_HISTORY_EDITS = 128;
const MAX_HISTORY_BYTES = 4 * 1024 * 1024;

class DocumentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DocumentError';
    this.code = code;
  }
}

const sha256Hex = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function hasBom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function decodeStrict(bytes) {
  try {
    // ignoreBOM=true keeps a leading U+FEFF inside the returned string, so the
    // editor view and the raw bytes stay in exact 1:1 correspondence.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new DocumentError('invalid-utf8', 'Document is not valid UTF-8');
  }
}

function describeEol(bytes) {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0d) {
      if (bytes[i + 1] === 0x0a) { crlf++; i++; } else { cr++; }
    } else if (bytes[i] === 0x0a) {
      lf++;
    }
  }
  const kinds = [crlf, lf, cr].filter(n => n > 0).length;
  return {
    crlf, lf, cr,
    lineBreakKinds: kinds,
    mixed: kinds > 1,
    trailingNewline: bytes.length > 0 &&
      (bytes[bytes.length - 1] === 0x0a || bytes[bytes.length - 1] === 0x0d)
  };
}

// Observed file identity for a descriptor.
//
// Windows inode numbers routinely exceed Number.MAX_SAFE_INTEGER, so a numeric
// `statSync` silently loses precision and `Number.isSafeInteger` then rejects
// the value as unusable. A bigint stat keeps the identity exact on every
// platform we run on; the fields are carried as strings so they survive JSON.
// This is still only an OBSERVATION: inode reuse, hardlinks and a rename of
// the same inode remain indistinguishable.
function observableIdentity(stat) {
  if (!stat) return null;
  const dev = typeof stat.dev === 'bigint' ? stat.dev.toString() : String(stat.dev);
  const ino = typeof stat.ino === 'bigint' ? stat.ino.toString() : String(stat.ino);
  if (!dev || !ino || ino === '0') return null;
  return { dev, ino };
}

function identityDiffers(a, b) {
  if (!a || !b) return { comparable: false, differs: false };
  return { comparable: true, differs: a.dev !== b.dev || a.ino !== b.ino };
}

function writeLoop(io, fd, bytes, effects) {
  let written = 0;
  while (written < bytes.length) {
    const count = io.writeSync(fd, bytes, written, bytes.length - written, null);
    effects.writeCalls += 1;
    if (!Number.isInteger(count) || count <= 0) {
      throw new DocumentError('short-write', 'No progress while writing candidate bytes');
    }
    effects.writeBytes += count;
    written += count;
  }
}

function readAll(io, fd, maxBytes) {
  const allocated = Buffer.allocUnsafe(maxBytes + 1);
  let used = 0;
  while (used < allocated.length) {
    const count = io.readSync(fd, allocated, used, allocated.length - used, null);
    if (count === 0) break;
    used += count;
  }
  if (used > maxBytes) {
    throw new DocumentError('input-too-large', 'Document exceeds ' + maxBytes + ' bytes');
  }
  return Buffer.from(allocated.subarray(0, used));
}

// Bounded read of one regular file through a descriptor. POSIX opens
// nonblocking so a writer-less FIFO cannot stall before fstat rejects it.
// The returned identity is an OBSERVED fstat value, not a Document ID.
function readRegularBounded(filename, io = fs, maxBytes = MAX_DOCUMENT_BYTES) {
  const flags = io.constants.O_RDONLY |
    (process.platform === 'win32' ? 0 : io.constants.O_NONBLOCK);
  let fd;
  try {
    fd = io.openSync(filename, flags);
    // bigint:true so Windows inode values stay exact (see observableIdentity).
    const stat = io.fstatSync(fd, { bigint: true });
    if (!stat.isFile()) {
      throw new DocumentError('unsupported-input-type', 'Expected a regular file');
    }
    const bytes = readAll(io, fd, maxBytes);
    return { bytes, identity: observableIdentity(stat) };
  } finally {
    if (fd !== undefined) io.closeSync(fd);
  }
}

function splitSurrogate(text, offset) {
  if (offset <= 0 || offset >= text.length) return false;
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

// Editor UTF-16 offsets -> raw UTF-8 byte offsets. The caller applies the BOM
// view separately, so this mapping never rewrites the document.
function utf16SpanToByteSpan(text, startUtf16, endUtf16) {
  if (!Number.isSafeInteger(startUtf16) || !Number.isSafeInteger(endUtf16)) {
    throw new DocumentError('invalid-span', 'UTF-16 span must be safe integers');
  }
  if (endUtf16 < startUtf16) {
    throw new DocumentError('invalid-span', 'Span end must not precede its start');
  }
  if (startUtf16 < 0 || endUtf16 < 0 ||
      startUtf16 > text.length || endUtf16 > text.length) {
    throw new DocumentError('invalid-span', 'Span must stay inside the editor view');
  }
  if (splitSurrogate(text, startUtf16) || splitSurrogate(text, endUtf16)) {
    throw new DocumentError('split-surrogate', 'Span bisects one Unicode code point');
  }
  return {
    startByte: Buffer.byteLength(text.slice(0, startUtf16), 'utf8'),
    endByte: Buffer.byteLength(text.slice(0, endUtf16), 'utf8')
  };
}

function checkBomView(bomView, bytes) {
  if (bomView !== 'preserve' && bomView !== 'strip-one') {
    throw new DocumentError('invalid-bom-profile',
      'bomView must be the explicit preserve or strip-one');
  }
  if (bomView === 'strip-one' && !hasBom(bytes)) {
    throw new DocumentError('invalid-bom-profile', 'Cannot strip a BOM that does not exist');
  }
  return bomView === 'strip-one' ? 3 : 0;
}

class DocumentSession {
  constructor({
    filePath, requestedPath, io, maxBytes, disk, grant, resolvedRealPath,
    requireAuthorizedRoot = false
  }) {
    this.path = filePath;
    this.requestedPath = requestedPath === undefined ? filePath : requestedPath;
    this.io = io;
    this.maxBytes = maxBytes;
    // ---- authorization (A-01) --------------------------------------------
    // `grant` is the authorized root; `resolvedRealPath` is the real path of
    // this document as observed at open time. Both are re-checked before any
    // outcome is reported. Without a grant the session keeps the pre-Grant
    // behaviour, and every receipt says so explicitly.
    this.grant = grant || null;
    this.resolvedRealPath = resolvedRealPath || null;
    this.requireAuthorizedRoot = requireAuthorizedRoot === true;
    // ---- R0: last independently observed saved base ---------------------
    this.disk = {
      sha256: disk.sha256,
      byteLength: disk.byteLength,
      bomPresent: disk.bomPresent,
      bomOffsetBytes: disk.bomOffsetBytes,
      eol: disk.eol,
      utf8Strict: disk.utf8Strict,
      fileIdentity: disk.fileIdentity,
      revision: 'unknown'
    };
    this.diskBytes = disk.bytes;
    // ---- R1: the in-edit buffer ------------------------------------------
    this._bytes = disk.bytes;
    this._text = disk.text;
    this.textMode = disk.utf8Strict ? 'utf-8-exact' : 'raw-bytes-only';
    this.bufferGeneration = 0;
    // Ephemeral session identity; never persisted or used as a write Grant.
    this._editSessionId = crypto.randomUUID();
    this._undo = [];
    this._redo = [];
    this._historyBytes = 0;
    this._historyTruncated = false;
    this.dirty = false;
    this.closed = false;
    // ---- last accepted save ---------------------------------------------
    this.saved = null;
    this.effects = {
      writeCalls: 0,
      writeBytes: 0,
      filesCreated: [],
      renameCalls: 0,
      fsyncCalls: 0,
      targetWriteOpens: 0
    };
  }

  _assertOpen() {
    if (this.closed) {
      throw new DocumentError('document-closed', 'Document session is closed');
    }
  }

  getText() {
    this._assertOpen();
    if (this._text === null) {
      throw new DocumentError('text-view-unavailable',
        'Document is not strict UTF-8; only raw byte spans can be edited');
    }
    return this._text;
  }

  getBytes() {
    this._assertOpen();
    return Buffer.from(this._bytes);
  }

  // Capture the exact buffer read by an asynchronous editor/diagnostic task.
  // Bytes are a detached copy; the basis is not a semantic or disk authority.
  captureEditBuffer() {
    this._assertOpen();
    const bytes = this.getBytes();
    return {
      basis: Object.freeze({
        sessionId: this._editSessionId,
        bufferGeneration: this.bufferGeneration,
        bufferSha256: sha256Hex(bytes)
      }),
      bytes
    };
  }

  // Read-only currency check shared by edit application and diagnostic consumers.
  // A current buffer says nothing about plugin versions or external inputs.
  checkEditBufferBasis(basis) {
    if (this.closed) return 'closed';
    if (!basis || typeof basis.sessionId !== 'string' ||
        !Number.isSafeInteger(basis.bufferGeneration) ||
        basis.bufferGeneration < 0 ||
        typeof basis.bufferSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(basis.bufferSha256)) return 'invalid';
    if (basis.sessionId !== this._editSessionId ||
        basis.bufferGeneration !== this.bufferGeneration ||
        basis.bufferSha256 !== sha256Hex(this._bytes)) return 'stale';
    return 'current';
  }

  // The caller must resolve the exact fragment from the captured snapshot.
  // Check and splice synchronously; no asynchronous callback may intervene.
  // This guard is for buffer currency, NOT plugin/Role qualification or save.
  applyCapturedEdit({ basis, startByte, endByte, bytes, expectedBytes } = {}) {
    this._assertOpen();
    const currency = this.checkEditBufferBasis(basis);
    if (currency === 'invalid' || !Buffer.isBuffer(expectedBytes)) {
      throw new DocumentError('invalid-edit-basis',
        'Expected a captured buffer basis and exact fragment bytes');
    }
    if (currency !== 'current') {
      throw new DocumentError('stale-edit-basis',
        'Edit was prepared against a different session or buffer generation');
    }
    return this.spliceBytes({ startByte, endByte, bytes, expectedBytes });
  }

  // One bounded history for all edit paths. A history entry owns only the
  // changed fragment, not a second document snapshot. Undo/redo are edits:
  // generation advances and dirty is recomputed against the saved base.
  getEditHistoryState() {
    this._assertOpen();
    return {
      undoCount: this._undo.length,
      redoCount: this._redo.length,
      retainedBytes: this._historyBytes,
      maxEdits: MAX_HISTORY_EDITS,
      maxBytes: MAX_HISTORY_BYTES,
      truncated: this._historyTruncated
    };
  }

  _recordHistory(startByte, before, after) {
    if (before.equals(after)) return;
    for (const entry of this._redo) this._historyBytes -= entry.cost;
    this._redo = [];
    const cost = before.length + after.length;
    if (cost > MAX_HISTORY_BYTES) {
      // Cannot skip this change and then undo an older, incompatible patch.
      this._undo = [];
      this._historyBytes = 0;
      this._historyTruncated = true;
      return;
    }
    while (this._undo.length >= MAX_HISTORY_EDITS ||
           this._historyBytes + cost > MAX_HISTORY_BYTES) {
      this._historyBytes -= this._undo.shift().cost;
      this._historyTruncated = true;
    }
    this._undo.push({
      startByte, before: Buffer.from(before), after: Buffer.from(after), cost
    });
    this._historyBytes += cost;
  }

  undo() {
    this._assertOpen();
    const entry = this._undo[this._undo.length - 1];
    if (!entry) return null;
    const result = this._spliceBytes({
      startByte: entry.startByte, endByte: entry.startByte + entry.after.length,
      bytes: entry.before, expectedBytes: entry.after
    }, false);
    this._undo.pop();
    this._redo.push(entry);
    return { ...result, historyAction: 'undo' };
  }

  redo() {
    this._assertOpen();
    const entry = this._redo[this._redo.length - 1];
    if (!entry) return null;
    const result = this._spliceBytes({
      startByte: entry.startByte, endByte: entry.startByte + entry.before.length,
      bytes: entry.after, expectedBytes: entry.before
    }, false);
    this._redo.pop();
    this._undo.push(entry);
    return { ...result, historyAction: 'redo' };
  }

  getBaseBytes() {
    return Buffer.from(this.diskBytes);
  }

  isDirty() {
    return this.dirty;
  }

  // Cheap, honest preview: common prefix/suffix line block. Not a full LCS
  // diff and not a rendering; it never touches the document.
  previewChanges({ contextLines = 2 } = {}) {
    this._assertOpen();
    if (!this.dirty) {
      return { changed: false, diffKind: 'prefix-suffix-block', blocks: [], addedLines: 0, removedLines: 0 };
    }
    if (this._text === null) {
      return {
        changed: true, diffKind: 'bytes-only',
        note: 'Non UTF-8 document: byte-level preview only',
        baseByteLength: this.diskBytes.length,
        bufferByteLength: this._bytes.length
      };
    }
    const before = this.diskBytes.toString('utf8').split('\n');
    const after = this._text.split('\n');
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head &&
      before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    const removed = before.slice(head, before.length - tail);
    const added = after.slice(head, after.length - tail);
    const from = Math.max(0, head - contextLines);
    const blocks = [{
      startLine: head + 1,
      contextBefore: before.slice(from, head),
      removedLines: removed,
      addedLines: added,
      contextAfter: before.slice(before.length - tail, before.length - tail + contextLines)
    }];
    return {
      changed: true,
      diffKind: 'prefix-suffix-block',
      blocks,
      addedLines: added.length,
      removedLines: removed.length
    };
  }

  _applyCandidate(candidateBytes) {
    if (candidateBytes.length > this.maxBytes) {
      throw new DocumentError('output-too-large',
        'Edited document exceeds ' + this.maxBytes + ' bytes');
    }
    const strict = this.textMode === 'utf-8-exact';
    let text = null;
    if (strict) {
      // Re-derive the editor view so `bytes === Buffer.from(text)` always holds.
      text = decodeStrict(candidateBytes);
      if (!Buffer.from(text, 'utf8').equals(candidateBytes)) {
        throw new DocumentError('non-roundtrippable-edit',
          'Edited bytes have no exact UTF-8 text correspondence');
      }
    }
    this._bytes = candidateBytes;
    this._text = text;
    this.bufferGeneration += 1;
    this.dirty = !candidateBytes.equals(this.diskBytes);
  }

  // Explicit raw byte span edit. The caller MUST resolve the span itself; no
  // parser line/ordinal is promoted to a byte span here.
  //
  // UTF-8 scalar boundaries are only enforced when the document has an exact
  // UTF-8 text view. A document that is not strict UTF-8 can still be kept and
  // edited byte-exactly: an unparsable document must not become unsavable.
  spliceBytes(edit) {
    return this._spliceBytes(edit, true);
  }

  _spliceBytes({ startByte, endByte, bytes, expectedBytes = null }, recordHistory) {
    this._assertOpen();
    if (!Buffer.isBuffer(bytes)) {
      throw new DocumentError('invalid-input', 'Replacement must be a Buffer');
    }
    if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
        startByte < 0 || endByte < startByte || endByte > this._bytes.length) {
      throw new DocumentError('invalid-span', 'Span must be an exact raw byte range');
    }
    if (expectedBytes !== null) {
      if (!Buffer.isBuffer(expectedBytes)) {
        throw new DocumentError('invalid-input', 'expectedBytes must be a Buffer');
      }
      if (expectedBytes.length !== endByte - startByte ||
          !this._bytes.subarray(startByte, endByte).equals(expectedBytes)) {
        throw new DocumentError('fragment-mismatch', 'Raw bytes at the span differ');
      }
    }
    if (this.textMode === 'utf-8-exact') {
      // Validate scalar boundaries, not only the whole document.
      decodeStrict(this._bytes);
      decodeStrict(this._bytes.subarray(0, startByte));
      decodeStrict(this._bytes.subarray(startByte, endByte));
      decodeStrict(this._bytes.subarray(endByte));
      decodeStrict(bytes);
    }
    const size = this._bytes.length - (endByte - startByte) + bytes.length;
    if (!Number.isSafeInteger(size) || size > this.maxBytes) {
      throw new DocumentError('output-too-large',
        'Edited document exceeds ' + this.maxBytes + ' bytes');
    }
    const candidate = Buffer.concat([
      this._bytes.subarray(0, startByte), bytes, this._bytes.subarray(endByte)
    ], size);
    if (this.textMode === 'utf-8-exact') decodeStrict(candidate);
    const before = this._bytes.subarray(startByte, endByte);
    this._applyCandidate(candidate);
    if (recordHistory) this._recordHistory(startByte, before, bytes);
    return {
      kind: 'sho-g2-buffer-edit',
      effect: 'buffer-only',
      bufferGeneration: this.bufferGeneration,
      dirty: this.dirty,
      span: { startByte, endByte },
      bufferSha256: sha256Hex(candidate),
      bufferByteLength: candidate.length
    };
  }

  // Editor UTF-16 selection -> exact raw byte span -> buffer edit.
  // `bomView` records what the editor actually displayed: 'preserve' keeps the
  // BOM code point inside the view, 'strip-one' means the editor does not show
  // it. The document bytes are never rewritten to match the view.
  splice({ startUtf16, endUtf16, text, bomView = 'preserve' }) {
    this._assertOpen();
    if (typeof text !== 'string') {
      throw new DocumentError('invalid-input', 'Replacement text must be a string');
    }
    // Buffer.from silently substitutes U+FFFD for lone UTF-16 surrogates.
    // Refuse a lossy text edit before touching bytes or the edit history.
    const replacement = Buffer.from(text, 'utf8');
    if (decodeStrict(replacement) !== text) {
      throw new DocumentError('non-roundtrippable-edit',
        'Replacement text has no exact UTF-8 representation');
    }
    const view = this.getText();
    const bomBytes = checkBomView(bomView, this._bytes);
    const editorView = bomBytes ? view.slice(1) : view;
    const span = utf16SpanToByteSpan(editorView, startUtf16, endUtf16);
    const selected = editorView.slice(startUtf16, endUtf16);
    return this.spliceBytes({
      startByte: span.startByte + bomBytes,
      endByte: span.endByte + bomBytes,
      bytes: replacement,
      expectedBytes: Buffer.from(selected, 'utf8')
    });
  }

  // Replace an exact text fragment. Ambiguity is refused, never guessed.
  replaceText({ oldText, newText, occurrence = null }) {
    this._assertOpen();
    const view = this.getText();
    if (typeof oldText !== 'string' || typeof newText !== 'string' || oldText === '') {
      throw new DocumentError('invalid-input', 'oldText and newText must be non-empty strings');
    }
    const hits = [];
    let from = 0;
    for (;;) {
      const at = view.indexOf(oldText, from);
      if (at < 0) break;
      hits.push(at);
      from = at + 1;
    }
    if (hits.length === 0) {
      throw new DocumentError('fragment-not-found',
        'Requested text does not occur in the current buffer');
    }
    let chosen;
    if (occurrence === null) {
      if (hits.length > 1) {
        throw new DocumentError('ambiguous-occurrence',
          'Text occurs ' + hits.length + ' times; pass an explicit occurrence');
      }
      chosen = 0;
    } else {
      if (!Number.isSafeInteger(occurrence) || occurrence < 1 || occurrence > hits.length) {
        throw new DocumentError('invalid-occurrence',
          'Occurrence must be 1..' + hits.length);
      }
      chosen = occurrence - 1;
    }
    const start = hits[chosen];
    const end = start + oldText.length;
    const receipt = this.splice({
      startUtf16: start, endUtf16: end, text: newText
    });
    return { ...receipt, occurrenceCount: hits.length, occurrenceUsed: chosen + 1 };
  }

  _preflightRead() {
    try {
      const read = readRegularBounded(this.path, this.io, this.maxBytes);
      return { ok: true, ...read };
    } catch (error) {
      return { ok: false, code: error.code || 'read-failed', message: String(error.message || error) };
    }
  }

  _compareWithBase(read) {
    if (!read.ok) return null;
    if (sha256Hex(read.bytes) !== this.disk.sha256) return 'source-changed-since-open';
    const diff = identityDiffers(this.disk.fileIdentity, read.identity);
    if (diff.comparable && diff.differs) return 'source-file-identity-changed';
    return null;
  }

  // A-01: re-evaluate the Grant right before a candidate file is opened.
  // A-01: re-evaluate the Grant for one path.
  //
  // Order matters and is deliberate. save() first READS the document (a
  // `target-missing-before-save` conflict is a read fact and is more specific
  // than any authorization conclusion), then calls this. So:
  //   - the requested path is gone        -> target-missing-before-save
  //   - it exists but resolves outside   -> target-outside-authorized-root
  //   - it resolves somewhere else now    -> resolved-path-changed
  // All three are refusals with no write; none of them is a write fence.
  //
  // Returns null when the write may proceed, or a typed refusal.
  _preflightAuthorization(targetPath) {
    if (!this.grant) {
      // No authorized root was named. The caller keeps the pre-Grant
      // behaviour, but every receipt records that no Grant was asserted.
      return null;
    }
    const decision = evaluateTarget(this.grant, targetPath, { io: this.io });
    if (decision.status !== 'authorized') {
      return {
        status: decision.status === 'refused' ? 'conflict' : 'indeterminate',
        reason: decision.reason,
        effect: 'no-write',
        errorCode: decision.errorCode || null,
        authorization: decision.grant
      };
    }
    // Only meaningful for the document's own path: the real path observed at
    // open must still name the same resolved target.
    if (path.resolve(targetPath) === path.resolve(this.path)) {
      const changed = realPathChanged(this.resolvedRealPath, decision.grant.resolvedTarget);
      if (changed.comparable && changed.changed) {
        return {
          status: 'conflict',
          reason: 'resolved-path-changed',
          effect: 'no-write',
          authorization: decision.grant
        };
      }
    }
    return null;
  }

  _authorizationCoverage() {
    if (!this.grant) {
      return {
        authorizedRootProvided: false,
        authorizationBasis: 'not-asserted-by-caller',
        authorizationRequired: this.requireAuthorizedRoot === true,
        osPermissionModelDelegated: true
      };
    }
    return {
      authorizedRootProvided: true,
      authorizationBasis: 'explicit-root-realpath',
      authorizationRequired: this.requireAuthorizedRoot === true,
      authorizedRootReal: this.grant.real,
      osPermissionModelDelegated: true,
      symlinkEscapeDetectedToRealPath: true,
      hardlinkIdentityDetected: false
    };
  }

  _createTemp(effects) {
    const dir = path.dirname(this.path);
    const base = path.basename(this.path) + TEMP_PREFIX + process.pid + '-';
    let lastError = null;
    for (let attempt = 0; attempt < TEMP_ATTEMPTS; attempt++) {
      const candidatePath = path.join(dir, base + attempt);
      let fd;
      try {
        fd = this.io.openSync(candidatePath, 'wx');
      } catch (error) {
        lastError = error;
        if (error.code === 'EEXIST') continue;
        return { ok: false, code: error.code || 'open-failed', message: String(error.message || error) };
      }
      effects.filesCreated.push(candidatePath);
      return { ok: true, fd, path: candidatePath };
    }
    return {
      ok: false, code: lastError && lastError.code ? lastError.code : 'temp-create-collision',
      message: 'Could not create an exclusive temporary candidate file'
    };
  }

  // ---- Save -------------------------------------------------------------
  save({ reason = 'explicit-save' } = {}) {
    this._assertOpen();
    const effects = this.effects;
    const writeCallsAtStart = effects.writeCalls;
    const writeBytesAtStart = effects.writeBytes;
    const createdFilesAtStart = effects.filesCreated.length;
    const writeCount = () => effects.writeCalls - writeCallsAtStart;
    const createdFiles = () => effects.filesCreated.slice(createdFilesAtStart);
    const candidate = Buffer.from(this._bytes);
    const baseReceipt = {
      kind: 'sho-g2-document-save',
      saveReason: reason,
      path: this.path,
      requestedPath: this.requestedPath,
      base: {
        sha256: this.disk.sha256,
        byteLength: this.disk.byteLength,
        bomPresent: this.disk.bomPresent,
        revision: 'unknown'
      },
      bufferGeneration: this.bufferGeneration,
      bufferDirty: this.dirty,
      candidate: {
        sha256: sha256Hex(candidate),
        byteLength: candidate.length,
        changed: !candidate.equals(this.diskBytes)
      },
      writeCount: 0,
      createdFiles: [],
      revision: 'unknown',
      coverage: {
        storageVersionFenceProvided: false,
        atomicReplaceGuaranteed: false,
        durabilityVerified: false,
        concurrentWriterFence: false,
        abaRewriteDetected: false,
        referenceOrMeaningQualification: false,
        ...this._authorizationCoverage()
      }
    };

    const preflight = this._preflightRead();
    const conflictReason = preflight.ok ? this._compareWithBase(preflight) : null;
    if (conflictReason) {
      return {
        ...baseReceipt,
        status: 'conflict',
        reason: conflictReason,
        effect: 'no-write',
        observedDisk: preflight.ok ? {
          sha256: sha256Hex(preflight.bytes),
          byteLength: preflight.bytes.length,
          fileIdentity: preflight.identity
        } : null,
        guidance: 'Do not overwrite an externally changed document. Reopen it, or save the buffer to a separate draft path.'
      };
    }
    if (!preflight.ok) {
      const missing = preflight.code === 'ENOENT';
      return {
        ...baseReceipt,
        status: missing ? 'conflict' : 'indeterminate',
        reason: missing ? 'target-missing-before-save' : 'preflight-read-failed',
        effect: 'no-write',
        errorCode: preflight.code,
        guidance: 'Nothing was written; the document on disk could not be re-read.'
      };
    }

    // A-01: the Grant is re-evaluated before ANY outcome is reported, including
    // the no-change case. A no-op save writes nothing, so this is not a write
    // fence, but a receipt must not describe a document that has left the root.
    const unauthorized = this._preflightAuthorization(this.path);
    if (unauthorized) {
      return { ...baseReceipt, ...unauthorized };
    }

    // No physical write at all when the buffer already equals the base and the
    // disk still holds exactly those bytes.
    if (!baseReceipt.candidate.changed) {
      this.dirty = false;
      this.saved = {
        sha256: this.disk.sha256,
        byteLength: this.disk.byteLength,
        writeCount: 0,
        status: 'saved',
        reason: 'no-change',
        revision: 'unknown'
      };
      return {
        ...baseReceipt,
        status: 'saved',
        reason: 'no-change',
        effect: 'no-physical-write',
        writeCount: 0,
        observedDisk: {
          sha256: sha256Hex(preflight.bytes),
          byteLength: preflight.bytes.length,
          fileIdentity: preflight.identity
        }
      };
    }

    let stage = 'temp-create';
    let fd;
    let tempPath = null;
    try {
      const temp = this._createTemp(effects);
      if (!temp.ok) {
        return {
          ...baseReceipt,
          status: 'indeterminate',
          reason: 'temp-create-failed',
          effect: 'no-write',
          errorCode: temp.code,
          createdFiles: createdFiles()
        };
      }
      fd = temp.fd;
      tempPath = temp.path;
      stage = 'write';
      writeLoop(this.io, fd, candidate, effects);
      stage = 'fsync';
      try {
        this.io.fsyncSync(fd);
        effects.fsyncCalls += 1;
      } catch (error) {
        return {
          ...baseReceipt,
          status: 'needs-reconciliation',
          reason: 'candidate-fsync-failed',
          effect: 'candidate-file-may-exist',
          failedStage: stage,
          errorCode: error.code || 'unknown',
          candidatePath: tempPath,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      stage = 'close';
      this.io.closeSync(fd);
      fd = undefined;
      stage = 'candidate-readback';
      const reread = readRegularBounded(tempPath, this.io, this.maxBytes);
      if (!reread.bytes.equals(candidate)) {
        return {
          ...baseReceipt,
          status: 'needs-reconciliation',
          reason: 'candidate-readback-mismatch',
          effect: 'candidate-file-may-exist',
          failedStage: stage,
          candidatePath: tempPath,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      // Narrow the replace window: re-open the target itself before renaming.
      stage = 'target-recheck';
      let target;
      try {
        target = readRegularBounded(this.path, this.io, this.maxBytes);
      } catch (error) {
        return {
          ...baseReceipt,
          status: 'conflict',
          reason: error.code === 'ENOENT' ? 'target-missing-before-replace' : 'target-recheck-failed',
          effect: 'candidate-file-may-exist',
          errorCode: error.code || 'unknown',
          candidatePath: tempPath,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      if (sha256Hex(target.bytes) !== this.disk.sha256) {
        return {
          ...baseReceipt,
          status: 'conflict',
          reason: 'source-changed-before-replace',
          effect: 'candidate-file-may-exist',
          observedDisk: {
            sha256: sha256Hex(target.bytes), byteLength: target.bytes.length
          },
          candidatePath: tempPath,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      const recheck = identityDiffers(this.disk.fileIdentity, target.identity);
      if (recheck.comparable && recheck.differs) {
        return {
          ...baseReceipt,
          status: 'conflict',
          reason: 'target-file-identity-changed-before-replace',
          effect: 'candidate-file-may-exist',
          candidatePath: tempPath,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      stage = 'publish-rename';
      effects.targetWriteOpens += 1;
      this.io.renameSync(tempPath, this.path);
      effects.renameCalls += 1;
      tempPath = null;
      stage = 'published-readback';
      let published;
      try {
        published = readRegularBounded(this.path, this.io, this.maxBytes);
      } catch (error) {
        // The source file has already been replaced. A readback failure here
        // is NOT "no write happened" and NOT "the save is verified": it is an
        // effect of unknown content, reported at this exact stage.
        return {
          ...baseReceipt,
          status: 'needs-reconciliation',
          reason: 'published-readback-failed',
          effect: 'source-file-replaced-content-unverified',
          failedStage: stage,
          errorCode: error.code || 'unknown',
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      if (!published.bytes.equals(candidate)) {
        return {
          ...baseReceipt,
          status: 'needs-reconciliation',
          reason: 'published-readback-mismatch',
          effect: 'source-file-replaced-content-unverified',
          failedStage: stage,
          createdFiles: createdFiles(),
          writeCount: writeCount()
        };
      }
      stage = 'directory-fsync';
      let directoryFsync = 'not-attempted';
      try {
        const dirFd = this.io.openSync(path.dirname(this.path), 'r');
        try {
          this.io.fsyncSync(dirFd);
          directoryFsync = 'performed';
          effects.fsyncCalls += 1;
        } finally {
          this.io.closeSync(dirFd);
        }
      } catch (error) {
        directoryFsync = error.code === 'EPERM' || error.code === 'EISDIR' ||
          error.code === 'EINVAL' ? 'unsupported' : 'failed';
      }
      // Only a verified publication advances the comparison base. The
      // receipt above still describes the previous base for this attempt.
      // Keep the editor mode and generation unchanged; saving is not editing.
      const savedBytes = Buffer.from(published.bytes);
      const bom = hasBom(savedBytes);
      let strict = false;
      try {
        strict = Buffer.from(decodeStrict(savedBytes), 'utf8').equals(savedBytes);
      } catch (_) { /* raw-only sessions may contain non-UTF-8 bytes */ }
      this.disk = {
        sha256: sha256Hex(savedBytes),
        byteLength: savedBytes.length,
        bomPresent: bom,
        bomOffsetBytes: bom ? 3 : 0,
        eol: describeEol(savedBytes),
        utf8Strict: strict,
        fileIdentity: published.identity,
        revision: 'unknown'
      };
      this.diskBytes = savedBytes;
      this.dirty = false;
      this.saved = {
        sha256: sha256Hex(candidate),
        byteLength: candidate.length,
        writeCount: writeCount(),
        status: 'saved',
        reason: 'explicit-save',
        revision: 'unknown'
      };
      return {
        ...baseReceipt,
        status: 'saved',
        reason: 'explicit-save',
        effect: 'source-file-replaced',
        writeCount: writeCount(),
        writeBytes: effects.writeBytes - writeBytesAtStart,
        createdFiles: createdFiles(),
        saved: {
          sha256: sha256Hex(candidate),
          byteLength: candidate.length,
          bomPresent: hasBom(candidate),
          revision: 'unknown'
        },
        publishedFileIdentity: published.identity,
        directoryFsync,
        readbackVerified: true
      };
    } catch (error) {
      if (fd !== undefined) {
        try { this.io.closeSync(fd); } catch (_) { /* the effect stays uncertain */ }
      }
      return {
        ...baseReceipt,
        status: 'needs-reconciliation',
        reason: 'io-failed',
        effect: tempPath ? 'candidate-file-may-exist' : 'source-file-unchanged',
        failedStage: stage,
        errorCode: error.code || 'unknown',
        candidatePath: tempPath,
        createdFiles: createdFiles(),
        writeCount: writeCount()
      };
    }
  }

  // Explicit separate draft file (W2-N style). Never overwrites an existing
  // destination and never touches the source document.
  saveDraftAs({ draftPath, reason = 'explicit-draft-save-as' } = {}) {
    this._assertOpen();
    if (typeof draftPath !== 'string' || !draftPath) {
      throw new DocumentError('invalid-path', 'An explicit draft path is required');
    }
    if (path.resolve(draftPath) === path.resolve(this.path)) {
      throw new DocumentError('same-target', 'A draft must be a distinct path');
    }
    // A-01: the draft destination is authorized by the same Grant as the
    // document. A draft outside the root is refused before any file is made.
    const unauthorizedForDraft = this._preflightAuthorization(draftPath);
    if (unauthorizedForDraft) {
      return {
        kind: 'sho-g2-document-save',
        saveReason: reason,
        path: draftPath,
        status: unauthorizedForDraft.status,
        reason: unauthorizedForDraft.reason,
        effect: 'no-write',
        errorCode: unauthorizedForDraft.errorCode || null,
        authorization: unauthorizedForDraft.authorization,
        revision: 'unknown'
      };
    }
    const candidate = Buffer.from(this._bytes);
    const effects = this.effects;
    let fd;
    try {
      fd = this.io.openSync(draftPath, 'wx');
    } catch (error) {
      if (error.code === 'EEXIST') {
        return {
          kind: 'sho-g2-document-save',
          saveReason: reason,
          path: draftPath,
          status: 'rejected',
          reason: 'draft-exists',
          effect: 'existing-draft-not-written',
          revision: 'unknown'
        };
      }
      return {
        kind: 'sho-g2-document-save',
        saveReason: reason,
        path: draftPath,
        status: 'indeterminate',
        reason: 'draft-open-failed',
        effect: 'draft-creation-not-confirmed',
        errorCode: error.code || 'unknown',
        revision: 'unknown'
      };
    }
    effects.filesCreated.push(draftPath);
    const writeCallsAtStart = effects.writeCalls;
    const writeCount = () => effects.writeCalls - writeCallsAtStart;
    try {
      writeLoop(this.io, fd, candidate, effects);
      try { this.io.fsyncSync(fd); effects.fsyncCalls += 1; } catch (_) { /* reported below */ }
      this.io.closeSync(fd);
      fd = undefined;
      const reread = readRegularBounded(draftPath, this.io, this.maxBytes);
      if (!reread.bytes.equals(candidate)) {
        return {
          kind: 'sho-g2-document-save',
          saveReason: reason,
          path: draftPath,
          status: 'needs-reconciliation',
          reason: 'draft-readback-mismatch',
          effect: 'draft-file-may-exist',
          writeCount: writeCount(),
          revision: 'unknown'
        };
      }
      return {
        kind: 'sho-g2-document-save',
        saveReason: reason,
        path: draftPath,
        status: 'saved',
        reason: 'explicit-draft-save-as',
        effect: 'draft-file-created-readback-verified',
        writeCount: writeCount(),
        saved: {
          sha256: sha256Hex(candidate),
          byteLength: candidate.length,
          revision: 'unknown'
        },
        sourcePath: this.path,
        sourceSha256: this.disk.sha256,
        coverage: {
          sourceDocumentOverwritten: false,
          referenceRelocationReviewed: false,
          storageVersionFenceProvided: false
        }
      };
    } catch (error) {
      if (fd !== undefined) {
        try { this.io.closeSync(fd); } catch (_) { /* uncertain */ }
      }
      return {
        kind: 'sho-g2-document-save',
        saveReason: reason,
        path: draftPath,
        status: 'needs-reconciliation',
        reason: 'draft-write-failed',
        effect: 'draft-file-may-exist',
        errorCode: error.code || 'unknown',
        writeCount: writeCount(),
        revision: 'unknown'
      };
    }
  }

  close() {
    this._assertOpen();
    this.closed = true;
    this._undo = [];
    this._redo = [];
    this._historyBytes = 0;
    return {
      kind: 'sho-g2-document-close',
      path: this.path,
      bufferGeneration: this.bufferGeneration,
      dirtyAtClose: this.dirty,
      savedSha256: this.saved ? this.saved.sha256 : null,
      effect: 'in-memory-buffer-released',
      note: 'No autosave exists: an unwritten buffer is gone when the session closes.'
    };
  }
}

function openDocument({
  path: filePath, io = fs, maxBytes = MAX_DOCUMENT_BYTES, requestedPath,
  authorizedRoot = null, requireAuthorizedRoot = false
} = {}) {
  if (typeof filePath !== 'string' || !filePath) {
    throw new DocumentError('invalid-path', 'A document path is required');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new DocumentError('invalid-limit', 'maxBytes must be a positive safe integer');
  }
  // Decision (Owner proxy, 2026-11-11): a Grant is OPTIONAL by default so the
  // standalone single-document flow keeps working, and a caller that needs the
  // hard guarantee asks for it with `requireAuthorizedRoot`. Refusing to save
  // without a root by default would break the standalone path and the existing
  // D01-D20 acceptance set, which the Owner has not accepted.
  if (requireAuthorizedRoot === true && authorizedRoot === null) {
    throw new DocumentError('authorization-missing',
      'This session requires an authorized root; pass authorizedRoot');
  }
  let grant = null;
  if (authorizedRoot !== null) {
    try {
      grant = createGrant(authorizedRoot, { io });
    } catch (error) {
      if (error instanceof AuthorizationError) {
        throw new DocumentError(error.code, String(error.message || error));
      }
      throw error;
    }
    // The document itself must already live inside the root that was named;
    // otherwise the caller is describing a root that does not cover it.
    const decision = evaluateTarget(grant, filePath, { io });
    if (decision.status !== 'authorized') {
      throw new DocumentError(
        decision.status === 'refused' ? 'outside-authorized-root' : 'authorization-indeterminate',
        decision.reason
      );
    }
  }
  let read;
  try {
    read = readRegularBounded(filePath, io, maxBytes);
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    const code = error.code === 'ENOENT' ? 'not-found' :
      (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' : 'read-failed');
    throw new DocumentError(code, String(error.message || error));
  }
  const bytes = read.bytes;
  let text = null;
  let strict = true;
  try {
    text = decodeStrict(bytes);
    if (!Buffer.from(text, 'utf8').equals(bytes)) strict = false;
  } catch {
    strict = false;
  }
  if (!strict) text = null;
  const bom = hasBom(bytes);
  let resolvedRealPath = null;
  try {
    resolvedRealPath = io.realpathSync(filePath);
  } catch {
    resolvedRealPath = null;
  }
  return new DocumentSession({
    filePath,
    requestedPath: requestedPath === undefined ? filePath : requestedPath,
    io,
    maxBytes,
    grant,
    resolvedRealPath,
    requireAuthorizedRoot,
    disk: {
      bytes,
      sha256: sha256Hex(bytes),
      byteLength: bytes.length,
      bomPresent: bom,
      bomOffsetBytes: bom ? 3 : 0,
      eol: describeEol(bytes),
      utf8Strict: strict,
      fileIdentity: read.identity,
      text
    }
  });
}

module.exports = {
  openDocument,
  DocumentSession,
  DocumentError,
  readRegularBounded,
  describeEol,
  hasBom,
  decodeStrict,
  sha256Hex,
  utf16SpanToByteSpan,
  MAX_DOCUMENT_BYTES
};