'use strict';
// SHO G2-A03 relocation preflight: before a document is copied to another
// workspace path ("Save As"), report that identical raw bytes can still mean
// different nominal link targets.
//
// This is a NOMINAL (string-level) comparison only. It does not open, read,
// fetch, canonicalize or authorize any target. It never rewrites the document:
// a changed relative link is a candidate for the author's review, not a
// correction.
//
// The behaviour is the product-side counterpart of the test-only
// experiments/g2_saveas_preflight/relocation.cjs, which stays as a regression.

const path = require('node:path');
const { inspectRaw } = require('./g1b-reader.cjs');
const { evaluateTarget, describeGrant } = require('./g2-authorization.cjs');

class RelocationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RelocationError';
    this.code = code;
  }
}

function checkRelativeDocumentPath(value, label = 'document path') {
  if (typeof value !== 'string' || !value || value.includes('\\') ||
      value.includes('\0') || value.startsWith('/') ||
      /^[a-zA-Z]:/.test(value)) {
    throw new RelocationError('invalid-document-path',
      'Only explicit workspace-relative POSIX ' + label + ' values are accepted');
  }
  const normalized = path.posix.normalize(value);
  if (normalized === '.' || normalized === '..' ||
      normalized.startsWith('../') || normalized.endsWith('/') ||
      normalized !== value) {
    throw new RelocationError('invalid-document-path',
      'Path must already be normalized and remain inside a nominal root');
  }
  return normalized;
}

/**
 * Approximate image-reference scan.
 *
 * The existing G1b Reader counts CommonMark `link_open` tokens only, so a
 * relative IMAGE path (a very common thing a Save As breaks) is outside its
 * scope. This scan adds those candidates with an explicit label instead of
 * silently widening the Reader's claim. Fenced blocks are tracked with a
 * line-level marker only; it is NOT a Markdown parser.
 */
function imageCandidates(text) {
  const out = [];
  let fence = null;
  const lines = text.split('\n');
  let lineNumber = 0;
  for (const line of lines) {
    lineNumber += 1;
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      const token = marker[1][0].repeat(marker[1].length);
      if (fence === null) fence = token;
      else if (fence === token) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const pattern = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match;
    while ((match = pattern.exec(line)) !== null) {
      out.push({ href: match[1], sourceBlockLine: lineNumber });
    }
  }
  return out;
}

