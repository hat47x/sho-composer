'use strict';
// SHO G1b candidate: local, read-only Markdown Research Index.
// Source bytes remain authoritative; no network, writer, or stable occurrence ID.
const crypto = require('node:crypto');
const MarkdownIt = require('markdown-it');
const { TextDecoder } = require('node:util');
const parserVersion = require('markdown-it/package.json').version;

const PINNED_PARSER_VERSION = '14.3.3';
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const GRAMMAR_SCOPE = 'markdown-it commonmark link_open tokens only';

class ReaderError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReaderError';
    this.code = code;
  }
}

function decodeStrict(raw) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw new ReaderError('invalid-utf8', 'Input is not valid UTF-8');
  }
}

function labelForLink(children, openingIndex) {
  const parts = [];
  let depth = 1;
  for (let i = openingIndex + 1; i < children.length; i++) {
    const t = children[i];
    if (t.type === 'link_open') depth++;
    if (t.type === 'link_close') {
      depth--;
      if (depth === 0) break;
    }
    if (t.type === 'text' || t.type === 'code_inline' || t.type === 'image') {
      parts.push(t.content);
    }
  }
  return parts.join('');
}

function inspectRaw(raw, { requestedPath = null, maxBytes = MAX_SOURCE_BYTES } = {}) {
  if (!Buffer.isBuffer(raw)) {
    throw new ReaderError('invalid-input', 'inspectRaw requires raw Markdown Buffer');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new ReaderError('invalid-limit', 'maxBytes must be a positive safe integer');
  }
  if (raw.length > maxBytes) {
    throw new ReaderError('input-too-large', 'Input exceeds ' + maxBytes + ' bytes');
  }
  if (parserVersion !== PINNED_PARSER_VERSION) {
    throw new ReaderError('parser-version-mismatch',
      'Expected markdown-it ' + PINNED_PARSER_VERSION + ', loaded ' + parserVersion);
  }
  const source = decodeStrict(raw);
  const md = new MarkdownIt('commonmark', {
    html: false, linkify: false, typographer: false
  });
  const listStack = [];
  const headingStack = [];
  const links = [];
  let pendingHeadingLevel = null;
  let tokens;
  try {
    tokens = md.parse(source, {});
  } catch (e) {
    throw new ReaderError('parse-failed', String(e && e.message || e));
  }
  for (const token of tokens) {
    if (token.type === 'heading_open') {
      pendingHeadingLevel = Number(token.tag.slice(1));
      continue;
    }
    if (token.type === 'list_item_open') {
      listStack.push(token.map ? token.map[0] + 1 : null);
      continue;
    }
    if (token.type === 'list_item_close') {
      listStack.pop();
      continue;
    }
    if (token.type !== 'inline') continue;
    if (pendingHeadingLevel !== null) {
      while (headingStack.length &&
        headingStack[headingStack.length - 1].level >= pendingHeadingLevel) {
        headingStack.pop();
      }
      headingStack.push({ level: pendingHeadingLevel, title: token.content });
      pendingHeadingLevel = null;
    }
    const children = token.children || [];
    for (let i = 0; i < children.length; i++) {
      if (children[i].type !== 'link_open') continue;
      links.push({
        ordinal: links.length + 1,
        label: labelForLink(children, i),
        href: children[i].attrGet('href'),
        headingPath: headingStack.map(x => x.title),
        blockStartLine: token.map ? token.map[0] + 1 : null,
        listItemStartLine: listStack.length ? listStack[listStack.length - 1] : null,
        parentListItemStartLine: listStack.length > 1 ? listStack[listStack.length - 2] : null
      });
    }
  }
  return {
    status: 'indexed',
    source: {
      requestedPath,
      encoding: 'utf-8',
      utf8DecodeMode: 'strict',
      utf8BomPresent: raw.length >= 3 && raw[0] === 0xef &&
        raw[1] === 0xbb && raw[2] === 0xbf,
      sha256: crypto.createHash('sha256').update(raw).digest('hex'),
      byteLength: raw.length,
      revision: 'unknown'
    },
    parser: {
      package: 'markdown-it',
      exactVersion: parserVersion,
      preset: 'commonmark',
      options: { html: false, linkify: false, typographer: false },
      plugins: [],
      grammarScope: GRAMMAR_SCOPE,
      sourceLocationUnit: '1-based containing block line, NOT an exact byte offset'
    },
    linkOccurrenceCount: links.length,
    distinctHrefCandidates: [...new Set(links.map(x => x.href))],
    linkOccurrences: links,
    coverage: {
      parsedMarkdownLinkTokens: true,
      allDocumentReferencesEnumerated: false,
      unresolvedReferenceCandidatesEvaluated: false,
      renderedAnchorsObserved: false,
      externalSourcesAcquired: false,
      sourceWriterInvoked: false
    }
  };
}

