'use strict';
// SHO document draft consumer: the TEI → SHO document editing common core.
//
// This module is the document side of the contract defined in
// plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md (TEI repository).
// It reads a draft produced by `tei model document-draft`, renders a working
// Markdown document whose generated occurrences are delimited by markers, saves
// author edits through the existing G2 document session (raw-byte fidelity,
// conflict detection, readback) and resumes a saved document while reporting
// what the author changed.
//
// Boundaries this module keeps on purpose:
// - It does not interpret TEI semantics. A draft is opaque data: identity,
//   revision, generation conditions and occurrence anchors are carried through
//   unchanged, never resolved, verified or upgraded.
// - Saving a document is NOT TEI model ingestion and NOT Accepted Meaning. The
//   receipt says "the author's Markdown bytes were saved", nothing more.
// - A reprojection never overwrites author text. Generated occurrences keep
//   their markers; author text lives outside them; an edit inside a generated
//   block is reported as `authorEditedGeneratedBlock` and left alone.
// - No network, no reference acquisition, no parser beyond the marker grammar,
//   no AI call. Unknown syntax inside the author area survives a save.
//
// The module is standalone: it works with a draft file alone and needs no TEI
// checkout, Host, or meaning owner.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { openDocument, DocumentError, sha256Hex, MAX_DOCUMENT_BYTES } =
  require('./g2-document.cjs');

const DRAFT_SCHEMA = 'tei.document-draft/v0';
const DRAFT_EFFECT = 'read-only-projection';
const DOCUMENT_MARKER_SCHEMA = 'sho.draft-document/v0';
const HEADER_PREFIX = '<!-- sho:draft ';
const OCC_BEGIN_PREFIX = '<!-- sho:occurrence ';
const OCC_END_PREFIX = '<!-- /sho:occurrence ';
const BEGIN_PATTERN = /^<!-- sho:occurrence id="([^"]+)" kind="([^"]+)" digest="([^"]*)"(?: tei-digest="([^"]*)")? -->$/;
const END_PATTERN = /^<!-- \/sho:occurrence id="([^"]+)" -->$/;
const HEADER_PATTERN = /^<!-- sho:draft schema="([^"]+)" id="([^"]+)" kind="([^"]+)"(?: model-revision="([^"]*)")?(?: occurrences="([^"]*)")? -->$/;
const ATTRIBUTE_PATTERN = /([a-z-]+)="([^"]*)"/g;

// OccurrenceStatus is the closed set of per-occurrence verdicts `resume` reports.
// It is an enum, not prose: the cross-repository CI and TEI's reconcile compare
// against exactly these strings, so a new verdict must be added here and pinned
// by a test rather than appearing as an accidental free-text value.
const OccurrenceStatus = Object.freeze({
  // INTACT: the generated block is present and byte-identical to what SHO wrote.
  INTACT: 'intact',
  // AUTHOR_EDITED: the generated block is present but its bytes differ, because
  // the author edited inside it. The edit is reported, never repaired.
  AUTHOR_EDITED: 'authorEditedGeneratedBlock',
  // UNTERMINATED: the begin marker has no matching end marker.
  UNTERMINATED: 'unterminated-occurrence',
  // END_WITHOUT_BEGIN: an end marker appears with no open begin marker.
  END_WITHOUT_BEGIN: 'unterminated-end-without-begin',
  // MISMATCHED_END: the open block's end marker carries a different id.
  MISMATCHED_END: 'mismatched-end-marker'
});

// AllOccurrenceStatuses lists the closed set for callers that validate a status.
function allOccurrenceStatuses() {
  return Object.keys(OccurrenceStatus).map(key => OccurrenceStatus[key]);
}

class DraftDocumentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DraftDocumentError';
    this.code = code;
  }
}

// The digest of a rendered occurrence body. It is prefixed like every other
// digest in this repository so a reader never has to guess which convention a
// value uses.
const sha256 = text => 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');

function attributesOf(line) {
  const attributes = {};
  ATTRIBUTE_PATTERN.lastIndex = 0;
  let match;
  while ((match = ATTRIBUTE_PATTERN.exec(line)) !== null) attributes[match[1]] = match[2];
  return attributes;
}

// ---------------------------------------------------------------------------
// Draft envelope
// ---------------------------------------------------------------------------

