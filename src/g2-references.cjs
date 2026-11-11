'use strict';
// SHO G2 reference register: one place where the citation facts of a working
// document are kept APART from each other.
//
//   intended      what the author wrote in the document
//   resolved      the nominal target that string resolves to (never guessed
//                 silently, never followed through a symlink here)
//   fetched       the bytes actually read, when an explicit acquisition ran
//   fingerprint   the declared digest (author/manifest) and the observed
//                 digest of the fetched bytes, compared but never merged
//   review        whether a review still applies to the observed fingerprint
//
// Nothing in this module runs on the document hot path. open/edit/save of a
// Markdown document never resolves, reads, downloads or parses a reference:
// heavy sources such as Excel workbooks, PDFs and web pages stay stubs until
// an explicit `acquire` call asks for a bounded scope.
//
// A lost, unreadable or out-of-root reference NEVER blocks saving the working
// document: it is recorded as unresolved/failed/refused and left there.

const fs = require('node:fs');
const path = require('node:path');
const { inspectRaw } = require('./g1b-reader.cjs');
const {
  MAX_DOCUMENT_BYTES, readRegularBounded, sha256Hex, DocumentError
} = require('./g2-document.cjs');

const HEAVY_KINDS = new Set(['mmi-embed', 'external-url', 'pdf', 'web-page', 'spreadsheet-range']);

class ReferenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReferenceError';
    this.code = code;
  }
}

const EXTERNAL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// A single letter followed by ':' and a separator is a Windows drive path,
// not a URL scheme. Treating it as external would silently skip the review a
// relocated absolute path needs.
function looksExternal(intended) {
  if (typeof intended !== 'string') return false;
  if (/^[A-Za-z]:[\\/]/.test(intended)) return false;
  return EXTERNAL_SCHEME.test(intended) || intended.startsWith('//');
}

function insideRoot(resolved, root) {
  if (!root) return true;
  const base = path.resolve(root);
  return resolved === base || resolved.startsWith(base + path.sep);
}

// Line-based fence tracking only. It reduces obvious false positives inside
// fenced code; it is NOT a Markdown parser and is documented as approximate.
function embedCandidates(text) {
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
    const pattern = /!\[\[([^\]]*)\]\]/g;
    let match;
    while ((match = pattern.exec(line)) !== null) {
      out.push({ intended: match[1], sourceBlockLine: lineNumber, raw: match[0] });
    }
  }
  return out;
}

function kindFor(intended, kind) {
  if (kind) return kind;
  return looksExternal(intended) ? 'external-url' : 'local-reference';
}

// `heavy` marks references whose acquisition may pull in a workbook, a PDF, a
// web page or another large external source. Those never expand on the
// document hot path; only an explicit acquire call reads a bounded scope.
function heavyFor(kind, intended) {
  if (HEAVY_KINDS.has(kind)) return true;
  if (looksExternal(intended)) return true;
  return /\.(xlsx|xlsm|xls|csv|tsv|pdf|html?|docx?)$/i.test(String(intended || ''));
}

function blankRecord({ id, kind, intended, label, sourceBlockLine }) {
  return {
    id,
    kind,
    heavy: heavyFor(kind, intended),
    intended,
    label: label === undefined ? null : label,
    sourceBlockLine: sourceBlockLine === undefined ? null : sourceBlockLine,
    resolution: {
      state: 'unexamined',
      nominalPath: null,
      url: null,
      reason: 'not-resolved-yet',
      root: null
    },
    fetch: {
      state: 'not-fetched',
      byteLength: null,
      sha256: null,
      errorCode: null,
      reason: 'not-acquired-yet',
      bytes: null
    },
    fingerprint: {
      declared: null,
      observed: null,
      comparison: 'not-compared'
    },
    review: {
      status: 'unreviewed',
      appliesToFingerprint: null,
      basis: null,
      withdrawnSticky: false,
      note: null
    }
  };
}

function compareFingerprint(record) {
  const declared = record.fingerprint.declared;
  const observed = record.fingerprint.observed;
  if (declared && observed) {
    record.fingerprint.comparison = declared === observed ? 'match' : 'mismatch';
  } else if (declared) {
    record.fingerprint.comparison = 'declared-only';
  } else if (observed) {
    record.fingerprint.comparison = 'observed-only';
  } else {
    record.fingerprint.comparison = 'not-compared';
  }
  // A review only stays current while it applies to the bytes just observed.
  if (record.review.status === 'current' &&
      record.review.appliesToFingerprint &&
      observed && record.review.appliesToFingerprint !== observed) {
    record.review.status = 'stale';
    record.review.note = 'Observed fingerprint differs from the reviewed one';
  }
  return record.fingerprint.comparison;
}