// Exact raw line ranges, independent of markdown-it's newline normalization.
// Exclude only the initial UTF-8 BOM from the first line's content.
function rawLines(raw) {
  const lines = [];
  let start = raw.length >= 3 && raw[0] === 0xef &&
    raw[1] === 0xbb && raw[2] === 0xbf ? 3 : 0;
  for (let i = start; i < raw.length; i++) {
    if (raw[i] !== 0x0a && raw[i] !== 0x0d) continue;
    const textEnd = i;
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a) i++;
    lines.push({ start, textEnd, end: i + 1 });
    start = i + 1;
  }
  if (start < raw.length) lines.push({ start, textEnd: raw.length, end: raw.length });
  return lines;
}

// Read-only fence discovery, NOT a TEI syntax/Role resolver.
// Use CommonMark block tokens (not a second fence parser). HTML block parsing
// is enabled solely to avoid mistaking fences in HTML/comments for Markdown;
// HTML is never rendered here. Nested/indented fences remain source-only in
// this first cut because the body may require a non-contiguous source mapping.
function inspectFences(raw, { maxBytes = MAX_SOURCE_BYTES, frontmatter = 'unspecified' } = {}) {
  if (!Buffer.isBuffer(raw)) throw new ReaderError('invalid-input', 'Expected raw Markdown Buffer');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new ReaderError('invalid-limit', 'maxBytes must be a positive safe integer');
  }
  if (raw.length > maxBytes) throw new ReaderError('input-too-large', 'Markdown exceeds byte limit');
  if (parserVersion !== PINNED_PARSER_VERSION) {
    throw new ReaderError('parser-version-mismatch', 'Expected markdown-it ' + PINNED_PARSER_VERSION);
  }
  const source = decodeStrict(raw);
  if (!['unspecified', 'envelope'].includes(frontmatter)) {
    throw new ReaderError('invalid-frontmatter-profile', 'Expected unspecified or envelope');
  }
  const lines = rawLines(raw);
  const lineText = line => raw.subarray(line.start, line.textEnd).toString('utf8');
  const result = {
    sourceSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    parser: { package: 'markdown-it', exactVersion: parserVersion, preset: 'commonmark',
      htmlBlockParsing: true, htmlRendering: false },
    status: 'indexed',
    frontmatter: { profile: frontmatter, status: 'not-observed', span: null },
    fences: [],
    coverage: {
      nestedSourceMapping: false,
      frontmatterInterpretation: false,
      semanticRoleResolved: false,
      pluginInvoked: false,
      sourceWriterInvoked: false
    }
  };
  // Only an explicitly selected document profile may interpret a leading
  // delimiter as a metadata envelope. Locate its raw bounds, not YAML
  // semantics or OKF conformance. Never parse metadata as editable fences.
  let lineOffset = 0;
  let markdown = source;
  const possibleHeader = lines.length > 0 && /^---[ \t]*$/.test(lineText(lines[0]));
  if (frontmatter === 'unspecified' && possibleHeader) {
    result.frontmatter.status = 'ambiguous';
    return { ...result, status: 'frontmatter-boundary-unsupported' };
  }
  if (frontmatter === 'envelope') {
    // Narrow supported form: exact delimiter lines at column zero.
    if (!possibleHeader || lineText(lines[0]) !== '---') {
      result.frontmatter.status = 'missing-or-unsupported-opening';
      return { ...result, status: 'frontmatter-boundary-unsupported' };
    }
    const close = lines.findIndex((line, i) => i > 0 && lineText(line) === '---');
    if (close < 0) {
      result.frontmatter.status = 'unclosed';
      return { ...result, status: 'frontmatter-boundary-unsupported' };
    }
    const bodyStart = lines[close].end;
    result.frontmatter = {
      profile: frontmatter, status: 'envelope-located',
      span: { startByte: lines[0].start, endByte: bodyStart }
    };
    lineOffset = close + 1;
    // Do not strip a U+FEFF inside the body as if it were the file BOM.
    markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(raw.subarray(bodyStart));
  }
  let tokens;
  try {
    tokens = new MarkdownIt('commonmark', {
      html: true, linkify: false, typographer: false
    }).parse(markdown, {});
  } catch (e) {
    throw new ReaderError('parse-failed', String(e && e.message || e));
  }
  for (const token of tokens) {
    if (token.type !== 'fence') continue;
    const [relativeStart, relativeEnd] = token.map || [];
    const start = relativeStart + lineOffset;
    const end = relativeEnd + lineOffset;
    const entry = {
      ordinal: result.fences.length + 1,
      info: token.info.trim(),
      startLine: start + 1,
      endLine: end,
      status: 'source-only',
      reason: 'unsupported-source-mapping',
      blockSpan: null,
      bodySpan: null
    };
    result.fences.push(entry);
    if (token.level !== 0 || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || start < 0 || end <= start || end > lines.length) continue;
    const opening = lines[start];
    const last = lines[end - 1];
    const opener = /^(\x60{3,}|~{3,})(.*)$/.exec(lineText(opening));
    if (!opener || opener[1] !== token.markup || opener[2] !== token.info) continue;
    const closing = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/.exec(lineText(last));
    if (end <= start + 1 || !closing || closing[1][0] !== opener[1][0] ||
        closing[1].length < opener[1].length) {
      entry.reason = 'unclosed-fence';
      continue;
    }
    entry.status = 'mapped';
    entry.reason = null;
    entry.blockSpan = { startByte: opening.start, endByte: last.end };
    entry.bodySpan = { startByte: opening.end, endByte: last.start };
  }
  return result;
}

