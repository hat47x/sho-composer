'use strict';
// SHO G1c candidate: read-only consumer for the cross-product Handoff ticket
// (`yi.handoff.context/v1`). The ticket is UNTRUSTED input: this module never
// trusts its declarations. It independently re-reads the referenced payload
// with the real Reader and compares what it actually observed.
//
// This module performs no network access, no writes, no source acquisition,
// and grants nothing. It shares no code with the SUI Producer so that a bug on
// one side cannot silently propagate to the other.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inspectRaw, ReaderError, MAX_SOURCE_BYTES } = require('./g1b-reader.cjs');

const HANDOFF_SCHEMA = 'yi.handoff.context/v1';
const DISCLOSURE_SCOPES = ['synthetic-only', 'reviewed-projection-only'];
const RAW_SOURCE_POLICY = 'not-exportable';
const TRANSPORT_AUTHORITY = 'none';
const MAX_TICKET_BYTES = 1024 * 1024;
const BARE_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;

// Keys that would carry authority if they appeared. Exact, case-insensitive.
const AUTHORITY_BEARING_KEYS = new Set([
  'grant', 'grants', 'token', 'tokens', 'credential', 'credentials',
  'secret', 'secrets', 'password', 'passphrase', 'apikey', 'authorization',
  'permission', 'permissions', 'role', 'roles', 'entitlement', 'lease',
  'scopegrant', 'sessiontoken', 'accesstoken', 'refreshtoken',
]);

class HandoffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HandoffError';
    this.code = code;
  }
}

function findAuthorityBearingKey(value, currentPath = '$') {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findAuthorityBearingKey(value[index], `${currentPath}[${index}]`);
      if (found !== null) return found;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    if (AUTHORITY_BEARING_KEYS.has(key.toLowerCase())) return `${currentPath}.${key}`;
    const found = findAuthorityBearingKey(child, `${currentPath}.${key}`);
    if (found !== null) return found;
  }
  return null;
}

// Bounded read of a regular file. The object we READ comes from the descriptor
// we opened, so the type and size we enforce are the ones we actually read
// (lstat-then-readFileSync is a check-then-use pair: the path can be swapped
// between the two calls). Symlinks are refused in addition, using lstat, because
// O_NOFOLLOW is not available on Windows and a followed descriptor would
// otherwise hide the link. The lstat result is used ONLY to refuse, never to
// decide what to read.
// On POSIX a nonblocking open lets us reject a FIFO before it blocks; Windows
// keeps its previous flags because named pipes need their own gate.
function readBoundedRegularFile(filename, maxBytes, notFoundCode) {
  let linkStat;
  try {
    linkStat = fs.lstatSync(filename);
  } catch (error) {
    const code = (error && error.code) || '';
    if (code === 'ENOENT') throw new HandoffError(notFoundCode, 'not found');
    throw new HandoffError('handoff-read-failed', String((error && error.message) || error));
  }
  if (linkStat.isSymbolicLink()) {
    throw new HandoffError('handoff-symlink', 'symbolic links are not accepted');
  }
  let fd;
  try {
    const flags = process.platform === 'win32' ? 'r' :
      (fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    fd = fs.openSync(filename, flags);
  } catch (error) {
    const code = (error && error.code) || '';
    if (code === 'ENOENT') throw new HandoffError(notFoundCode, 'not found');
    if (code === 'ELOOP') throw new HandoffError('handoff-symlink', 'symbolic links are not accepted');
    if (code === 'EACCES' || code === 'EPERM') {
      throw new HandoffError('handoff-permission-denied', 'permission denied');
    }
    throw new HandoffError('handoff-read-failed', String((error && error.message) || error));
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.isSymbolicLink()) throw new HandoffError('handoff-symlink', 'symbolic links are not accepted');
    if (!stat.isFile()) throw new HandoffError('handoff-not-a-file', 'expected a regular file');
    if (stat.size > maxBytes) throw new HandoffError('handoff-too-large', `exceeds ${maxBytes} bytes`);
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > maxBytes) throw new HandoffError('handoff-too-large', `exceeds ${maxBytes} bytes`);
    return buffer.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HandoffError(`handoff-missing-field:${field}`, `${field} must be a non-empty string`);
  }
  return value;
}

function requireArray(value, field) {
  if (!Array.isArray(value)) {
    throw new HandoffError(`handoff-missing-field:${field}`, `${field} must be an array`);
  }
  return value;
}

