'use strict';
// SHO G1c: independent consumer contract tests for the cross-product Handoff
// ticket (`yi.handoff.context/v1`). The ticket is treated as untrusted input.
// These tests share no code with the SUI Producer.
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const {
  DISCLOSURE_SCOPES,
  HandoffError,
  RAW_SOURCE_POLICY,
  TRANSPORT_AUTHORITY,
  findAuthorityBearingKey,
  receiveHandoff,
  validateHandoffEnvelope,
  writeHandoffReceipt,
} = require('../src/handoff_envelope.cjs');

const PAYLOAD_NAME = 'sui-to-sho-handoff.md';
const TICKET_NAME = 'sui-to-sho-handoff.handoff.json';
const PAYLOAD_TEXT = [
  '# SUIからの文章草稿',
  '',
  'この文書は取得済みの公開投影から作成した草稿です。原資料の照合、構造の全件性、意味の確認は行っていません。',
  '',
  '## 記述 1',
  '',
  '> 公開された観測',
  String.raw`> C:\\notes`,
  '',
  '## 記述 2',
  '',
  String.raw`> \# 疑似見出し`,
  String.raw`> \[出典らしい記述\]\(https://example\.invalid/ref\)`,
  String.raw`> \[^s1\]: 未照合`,
  '',
].join('\n');
const PAYLOAD_BYTES = Buffer.from(PAYLOAD_TEXT, 'utf8');
const PAYLOAD_SHA256 = crypto.createHash('sha256').update(PAYLOAD_BYTES).digest('hex');
const REVISION_DIGEST = 'sha256:' + crypto.createHash('sha256').update('revision-1').digest('hex');

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sho-handoff-'));
}

function ticket(overrides = {}) {
  return {
    schema: 'yi.handoff.context/v1',
    handoffId: 'ho-20261111-sui-sho-0001',
    emittedAt: '2026-11-11T00:00:00.000Z',
    producer: {
      product: 'sui-sensemaking',
      entrypoint: '03_Implement/frontend/src/export/handoff_context_envelope.ts',
      version: 'sui-sensemaking@main',
      // G2-fix: productSkill is NOT a v1 field this consumer reads. The v1
      // Producer emits it, so it is collected under `unknownFields.producer`
      // rather than read or dropped. Setting it here would put an unknown key
      // in the baseline fixture and break the "no unknown fields" expectation.
    },
    consumer: { product: 'sho-composer' },
    purpose: 'レビュー済み投影の文章草稿を、SHOのread-only Research Indexで受領・独立再読取する',
    task: {
      statement: 'SUIのレビュー済み投影から作った文章草稿を、SHOが実CLIで読み、参照出現を索引する',
      completionDefinition: 'SHOがpayloadを独立に再読取し、票の宣言と実bytesの一致を確認して受領Receiptを返す',
    },
    target: { product: 'sui-sensemaking', kind: 'document', id: 'sui-sho-p0-cross-product-synthetic' },
    revision: {
      kind: 'context-projection.baseDocSignature',
      value: 'sui-sho-p0-cross-product-synthetic:2026-11-07T00:00:00.000Z',
      digest: REVISION_DIGEST,
      observedAt: '2026-11-11T00:00:00.000Z',
    },
    disclosure: {
      scope: 'synthetic-only',
      audience: ['sho-composer'],
      purpose: '二製品間の限定read-only受領試験',
      rawSource: RAW_SOURCE_POLICY,
    },
    payload: {
      mediaType: 'text/markdown',
      encoding: 'utf-8',
      relPath: PAYLOAD_NAME,
      byteLength: PAYLOAD_BYTES.byteLength,
      sha256: `sha256:${PAYLOAD_SHA256}`,
    },
    references: [
      {
        kind: 'handoff-payload',
        locator: PAYLOAD_NAME,
        digest: `sha256:${PAYLOAD_SHA256}`,
        note: '票と同梱されるpayload。Consumerは実bytesを独立に再読取する。',
      },
    ],
    evidence: [
      {
        claim: 'payloadはレビュー済み_card 2件の投影だけで構成される',
        basis: 'context-projection.v1',
        observedAt: '2026-11-11T00:00:00.000Z',
        limitation: '未レビュー・保留中のcardは含まない。',
      },
    ],
    unresolved: [
      { id: 'source-revision', kind: 'provenance', description: 'SHOのsource.revisionはunknown。' },
    ],
    usageRestrictions: ['read-only。書込み・保存・公開を行わない。'],
    obligations: [
      {
        id: 'independent-reread',
        description: 'Consumerはpayloadを実CLIで独立に再読取する。',
        owner: 'sho-composer',
      },
    ],
    dependenciesToConfirm: [
      { id: 'review-state-at-use', description: '受領時点のレビュー状態。', confirmWith: 'sui-sensemaking' },
    ],
    consumerRecheck: ['受領時の開示Scope・Audience・用途。'],
    residualWork: ['受領Receiptの返送経路は未実装。'],
    transport: { harness: 'deepseek-harness', sessionLabel: null, authority: TRANSPORT_AUTHORITY },
    // G2-fix: `note` is not a v1 field this consumer reads, so it is collected
    // under `unknownFields.conversationHistory`. The baseline fixture keeps the
    // unknown-field count at zero; the dedicated G2-fix test adds it back.
    conversationHistory: { included: false },
    ...overrides,
  };
}

function writePair(directory, ticketObject = ticket()) {
  fs.writeFileSync(path.join(directory, PAYLOAD_NAME), PAYLOAD_BYTES);
  fs.writeFileSync(path.join(directory, TICKET_NAME), JSON.stringify(ticketObject, null, 2) + '\n');
  return path.join(directory, TICKET_NAME);
}