// unwrapDraft accepts either the draft itself or the TEI CLI envelope that
// carries it in `result`. The envelope's schemaVersion names the CLI contract
// (`tei.cli.model-document-draft/v0`), not the draft contract, so a consumer that
// validated the outer object would refuse every draft the CLI actually returns.
function unwrapDraft(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      value.result && typeof value.result === 'object' && !Array.isArray(value.result) &&
      value.result.schemaVersion === DRAFT_SCHEMA) {
    return value.result;
  }
  return value;
}

// parseDraft validates a draft envelope before anything is rendered. A draft that
// does not carry this contract is refused instead of being partially used: a
// missing schema, effect, id or occurrence is a different document, not a draft
// with holes in it.
function parseDraft(raw) {
  let draft;
  // A leading UTF-8 BOM is a byte-order mark, not JSON text. Several Windows
  // editors and shells add one, and refusing the draft for it would hide the
  // contract check behind an encoding detail. The BOM is dropped here and
  // recorded nowhere else: it carries no meaning.
  const text = typeof raw === 'string' ? raw.replace(/^\uFEFF/, '') : raw;
  try {
    draft = unwrapDraft(typeof text === 'string' ? JSON.parse(text) : text);
  } catch (error) {
    throw new DraftDocumentError('draft-decode-failed', String(error && error.message || error));
  }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new DraftDocumentError('invalid-draft', 'A draft must be a JSON object');
  }
  if (draft.schemaVersion !== DRAFT_SCHEMA) {
    throw new DraftDocumentError('invalid-draft',
      `draft schemaVersion ${JSON.stringify(draft.schemaVersion)} is not ${DRAFT_SCHEMA}`);
  }
  if (draft.effect !== DRAFT_EFFECT) {
    throw new DraftDocumentError('invalid-draft',
      `draft effect ${JSON.stringify(draft.effect)} is not ${DRAFT_EFFECT}`);
  }
  if (typeof draft.draftId !== 'string' || !draft.draftId) {
    throw new DraftDocumentError('invalid-draft', 'draft has no draftId');
  }
  if (typeof draft.documentKind !== 'string' || !draft.documentKind) {
    throw new DraftDocumentError('invalid-draft', 'draft has no documentKind');
  }
  if (!Array.isArray(draft.occurrences) || draft.occurrences.length === 0) {
    throw new DraftDocumentError('invalid-draft', 'draft has no occurrence');
  }
  const seen = new Set();
  for (const occurrence of draft.occurrences) {
    if (!occurrence || typeof occurrence !== 'object') {
      throw new DraftDocumentError('invalid-draft', 'draft has a non-object occurrence');
    }
    for (const field of ['occurrenceId', 'kind', 'contentDigest']) {
      if (typeof occurrence[field] !== 'string' || !occurrence[field]) {
        throw new DraftDocumentError('invalid-draft',
          `occurrence has no ${field}`);
      }
    }
    if (seen.has(occurrence.occurrenceId)) {
      throw new DraftDocumentError('invalid-draft',
        `draft repeats occurrence id ${occurrence.occurrenceId}`);
    }
    seen.add(occurrence.occurrenceId);
    const conditions = occurrence.generationConditions || {};
    if (typeof conditions.rule !== 'string' || !conditions.rule) {
      throw new DraftDocumentError('invalid-draft',
        `occurrence ${occurrence.occurrenceId} has no generation rule`);
    }
    if (!Array.isArray(occurrence.subjectRefs) || occurrence.subjectRefs.length === 0) {
      throw new DraftDocumentError('invalid-draft',
        `occurrence ${occurrence.occurrenceId} references no subject`);
    }
  }
  return draft;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function tableToMarkdown(table) {
  const header = table.header || [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const lines = [];
  if (table.caption) lines.push(`**${table.caption}**`, '');
  lines.push(`| ${header.join(' | ')} |`);
  lines.push(`| ${header.map(() => '---').join(' | ')} |`);
  for (const row of rows) {
    lines.push(`| ${(row || []).map(cell => String(cell === undefined ? '' : cell)).join(' | ')} |`);
  }
  // Row subjects are part of the table's provenance: each row names the model
  // elements it was derived from. They are rendered as a trailing column rather
  // than dropped, so a reader of the document sees the same identity the draft
  // carried. They are never re-resolved or "completed" here.
  const rowSubjects = Array.isArray(table.rowSubjects) ? table.rowSubjects : [];
  if (rowSubjects.length > 0) {
    lines.push('', '行ごとの元Identity:');
    rowSubjects.forEach((subjects, index) => {
      const label = rows[index] ? rows[index][0] : `#${index + 1}`;
      lines.push(`- ${label}: ${subjects.map(subject => `${subject.kind}:${subject.id}`).join(', ')}`);
    });
  }
  return lines.join('\n');
}

function citationToMarkdown(citation) {
  const lines = [`- Source: \`${citation.artifactPath}\``];
  lines.push(`  - byte identity: \`${citation.fingerprint}\``);
  if (citation.role) lines.push(`  - role: ${citation.role}`);
  lines.push(`  - resolution: ${citation.resolution}（SHOはこの引用を解決・検証しない）`);
  for (const range of citation.ranges || []) {
    const start = range.start || {};
    const end = range.end || {};
    lines.push(`  - range: ${start.line}:${start.column}–${end.line}:${end.column}`);
  }
  return lines.join('\n');
}

function relationToMarkdown(relation) {
  const lines = [
    `- relation: \`${relation.relation.kind}:${relation.relation.id}\``,
    `- from: \`${relation.from.kind}:${relation.from.id}\``,
    `- to: \`${relation.to.kind}:${relation.to.id}\``,
    `- resolution: ${relation.resolution}`
  ];
  if (relation.cardinality) lines.push(`- cardinality: ${relation.cardinality}`);
  if (relation.onDelete) lines.push(`- onDelete: ${relation.onDelete}`);
  for (const key of relation.keys || []) {
    lines.push(`- key: \`${key.sourceAttribute}\` → \`${key.targetAttribute}\``);
  }
  return lines.join('\n');
}

function occurrenceBody(occurrence) {
  const content = occurrence.content || {};
  switch (occurrence.kind) {
    case 'explanation':
      return String(content.text || '');
    case 'table':
      return tableToMarkdown(content.table || { header: [], rows: [] });
    case 'citation':
      return citationToMarkdown(content.citation || {});
    case 'relation':
      return relationToMarkdown(content.relation || {});
    case 'diagram':
      // A diagram occurrence carries a structural description only. Layout,
      // rendering and editing are a separate qualification, so the block states
      // what is present and what is not, and stores the structure verbatim.
      return [
        '（図面Occurrence。この統合は構造記述のみを扱い、レイアウト・描画・編集は対象外）',
        '',
        '```json',
        JSON.stringify(content.diagram || null, null, 2),
        '```'
      ].join('\n');
    case 'crud-cell':
      // A CRUD row is stored as one line per derived operation. The row's
      // subject identity stays inside the generated block so a reader can return
      // to the data element without re-deriving the surface.
      return String(content.text || '');
    default:
      return '```json\n' + JSON.stringify(content, null, 2) + '\n```';
  }
}

function occurrenceHeading(occurrence) {
  switch (occurrence.kind) {
    case 'explanation': return '## 要素の説明';
    case 'relation': return '## 関係';
    case 'table': return '## 宣言された一覧';
    case 'citation': return '## 引用（Source）';
    case 'diagram': return '## 図面';
    default: return `## ${occurrence.kind}`;
  }
}

// renderDocument builds the working Markdown document. Generated occurrences are
// delimited by markers so a later read can tell generated text from author text
// without interpreting either.
function renderDocument(draft) {
  const model = draft.model || {};
  const lines = [];
  lines.push('<!-- sho:draft ' +
    `schema="${DRAFT_SCHEMA}" ` +
    `id="${draft.draftId}" ` +
    `kind="${draft.documentKind}"` +
    (model.modelRevision ? ` model-revision="${model.modelRevision}"` : '') +
    ` occurrences="${draft.occurrences.map(o => o.occurrenceId).join(',')}" -->`);
  lines.push('');
  lines.push(`# ${draft.title || draft.draftId}`);
  lines.push('');
  lines.push('この文書はTEI受理済みモデルからの派生Projectionです。' +
    'SHOでの保存はTEIモデルへの取込みでもAccepted Meaningの更新でもありません。');
  if (Array.isArray(draft.authorityLimits) && draft.authorityLimits.length) {
    lines.push('');
    lines.push('権限の限界（Draftが自らについて述べること）:');
    for (const limit of draft.authorityLimits) lines.push(`- ${limit}`);
  }
  for (const occurrence of draft.occurrences) {
    const body = occurrenceBody(occurrence);
    lines.push('');
    lines.push(occurrenceHeading(occurrence));
    lines.push('');
    lines.push(`${OCC_BEGIN_PREFIX}id="${occurrence.occurrenceId}" ` +
      `kind="${occurrence.kind}" digest="${sha256(body)}"` +
      (occurrence.contentDigest ? ` tei-digest="${occurrence.contentDigest}"` : '') +
      ' -->');
    if (body) lines.push(body);
    lines.push(`${OCC_END_PREFIX}id="${occurrence.occurrenceId}" -->`);
  }
  lines.push('');
  lines.push('## 著者のメモ');
  lines.push('');
  lines.push('（この節は著者の領域です。生成マーカーの外側なので、' +
    'TEI側の再投影でも上書きされません。）');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Reading a document back
// ---------------------------------------------------------------------------

// parseDocument splits a saved document into its header, its generated
// occurrences and everything else. It only recognises the marker grammar; it
// does not interpret Markdown, so an unknown construct in the author area is
// preserved exactly as it is.
function parseDocument(text) {
  const lines = text.split('\n');
  const offsets = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const header = { present: false };
  const occurrences = [];
  const authorLines = [];
  let open = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (open !== null) {
      const end = END_PATTERN.exec(line);
      if (end) {
        if (end[1] !== open.id) {
          // A different block's end marker while this one is still open: the
          // open block lost its own end marker. Report it and let the current
          // line be interpreted again below.
          occurrences.push({
            id: open.id, kind: open.kind, digest: open.digest, teiDigest: open.teiDigest,
            status: OccurrenceStatus.UNTERMINATED
          });
          open = null;
          index -= 1;
          continue;
        }
        const body = open.bodyLines.join('\n');
        const currentDigest = sha256(body);
        occurrences.push({
          id: open.id,
          kind: open.kind,
          digest: open.digest,
          teiDigest: open.teiDigest,
          status: open.digest && currentDigest !== open.digest ?
            OccurrenceStatus.AUTHOR_EDITED : OccurrenceStatus.INTACT,
          currentDigest,
          startLine: open.startLine + 1,
          endLine: index - 1
        });
        open = null;
        continue;
      }
      const begin = BEGIN_PATTERN.exec(line);
      if (begin) {
        // A new block started before this one ended, so the open block lost its
        // end marker. Report the open one first, then open the new one.
        occurrences.push({
          id: open.id, kind: open.kind, digest: open.digest, teiDigest: open.teiDigest,
          status: OccurrenceStatus.UNTERMINATED
        });
        open = null;
        index -= 1;
        continue;
      }
      open.bodyLines.push(line);
      continue;
    }
    const begin = BEGIN_PATTERN.exec(line);
    if (begin) {
      open = {
        id: begin[1], kind: begin[2], digest: begin[3], teiDigest: begin[4] || '',
        startLine: index, bodyLines: []
      };
      continue;
    }
    const end = END_PATTERN.exec(line);
    if (end) {
      occurrences.push({
        id: end[1], kind: '', digest: '', teiDigest: '',
        status: OccurrenceStatus.END_WITHOUT_BEGIN
      });
      continue;
    }
    const head = HEADER_PATTERN.exec(line);
    if (head) {
      header.present = true;
      header.schema = head[1];
      header.id = head[2];
      header.kind = head[3];
      header.modelRevision = head[4] || '';
      header.occurrences = head[5] ? head[5].split(',') : [];
      continue;
    }
    authorLines.push({ line, index });
  }
  if (open !== null) {
    occurrences.push({
      id: open.id, kind: open.kind, digest: open.digest, teiDigest: open.teiDigest,
      status: OccurrenceStatus.UNTERMINATED
    });
  }
  return { header, occurrences, authorLines, lineCount: lines.length };
}

// authorText returns only the text outside the generated markers, so a caller
// can see what the author wrote without touching a generated block.
function authorText(parsed) {
  return parsed.authorLines.map(entry => entry.line).join('\n');
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

function readRegularFile(filePath, io = fs) {
  const flags = process.platform === 'win32' ? 'r' :
    (io.constants.O_RDONLY | io.constants.O_NONBLOCK);
  const fd = io.openSync(filePath, flags);
  try {
    if (!io.fstatSync(fd).isFile()) {
      throw new DraftDocumentError('unsupported-input-type', 'Expected a regular file');
    }
    const allocated = Buffer.allocUnsafe(MAX_DOCUMENT_BYTES + 1);
    let used = 0;
    while (used < allocated.length) {
      const count = io.readSync(fd, allocated, used, allocated.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > MAX_DOCUMENT_BYTES) {
      throw new DraftDocumentError('input-too-large',
        'Document exceeds ' + MAX_DOCUMENT_BYTES + ' bytes');
    }
    return Buffer.from(allocated.subarray(0, used));
  } finally {
    io.closeSync(fd);
  }
}

// openDraft renders one draft into a NEW working document. It never overwrites
// an existing file and never touches the model the draft was read from.
function openDraft({ draft, documentPath, io = fs }) {
  if (!draft || typeof draft !== 'object') {
    throw new DraftDocumentError('invalid-draft', 'A draft object is required');
  }
  if (typeof documentPath !== 'string' || !documentPath) {
    throw new DraftDocumentError('invalid-path', 'A document path is required');
  }
  const validated = parseDraft(draft);
  const text = renderDocument(validated);
  const bytes = Buffer.from(text, 'utf8');
  let fd;
  try {
    fd = io.openSync(documentPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      return {
        kind: 'sho-draft-open',
        status: 'rejected',
        reason: 'document-exists',
        effect: 'existing-document-not-written',
        path: documentPath
      };
    }
    return {
      kind: 'sho-draft-open',
      status: 'indeterminate',
      reason: 'document-open-failed',
      effect: 'document-creation-not-confirmed',
      errorCode: error.code || 'unknown',
      path: documentPath
    };
  }
  try {
    let written = 0;
    while (written < bytes.length) {
      const count = io.writeSync(fd, bytes, written, bytes.length - written, null);
      if (!Number.isInteger(count) || count <= 0) {
        throw new DraftDocumentError('short-write', 'No progress while writing the document');
      }
      written += count;
    }
    try { io.fsyncSync(fd); } catch (_) { /* reported by the readback below */ }
    io.closeSync(fd);
    fd = undefined;
    const reread = readRegularFile(documentPath, io);
    if (!reread.equals(bytes)) {
      return {
        kind: 'sho-draft-open',
        status: 'needs-reconciliation',
        reason: 'document-readback-mismatch',
        effect: 'document-may-exist-or-be-partial',
        path: documentPath
      };
    }
    return {
      kind: 'sho-draft-open',
      status: 'created',
      reason: 'draft-rendered',
      effect: 'document-created-readback-verified',
      path: documentPath,
      draftId: validated.draftId,
      documentKind: validated.documentKind,
      occurrenceCount: validated.occurrences.length,
      sha256: sha256Hex(reread),
      byteLength: reread.length,
      claims: {
        teiModelIngested: false,
        acceptedMeaningUpdated: false,
        referencesResolved: false,
        authorTextPreserved: 'not-applicable-new-document'
      }
    };
  } catch (error) {
    if (fd !== undefined) {
      try { io.closeSync(fd); } catch (_) { /* the effect stays uncertain */ }
    }
    return {
      kind: 'sho-draft-open',
      status: 'needs-reconciliation',
      reason: 'document-write-failed',
      effect: 'document-may-exist-or-be-partial',
      errorCode: error.code || 'unknown',
      path: documentPath
    };
  }
}

// saveDocument applies an optional author note and saves through the G2 document
// session. The session re-reads the target before publishing and refuses to
// overwrite a document that changed underneath it, so a concurrent edit is a
// conflict, never a silent overwrite.
//
// A caller that already holds an open session (an editor, for example) passes it
// in, so the edit and the save happen against the same read.
function saveDocument({ documentPath, note = null, reason = 'explicit-save', io = fs, session = null }) {
  if (typeof documentPath !== 'string' || !documentPath) {
    throw new DraftDocumentError('invalid-path', 'A document path is required');
  }
  if (note !== null && typeof note !== 'string') {
    throw new DraftDocumentError('invalid-input', 'note must be a string or null');
  }
  let opened = session;
  if (opened === null) {
    try {
      opened = openDocument({ path: documentPath, io });
    } catch (error) {
      const code = error instanceof DocumentError ? error.code :
        (error.code === 'ENOENT' ? 'not-found' : 'read-failed');
      return {
        kind: 'sho-draft-save',
        status: 'failed',
        reason: code,
        effect: 'no-write',
        path: documentPath,
        message: String(error && error.message || error)
      };
    }
  }
  let edit = null;
  if (note !== null && note !== '') {
    const noteBytes = Buffer.from(note, 'utf8');
    const at = opened.getBytes().length;
    edit = opened.spliceBytes({
      startByte: at, endByte: at, bytes: noteBytes
    });
  }
  const receipt = opened.save({ reason });
  // Report the document as it is on disk, not as the buffer held it: a refused
  // save must show the other writer's bytes, not the ones that were not written.
  const report = resumeDocument({ documentPath, io });
  return {
    ...receipt,
    kind: 'sho-draft-save',
    underlyingKind: receipt.kind,
    edit,
    document: report,
    claims: {
      teiModelIngested: false,
      acceptedMeaningUpdated: false,
      generatedBlocksRewritten: false,
      authorTextPreserved: receipt.status === 'saved' ? 'saved-verbatim' : 'unknown'
    }
  };
}

// resumeDocument reads a saved document back and reports its state: which
// occurrences are intact, which the author edited inside a generated block,
// which markers are gone, and what the author wrote outside them.
function resumeDocument({ documentPath, io = fs, session = null }) {
  if (typeof documentPath !== 'string' || !documentPath) {
    throw new DraftDocumentError('invalid-path', 'A document path is required');
  }
  let bytes;
  if (session) {
    bytes = session.getBytes();
  } else {
    try {
      bytes = readRegularFile(documentPath, io);
    } catch (error) {
      const code = error instanceof DraftDocumentError ? error.code :
        (error.code === 'ENOENT' ? 'not-found' :
          (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' : 'read-failed'));
      return {
        kind: 'sho-draft-resume',
        status: 'failed',
        reason: code,
        effect: 'no-read',
        path: documentPath,
        message: String(error && error.message || error)
      };
    }
  }
  const text = bytes.toString('utf8');
  const parsed = parseDocument(text);
  const expected = parsed.header.occurrences || [];
  const found = new Map();
  for (const occurrence of parsed.occurrences) found.set(occurrence.id, occurrence);
  const missing = expected.filter(id => !found.has(id));
  const unexpected = parsed.occurrences
    .filter(occurrence => expected.length > 0 && !expected.includes(occurrence.id))
    .map(occurrence => occurrence.id);
  const edited = parsed.occurrences
    .filter(occurrence => occurrence.status === OccurrenceStatus.AUTHOR_EDITED)
    .map(occurrence => occurrence.id);
  return {
    kind: 'sho-draft-resume',
    status: 'read',
    effect: 'read-only',
    path: documentPath,
    sha256: sha256Hex(bytes),
    byteLength: bytes.length,
    header: parsed.header,
    expectedOccurrences: expected,
    occurrences: parsed.occurrences,
    missingOccurrences: missing,
    unexpectedOccurrences: unexpected,
    authorEditedGeneratedBlocks: edited,
    authorByteLength: Buffer.byteLength(authorText(parsed), 'utf8'),
    lineCount: parsed.lineCount,
    claims: {
      teiModelIngested: false,
      acceptedMeaningUpdated: false,
      referencesResolved: false,
      modelReferenceVerified: false
    }
  };
}

module.exports = {
  DRAFT_SCHEMA,
  DRAFT_EFFECT,
  DOCUMENT_MARKER_SCHEMA,
  OccurrenceStatus,
  allOccurrenceStatuses,
  DraftDocumentError,
  unwrapDraft,
  parseDraft,
  renderDocument,
  parseDocument,
  authorText,
  openDraft,
  saveDocument,
  resumeDocument,
  readRegularFile,
  sha256
};