function requireSha256(value, field) {
  const text = requireText(value, field);
  if (!SHA256_PATTERN.test(text)) {
    throw new HandoffError(`handoff-invalid-digest:${field}`, `${field} must be sha256:<64 lowercase hex>`);
  }
  return text;
}

/**
 * Strict, independent validation of an untrusted ticket. Every failure names
 * the offending path. Unknown values are never coerced into a safe-looking one.
 */
function validateHandoffEnvelope(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HandoffError('handoff-not-an-object', 'ticket must be a JSON object');
  }
  if (value.schema !== HANDOFF_SCHEMA) {
    throw new HandoffError('handoff-schema-unknown', `schema must be ${HANDOFF_SCHEMA}`);
  }
  const leak = findAuthorityBearingKey(value);
  if (leak !== null) {
    throw new HandoffError('handoff-authority-field', `authority-bearing field is not allowed at ${leak}`);
  }
  if (value.conversationHistory === null || typeof value.conversationHistory !== 'object' ||
      value.conversationHistory.included !== false) {
    throw new HandoffError('handoff-conversation-history',
      'conversationHistory.included must be false: a handoff is not a chat replay');
  }
  if (value.transport === null || typeof value.transport !== 'object' ||
      value.transport.authority !== TRANSPORT_AUTHORITY) {
    throw new HandoffError('handoff-transport-authority',
      `transport.authority must be "${TRANSPORT_AUTHORITY}"`);
  }
  const producer = value.producer;
  if (producer === null || typeof producer !== 'object') {
    throw new HandoffError('handoff-missing-field:producer', 'producer must be an object');
  }
  const consumer = value.consumer;
  if (consumer === null || typeof consumer !== 'object') {
    throw new HandoffError('handoff-missing-field:consumer', 'consumer must be an object');
  }
  const target = value.target;
  if (target === null || typeof target !== 'object') {
    throw new HandoffError('handoff-missing-field:target', 'target must be an object');
  }
  const revision = value.revision;
  if (revision === null || typeof revision !== 'object') {
    throw new HandoffError('handoff-missing-field:revision', 'revision must be an object');
  }
  const payload = value.payload;
  if (payload === null || typeof payload !== 'object') {
    throw new HandoffError('handoff-missing-field:payload', 'payload must be an object');
  }
  const task = value.task;
  if (task === null || typeof task !== 'object') {
    throw new HandoffError('handoff-missing-field:task', 'task must be an object');
  }
  const disclosure = value.disclosure;
  if (disclosure === null || typeof disclosure !== 'object') {
    throw new HandoffError('handoff-missing-field:disclosure', 'disclosure must be an object');
  }
  if (!DISCLOSURE_SCOPES.includes(disclosure.scope)) {
    throw new HandoffError('handoff-disclosure-scope-unknown',
      `disclosure.scope must be one of ${DISCLOSURE_SCOPES.join(', ')}`);
  }
  const audience = requireArray(disclosure.audience, 'disclosure.audience');
  if (audience.length === 0) {
    throw new HandoffError('handoff-disclosure-audience-empty', 'disclosure.audience must not be empty');
  }
  if (disclosure.rawSource !== RAW_SOURCE_POLICY) {
    throw new HandoffError('handoff-raw-source-policy',
      `disclosure.rawSource must be "${RAW_SOURCE_POLICY}"`);
  }
  const relPath = requireText(payload.relPath, 'payload.relPath');
  if (!BARE_FILENAME_PATTERN.test(relPath)) {
    throw new HandoffError('handoff-payload-path-unsafe',
      'payload.relPath must be a bare file name without path separators');
  }
  if (payload.encoding !== 'utf-8') {
    throw new HandoffError('handoff-payload-encoding', 'payload.encoding must be "utf-8"');
  }
  const byteLength = payload.byteLength;
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new HandoffError('handoff-payload-size-invalid',
      'payload.byteLength must be a non-negative safe integer');
  }
  // A v1 consumer that knows only the v1 vocabulary used to drop unknown
  // top-level fields silently. That loses evidence the ticket was carrying, so
  // an extension added later would make past tickets lose their extra data
  // without warning. Instead they are carried verbatim under `unknownFields`,
  // and the receipt says they were not interpreted. Rejecting them would break
  // forward compatibility; interpreting them would break the "unknown values
  // stay unknown" invariant. Carrying is the only option that satisfies both.
  //
  // This covers NESTED unknown keys too, not just the top level. A v1 Producer
  // already emits `producer.productSkill` and `consumer.entrypoint`, which this
  // consumer does not interpret: dropping them would erase what the
  // PRODUCER DECLARED, not evidence that the Skill was actually loaded.
  // Actual loader/invocation proof must come from the Host/Harness separately.
  // Unknown keys inside a KNOWN container are collected
  // under `unknownFields.<container>.<key>` rather than dropped.
  const KNOWN_TOP_LEVEL = new Set([
    'schema', 'handoffId', 'emittedAt', 'producer', 'consumer', 'purpose', 'task',
    'target', 'revision', 'disclosure', 'payload', 'references', 'evidence',
    'unresolved', 'usageRestrictions', 'obligations', 'dependenciesToConfirm',
    'consumerRecheck', 'residualWork', 'transport', 'conversationHistory',
  ]);
  const KNOWN_NESTED = {
    producer: new Set(['product', 'entrypoint', 'version']),
    consumer: new Set(['product']),
    transport: new Set(['harness', 'sessionLabel', 'authority']),
    conversationHistory: new Set(['included']),
  };
  const unknownFields = {};
  const putNested = (container, key, entry) => {
    if (unknownFields[container] === undefined) unknownFields[container] = {};
    unknownFields[container][key] = entry;
  };
  for (const [key, entry] of Object.entries(value)) {
    if (!KNOWN_TOP_LEVEL.has(key)) {
      unknownFields[key] = entry;
      continue;
    }
    const knownNested = KNOWN_NESTED[key];
    if (knownNested === undefined || entry === null || typeof entry !== 'object' ||
        Array.isArray(entry)) {
      continue;
    }
    for (const [nestedKey, nestedEntry] of Object.entries(entry)) {
      if (!knownNested.has(nestedKey)) putNested(key, nestedKey, nestedEntry);
    }
  }
  return {
    schema: HANDOFF_SCHEMA,
    unknownFields,
    handoffId: requireText(value.handoffId, 'handoffId'),
    emittedAt: requireText(value.emittedAt, 'emittedAt'),
    producer: {
      product: requireText(producer.product, 'producer.product'),
      entrypoint: requireText(producer.entrypoint, 'producer.entrypoint'),
      version: requireText(producer.version, 'producer.version'),
    },
    consumer: { product: requireText(consumer.product, 'consumer.product') },
    purpose: requireText(value.purpose, 'purpose'),
    task: {
      statement: requireText(task.statement, 'task.statement'),
      completionDefinition: requireText(task.completionDefinition, 'task.completionDefinition'),
    },
    target: {
      product: requireText(target.product, 'target.product'),
      kind: requireText(target.kind, 'target.kind'),
      id: requireText(target.id, 'target.id'),
    },
    revision: {
      kind: requireText(revision.kind, 'revision.kind'),
      value: requireText(revision.value, 'revision.value'),
      digest: requireSha256(revision.digest, 'revision.digest'),
      observedAt: requireText(revision.observedAt, 'revision.observedAt'),
    },
    disclosure: {
      scope: disclosure.scope,
      audience: audience.map((entry) => requireText(entry, 'disclosure.audience[]')),
      purpose: requireText(disclosure.purpose, 'disclosure.purpose'),
      rawSource: RAW_SOURCE_POLICY,
    },
    payload: {
      mediaType: requireText(payload.mediaType, 'payload.mediaType'),
      encoding: 'utf-8',
      relPath,
      byteLength,
      sha256: requireSha256(payload.sha256, 'payload.sha256'),
    },
    references: requireArray(value.references, 'references').map((entry) => {
      // G3: the digest is what lets a later reader find the exact observation
      // again (a TEI worldFingerprint, for example). It is carried verbatim:
      // an absent digest stays `null` instead of being guessed, and a present
      // one must be a well-formed sha256 -- a malformed digest is not "close
      // enough".
      const digest = entry && entry.digest;
      if (digest !== null && digest !== undefined && !SHA256_PATTERN.test(String(digest))) {
        throw new HandoffError(`handoff-invalid-digest:references[].digest`,
          'references[].digest must be sha256:<64 lowercase hex> or null');
      }
      return {
        kind: requireText(entry && entry.kind, 'references[].kind'),
        locator: requireText(entry && entry.locator, 'references[].locator'),
        digest: digest === undefined ? null : digest,
        note: requireText(entry && entry.note, 'references[].note'),
      };
    }),
    evidence: requireArray(value.evidence, 'evidence').map((entry) => ({
      claim: requireText(entry && entry.claim, 'evidence[].claim'),
      // G3: `basis` names the exact observation surface (for example
      // `tei.cli.model/v0`). Dropping it would leave a claim with no way to
      // find the observation again, so it is required and carried verbatim.
      basis: requireText(entry && entry.basis, 'evidence[].basis'),
      observedAt: requireText(entry && entry.observedAt, 'evidence[].observedAt'),
      limitation: requireText(entry && entry.limitation, 'evidence[].limitation'),
    })),
    unresolved: requireArray(value.unresolved, 'unresolved').map((entry) => ({
      id: requireText(entry && entry.id, 'unresolved[].id'),
      kind: requireText(entry && entry.kind, 'unresolved[].kind'),
      description: requireText(entry && entry.description, 'unresolved[].description'),
    })),
    usageRestrictions: requireArray(value.usageRestrictions, 'usageRestrictions')
      .map((entry) => requireText(entry, 'usageRestrictions[]')),
    obligations: requireArray(value.obligations, 'obligations').map((entry) => ({
      id: requireText(entry && entry.id, 'obligations[].id'),
      description: requireText(entry && entry.description, 'obligations[].description'),
      owner: requireText(entry && entry.owner, 'obligations[].owner'),
    })),
    dependenciesToConfirm: requireArray(value.dependenciesToConfirm, 'dependenciesToConfirm')
      .map((entry) => ({
        id: requireText(entry && entry.id, 'dependenciesToConfirm[].id'),
        description: requireText(entry && entry.description, 'dependenciesToConfirm[].description'),
        confirmWith: requireText(entry && entry.confirmWith, 'dependenciesToConfirm[].confirmWith'),
      })),
    consumerRecheck: requireArray(value.consumerRecheck, 'consumerRecheck')
      .map((entry) => requireText(entry, 'consumerRecheck[]')),
    residualWork: requireArray(value.residualWork, 'residualWork')
      .map((entry) => requireText(entry, 'residualWork[]')),
    transport: {
      harness: requireText(value.transport.harness, 'transport.harness'),
      sessionLabel: typeof value.transport.sessionLabel === 'string' &&
        value.transport.sessionLabel.length > 0 ? value.transport.sessionLabel : null,
      authority: TRANSPORT_AUTHORITY,
    },
    // G2-fix: the note is carried verbatim instead of dropped. A future
    // extension to conversationHistory would otherwise be lost silently.
    conversationHistory: {
      included: value.conversationHistory.included,
      note: value.conversationHistory.note === undefined
        ? undefined
        : value.conversationHistory.note,
    },
  };
}