// Plan a single raw body patch against a caller-selected fence. This is
// structural containment only; an external format/Role adapter must decide
// whether the intended typed operation is legitimate. No writer is invoked.
function planFenceBodyEdit(raw, {
  sourceSha256, ordinal, expectedInfo, startByte, endByte, bytes, expectedBytes,
  frontmatter = 'unspecified', maxBytes = MAX_SOURCE_BYTES
} = {}) {
  if (typeof sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sourceSha256) ||
      !Number.isSafeInteger(ordinal) || ordinal < 1 ||
      typeof expectedInfo !== 'string' || !Buffer.isBuffer(bytes) ||
      !Buffer.isBuffer(expectedBytes)) {
    throw new ReaderError('invalid-fence-edit', 'Expected explicit source, fence and fragment');
  }
  const before = inspectFences(raw, { frontmatter, maxBytes });
  if (before.sourceSha256 !== sourceSha256) {
    throw new ReaderError('stale-fence-source', 'Source changed since fence selection');
  }
  const selected = before.fences[ordinal - 1];
  if (before.status !== 'indexed' || !selected || selected.status !== 'mapped' ||
      selected.info !== expectedInfo) {
    throw new ReaderError('unmapped-fence', 'Fence is not mapped with the selected info string');
  }
  const span = selected.bodySpan;
  if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
      startByte < span.startByte || endByte < startByte || endByte > span.endByte) {
    throw new ReaderError('outside-fence-body', 'Patch must stay within the selected body');
  }
  if (!raw.subarray(startByte, endByte).equals(expectedBytes)) {
    throw new ReaderError('fragment-mismatch', 'Selected fragment differs');
  }
  // Check both boundaries and replacement independently, not just the
  // concatenated result, so a patch cannot bisect one UTF-8 scalar.
  decodeStrict(raw.subarray(0, startByte));
  decodeStrict(raw.subarray(startByte, endByte));
  decodeStrict(raw.subarray(endByte));
  decodeStrict(bytes);
  const delta = bytes.length - (endByte - startByte);
  if (raw.length + delta > maxBytes) {
    throw new ReaderError('input-too-large', 'Edited Markdown exceeds byte limit');
  }
  const candidate = Buffer.concat([raw.subarray(0, startByte), bytes, raw.subarray(endByte)]);
  const after = inspectFences(candidate, { frontmatter, maxBytes });
  const remapped = after.fences[ordinal - 1];
  if (after.status !== 'indexed' || after.fences.length !== before.fences.length ||
      !remapped || remapped.status !== 'mapped' || remapped.info !== expectedInfo ||
      remapped.blockSpan.startByte !== selected.blockSpan.startByte ||
      remapped.blockSpan.endByte !== selected.blockSpan.endByte + delta ||
      remapped.bodySpan.startByte !== span.startByte ||
      remapped.bodySpan.endByte !== span.endByte + delta) {
    throw new ReaderError('fence-boundary-changed', 'Patch changes the fence boundary');
  }
  return {
    kind: 'sho-fence-body-patch-candidate',
    sourceSha256,
    frontmatter,
    ordinal,
    startByte, endByte,
    expectedBytes: Buffer.from(expectedBytes),
    bytes: Buffer.from(bytes),
    effect: 'none-plan-only',
    semanticRoleResolved: false
  };
}

// Synchronous structural edit consumer for a selected fence. Recheck the
// session basis and re-plan against the actual current buffer, not against
// a mutable candidate prepared earlier. No semantic qualification is made:
// a trusted format adapter must resolve its Role and implementation first.
// This changes only the working buffer, never a TEI or Markdown disk source.
function applyFenceBodyEdit(session, {
  basis, ordinal, expectedInfo, startByte, endByte, bytes, expectedBytes,
  frontmatter = 'unspecified'
} = {}) {
  const currency = session.checkEditBufferBasis(basis);
  if (currency !== 'current') {
    throw new ReaderError('fence-edit-basis-' + currency, 'Fence selection is not current');
  }
  const captured = session.captureEditBuffer();
  const plan = planFenceBodyEdit(captured.bytes, {
    sourceSha256: basis.bufferSha256, ordinal, expectedInfo,
    startByte, endByte, bytes, expectedBytes, frontmatter,
    maxBytes: Math.min(session.maxBytes, MAX_SOURCE_BYTES)
  });
  return session.applyCapturedEdit({ ...plan, basis });
}

module.exports = {
  inspectRaw, inspectFences, planFenceBodyEdit, applyFenceBodyEdit, ReaderError, PINNED_PARSER_VERSION, MAX_SOURCE_BYTES, GRAMMAR_SCOPE
};
