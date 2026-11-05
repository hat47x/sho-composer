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

module.exports = {
  inspectRaw, ReaderError, PINNED_PARSER_VERSION, MAX_SOURCE_BYTES, GRAMMAR_SCOPE
};