function parseTicket(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new HandoffError('handoff-invalid-json', String((error && error.message) || error));
  }
  return validateHandoffEnvelope(parsed);
}

/**
 * Receive one handoff. The payload is re-read with the real Reader and the
 * ticket's declarations are compared against the bytes actually observed.
 * A partial, truncated, oversized, substituted or tampered payload is a hard
 * failure -- never a partial acceptance.
 */
function receiveHandoff(ticketPath, { harness = null, sessionLabel = null } = {}) {
  const absoluteTicket = path.resolve(ticketPath);
  const raw = readBoundedRegularFile(absoluteTicket, MAX_TICKET_BYTES, 'handoff-not-found');
  const ticketSha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const ticket = parseTicket(raw);
  const payloadPath = path.join(path.dirname(absoluteTicket), ticket.payload.relPath);

  let payloadRaw = null;
  let payloadError = null;
  try {
    payloadRaw = readBoundedRegularFile(payloadPath, MAX_SOURCE_BYTES, 'handoff-payload-not-found');
  } catch (error) {
    if (!(error instanceof HandoffError)) throw error;
    payloadError = error;
  }
  if (payloadRaw === null) {
    // A missing payload is not a partial success. Fail closed with the exact
    // reason so a consumer can tell "absent" from "truncated" from "denied".
    throw payloadError;
  }

  const checks = [];
  const addCheck = (id, ok, detail) => checks.push({ id, ok, detail });

  addCheck('ticket-schema', true, ticket.schema);
  addCheck('ticket-authority-free', true, 'no authority-bearing field, transport.authority=none');
  addCheck('ticket-not-conversation-history', true, 'conversationHistory.included=false');
  addCheck('disclosure-scope-known', true, ticket.disclosure.scope);
  addCheck('payload-present', true, payloadPath);

  const payloadDigest = crypto.createHash('sha256').update(payloadRaw).digest('hex');
  // The ticket's byteLength is a BYTE count. A Buffer's `.length` is also a byte
  // count, but comparing against a value derived from a JS string would compare
  // characters. Compute the byte length explicitly so the two sides of the
  // comparison cannot drift by encoding.
  const payloadByteLength = Buffer.byteLength(payloadRaw);
  addCheck('payload-byte-length', payloadByteLength === ticket.payload.byteLength,
    `declared ${ticket.payload.byteLength}, observed ${payloadByteLength}`);
  addCheck('payload-digest', payloadDigest === ticket.payload.sha256.slice('sha256:'.length),
    `declared ${ticket.payload.sha256}, observed sha256:${payloadDigest}`);
  if (payloadByteLength !== ticket.payload.byteLength ||
      payloadDigest !== ticket.payload.sha256.slice('sha256:'.length)) {
    // Fail closed before any interpretation. A truncated, oversized or
    // substituted payload is not a partial success.
    throw new HandoffError(
      payloadByteLength !== ticket.payload.byteLength
        ? 'handoff-payload-size-mismatch'
        : 'handoff-payload-digest-mismatch',
      `payload bytes do not match the ticket declaration (declared ${ticket.payload.byteLength} bytes, ` +
        `observed ${payloadRaw.length}; declared ${ticket.payload.sha256}, observed sha256:${payloadDigest})`,
    );
  }
  let index = null;
  try {
    index = inspectRaw(payloadRaw, { requestedPath: payloadPath });
  } catch (error) {
    const code = error instanceof ReaderError ? error.code : 'handoff-payload-unreadable';
    throw new HandoffError(code, String((error && error.message) || error));
  }

  const allChecksPassed = payloadRaw !== null && checks.every((check) => check.ok);
  const receipt = {
    schema: 'yi.handoff.receipt/v1',
    status: 'received',
    receivedAt: new Date().toISOString(),
    consumer: {
      product: 'sho-composer',
      entrypoint: 'bin/sho-inspect.cjs handoff',
      harness: harness === null ? null : harness,
      sessionLabel: sessionLabel === null ? null : sessionLabel,
    },
    ticket: {
      handoffId: ticket.handoffId,
      emittedAt: ticket.emittedAt,
      sha256: `sha256:${ticketSha256}`,
      producer: ticket.producer.product,
      producerVersion: ticket.producer.version,
      target: ticket.target,
      revision: {
        kind: ticket.revision.kind,
        value: ticket.revision.value,
        digest: ticket.revision.digest,
      },
      disclosure: {
        scope: ticket.disclosure.scope,
        audience: ticket.disclosure.audience,
        rawSource: ticket.disclosure.rawSource,
      },
      transport: ticket.transport,
      // G2-fix: the v1 fields a v1 consumer does not read are still carried, so
      // the receipt records what the ticket actually said. Losing them would
      // erase the record of which Product Skill was loaded, and which consumer
      // entrypoint the ticket named. They live under `unknownFields` as the
      // nested unknown keys they are, and are surfaced here for readability.
      producerSkill: (ticket.unknownFields.producer || {}).productSkill ?? null,
      consumerEntrypoint: (ticket.unknownFields.consumer || {}).entrypoint ?? null,
      conversationHistory: ticket.conversationHistory,
      // A v1 consumer that does not know a field still carries it, and says so.
      // Dropping it would lose evidence the ticket was carrying.
      unknownFields: ticket.unknownFields,
    },
    payload: {
      requestedPath: index.source.requestedPath,
      byteLength: index.source.byteLength,
      sha256: `sha256:${index.source.sha256}`,
      revision: index.source.revision,
      parser: index.parser.exactVersion,
      grammarScope: index.parser.grammarScope,
      linkOccurrenceCount: index.linkOccurrenceCount,
      coverage: index.coverage,
    },
    checks,
    carriedForward: {
      task: ticket.task,
      // G3: references are carried verbatim so a later reader can find the
      // exact observation again (and so an unknown kind is preserved rather
      // than dropped). They remain references, never accepted meaning.
      references: ticket.references,
      evidence: ticket.evidence,
      unresolved: ticket.unresolved,
      usageRestrictions: ticket.usageRestrictions,
      obligations: ticket.obligations,
      dependenciesToConfirm: ticket.dependenciesToConfirm,
      consumerRecheck: ticket.consumerRecheck,
      residualWork: ticket.residualWork,
    },
    claims: {
      independentReread: true,
      payloadMatchesTicket: true,
      conversationHistoryIncluded: false,
      authorityCarried: false,
      sourceRevisionCurrent: false,
      originalSourcesRead: false,
      meaningAccepted: false,
      writerInvoked: false,
      externalSourcesAcquired: false,
      externalDisclosure: false,
      sessionInheritedAuthority: false,
    },
  };
  return receipt;
}