function createReferenceRegister({
  io = fs, root = null, maxBytes = MAX_DOCUMENT_BYTES, fetcher = null, retainBytes = false
} = {}) {
  if (root !== null && (typeof root !== 'string' || !root)) {
    throw new ReferenceError('invalid-root', 'root must be a non-empty string or null');
  }
  if (fetcher !== null && typeof fetcher !== 'function') {
    throw new ReferenceError('invalid-fetcher', 'fetcher must be a function or null');
  }
  const records = new Map();
  let sequence = 0;
  const acquisitionLog = [];

  function upsert(partial) {
    const key = partial.kind + '\u0000' + partial.intended;
    const existing = records.get(key);
    if (existing) {
      if (partial.sourceBlockLine !== undefined && partial.sourceBlockLine !== null) {
        existing.sourceBlockLine = partial.sourceBlockLine;
      }
      if (partial.label !== undefined && partial.label !== null && existing.label === null) {
        existing.label = partial.label;
      }
      return existing;
    }
    sequence += 1;
    const record = blankRecord({ id: 'ref-' + sequence, ...partial });
    records.set(key, record);
    return record;
  }

  function resolveNominal(record, { baseDir = null } = {}) {
    const intended = record.intended;
    if (typeof intended !== 'string' || intended === '') {
      record.resolution = {
        state: 'unknown-syntax', nominalPath: null, url: null,
        reason: 'empty-or-non-string-reference', root: root
      };
      return record.resolution;
    }
    if (looksExternal(intended)) {
      record.resolution = {
        state: 'external-not-fetched',
        nominalPath: null,
        url: intended,
        reason: 'external-scheme-never-fetched-automatically',
        root: root
      };
      return record.resolution;
    }
    if (intended.startsWith('#')) {
      record.resolution = {
        state: 'unknown-syntax', nominalPath: null, url: null,
        reason: 'document-local-fragment-needs-document-scope-review', root: root
      };
      return record.resolution;
    }
    if (intended.includes('\0') || intended.startsWith('/') || intended.includes('\\') ||
        /[%?#]/.test(intended)) {
      record.resolution = {
        state: 'unknown-syntax', nominalPath: null, url: null,
        reason: 'reference-needs-additional-resolution-profile', root: root
      };
      return record.resolution;
    }
    // A Windows drive path is not an external URL and not a workspace-relative
    // path; it needs an explicit resolution profile instead of a guess.
    if (/^[A-Za-z]:[\\/]/.test(intended)) {
      record.resolution = {
        state: 'unknown-syntax', nominalPath: null, url: null,
        reason: 'drive-letter-path-needs-additional-resolution-profile', root: root
      };
      return record.resolution;
    }
    const base = baseDir ? path.resolve(baseDir) : process.cwd();
    const nominal = path.normalize(path.resolve(base, intended));
    if (!insideRoot(nominal, root)) {
      record.resolution = {
        state: 'outside-root', nominalPath: nominal, url: null,
        reason: 'nominal-target-outside-authorized-root', root: root
      };
      return record.resolution;
    }
    record.resolution = {
      state: 'resolved-nominal', nominalPath: nominal, url: null,
      reason: 'nominal-resolution-only-no-file-opened', root: root
    };
    return record.resolution;
  }

  function acquire(record, { maxBytes: limit = maxBytes, baseDir = null } = {}) {
    if (record.resolution.state === 'unexamined' ||
        record.resolution.state === 'unknown-syntax') {
      resolveNominal(record, { baseDir });
    }
    if (record.kind === 'external-url' || record.resolution.state === 'external-not-fetched') {
      if (!fetcher) {
        record.fetch = {
          state: 'refused', byteLength: null, sha256: null, errorCode: null,
          reason: 'no-fetcher-configured-external-acquisition-is-explicit-only',
          bytes: null
        };
        return record.fetch;
      }
      let bytes;
      try {
        bytes = fetcher({ url: record.intended, maxBytes: limit });
      } catch (error) {
        record.fetch = {
          state: 'failed', byteLength: null, sha256: null,
          errorCode: error.code || 'fetch-failed',
          reason: String(error.message || error), bytes: null
        };
        return record.fetch;
      }
      if (!Buffer.isBuffer(bytes)) {
        record.fetch = {
          state: 'failed', byteLength: null, sha256: null, errorCode: 'invalid-fetch-result',
          reason: 'fetcher must return a Buffer', bytes: null
        };
        return record.fetch;
      }
      return storeFetched(record, bytes);
    }
    if (record.resolution.state === 'outside-root') {
      record.fetch = {
        state: 'refused', byteLength: null, sha256: null, errorCode: null,
        reason: 'nominal-target-outside-authorized-root', bytes: null
      };
      return record.fetch;
    }
    if (record.resolution.state !== 'resolved-nominal') {
      record.fetch = {
        state: 'failed', byteLength: null, sha256: null, errorCode: null,
        reason: record.resolution.reason, bytes: null
      };
      return record.fetch;
    }
    try {
      const read = readRegularBounded(record.resolution.nominalPath, io, limit);
      return storeFetched(record, read.bytes);
    } catch (error) {
      const code = error instanceof DocumentError ? error.code :
        (error.code === 'ENOENT' ? 'not-found' :
          (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' : 'read-failed'));
      record.fetch = {
        state: 'failed', byteLength: null, sha256: null, errorCode: code,
        reason: code === 'not-found' ? 'reference-target-missing' : String(error.message || error),
        bytes: null
      };
      record.resolution = {
        ...record.resolution,
        state: code === 'not-found' ? 'unresolved' : record.resolution.state,
        reason: code === 'not-found' ? 'target-not-present-at-resolution-time' : record.resolution.reason
      };
      return record.fetch;
    }
  }

  function storeFetched(record, bytes) {
    const digest = sha256Hex(bytes);
    record.fetch = {
      state: 'fetched',
      byteLength: bytes.length,
      sha256: digest,
      errorCode: null,
      reason: 'explicit-acquisition',
      bytes: retainBytes ? Buffer.from(bytes) : null
    };
    record.fingerprint.observed = digest;
    compareFingerprint(record);
    acquisitionLog.push({
      id: record.id, intended: record.intended,
      byteLength: bytes.length, sha256: digest
    });
    return record.fetch;
  }

  function setReview(record, { status, note = null, basis = null } = {}) {
    const allowed = ['unreviewed', 'current', 'stale', 'withdrawn'];
    if (!allowed.includes(status)) {
      throw new ReferenceError('invalid-review-status',
        'Review status must be one of ' + allowed.join(', '));
    }
    if (status === 'withdrawn') {
      record.review = {
        status: 'withdrawn',
        appliesToFingerprint: record.fingerprint.observed || null,
        basis,
        withdrawnSticky: true,
        note: note || 'withdrawn by author'
      };
      return record.review;
    }
    if (record.review.withdrawnSticky) {
      // A withdrawn review is never resurrected by returning bytes.
      record.review.note = 'withdrawal is sticky; re-review requires an explicit new review';
      return record.review;
    }
    record.review = {
      status,
      appliesToFingerprint: record.fingerprint.observed || null,
      basis,
      withdrawnSticky: false,
      note
    };
    return record.review;
  }

  return {
    get root() { return root; },
    get fetcherConfigured() { return fetcher !== null; },
    get automaticAcquisitionPerformed() { return false; },

    // Snapshot-local candidate collection. Reuses the existing G1b Reader for
    // Markdown link tokens and adds a separate, approximate MMI embed scan.
    collect({ bytes, documentPath = null, baseDir = null } = {}) {
      if (!Buffer.isBuffer(bytes)) {
        throw new ReferenceError('invalid-input', 'collect requires the raw document Buffer');
      }
      let index = null;
      let parserError = null;
      try {
        index = inspectRaw(bytes, { requestedPath: documentPath });
      } catch (error) {
        parserError = error.code || 'reader-failed';
      }
      const declared = [];
      if (index) {
        for (const link of index.linkOccurrences) {
          const record = upsert({
            kind: 'markdown-link',
            intended: link.href,
            label: link.label,
            sourceBlockLine: link.blockStartLine
          });
          if (record.resolution.state === 'unexamined') {
            resolveNominal(record, { baseDir: baseDir || (documentPath ? path.dirname(documentPath) : null) });
          }
          declared.push(record);
        }
      }
      let text = null;
      try {
        text = bytes.toString('utf8');
      } catch (_) {
        text = null;
      }
      if (text !== null) {
        for (const embed of embedCandidates(text)) {
          const record = upsert({
            kind: 'mmi-embed',
            intended: embed.intended,
            label: null,
            sourceBlockLine: embed.sourceBlockLine
          });
          if (record.resolution.state === 'unexamined') {
            resolveNominal(record, { baseDir: baseDir || (documentPath ? path.dirname(documentPath) : null) });
          }
          declared.push(record);
        }
      }
      return {
        status: parserError ? 'partial-grammar' : 'collected',
        parserError,
        records: declared,
        coverage: {
          markdownLinkTokensFromExistingReader: index !== null,
          mmiEmbedScanApproximateFenceTrackingOnly: true,
          allDocumentReferencesEnumerated: false,
          undefinedReferenceCandidatesEvaluated: false,
          imageAndNonLinkGrammarEnumerated: false,
          autolinkAndBareUrlScopeMatchesReaderGrammar: index !== null,
          externalSourcesAcquired: acquisitionLog.length > 0,
          automaticAcquisitionPerformed: false
        }
      };
    },

    declare({ intended, kind = null, declaredFingerprint = null, label = null, sourceBlockLine = null, note = null }) {
      const record = upsert({ kind: kindFor(intended, kind), intended, label, sourceBlockLine });
      if (declaredFingerprint) record.fingerprint.declared = declaredFingerprint;
      if (note) record.review.note = note;
      compareFingerprint(record);
      return record;
    },

    resolve(record, options = {}) {
      return resolveNominal(record, options);
    },

    // Record a digest the author or a manifest declares for this reference.
    // It is stored beside, never instead of, the observed digest.
    setDeclaredFingerprint(record, sha256) {
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new ReferenceError('invalid-fingerprint', 'A 64 character hex digest is required');
      }
      record.fingerprint.declared = sha256;
      return compareFingerprint(record);
    },

    acquire(record, options = {}) {
      return acquire(record, options);
    },

    setReview(record, options = {}) {
      return setReview(record, options);
    },

    byId(id) {
      for (const record of records.values()) if (record.id === id) return record;
      throw new ReferenceError('unknown-reference', 'No reference with id ' + id);
    },

    list() {
      return [...records.values()];
    },

    summary() {
      const byResolution = {};
      const byFetch = {};
      const byReview = {};
      for (const record of records.values()) {
        byResolution[record.resolution.state] = (byResolution[record.resolution.state] || 0) + 1;
        byFetch[record.fetch.state] = (byFetch[record.fetch.state] || 0) + 1;
        byReview[record.review.status] = (byReview[record.review.status] || 0) + 1;
      }
      return {
        referenceCount: records.size,
        heavyReferenceCount: records.size ? [...records.values()].filter(r => r.heavy).length : 0,
        byResolutionState: byResolution,
        byFetchState: byFetch,
        byReviewStatus: byReview,
        explicitAcquisitions: acquisitionLog.length,
        automaticAcquisitionPerformed: false,
        coverage: {
          allDocumentReferencesEnumerated: false,
          externalSourcesAcquired: acquisitionLog.length > 0,
          reviewCurrencyIsAuthorRecordedNotVerified: true
        }
      };
    },

    snapshot() {
      return {
        kind: 'sho-g2-reference-register',
        revision: 'unknown',
        records: [...records.values()].map(record => ({
          ...record,
          fetch: { ...record.fetch, bytes: undefined }
        }))
      };
    },

    restore(snapshot) {
      if (!snapshot || !Array.isArray(snapshot.records)) {
        throw new ReferenceError('invalid-snapshot', 'restore requires a register snapshot');
      }
      records.clear();
      sequence = 0;
      for (const entry of snapshot.records) {
        sequence += 1;
        records.set(entry.kind + '\u0000' + entry.intended, {
          ...blankRecord(entry), ...entry,
          fetch: { ...entry.fetch, bytes: null }
        });
      }
      return { restored: records.size };
    }
  };
}

module.exports = {
  createReferenceRegister,
  ReferenceError,
  embedCandidates,
  looksExternal,
  HEAVY_KINDS
};
