'use strict';
// TEST-ONLY G2-W2-N preflight: report nominal Markdown link target changes
// when a document is saved under another workspace-relative name.
// It never reads link targets, changes source bytes, writes files, or grants
// a document/save/review/publication qualification.
const path = require('node:path');
const { inspectRaw } = require('../../src/g1b-reader.cjs');

class RelocationInputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RelocationInputError';
    this.code = code;
  }
}

function checkedRelativeDocumentPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') ||
      value.includes('\0') || value.startsWith('/') ||
      /^[a-zA-Z]:/.test(value)) {
    throw new RelocationInputError('invalid-document-path',
      'Only explicit workspace-relative POSIX document paths are accepted');
  }
  const normalized = path.posix.normalize(value);
  if (normalized === '.' || normalized === '..' ||
      normalized.startsWith('../') || normalized.endsWith('/') ||
      normalized !== value) {
    throw new RelocationInputError('invalid-document-path',
      'Document path must already be normalized and remain inside a nominal root');
  }
  return normalized;
}

function classifyHref(href, sourceDoc, targetDoc) {
  // A syntactic hint; not a resolver, realpath check, permission check,
  // resource existence check, or URL canonicalization.
  if (typeof href !== 'string' || href === '') {
    return { classification: 'unknown', reason: 'missing-href' };
  }
  if (/^#[^#]/.test(href)) {
    return { classification: 'requires-review',
      reason: 'document-local-fragment-now-refers-to-new-document' };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) || href.startsWith('//')) {
    return { classification: 'unassessed',
      reason: 'external-or-scheme-reference-not-fetched' };
  }
  // Avoid false precision for percent decoding, URL query/fragment, absolute
  // workspace URLs, Windows paths and Markdown extensions not in G1b scope.
  if (href.startsWith('/') || href.includes('\\') ||
      /[%?#]/.test(href) || href.includes('\0')) {
    return { classification: 'unknown',
      reason: 'href-requires-additional-resolution-profile' };
  }
  const previous = path.posix.normalize(
    path.posix.join(path.posix.dirname(sourceDoc), href));
  const next = path.posix.normalize(
    path.posix.join(path.posix.dirname(targetDoc), href));
  const escapes = p => p === '..' || p.startsWith('../');
  if (escapes(previous) || escapes(next)) {
    return { classification: 'unknown',
      reason: 'nominal-reference-outside-root',
      fromNominalPath: previous, toNominalPath: next };
  }
  return {
    classification: previous === next ? 'same-nominal-target' : 'requires-review',
    reason: previous === next ?
      'same-relative-resolution-under-two-document-paths' :
      'relative-reference-resolution-changes',
    fromNominalPath: previous,
    toNominalPath: next
  };
}

function inspectSaveAsLinkImpact({ sourceBytes, sourceDocumentPath, saveAsDocumentPath }) {
  const sourcePath = checkedRelativeDocumentPath(sourceDocumentPath);
  const destinationPath = checkedRelativeDocumentPath(saveAsDocumentPath);
  if (sourcePath === destinationPath) {
    throw new RelocationInputError('same-target',
      'Save As impact needs a distinct destination; existing Save is another gate');
  }
  // inspectRaw enforces exact parser version, strict UTF-8, input limit and
  // current CommonMark link_open token scope.
  const index = inspectRaw(sourceBytes, { requestedPath: sourcePath });
  const observations = index.linkOccurrences.map(link => ({
    ordinal: link.ordinal, href: link.href,
    sourceBlockLine: link.blockStartLine,
    ...classifyHref(link.href, sourcePath, destinationPath)
  }));
  return {
    status: 'save-as-link-preflight-only',
    sourceDocumentPath: sourcePath, saveAsDocumentPath: destinationPath,
    sourceSha256: index.source.sha256, rawByteLength: index.source.byteLength,
    parser: index.parser, sourceRevision: 'unknown',
    linkOccurrenceCountWithinParserScope: index.linkOccurrenceCount,
    observations,
    coverage: {
      ...index.coverage,
      localRelativeHrefSyntacticCheckOnly: true,
      sourceReadPerformedByThisHelper: false,
      saveAsFileCreated: false,
      imageAndNonLinkGrammarEnumerated: false,
      actualTargetFilesOpened: false,
      workspaceAuthorizationChecked: false,
      sourceOrReviewIdentityTransferred: false
    }
  };
}

module.exports = {
  inspectSaveAsLinkImpact, classifyHref, RelocationInputError
};