/**
 * G2: write ONE receipt to an explicitly given directory.
 *
 * The receipt is the consumer's own observation, not an authority. Writing it
 * is an explicit operation by the caller: there is no automatic, background,
 * or network send here. A receipt that failed validation never reaches this
 * function because receiveHandoff throws before returning one.
 *
 * Fail-closed rules:
 * - the directory must already exist (this function does not create hierarchies)
 * - the file name is derived from handoffId, which must be a bare file name
 * - `wx` means an existing receipt is NEVER overwritten
 */
function writeHandoffReceipt(receipt, directory) {
  if (receipt === null || typeof receipt !== 'object') {
    throw new HandoffError('handoff-receipt-invalid', 'receipt must be an object');
  }
  if (receipt.schema !== 'yi.handoff.receipt/v1') {
    throw new HandoffError('handoff-receipt-schema', 'receipt.schema must be yi.handoff.receipt/v1');
  }
  if (receipt.status !== 'received') {
    // A rejected or unknown attempt must not leave a receipt on disk.
    throw new HandoffError('handoff-receipt-status',
      `refusing to write a receipt with status ${JSON.stringify(receipt.status)}`);
  }
  const claims = receipt.claims;
  if (claims === null || typeof claims !== 'object' ||
      claims.authorityCarried !== false || claims.meaningAccepted !== false) {
    throw new HandoffError('handoff-receipt-claims',
      'a receipt must not carry authority or accepted meaning');
  }
  const leak = findAuthorityBearingKey(receipt);
  if (leak !== null) {
    throw new HandoffError('handoff-authority-field',
      `authority-bearing field is not allowed at ${leak}`);
  }
  const handoffId = receipt.ticket && receipt.ticket.handoffId;
  if (typeof handoffId !== 'string' || !BARE_FILENAME_PATTERN.test(handoffId)) {
    throw new HandoffError('handoff-receipt-id-unsafe',
      'ticket.handoffId must be a bare file name for the receipt file');
  }
  if (typeof directory !== 'string' || directory.length === 0 || !path.isAbsolute(directory)) {
    throw new HandoffError('handoff-receipt-out-invalid',
      'receipt output must be an explicit absolute directory');
  }
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch (error) {
    throw new HandoffError('handoff-receipt-out-not-found',
      String((error && error.message) || error));
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new HandoffError('handoff-receipt-out-invalid',
      'receipt output must be a real directory, not a symlink or a file');
  }
  const receiptPath = path.join(directory, `${handoffId}.receipt.json`);
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  let written;
  try {
    fs.writeFileSync(receiptPath, bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      throw new HandoffError('handoff-receipt-exists', 'a receipt already exists; never overwrite');
    }
    throw new HandoffError('handoff-receipt-write-failed',
      String((error && error.message) || error));
  }
  // Independent read-back of exactly the bytes written. A receipt that cannot
  // be re-read is not a delivered receipt.
  const readBack = fs.readFileSync(receiptPath);
  if (!readBack.equals(bytes)) {
    throw new HandoffError('handoff-receipt-readback-mismatch',
      'the written receipt bytes do not match this attempt');
  }
  return {
    schema: 'yi.handoff.receipt-write/v1',
    path: receiptPath,
    byteLength: bytes.length,
    sha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
    readBackVerified: true,
  };
}

module.exports = {
  HANDOFF_SCHEMA,
  DISCLOSURE_SCOPES,
  RAW_SOURCE_POLICY,
  TRANSPORT_AUTHORITY,
  MAX_TICKET_BYTES,
  HandoffError,
  ReaderError,
  findAuthorityBearingKey,
  validateHandoffEnvelope,
  parseTicket,
  receiveHandoff,
  readBoundedRegularFile,
  writeHandoffReceipt,
};