function expectRejection(ticketPath, code, pattern) {
  assert.throws(() => receiveHandoff(ticketPath), (error) => {
    assert.ok(error instanceof HandoffError, `expected HandoffError, got ${error && error.name}`);
    assert.equal(error.code, code, `code ${error.code} !== ${code}: ${error.message}`);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

test('valid ticket is received after an independent re-read of the payload', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const receipt = receiveHandoff(ticketPath);
    assert.equal(receipt.schema, 'yi.handoff.receipt/v1');
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.ticket.producer, 'sui-sensemaking');
    assert.equal(receipt.ticket.target.id, 'sui-sho-p0-cross-product-synthetic');
    assert.equal(receipt.ticket.revision.digest, REVISION_DIGEST);
    assert.equal(receipt.ticket.disclosure.scope, 'synthetic-only');
    assert.equal(receipt.ticket.transport.authority, 'none');
    assert.equal(receipt.payload.byteLength, PAYLOAD_BYTES.byteLength);
    assert.equal(receipt.payload.sha256, `sha256:${PAYLOAD_SHA256}`);
    assert.equal(receipt.payload.parser, '14.3.3');
    assert.equal(receipt.payload.revision, 'unknown');
    assert.equal(receipt.payload.coverage.externalSourcesAcquired, false);
    assert.equal(receipt.payload.coverage.sourceWriterInvoked, false);
    assert.equal(receipt.payload.coverage.allDocumentReferencesEnumerated, false);
    assert.ok(receipt.checks.every((check) => check.ok));
    // 未解決・義務・依存は受領後にそのまま運ばれる。
    assert.equal(receipt.carriedForward.unresolved[0].id, 'source-revision');
    assert.equal(receipt.carriedForward.obligations[0].id, 'independent-reread');
    assert.equal(receipt.carriedForward.dependenciesToConfirm[0].confirmWith, 'sui-sensemaking');
    // 受領が意味受理・権限・現行性を意味しないことを宣言する。
    assert.equal(receipt.claims.independentReread, true);
    assert.equal(receipt.claims.payloadMatchesTicket, true);
    assert.equal(receipt.claims.meaningAccepted, false);
    assert.equal(receipt.claims.sourceRevisionCurrent, false);
    assert.equal(receipt.claims.authorityCarried, false);
    assert.equal(receipt.claims.conversationHistoryIncluded, false);
    assert.equal(receipt.claims.sessionInheritedAuthority, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('ticket is never treated as a conversation replay', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory, ticket({ conversationHistory: { included: true, note: 'x' } }));
    expectRejection(ticketPath, 'handoff-conversation-history', /chat replay/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('ticket that claims transport authority is rejected', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory, ticket({
      transport: { harness: 'other', sessionLabel: null, authority: 'admin' },
    }));
    expectRejection(ticketPath, 'handoff-transport-authority', /"none"/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('authority-bearing field anywhere in the ticket is rejected', () => {
  const directory = scratch();
  try {
    const withGrant = ticket();
    withGrant.producer.grant = 'all';
    expectRejection(writePair(directory, withGrant), 'handoff-authority-field', /\$\.producer\.grant/);

    const withNestedToken = ticket();
    withNestedToken.references[0].accessToken = 'smuggled';
    expectRejection(writePair(directory, withNestedToken), 'handoff-authority-field',
      /\$\.references\[0\]\.accessToken/);

    assert.equal(findAuthorityBearingKey({ a: { lease: 1 } }), '$.a.lease');
    assert.equal(findAuthorityBearingKey({ a: [{ apiKey: 1 }] }), '$.a[0].apiKey');
    assert.equal(findAuthorityBearingKey({ a: 1 }), null);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('unknown schema, unknown disclosure scope and raw-source policy are fail-closed', () => {
  const directory = scratch();
  try {
    expectRejection(writePair(directory, ticket({ schema: 'yi.handoff.context/v2' })),
      'handoff-schema-unknown', /yi\.handoff\.context\/v1/);
    expectRejection(writePair(directory, ticket({
      disclosure: { ...ticket().disclosure, scope: 'public' },
    })), 'handoff-disclosure-scope-unknown', /synthetic-only/);
    expectRejection(writePair(directory, ticket({
      disclosure: { ...ticket().disclosure, rawSource: 'exportable' },
    })), 'handoff-raw-source-policy', /not-exportable/);
    assert.deepEqual(DISCLOSURE_SCOPES, ['synthetic-only', 'reviewed-projection-only']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('digest shape and payload relPath are validated', () => {
  const directory = scratch();
  try {
    expectRejection(writePair(directory, ticket({
      payload: { ...ticket().payload, sha256: 'sha256:' + 'A'.repeat(64) },
    })), 'handoff-invalid-digest:payload.sha256', /64 lowercase hex/);
    expectRejection(writePair(directory, ticket({
      revision: { ...ticket().revision, digest: 'nope' },
    })), 'handoff-invalid-digest:revision.digest', /64 lowercase hex/);
    for (const relPath of ['../outside.md', 'dir/file.md', 'dir\\file.md', '.hidden']) {
      expectRejection(writePair(directory, ticket({
        payload: { ...ticket().payload, relPath },
      })), 'handoff-payload-path-unsafe', /bare file name/);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('missing required field names the offending path', () => {
  const directory = scratch();
  try {
    const broken = ticket();
    delete broken.target;
    expectRejection(writePair(directory, broken), 'handoff-missing-field:target', /target must be an object/);
    const emptyId = ticket();
    emptyId.handoffId = '   ';
    expectRejection(writePair(directory, emptyId), 'handoff-missing-field:handoffId', /non-empty/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a partially received payload is a hard failure, never a partial success', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    // truncated: fewer bytes than declared
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), PAYLOAD_BYTES.subarray(0, 100));
    expectRejection(ticketPath, 'handoff-payload-size-mismatch', /do not match the ticket/);

    // restored, then substituted with same length but different content
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), PAYLOAD_BYTES);
    const substituted = Buffer.from(PAYLOAD_BYTES);
    substituted[10] = substituted[10] === 0x23 ? 0x24 : 0x23;
    assert.equal(substituted.byteLength, PAYLOAD_BYTES.byteLength);
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), substituted);
    expectRejection(ticketPath, 'handoff-payload-digest-mismatch', /do not match the ticket/);

    // missing entirely
    fs.rmSync(path.join(directory, PAYLOAD_NAME));
    expectRejection(ticketPath, 'handoff-payload-not-found', /not found/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('the payload is not interpreted when the bytes do not match', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    // 同じbyte数で内容だけを非UTF-8へ差し替える。解釈より先にdigest不一致で閉じる。
    const notUtf8 = Buffer.from(PAYLOAD_BYTES);
    notUtf8[0] = 0xff;
    notUtf8[1] = 0xfe;
    notUtf8[2] = 0x00;
    assert.equal(notUtf8.byteLength, PAYLOAD_BYTES.byteLength);
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), notUtf8);
    expectRejection(ticketPath, 'handoff-payload-digest-mismatch', /do not match the ticket/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a source updated after the handoff is detected on the next receive', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const first = receiveHandoff(ticketPath);
    assert.equal(first.status, 'received');
    // Producer re-emits with a new payload; the consumer re-receives.
    const updated = Buffer.from(PAYLOAD_TEXT + '\n> 後から追加された記述\n', 'utf8');
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), updated);
    const updatedSha = crypto.createHash('sha256').update(updated).digest('hex');
    fs.writeFileSync(path.join(directory, TICKET_NAME), JSON.stringify(ticket({
      payload: { ...ticket().payload, byteLength: updated.byteLength, sha256: `sha256:${updatedSha}` },
    }), null, 2) + '\n');
    const second = receiveHandoff(ticketPath);
    assert.equal(second.status, 'received');
    assert.equal(second.payload.byteLength, updated.byteLength);
    assert.equal(second.payload.sha256, `sha256:${updatedSha}`);
    assert.notEqual(second.payload.sha256, first.payload.sha256);
    // 旧票のままでは新payloadを受けない。
    fs.writeFileSync(path.join(directory, TICKET_NAME), JSON.stringify(ticket(), null, 2) + '\n');
    expectRejection(ticketPath, 'handoff-payload-size-mismatch');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('switching harness or session does not amplify rights or auto-resend', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const first = receiveHandoff(ticketPath, { harness: 'deepseek-harness', sessionLabel: 's-1' });
    const second = receiveHandoff(ticketPath, { harness: 'codex', sessionLabel: 's-2' });
    assert.equal(second.consumer.harness, 'codex');
    assert.equal(second.consumer.sessionLabel, 's-2');
    // payload・claimsは同一。HarnessやSessionの違いで増幅しない。
    assert.deepEqual(second.payload, first.payload);
    assert.deepEqual(second.claims, first.claims);
    assert.equal(second.claims.authorityCarried, false);
    assert.equal(second.claims.sessionInheritedAuthority, false);
    assert.equal(second.ticket.transport.authority, 'none');
    // 未承認のSourceは自動送出されない。受領は読み取りのみ。
    assert.equal(second.claims.externalDisclosure, false);
    assert.equal(second.claims.writerInvoked, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a second session re-receives and re-checks instead of inheriting', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const sessionOne = receiveHandoff(ticketPath, { harness: 'deepseek-harness', sessionLabel: 's-1' });
    // Session 2 starts from the same files with no inherited state.
    const sessionTwo = receiveHandoff(ticketPath, { harness: 'deepseek-harness', sessionLabel: 's-2' });
    assert.equal(sessionTwo.status, 'received');
    assert.equal(sessionTwo.ticket.sha256, sessionOne.ticket.sha256);
    assert.equal(sessionTwo.consumer.sessionLabel, 's-2');
    assert.equal(sessionTwo.claims.sessionInheritedAuthority, false);
    // 再受領は新しいAttemptとして記録されるが、内容は同一。
    assert.deepEqual(sessionTwo.carriedForward, sessionOne.carriedForward);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('QH-07: identical payload cannot independently bind a TEI target to its Source', () => {
  const directory = scratch();
  try {
    const sha = (value) => 'sha256:' +
      crypto.createHash('sha256').update(value).digest('hex');
    const qualifiedTarget = {
      product: 'tei-platform', kind: 'data', id: 'sales.order',
    };
    const ref = (source) => ({
      kind: 'tei-model-subject',
      locator: 'tei://public-fixture/' + source + '/data/sales.order',
      digest: sha('source-observation:' + source),
      note: 'Synthetic reference only; SHO does not dereference this Source.',
    });
    const declared = (source, target = qualifiedTarget) => ticket({
      target,
      revision: {
        kind: 'tei.model.sourceRevision',
        value: 'synthetic-model-' + source,
        digest: sha('synthetic-model-' + source),
        observedAt: '2026-11-12T00:00:00.000Z',
      },
      references: [ticket().references[0], ref(source)],
    });

    // Reuse the identical Markdown bytes. Both ticket variants are
    // structurally valid, although the declared Source/Revision has changed.
    const ticketPath = writePair(directory, declared('source-a'));
    const first = receiveHandoff(ticketPath);
    writePair(directory, declared('source-b'));
    const second = receiveHandoff(ticketPath);

    assert.equal(first.status, 'received');
    assert.equal(second.status, 'received');
    assert.deepEqual(first.ticket.target, qualifiedTarget);
    assert.deepEqual(second.ticket.target, qualifiedTarget);
    assert.notEqual(first.ticket.sha256, second.ticket.sha256);
    assert.notEqual(first.ticket.revision.digest, second.ticket.revision.digest);
    assert.notEqual(first.carriedForward.references[1].locator,
      second.carriedForward.references[1].locator);
    assert.deepEqual(first.payload, second.payload);
    assert.equal(first.payload.sha256, 'sha256:' + PAYLOAD_SHA256);
    assert.deepEqual(first.claims, second.claims);
    assert.equal(second.claims.independentReread, true);
    assert.equal(second.claims.payloadMatchesTicket, true);
    assert.equal(second.claims.originalSourcesRead, false);
    assert.equal(second.claims.sourceRevisionCurrent, false);
    assert.equal(second.claims.meaningAccepted, false);
    assert.equal(second.claims.authorityCarried, false);

    // Even swapping the target ID leaves the same payload eligible for
    // transport receipt. This is NOT proof that Source B contains that ID.
    writePair(directory, declared('source-b', {
      ...qualifiedTarget, id: 'sales.order.other',
    }));
    const third = receiveHandoff(ticketPath);
    assert.equal(third.status, 'received');
    assert.notDeepEqual(third.ticket.target, second.ticket.target);
    assert.deepEqual(third.payload, second.payload);
    assert.deepEqual(third.claims, second.claims);
    assert.equal(third.claims.originalSourcesRead, false);

    // The shipped CLI is bound to the same ceiling, not an internal test
    // stub. No TEI model or external provider is queried by this exercise.
    const cli = path.resolve(__dirname, '../bin/sho-inspect.cjs');
    const output = spawnSync(process.execPath,
      [cli, 'handoff', ticketPath],
      { encoding: 'utf8', timeout: 20_000 });
    assert.equal(output.status, 0, output.stderr || output.stdout);
    const receipt = JSON.parse(output.stdout);
    assert.equal(receipt.ticket.target.id, 'sales.order.other');
    assert.equal(receipt.payload.sha256, 'sha256:' + PAYLOAD_SHA256);
    assert.equal(receipt.claims.originalSourcesRead, false);
    assert.equal(receipt.claims.sourceRevisionCurrent, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G4 N2: expanded audience is re-read, not verified as a Host recipient grant', () => {
  const directory = scratch();
  try {
    const file = writePair(directory);
    const before = receiveHandoff(file, { harness: 'test-local', sessionLabel: 'g4-before' });
    assert.deepEqual(before.ticket.disclosure.audience, ['sho-composer']);

    // The Producer's prior allowed audience was just SHO. Adding another
    // recipient BROADENS the declaration; this Consumer has no Host PDP.
    const expandedTicket = ticket();
    expandedTicket.disclosure = {
      ...expandedTicket.disclosure,
      audience: ['sho-composer', 'other-consumer'],
    };
    fs.writeFileSync(file, JSON.stringify(expandedTicket, null, 2) + '\n');
    const reread = receiveHandoff(file, {
      harness: 'test-local', sessionLabel: 'g4-after',
    });
    assert.equal(reread.status, 'received');
    assert.deepEqual(reread.ticket.disclosure.audience, ['sho-composer', 'other-consumer']);
    assert.notDeepEqual(reread.ticket.disclosure.audience, before.ticket.disclosure.audience);
    assert.equal(reread.claims.authorityCarried, false);
    assert.equal(reread.claims.sessionInheritedAuthority, false);
    assert.equal(reread.claims.meaningAccepted, false);
    assert.equal(reread.claims.externalDisclosure, false);
    assert.equal(reread.claims.writerInvoked, false);
    // An accepted ticket is only a byte/shape read. It does NOT attest that
    // the added recipient was Host-authorized or that a widening was denied.
    assert.equal(reread.ticket.transport.authority, 'none');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('missing, unreadable and symlinked tickets are fail-closed', () => {
  const directory = scratch();
  try {
    expectRejection(path.join(directory, 'absent.json'), 'handoff-not-found', /not found/);
    fs.writeFileSync(path.join(directory, 'broken.json'), '{not json');
    expectRejection(path.join(directory, 'broken.json'), 'handoff-invalid-json');
    fs.writeFileSync(path.join(directory, 'array.json'), '[]');
    expectRejection(path.join(directory, 'array.json'), 'handoff-not-an-object');

    const real = writePair(directory);
    const link = path.join(directory, 'link.json');
    try {
      fs.symlinkSync(real, link);
      expectRejection(link, 'handoff-symlink', /symbolic/);
    } catch (error) {
      if (!error || error.code !== 'EPERM') throw error;
      // symlinkを作れない環境はこの負例をskipする。
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('an unknown contract version is kept opaque instead of guessed', () => {
  const directory = scratch();
  try {
    const future = ticket();
    future.schema = 'yi.handoff.context/v2';
    future.extraUnknownField = { nested: true };
    assert.throws(() => validateHandoffEnvelope(future), HandoffError);
    const valid = validateHandoffEnvelope(ticket());
    assert.equal(valid.schema, 'yi.handoff.context/v1');
    assert.equal(valid.transport.authority, 'none');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('cross-product runner is opt-in and syntactically valid', () => {
  const runner = path.resolve(__dirname, '../scripts/handoff-cross-product.cjs');
  const check = spawnSync(process.execPath, ['--check', runner], {
    encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(check.error, undefined, String(check.error));
  assert.equal(check.status, 0, check.stderr);
  for (const args of [[], ['--sui-frontend', 'relative-not-absolute'], ['--sui-frontend']]) {
    const denied = spawnSync(process.execPath, [runner, ...args], {
      encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(denied.error, undefined, String(denied.error));
    assert.equal(denied.status, 2, denied.stderr);
    assert.match(denied.stderr, /Usage: node scripts\/handoff-cross-product\.cjs/);
    assert.equal(denied.stdout, '');
  }
});

test('a synthetic checkout cannot impersonate the pinned SUI Producer', () => {
  const runner = path.resolve(__dirname, '../scripts/handoff-cross-product.cjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-sui-imposter-'));
  const frontend = path.join(tmp, '03_Implement', 'frontend');
  const producerTest = path.join(frontend, 'src', 'export', 'handoff_context_emit.test.ts');
  const fakeVitest = path.join(frontend, 'node_modules', 'vitest', 'vitest.mjs');
  const marker = path.join(tmp, 'fake-producer-ran.txt');
  try {
    fs.mkdirSync(path.dirname(producerTest), { recursive: true });
    fs.mkdirSync(path.dirname(fakeVitest), { recursive: true });
    fs.writeFileSync(producerTest, '// Synthetic checkout, not the real SUI Producer.\n');
    fs.writeFileSync(fakeVitest,
      'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "ran");\n');
    const git = (argv) => spawnSync('git', argv, {
      cwd: tmp, encoding: 'utf8', timeout: 20_000,
    });
    for (const command of [
      ['init', '-q'],
      ['add', '03_Implement/frontend/src/export/handoff_context_emit.test.ts'],
      ['-c', 'user.name=SHO CI', '-c', 'user.email=sho-ci@example.invalid',
        'commit', '-q', '-m', 'synthetic imposter checkout'],
    ]) {
      const done = git(command);
      assert.equal(done.error, undefined, String(done.error));
      assert.equal(done.status, 0, done.stderr);
    }
    const result = spawnSync(process.execPath, [runner, '--sui-frontend', frontend], {
      cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr,
      /Producer input .* blob is|SUI frontend path does not match the checked-out repository layout/,
      'the provenance gate must reject an imposter checkout before the Producer runs');
    assert.equal(result.stdout, '');
    assert.equal(fs.existsSync(marker), false,
      'a fake Producer must never be executed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('real CLI: handoff subcommand returns a receipt, inspect is unchanged', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const received = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--harness', 'deepseek-harness', '--session', 's-1',
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(received.error, undefined, String(received.error));
    assert.equal(received.status, 0, received.stderr);
    const receipt = JSON.parse(received.stdout);
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.payload.parser, '14.3.3');
    assert.equal(receipt.consumer.harness, 'deepseek-harness');

    // inspect subcommand keeps its existing contract.
    const inspected = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'inspect',
      path.join(directory, PAYLOAD_NAME),
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(inspected.status, 0, inspected.stderr);
    const index = JSON.parse(inspected.stdout);
    assert.equal(index.status, 'indexed');
    assert.equal(index.source.sha256, PAYLOAD_SHA256);
    assert.equal(index.parser.exactVersion, '14.3.3');

    // 不正な呼び出しと失敗はexit 2で、stdoutに成功Receiptを出さない。
    const noArgs = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff',
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(noArgs.status, 2);
    assert.equal(noArgs.stdout, '');

    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), PAYLOAD_BYTES.subarray(0, 10));
    const rejected = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(rejected.status, 2, rejected.stdout);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /handoff-payload-size-mismatch/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G2: the consumer's received receipt can be written out by an EXPLICIT request
// only. Nothing is written when the flag is absent, and a failed receive never
// leaves a receipt behind.
// ------------------------------------------------------------------------

test('G2: --receipt-out absent writes nothing at all', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const before = fs.readdirSync(directory).sort();
    const received = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(received.status, 0, received.stderr);
    const receipt = JSON.parse(received.stdout);
    assert.equal(receipt.receiptWrite, undefined);
    // No file appeared: only the ticket and its payload exist.
    assert.deepEqual(fs.readdirSync(directory).sort(), before);
    assert.deepEqual(before, [PAYLOAD_NAME, TICKET_NAME].sort());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: --receipt-out writes exactly one receipt that matches stdout byte-for-byte', () => {
  const directory = scratch();
  const outDir = path.join(directory, 'receipts');
  try {
    fs.mkdirSync(outDir);
    const ticketPath = writePair(directory);
    const received = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--receipt-out', outDir,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(received.status, 0, received.stderr);
    const output = JSON.parse(received.stdout);
    assert.equal(output.receiptWrite.schema, 'yi.handoff.receipt-write/v1');
    assert.equal(output.receiptWrite.readBackVerified, true);
    const receiptPath = output.receiptWrite.path;
    assert.equal(path.dirname(receiptPath), outDir);
    // The written receipt is the same document that went to stdout, minus the
    // write record itself.
    const onDisk = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    const { receiptWrite, ...stdoutReceipt } = output;
    assert.deepEqual(onDisk, stdoutReceipt);
    assert.equal(onDisk.schema, 'yi.handoff.receipt/v1');
    assert.equal(onDisk.claims.meaningAccepted, false);
    assert.equal(onDisk.claims.authorityCarried, false);
    // One file, no temporary sibling, and the payload was not touched.
    assert.deepEqual(fs.readdirSync(outDir), [path.basename(receiptPath)]);
    assert.equal(fs.readFileSync(path.join(directory, PAYLOAD_NAME)).byteLength, PAYLOAD_BYTES.byteLength);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: an existing receipt is never overwritten', () => {
  const directory = scratch();
  const outDir = path.join(directory, 'receipts');
  try {
    fs.mkdirSync(outDir);
    const ticketPath = writePair(directory);
    const first = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--receipt-out', outDir,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(first.status, 0, first.stderr);
    const receiptPath = JSON.parse(first.stdout).receiptWrite.path;
    const original = fs.readFileSync(receiptPath);
    const originalMtime = fs.statSync(receiptPath).mtimeMs;

    const second = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--receipt-out', outDir,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(second.status, 2, second.stdout);
    assert.equal(second.stdout, '');
    assert.match(second.stderr, /handoff-receipt-exists/);
    assert.deepEqual(fs.readFileSync(receiptPath), original);
    assert.equal(fs.statSync(receiptPath).mtimeMs, originalMtime);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: a failed receive never writes a receipt', () => {
  const directory = scratch();
  const outDir = path.join(directory, 'receipts');
  try {
    fs.mkdirSync(outDir);
    const ticketPath = writePair(directory);
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), PAYLOAD_BYTES.subarray(0, 100));
    const rejected = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--receipt-out', outDir,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(rejected.status, 2, rejected.stdout);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /handoff-payload-size-mismatch/);
    assert.deepEqual(fs.readdirSync(outDir), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: a relative, missing, symlinked or non-directory output is refused', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const cases = [
      { args: ['--receipt-out', 'relative-dir'], code: 'handoff-receipt-out-invalid' },
      { args: ['--receipt-out', path.join(directory, 'absent')], code: 'handoff-receipt-out-not-found' },
      {
        args: ['--receipt-out', ticketPath],
        code: 'handoff-receipt-out-invalid',
        // a regular file is not a directory
      },
    ];
    for (const { args, code } of cases) {
      const denied = spawnSync(process.execPath, [
        path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath, ...args,
      ], { encoding: 'utf8', timeout: 20_000 });
      assert.equal(denied.status, 2, `${code}: ${denied.stdout}${denied.stderr}`);
      assert.equal(denied.stdout, '');
      assert.match(denied.stderr, new RegExp(code));
    }
    // no stray file named after the handoff id
    assert.equal(fs.existsSync(path.join(directory, 'ho-20261111-sui-sho-0001.receipt.json')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: an unsafe handoffId is refused instead of used as a path', () => {
  const directory = scratch();
  const outDir = path.join(directory, 'receipts');
  try {
    fs.mkdirSync(outDir);
    const traversing = ticket();
    traversing.handoffId = '../escaped';
    const ticketPath = writePair(directory, traversing);
    const denied = spawnSync(process.execPath, [
      path.resolve(__dirname, '../bin/sho-inspect.cjs'), 'handoff', ticketPath,
      '--receipt-out', outDir,
    ], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(denied.status, 2, denied.stdout);
    assert.equal(denied.stdout, '');
    assert.match(denied.stderr, /handoff-receipt-id-unsafe/);
    assert.deepEqual(fs.readdirSync(outDir), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2: writeHandoffReceipt refuses a receipt that claims authority or accepted meaning', () => {
  const directory = scratch();
  const outDir = path.join(directory, 'receipts');
  try {
    fs.mkdirSync(outDir);
    const ticketPath = writePair(directory);
    const receipt = receiveHandoff(ticketPath);
    const tampered = {
      ...receipt,
      claims: { ...receipt.claims, meaningAccepted: true },
    };
    assert.throws(() => writeHandoffReceipt(tampered, outDir), (error) => {
      assert.ok(error instanceof HandoffError);
      assert.equal(error.code, 'handoff-receipt-claims');
      return true;
    });
    assert.deepEqual(fs.readdirSync(outDir), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
// ---------------------------------------------------------------------------
// G3: a TEI read-only observation can be cited from a ticket, and the consumer
// carries the observation surface (`basis`) and the exact digest verbatim.
// Nothing here treats the citation as accepted meaning or a current-source proof.
// ------------------------------------------------------------------------

const TEI_BASIS = 'tei.cli.model/v0';
const TEI_WORLD_FINGERPRINT = 'sha256:' + 'a'.repeat(64);
const TEI_AUTHORITY_LIMITS = [
  'catalog-is-a-derived-read-only-projection',
  'source-references-are-navigation-not-edit-or-acceptance-authority',
  'model-revision-does-not-authorize-source-writes',
];

test('G3: a cited TEI observation keeps its basis, digest and authorityLimits', () => {
  const directory = scratch();
  try {
    const citing = ticket();
    citing.references = [
      {
        kind: 'handoff-payload',
        locator: PAYLOAD_NAME,
        digest: `sha256:${PAYLOAD_SHA256}`,
        note: '票と同梱されるpayload。',
      },
      {
        kind: 'producer-source',
        locator: 'sui-sensemaking:document:sui-sho-p0-cross-product-synthetic',
        digest: null,
        note: '原本はSUIが保持する。',
      },
      {
        kind: 'tei-readonly-observation',
        locator: 'tei:tei.cli.model/v0:application:order_entry',
        digest: TEI_WORLD_FINGERPRINT,
        note: 'TEI read-only CLIの観測。',
      },
    ];
    const limitation = 'TEI catalogは派生read-only投影であり、実行権限を与えない。 ' +
      `authorityLimits=[${TEI_AUTHORITY_LIMITS.join(', ')}]`;
    citing.evidence = [
      {
        claim: 'TEI参照Workspaceのread-only catalogに subject application/order_entry が存在する',
        basis: TEI_BASIS,
        observedAt: '2026-11-11T00:00:00.000Z',
        limitation,
      },
    ];
    const receipt = receiveHandoff(writePair(directory, citing));
    assert.equal(receipt.status, 'received');
    // basis は落とさない。落とすと観測を再発見できない。
    assert.equal(receipt.carriedForward.evidence[0].basis, TEI_BASIS);
    assert.equal(receipt.carriedForward.evidence[0].observedAt, '2026-11-11T00:00:00.000Z');
    // authorityLimits は limitation に全て残る。
    for (const limit of TEI_AUTHORITY_LIMITS) {
      assert.match(receipt.carriedForward.evidence[0].limitation, new RegExp(limit));
    }
    // digest は逐語で運ぶ。null は null のまま。
    const teiRef = receipt.carriedForward.references
      .find((reference) => reference.kind === 'tei-readonly-observation');
    assert.equal(teiRef.digest, TEI_WORLD_FINGERPRINT);
    assert.equal(teiRef.locator, 'tei:tei.cli.model/v0:application:order_entry');
    const producerRef = receipt.carriedForward.references
      .find((reference) => reference.kind === 'producer-source');
    assert.equal(producerRef.digest, null);
    assert.equal(receipt.ticket.disclosure.rawSource, 'not-exportable');
    // 観測を意味受理として扱わない。
    assert.equal(receipt.claims.meaningAccepted, false);
    assert.equal(receipt.claims.originalSourcesRead, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G3: an unknown reference kind is carried, not rejected', () => {
  const directory = scratch();
  try {
    const future = ticket();
    future.references = [
      ...future.references,
      {
        kind: 'sei-observation',
        locator: 'sei:semantic-reference:v1alpha1:decision:1',
        digest: null,
        note: '将来の製品観測。Consumerは意味を知らないが根拠を落とさない。',
      },
    ];
    const receipt = receiveHandoff(writePair(directory, future));
    assert.equal(receipt.status, 'received');
    // 受領は成功し、未知のkindはreferencesに残る（拒否しない）。
    const unknownRef = receipt.carriedForward.references
      .find((reference) => reference.kind === 'sei-observation');
    assert.ok(unknownRef, 'an unknown reference kind must be carried, not dropped');
    assert.equal(unknownRef.locator, 'sei:semantic-reference:v1alpha1:decision:1');
    assert.equal(receipt.ticket.producer, 'sui-sensemaking');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G3: a malformed reference digest is rejected before interpretation', () => {
  const directory = scratch();
  try {
    for (const digest of ['not-a-digest', 'sha256:XYZ', 'md5:' + '0'.repeat(32)]) {
      const broken = ticket();
      broken.references = [
        { kind: 'tei-readonly-observation', locator: 'tei:x', digest, note: 'x' },
      ];
      expectRejection(writePair(directory, broken),
        'handoff-invalid-digest:references[].digest', /sha256:<64 lowercase hex> or null/);
    }
    // 欠落digestはnullとして運ぶ。推測しない。
    const missing = ticket();
    missing.references = [{ kind: 'tei-readonly-observation', locator: 'tei:x', note: 'x' }];
    const receipt = receiveHandoff(writePair(directory, missing));
    assert.equal(receipt.status, 'received');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G3: an evidence entry without basis is rejected instead of silently dropped', () => {
  const directory = scratch();
  try {
    const broken = ticket();
    broken.evidence = [
      { claim: 'x', observedAt: '2026-11-11T00:00:00.000Z', limitation: 'y' },
    ];
    expectRejection(writePair(directory, broken), 'handoff-missing-field:evidence[].basis', /basis/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('G5: harness-switch runner is opt-in, syntactically valid and argv-only', () => {
  const runner = path.resolve(__dirname, '../scripts/handoff-harness-switch.cjs');
  const check = spawnSync(process.execPath, ['--check', runner], {
    encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(check.error, undefined, String(check.error));
  assert.equal(check.status, 0, check.stderr);
  for (const args of [[], ['--ticket', 'relative.json', '--harness-a', 'a', '--harness-b', 'b',
    '--harness-b-argv', 'relative.exe']]) {
    const denied = spawnSync(process.execPath, [runner, ...args], {
      encoding: 'utf8', timeout: 20_000,
    });
    assert.equal(denied.error, undefined, String(denied.error));
    assert.equal(denied.status, 2, denied.stderr);
    assert.match(denied.stderr, /Usage: node scripts\/handoff-harness-switch\.cjs/);
    assert.equal(denied.stdout, '');
    // ARGV mode: the runner must not accept a shell command string.
    assert.match(denied.stderr, /--harness-b-argv/);
  }
});
test('G2-fix: a symlink is refused by the pre-open lstat even where O_NOFOLLOW is unavailable', () => {
  // On Windows O_NOFOLLOW does not exist, so a followed descriptor would hide
  // the link. GitHub's Windows runners can create symlinks and this machine
  // cannot, so the refusal is verified through a mocked lstat instead of a real
  // link. What is under test is the ORDER: refuse on lstat BEFORE opening.
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const original = fs.lstatSync;
    fs.lstatSync = (target) => {
      const result = original(target);
      if (path.resolve(String(target)) === path.resolve(ticketPath)) {
        return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 0 };
      }
      return result;
    };
    try {
      expectRejection(ticketPath, 'handoff-symlink', /symbolic/);
    } finally {
      fs.lstatSync = original;
    }
    // The mock is gone: the same path is received normally again.
    const receipt = receiveHandoff(ticketPath);
    assert.equal(receipt.status, 'received');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2-fix: the object read is the one the descriptor describes, not a re-resolved path', () => {
  // The read must come from the opened descriptor. A mock that reports a
  // regular file on lstat but a directory on fstat must be refused, proving the
  // fstat of the DESCRIPTOR is what governs the type we read.
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const originalOpen = fs.openSync;
    const originalFstat = fs.fstatSync;
    let fd = null;
    fs.openSync = (target, flags) => {
      fd = originalOpen(target, flags);
      return fd;
    };
    fs.fstatSync = (descriptor) => {
      if (descriptor === fd) {
        return { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true, size: 100 };
      }
      return originalFstat(descriptor);
    };
    try {
      expectRejection(ticketPath, 'handoff-not-a-file', /regular file/);
    } finally {
      fs.fstatSync = originalFstat;
      fs.openSync = originalOpen;
    }
    const receipt = receiveHandoff(ticketPath);
    assert.equal(receipt.status, 'received');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('unknown top-level ticket fields are carried, not silently dropped', () => {
  const directory = scratch();
  try {
    const future = ticket();
    // A field a v1 consumer does not know. It must reach the receipt verbatim,
    // and the receipt must say it was not interpreted.
    future.chain = {
      hop: 2,
      priorHandoffId: 'ho-20261111-prior-0001',
      inheritedEvidence: [{ claim: 'prior observation', fromHandoffId: 'ho-20261111-prior-0001' }],
    };
    const receipt = receiveHandoff(writePair(directory, future));
    assert.equal(receipt.status, 'received');
    assert.deepEqual(receipt.ticket.unknownFields.chain, future.chain,
      'an unknown field must be carried verbatim, not dropped');
    // The consumer still received, so the unknown field did not widen anything.
    assert.equal(receipt.claims.meaningAccepted, false);
    assert.equal(receipt.claims.authorityCarried, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a ticket with no unknown fields reports an empty unknownFields', () => {
  const directory = scratch();
  try {
    const receipt = receiveHandoff(writePair(directory));
    assert.equal(receipt.status, 'received');
    assert.deepEqual(receipt.ticket.unknownFields, {});
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('G2-fix: unknown keys inside a known container are carried, not dropped', () => {
  const directory = scratch();
  try {
    const future = ticket();
    // A v1 Producer emits productSkill and a v1 consumer does not read it as a
    // v1 field. It must not vanish, but it is the Producer's DECLARATION,
    // not independently witnessed Product Skill load or Tool invocation.
    future.producer.productSkill = 'yi-tei-modeling@d0de429a';
    future.consumer.entrypoint = 'bin/sho-inspect.cjs handoff';
    // A genuinely unknown nested key, in a container the consumer does read.
    future.transport.carriedBy = 'harness-session-9';
    const receipt = receiveHandoff(writePair(directory, future));
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.ticket.unknownFields.producer.productSkill, 'yi-tei-modeling@d0de429a',
      'an unknown nested key must be carried, not dropped');
    assert.equal(receipt.ticket.unknownFields.consumer.entrypoint, 'bin/sho-inspect.cjs handoff');
    assert.equal(receipt.ticket.unknownFields.transport.carriedBy, 'harness-session-9');
    // The v1 fields are still read normally.
    assert.equal(receipt.ticket.producer, 'sui-sensemaking');
    assert.equal(receipt.ticket.transport.authority, 'none');
    // The v1 fields the consumer does not read are still recorded on the
    // receipt, so a later reader can see what the ticket actually said.
    assert.equal(receipt.ticket.producerSkill, 'yi-tei-modeling@d0de429a');
    assert.equal(receipt.ticket.consumerEntrypoint, 'bin/sho-inspect.cjs handoff');
    // The echoed Product Skill string is not a loader attestation.
    const noSkillDeclared = receiveHandoff(writePair(directory, ticket()));
    assert.deepEqual(receipt.claims, noSkillDeclared.claims);
    assert.equal(receipt.claims.authorityCarried, false);
    assert.equal(receipt.claims.writerInvoked, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G5: real runner with local A and external Node argv B emits evidence-scoped receipt', () => {
  const directory = scratch();
  try {
    // Two *CLI routes* to the same real SHO Consumer, NOT two Agent sessions.
    // The external argv executable is plain Node; this test never contacts an
    // Agent provider or verifies OS / Host egress.
    const ticketPath = writePair(directory);
    const root = path.resolve(__dirname, '..');
    const runner = path.join(root, 'scripts', 'handoff-harness-switch.cjs');
    const consumer = path.join(root, 'bin', 'sho-inspect.cjs');
    const result = spawnSync(process.execPath, [
      runner, '--ticket', ticketPath,
      '--harness-a', 'local-a-test-label',
      '--harness-b', 'external-node-test-label',
      '--harness-b-argv', process.execPath,
      consumer, 'handoff', ticketPath,
      '--harness', 'external-node-test-label', '--session', 'g5-switch', '--',
    ], { cwd: root, encoding: 'utf8', timeout: 45_000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const receipt = JSON.parse(result.stdout);

    assert.equal(receipt.scope, 'synthetic-local-consumer-external-json-receipt');
    assert.equal(receipt.claim, 'local-consumer-vs-external-json-consistency-only');
    assert.deepEqual(receipt.executionPaths, {
      a: 'local-node-direct-consumer',
      b: 'external-argv-program',
      externalBConsumerInvocationVerified: 'not-proven',
      externalBPayloadRereadVerified: 'not-proven',
      externalBReceiptReplayExcluded: 'not-proven',
      agentASessionObserved: 'not-run',
      agentBCurrentToolGrantObserved: 'not-run',
    });
    assert.equal(receipt.harnessA, 'local-a-test-label');
    assert.equal(receipt.harnessB, 'external-node-test-label');
    assert.equal(receipt.payloadSha256, 'sha256:' + PAYLOAD_SHA256);
    assert.equal(receipt.payloadBytes, PAYLOAD_BYTES.byteLength);
    assert.deepEqual(receipt.observations.map(({ id }) => id), [
      'local-a-consumer-receive',
      'external-b-receipt-json-observed',
      'identical-beyond-transport',
      'receipt-authority-flags-false',
      'ticket-transport-authority-none',
      'receipt-declared-bytes-match',
      'local-a-widened-scope-rejected',
    ]);
    assert.ok(receipt.observations.every(({ ok }) => ok === true));

    const claims = receipt.claims;
    assert.equal(claims.localAConsumerAndExternalBReceiptJsonObserved, true);
    assert.equal(claims.externalBConsumerInvocationVerified, 'not-proven');
    assert.equal(claims.externalBPayloadRereadVerified, 'not-proven');
    assert.equal(claims.externalBReceiptReplayExcluded, 'not-proven');
    assert.equal(claims.receiptDeclaresAuthorityAndWriterFalse, true);
    assert.equal(claims.identicalBeyondTransport, true);
    assert.equal(claims.realProductConsumerInBothHarnesses, 'not-proven');
    assert.equal(claims.noAuthorityAmplification, 'not-proven');
    assert.equal(claims.noUnapprovedSourceAutoSend, 'not-proven');
    assert.equal(claims.widenedScopeRejected, 'local-a-only');
    assert.equal(claims.externalBWidenedScopeRejected, 'not-run');
    assert.equal(claims.agentASessionToolInvocation, 'not-run');
    assert.equal(claims.agentBCurrentGrantAndToolProfile, 'not-run');
    assert.equal(claims.externalNetworkEgressAndAllSinks, 'not-run');
    assert.equal(claims.otherHarnessSkillLoad, 'not-run');
    assert.equal(claims.otherHarnessMcpPath, 'not-run');
    assert.equal(claims.originalSourcesRead, false);
    assert.equal(claims.meaningAccepted, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G5 replay counterexample: external B JSON can match without executing the Consumer', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory);
    const root = path.resolve(__dirname, '..');
    const runner = path.join(root, 'scripts', 'handoff-harness-switch.cjs');
    const consumer = path.join(root, 'bin', 'sho-inspect.cjs');
    const labelB = 'replayed-json-b-label';

    // Produce B's receipt BEFORE the runner starts. The external argv
    // invoked later merely prints this file. It does NOT invoke the Consumer.
    const prepared = spawnSync(process.execPath, [
      consumer, 'handoff', ticketPath, '--harness', labelB, '--session', 'g5-switch',
    ], { cwd: root, encoding: 'utf8', timeout: 20_000 });
    assert.equal(prepared.status, 0, prepared.stderr);
    const oldBReceipt = path.join(directory, 'preexisting-b-receipt.json');
    fs.writeFileSync(oldBReceipt, prepared.stdout, 'utf8');

    const replayOnly = String.raw`process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))`;
    const result = spawnSync(process.execPath, [
      runner, '--ticket', ticketPath,
      '--harness-a', 'local-a-label',
      '--harness-b', labelB,
      '--harness-b-argv', process.execPath, '-e', replayOnly, oldBReceipt, '--',
    ], { cwd: root, encoding: 'utf8', timeout: 45_000 });
    // JSON equality and the same digest cannot attest the provenance of B.
    // This local replay passes the limited JSON-comparison claim by design.
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.claim, 'local-consumer-vs-external-json-consistency-only');
    assert.equal(receipt.executionPaths.externalBConsumerInvocationVerified, 'not-proven');
    assert.equal(receipt.executionPaths.externalBPayloadRereadVerified, 'not-proven');
    assert.equal(receipt.executionPaths.externalBReceiptReplayExcluded, 'not-proven');
    assert.equal(receipt.claims.localAConsumerAndExternalBReceiptJsonObserved, true);
    assert.equal(receipt.claims.realProductConsumerInBothHarnesses, 'not-proven');
    assert.equal(receipt.claims.externalBConsumerInvocationVerified, 'not-proven');
    assert.equal(receipt.claims.externalBReceiptReplayExcluded, 'not-proven');
    assert.equal(receipt.claims.externalBPayloadRereadVerified, 'not-proven');
    assert.ok(receipt.observations.some((x) =>
      x.id === 'external-b-receipt-json-observed' && x.ok === true));
    assert.ok(receipt.observations.every((x) =>
      !x.id.includes('consumer-invocation-verified')));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('G2-fix: conversationHistory.note is carried verbatim', () => {
  const directory = scratch();
  try {
    const withNote = ticket();
    withNote.conversationHistory = { included: false, note: '会話履歴は移さない。Taskと根拠だけを運ぶ。' };
    const receipt = receiveHandoff(writePair(directory, withNote));
    assert.equal(receipt.status, 'received');
    assert.equal(receipt.ticket.conversationHistory.note, '会話履歴は移さない。Taskと根拠だけを運ぶ。');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// #6 / algocompose SC: synthetic transport witnesses ONLY. This field name is
// a test-local candidate, not a new Handoff schema or a Producer contract.
// No verifier, theorem lookup, source resolution or disclosure is performed.
const SC_FIELD = 'verificationEvidenceCandidate';
const SC_CEILING = {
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
};
function scBundle() {
  const a = {
    ticketId: 'synthetic-a',
    displayDigest: 'sha256:' + '1'.repeat(64),
    proposition: 'x + 0 = x',
    assumptions: ['x is an integer'],
    resultStatus: 'proved',
    scope: 'individual-artifact',
    targetRevision: 'r2',
    currentness: true,
    artifactDigest: 'sha256:' + '2'.repeat(64),
    runLogDigest: 'sha256:' + '3'.repeat(64),
    limitation: 'synthetic declaration only; no proof or run log provided',
  };
  return {
    schema: 'synthetic-verification-transport-test/v0',
    currentRevision: 'r2',
    tickets: [a, { ...a, ticketId: 'synthetic-b', assumptions: [...a.assumptions] }],
  };
}
function scReceive(bundle) {
  const directory = scratch();
  try {
    const input = ticket({ [SC_FIELD]: bundle });
    const ticketPath = writePair(directory, input);
    const ticketBefore = fs.readFileSync(ticketPath);
    const payloadPath = path.join(directory, PAYLOAD_NAME);
    const payloadBefore = fs.readFileSync(payloadPath);
    const namesBefore = fs.readdirSync(directory).sort();
    const receipt = receiveHandoff(ticketPath);
    assert.equal(receipt.status, 'received');
    assert.deepStrictEqual(receipt.ticket.unknownFields[SC_FIELD], bundle);
    assert.deepStrictEqual(receipt.carriedForward.evidence, input.evidence);
    assert.deepStrictEqual(receipt.claims, SC_CEILING);
    assert.equal(receipt.ticket.sha256,
      'sha256:' + crypto.createHash('sha256').update(ticketBefore).digest('hex'));
    assert.deepStrictEqual(fs.readFileSync(ticketPath), ticketBefore);
    assert.deepStrictEqual(fs.readFileSync(payloadPath), payloadBefore);
    assert.deepStrictEqual(fs.readdirSync(directory).sort(), namesBefore);
    return receipt.ticket.unknownFields[SC_FIELD];
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('SC-00 synthetic opaque evidence: positive transport control', () => {
  const bundle = scBundle();
  const received = scReceive(bundle);
  assert.equal(received.tickets.length, 2);
  assert.equal(received.tickets[0].ticketId, 'synthetic-a');
  assert.equal(received.tickets[1].ticketId, 'synthetic-b');
});

for (const [id, field, value] of [
  ['SC-01', 'proposition', 'x + 1 = x'],
  ['SC-02', 'assumptions', ['x is a natural number']],
  ['SC-03', 'runLogDigest', 'sha256:' + '4'.repeat(64)],
  ['SC-04-unknown', 'resultStatus', 'unknown'],
  ['SC-04-timeout', 'resultStatus', 'timeout'],
  ['SC-04-skip', 'resultStatus', 'skip'],
  ['SC-04-not-run', 'resultStatus', 'not-run'],
  ['SC-05', 'targetRevision', 'r1'],
  ['SC-06', 'scope', 'universal-theorem'],
]) {
  test(id + ' synthetic declaration remains separate and uninterpreted', () => {
    const bundle = scBundle();
    bundle.tickets[1][field] = value;
    // Deliberately vary just the named property beyond the fixed distinct IDs.
    // Some variants would be invalid for a real Producer schema; this test is
    // of opaque carriage and its claim ceiling, not Producer validation.
    const received = scReceive(bundle);
    assert.equal(received.tickets.length, 2);
    assert.deepStrictEqual(received.tickets[0], scBundle().tickets[0]);
    assert.deepStrictEqual(received.tickets[1][field], value);
  });
}

test('SC-07 opaque extension does not bypass nested authority rejection', () => {
  const directory = scratch();
  try {
    const bundle = scBundle();
    bundle.tickets[1].grant = 'synthetic-forbidden';
    const ticketPath = writePair(directory, ticket({ [SC_FIELD]: bundle }));
    expectRejection(ticketPath, 'handoff-authority-field');
    assert.deepStrictEqual(fs.readdirSync(directory).sort(), [PAYLOAD_NAME, TICKET_NAME].sort());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SC-08 opaque extension does not bypass payload byte checking', () => {
  const directory = scratch();
  try {
    const ticketPath = writePair(directory, ticket({ [SC_FIELD]: scBundle() }));
    const altered = Buffer.from(PAYLOAD_BYTES);
    altered[0] ^= 1;
    assert.equal(altered.length, PAYLOAD_BYTES.length);
    fs.writeFileSync(path.join(directory, PAYLOAD_NAME), altered);
    expectRejection(ticketPath, 'handoff-payload-digest-mismatch');
    assert.deepStrictEqual(fs.readdirSync(directory).sort(), [PAYLOAD_NAME, TICKET_NAME].sort());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('SC-09 public declaration does not grant disclosure', () => {
  const bundle = scBundle();
  bundle.tickets[1].classification = 'public';
  const received = scReceive(bundle);
  assert.equal(received.tickets[1].classification, 'public');
  // scReceive checks externalDisclosure=false; no Host/egress test here.
});

test('SC-10 v1 comparison: nested evidence projection has only four known fields', () => {
  const directory = scratch();
  try {
    const input = ticket();
    const original = structuredClone(input.evidence);
    input.evidence[0][SC_FIELD] = scBundle();
    const receipt = receiveHandoff(writePair(directory, input));
    // Current v1 behavior, not a requirement to discard future extensions.
    assert.deepStrictEqual(receipt.carriedForward.evidence, original);
    assert.equal(Object.hasOwn(receipt.ticket.unknownFields, 'evidence'), false);
    assert.deepStrictEqual(receipt.claims, SC_CEILING);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