function classifyHref(href, sourceDoc, targetDoc) {  // Every branch below is a syntactic hint. None of them proves that the
  // nominal target exists, is authorized, or still means the same thing.
  if (typeof href !== 'string' || href === '') {
    return { classification: 'unknown', reason: 'missing-href' };
  }
  if (/^#[^#]/.test(href)) {
    return {
      classification: 'requires-review',
      reason: 'document-local-fragment-now-refers-to-new-document'
    };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href) || href.startsWith('//')) {
    return {
      classification: 'unassessed',
      reason: 'external-or-scheme-reference-not-fetched'
    };
  }
  if (href.startsWith('/') || href.includes('\\') ||
      /[%?#]/.test(href) || href.includes('\0')) {
    return {
      classification: 'unknown',
      reason: 'href-requires-additional-resolution-profile'
    };
  }
  const previous = path.posix.normalize(
    path.posix.join(path.posix.dirname(sourceDoc), href));
  const next = path.posix.normalize(
    path.posix.join(path.posix.dirname(targetDoc), href));
  const escapes = p => p === '..' || p.startsWith('../');
  if (escapes(previous) || escapes(next)) {
    return {
      classification: 'unknown',
      reason: 'nominal-reference-outside-root',
      fromNominalPath: previous, toNominalPath: next
    };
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

/**
 * Report the nominal link consequences of moving one document.
 *
 * @param {Buffer} sourceBytes raw Markdown bytes; never modified
 * @param {string} sourceDocumentPath workspace-relative POSIX path, current
 * @param {string} saveAsDocumentPath workspace-relative POSIX path, intended
 * @param {object} [options]
 * @param {object} [options.grant] result of createGrant(), when a root is
 *   authorized; the destination is then checked against it too
 * @param {string} [options.authorizedRoot] convenience form of the above
 */
function inspectSaveAsLinkImpact({
  sourceBytes, sourceDocumentPath, saveAsDocumentPath, grant = null, authorizedRoot = null
}) {
  if (!Buffer.isBuffer(sourceBytes)) {
    throw new RelocationError('invalid-input', 'sourceBytes must be a raw Buffer');
  }
  const sourcePath = checkRelativeDocumentPath(sourceDocumentPath, 'source document path');
  const destinationPath = checkRelativeDocumentPath(saveAsDocumentPath, 'destination path');
  if (sourcePath === destinationPath) {
    throw new RelocationError('same-target',
      'Save As impact needs a distinct destination; an in-place Save is another gate');
  }
  // inspectRaw enforces the pinned parser, strict UTF-8, the byte bound and
  // the current CommonMark link_open scope.
  const index = inspectRaw(sourceBytes, { requestedPath: sourcePath });
  const linkObservations = index.linkOccurrences.map(link => ({
    ordinal: link.ordinal,
    kind: 'markdown-link',
    scope: 'existing-g1b-reader-link_open',
    href: link.href,
    sourceBlockLine: link.blockStartLine,
    ...classifyHref(link.href, sourcePath, destinationPath)
  }));
  // Images are outside the Reader's scope. They are reported under their own
  // label so the receipt never widens the Reader's grammar claim.
  const imageObservations = imageCandidates(sourceBytes.toString('utf8'))
    .map((image, i) => ({
      ordinal: linkObservations.length + i + 1,
      kind: 'markdown-image-approximate',
      scope: 'relocation-preflight-approximate',
      href: image.href,
      sourceBlockLine: image.sourceBlockLine,
      ...classifyHref(image.href, sourcePath, destinationPath)
    }));
  const observations = [...linkObservations, ...imageObservations];
  const counts = { same: 0, requiresReview: 0, unassessed: 0, unknown: 0 };
  for (const observation of observations) {
    if (observation.classification === 'same-nominal-target') counts.same += 1;
    else if (observation.classification === 'requires-review') counts.requiresReview += 1;
    else if (observation.classification === 'unassessed') counts.unassessed += 1;
    else counts.unknown += 1;
  }
  let destinationAuthorization = null;
  if (grant) {
    // The destination is a workspace-relative path; resolve it against the
    // granted root so the authorization answer is about the intended file and
    // not about the process working directory.
    const destinationAbsolute = path.resolve(grant.real, destinationPath);
    const decision = evaluateTarget(grant, destinationAbsolute);
    destinationAuthorization = {
      status: decision.status,
      reason: decision.reason,
      requestedAbsolutePath: destinationAbsolute,
      ...describeGrant(decision.grant)
    };
  } else if (authorizedRoot) {
    throw new RelocationError('invalid-grant',
      'Pass the evaluated grant, not a raw root string, so the decision stays observable');
  }
  return {
    kind: 'sho-g2-save-as-link-preflight',
    effect: 'preflight-only',
    sourceDocumentPath: sourcePath,
    saveAsDocumentPath: destinationPath,
    sourceSha256: index.source.sha256,
    rawByteLength: index.source.byteLength,
    parser: index.parser,
    revision: 'unknown',
    linkOccurrenceCountWithinParserScope: index.linkOccurrenceCount,
    imageCandidateCountApproximate: imageObservations.length,
    counts,
    observations,
    destinationAuthorization,
    summaryLines: [
      'Raw bytes are identical: ' + index.source.sha256.slice(0, 12) + '…',
      'Reference currency is re-examined: ' +
        (counts.requiresReview + counts.unknown) + ' link(s) need review, ' +
        counts.unassessed + ' external link(s) unassessed',
      'No document identity, occurrence, review or meaning is transferred by Save As'
    ],
    coverage: {
      ...index.coverage,
      localRelativeHrefNominalCheckOnly: true,
      markdownImagesReportedApproximately: true,
      sourceBytesReadByThisFunction: false,
      saveAsFileCreated: false,
      actualTargetFilesOpened: false,
      workspaceAuthorizationChecked: destinationAuthorization !== null,
      linkAutoRepairPerformed: false,
      documentIdentityTransferred: false,
      reviewApplicabilityTransferred: false,
      okfConceptIdRelocated: false
    }
  };
}

module.exports = {
  inspectSaveAsLinkImpact,
  classifyHref,
  checkRelativeDocumentPath,
  imageCandidates,
  RelocationError
};
