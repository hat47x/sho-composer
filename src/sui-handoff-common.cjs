'use strict';
// Shared, fail-closed helpers for the SHO -> SUI handoff envelopes.
//
// The rules mirror the SUI-side `handoff_context_envelope.ts` so both ends of
// the round trip reject the same things:
// - the disclosure scope is a closed set (an unknown scope is never read as
//   "public" or "active");
// - raw source bytes are never exportable;
// - authority-bearing field names and high-signal credential markers are
//   refused, because a handoff note is data, not a capability.

const DISCLOSURE_SCOPES = ['selection-only', 'synthetic-only', 'reviewed-projection-only'];
const RAW_SOURCE_POLICY = 'selection-only';
const TRANSPORT_AUTHORITY = 'none';

const AUTHORITY_BEARING_KEYS = new Set([
  'grant', 'grants', 'token', 'tokens', 'credential', 'credentials',
  'secret', 'secrets', 'password', 'passphrase', 'apikey', 'authorization',
  'permission', 'permissions', 'role', 'roles', 'entitlement', 'lease',
  'scopegrant', 'sessiontoken', 'accesstoken', 'refreshtoken'
]);

const AUTHORITY_MARKERS = [
  'bearer ', 'authorization:', 'apikey', 'api_key', 'password', 'passphrase',
  'secret', 'credential', 'accesstoken', 'access_token', 'refreshtoken',
  'refresh_token', 'sessiontoken', 'private key', '-----begin'
];

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

class HandoffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HandoffError';
    this.code = code;
  }
}

function findAuthorityBearingKey(value, path = '$') {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findAuthorityBearingKey(value[index], path + '[' + index + ']');
      if (found !== null) return found;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    if (AUTHORITY_BEARING_KEYS.has(key.toLowerCase())) return path + '.' + key;
    const found = findAuthorityBearingKey(child, path + '.' + key);
    if (found !== null) return found;
  }
  return null;
}

function findAuthorityMarker(serialized) {
  const lowered = String(serialized).toLowerCase();
  for (const marker of AUTHORITY_MARKERS) {
    if (lowered.includes(marker)) return marker;
  }
  return null;
}

function assertNoAuthority(envelope) {
  const leak = findAuthorityBearingKey(envelope);
  if (leak !== null) {
    throw new HandoffError('handoff-authority-field',
      'authority-bearing field is not allowed at ' + leak);
  }
  const marker = findAuthorityMarker(JSON.stringify(envelope));
  if (marker !== null) {
    throw new HandoffError('handoff-authority-marker',
      'authority marker "' + marker + '" must not appear in the envelope');
  }
  return envelope;
}

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HandoffError('handoff-missing-field', field + ' must be a non-empty string');
  }
  return value;
}

function requireTextList(value, field) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HandoffError('handoff-missing-field', field + ' must be a non-empty array');
  }
  return value.map((entry, index) => requireText(entry, field + '[' + index + ']'));
}

function requireSha256(value, field) {
  const text = requireText(value, field);
  if (!SHA256_PATTERN.test(text)) {
    throw new HandoffError('handoff-invalid-digest',
      field + ' must be 64 lowercase hex characters');
  }
  return text;
}

function requireScope(value, field) {
  if (typeof value !== 'string' || !DISCLOSURE_SCOPES.includes(value)) {
    throw new HandoffError('handoff-disclosure-scope-unknown',
      field + ' must be one of ' + DISCLOSURE_SCOPES.join(', '));
  }
  return value;
}

module.exports = {
  DISCLOSURE_SCOPES,
  RAW_SOURCE_POLICY,
  TRANSPORT_AUTHORITY,
  SHA256_PATTERN,
  HandoffError,
  findAuthorityBearingKey,
  findAuthorityMarker,
  assertNoAuthority,
  requireText,
  requireTextList,
  requireSha256,
  requireScope
};
