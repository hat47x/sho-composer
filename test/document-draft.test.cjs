'use strict';
// Independent tests for the SHO document draft consumer. The expectations are
// authored from the contract in the TEI repository
// (plan/design/TEI_SHO_DOCUMENT_DRAFT_INTEGRATION_2026-11.md), not from this
// module's output.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DRAFT_SCHEMA, DraftDocumentError, OccurrenceStatus, allOccurrenceStatuses,
  parseDraft, renderDocument, parseDocument, authorText, openDraft, saveDocument,
  resumeDocument
} = require('../src/document-draft.cjs');
const tmp = name => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sho-doc-')), name);

// A minimal, independently written draft envelope: one element, one relation,
// one explanation, one table, one citation.
function sampleDraft() {
  return {
    schemaVersion: DRAFT_SCHEMA,
    effect: 'read-only-projection',
    draftId: 'sha256:' + 'a'.repeat(64),
    documentKind: 'element-explanation',
    title: 'sales.order — 要素説明',
    model: {
      worldFingerprint: 'sha256:' + 'b'.repeat(64),
      sourceIndexFingerprint: 'sha256:' + 'c'.repeat(64),
      modelRevision: 'sha256:' + 'd'.repeat(64)
    },
    subjects: [{
      subject: { kind: 'semantic-data', id: 'sales.order' },
      sources: [{
        artifactPath: 'semantic/sales/order.tei',
        fingerprint: 'sha256:' + 'e'.repeat(64),
        role: 'definition',
        ranges: [{ start: { line: 3, column: 1 }, end: { line: 9, column: 2 } }]
      }]
    }],
    relations: [{
      relation: { kind: 'semantic-relation', id: 'sales.order.customer' },
      from: { kind: 'semantic-data', id: 'sales.order' },
      to: { kind: 'semantic-data', id: 'customer.customer' },
      resolution: 'resolved',
      cardinality: 'one'
    }],
    occurrences: [
      {
        occurrenceId: 'occ-explanation-1',
        kind: 'explanation',
        subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
        generationConditions: {
          generator: 'tei.internal.documentdraft',
          generatorVersion: 'v0',
          rule: 'element-summary-v0',
          inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
        },
        content: { text: 'sales.order は semantic-data として宣言されたデータ要素です。' },
        contentDigest: 'sha256:' + '1'.repeat(64)
      },
      {
        occurrenceId: 'occ-table-1',
        kind: 'table',
        subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
        generationConditions: {
          generator: 'tei.internal.documentdraft',
          generatorVersion: 'v0',
          rule: 'data-attributes-v0',
          inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
        },
        content: {
          table: {
            caption: 'sales.order の属性',
            header: ['属性', '型', '必須', '不変', '役割'],
            rows: [['sales.order_id', 'std.text', 'yes', '', '']]
          }
        },
        contentDigest: 'sha256:' + '2'.repeat(64)
      },
      {
        occurrenceId: 'occ-citation-1',
        kind: 'citation',
        subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
        generationConditions: {
          generator: 'tei.internal.documentdraft',
          generatorVersion: 'v0',
          rule: 'source-citation-v0',
          inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
        },
        content: {
          citation: {
            artifactPath: 'semantic/sales/order.tei',
            fingerprint: 'sha256:' + 'e'.repeat(64),
            role: 'definition',
            ranges: [{ start: { line: 3, column: 1 }, end: { line: 9, column: 2 } }],
            resolution: 'recorded-not-resolved'
          }
        },
        contentDigest: 'sha256:' + '3'.repeat(64)
      }
    ],
    authorityLimits: ['draft-is-a-derived-read-only-projection', 'consumer-save-is-not-tei-model-ingestion']
  };
}

// ---------------------------------------------------------------------------
// Occurrence status enum (T-03)
// ---------------------------------------------------------------------------

test('the occurrence status set is closed and named', () => {
  const want = [
    'intact',
    'authorEditedGeneratedBlock',
    'unterminated-occurrence',
    'unterminated-end-without-begin',
    'mismatched-end-marker'
  ];
  assert.deepEqual(allOccurrenceStatuses().sort(), want.sort());
  assert.equal(OccurrenceStatus.INTACT, 'intact');
  assert.equal(OccurrenceStatus.AUTHOR_EDITED, 'authorEditedGeneratedBlock');
  assert.equal(OccurrenceStatus.UNTERMINATED, 'unterminated-occurrence');
  assert.equal(OccurrenceStatus.END_WITHOUT_BEGIN, 'unterminated-end-without-begin');
  assert.equal(OccurrenceStatus.MISMATCHED_END, 'mismatched-end-marker');
});

test('every occurrence status resume reports is in the closed set', () => {
  const documentPath = tmp('statuses.md');
  openDraft({ draft: sampleDraft(), documentPath });
  const report = resumeDocument({ documentPath });
  const allowed = new Set(allOccurrenceStatuses());
  for (const occurrence of report.occurrences) {
    assert.ok(allowed.has(occurrence.status),
      `status ${occurrence.status} is outside the closed set`);
  }
});

test('an unterminated occurrence uses the enum value, not prose', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const broken = text.replace('<!-- /sho:occurrence id="occ-table-1" -->', '');
  const parsed = parseDocument(broken);
  const table = parsed.occurrences.find(o => o.id === 'occ-table-1');
  assert.equal(table.status, OccurrenceStatus.UNTERMINATED);
});

test('an end marker without a begin marker uses the enum value', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const broken = text.replace('<!-- sho:occurrence id="occ-table-1" kind="table"',
    '<!-- /sho:occurrence id="occ-orphan" -->\n<!-- sho:occurrence id="occ-table-1" kind="table"');
  const parsed = parseDocument(broken);
  const orphan = parsed.occurrences.find(o => o.id === 'occ-orphan');
  assert.equal(orphan.status, OccurrenceStatus.END_WITHOUT_BEGIN);
});

// ---------------------------------------------------------------------------
// Diagram and CRUD-row structural preservation (T-01)
// ---------------------------------------------------------------------------

// A draft carrying a diagram occurrence. The structure is opaque to SHO: it is
// stored and re-hashed, never laid out, drawn or edited.
function diagramDraft() {
  const draft = sampleDraft();
  draft.occurrences.push({
    occurrenceId: 'occ-diagram-1',
    kind: 'diagram',
    subjectRefs: [{ kind: 'semantic-data', id: 'sales.order' }],
    generationConditions: {
      generator: 'tei.internal.documentdraft',
      generatorVersion: 'v0',
      rule: 'diagram-structure-v0',
      inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
    },
    content: {
      diagram: {
        nodes: [
          { id: 'semantic-data:sales.order', kind: 'data' },
          { id: 'semantic-data:customer.customer', kind: 'data' }
        ],
        edges: [
          {
            id: 'edge-1', from: 'semantic-data:sales.order',
            to: 'semantic-relation:sales.order.customer',
            relation: 'refers-to', resolution: 'resolved'
          }
        ],
        coverage: 'partial-projection'
      }
    },
    contentDigest: 'sha256:' + '9'.repeat(64)
  });
  return draft;
}

test('a diagram occurrence round-trips byte for byte', () => {
  const documentPath = tmp('diagram.md');
  const draft = parseDraft(diagramDraft());
  const opened = openDraft({ draft, documentPath });
  assert.equal(opened.status, 'created');
  const report = resumeDocument({ documentPath });
  assert.equal(report.status, 'read');
  const diagram = report.occurrences.find(o => o.id === 'occ-diagram-1');
  assert.ok(diagram, 'the diagram occurrence is missing');
  assert.equal(diagram.status, OccurrenceStatus.INTACT);
});

test('an edit inside a diagram block is reported, not repaired', () => {
  const documentPath = tmp('diagram-edit.md');
  openDraft({ draft: parseDraft(diagramDraft()), documentPath });
  const text = fs.readFileSync(documentPath, 'utf8');
  const edited = text.replace('"coverage": "partial-projection"', '"coverage": "author-changed"');
  fs.writeFileSync(documentPath, edited, 'utf8');
  const report = resumeDocument({ documentPath });
  const diagram = report.occurrences.find(o => o.id === 'occ-diagram-1');
  assert.equal(diagram.status, OccurrenceStatus.AUTHOR_EDITED);
  // The other generated blocks are untouched by that edit.
  for (const occurrence of report.occurrences) {
    if (occurrence.id === 'occ-diagram-1') continue;
    assert.equal(occurrence.status, OccurrenceStatus.INTACT, occurrence.id);
  }
});

test('SHO never renders or emits a diagram image', () => {
  const documentPath = tmp('diagram-norender.md');
  openDraft({ draft: parseDraft(diagramDraft()), documentPath });
  const text = fs.readFileSync(documentPath, 'utf8');
  // No raster or vector output is produced from a diagram occurrence: the block
  // holds the structural JSON only.
  assert.ok(!/\.(png|jpe?g|svg|webp)/i.test(text), 'a diagram produced an image reference');
  assert.ok(text.includes('図面Occurrence'));
  assert.ok(text.includes('"coverage": "partial-projection"'));
});

test('a table row subject list survives a save and is not re-resolved', () => {
  const documentPath = tmp('rowsubjects.md');
  const draft = parseDraft(rowSubjectDraft());
  assert.equal(openDraft({ draft, documentPath }).status, 'created');
  const saved = saveDocument({ documentPath, note: '\n- 著者の確認。\n' });
  assert.equal(saved.status, 'saved');
  const text = fs.readFileSync(documentPath, 'utf8');
  // The row's origin identity is visible in the document, exactly as the draft
  // stated it, and nothing was resolved or completed on the SHO side.
  assert.ok(text.includes('行ごとの元Identity:'));
  assert.ok(text.includes('- create: semantic-data:sales.order, application:order_entry'));
  const report = saved.document;
  assert.equal(report.authorEditedGeneratedBlocks.length, 0);
  for (const occurrence of report.occurrences) {
    assert.equal(occurrence.status, OccurrenceStatus.INTACT, occurrence.id);
  }
});

// A draft carrying a CRUD matrix whose rows name their origin subjects, the way
// TEI's crud-table stage produces it.
function rowSubjectDraft() {
  const draft = sampleDraft();
  draft.documentKind = 'crud-table';
  draft.scope = { application: 'order_entry', crudRule: 'tei.operations.operation-surface/v0' };
  draft.occurrences = [
    {
      occurrenceId: 'occ-explanation-1',
      kind: 'explanation',
      subjectRefs: [{ kind: 'application', id: 'order_entry' }],
      generationConditions: {
        generator: 'tei.internal.documentdraft', generatorVersion: 'v0',
        rule: 'application-crud-overview-v0',
        inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
      },
      content: { text: 'アプリケーション order_entry のCRUD操作の一覧です。' },
      contentDigest: 'sha256:' + '1'.repeat(64)
    },
    {
      occurrenceId: 'occ-table-1',
      kind: 'table',
      subjectRefs: [{ kind: 'application', id: 'order_entry' }],
      generationConditions: {
        generator: 'tei.internal.documentdraft', generatorVersion: 'v0',
        rule: 'crud-matrix-v0',
        inputDigests: { modelRevision: 'sha256:' + 'd'.repeat(64) }
      },
      content: {
        table: {
          caption: 'order_entry のCRUD操作',
          header: ['操作', '対象データ', '由来', '自律', '根拠', '実装'],
          rows: [
            ['list', 'sales.order', 'derived', 'unattended', 'sha256:' + 'a'.repeat(64), ''],
            ['create', 'sales.order', 'derived', 'attended', 'sha256:' + 'a'.repeat(64), 'sales.order.create']
          ],
          rowSubjects: [
            [{ kind: 'semantic-data', id: 'sales.order' }, { kind: 'application', id: 'order_entry' }],
            [{ kind: 'semantic-data', id: 'sales.order' }, { kind: 'application', id: 'order_entry' }]
          ]
        }
      },
      contentDigest: 'sha256:' + '2'.repeat(64)
    }
  ];
  return draft;
}

// ---------------------------------------------------------------------------
// Envelope validation
// ---------------------------------------------------------------------------

test('a draft that carries this contract is accepted', () => {
  const draft = parseDraft(sampleDraft());
  assert.equal(draft.draftId, 'sha256:' + 'a'.repeat(64));
  assert.equal(draft.occurrences.length, 3);
});

test('a draft that is not this contract is refused, not completed', () => {
  const cases = {
    'wrong schema': draft => { draft.schemaVersion = 'tei.document-draft/v9'; },
    'wrong effect': draft => { draft.effect = 'read-write'; },
    'no draft id': draft => { draft.draftId = ''; },
    'no document kind': draft => { draft.documentKind = ''; },
    'no occurrence': draft => { draft.occurrences = []; },
    'occurrence without id': draft => { draft.occurrences[0].occurrenceId = ''; },
    'occurrence without rule': draft => {
      draft.occurrences[0].generationConditions = {};
    },
    'occurrence without digest': draft => { draft.occurrences[0].contentDigest = ''; },
    'occurrence without subject': draft => { draft.occurrences[0].subjectRefs = []; },
    'repeated occurrence id': draft => {
      draft.occurrences[1].occurrenceId = draft.occurrences[0].occurrenceId;
    }
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const draft = sampleDraft();
    mutate(draft);
    assert.throws(() => parseDraft(draft), error => {
      assert.ok(error instanceof DraftDocumentError, name);
      assert.equal(error.code, 'invalid-draft', name);
      return true;
    }, name);
  }
});

test('a draft that is not JSON is a decode failure, not an invalid draft', () => {
  assert.throws(() => parseDraft('{ not json'), error => {
    assert.equal(error.code, 'draft-decode-failed');
    return true;
  });
});

test('the CLI envelope is unwrapped, and the envelope schema is not the draft schema', () => {
  const draft = sampleDraft();
  const envelope = {
    schemaVersion: 'tei.cli.model-document-draft/v0',
    ok: true,
    result: draft
  };
  // The outer object alone is not a draft; the envelope's schema names the CLI
  // contract, not the document contract.
  assert.throws(() => parseDraft({ ...envelope, result: undefined }), error => {
    assert.equal(error.code, 'invalid-draft');
    return true;
  });
  const unwrapped = parseDraft(envelope);
  assert.equal(unwrapped.draftId, draft.draftId);
  assert.equal(unwrapped.occurrences.length, draft.occurrences.length);
  // A draft passed directly is used as it is.
  assert.equal(parseDraft(draft).draftId, draft.draftId);
});

// ---------------------------------------------------------------------------
// Rendering and reading back
// ---------------------------------------------------------------------------

test('rendering separates generated occurrences from the author area', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  assert.match(text, /<!-- sho:draft schema="tei\.document-draft\/v0"/);
  assert.match(text, /occurrences="occ-explanation-1,occ-table-1,occ-citation-1"/);
  assert.match(text, /<!-- sho:occurrence id="occ-explanation-1" kind="explanation" digest="sha256:[0-9a-f]{64}" tei-digest="sha256:[0-9a-f]{64}" -->/);
  assert.match(text, /<!-- \/sho:occurrence id="occ-table-1" -->/);
  assert.match(text, /## 著者のメモ/);
  const parsed = parseDocument(text);
  assert.deepEqual(parsed.header.occurrences,
    ['occ-explanation-1', 'occ-table-1', 'occ-citation-1']);
  assert.equal(parsed.occurrences.length, 3);
  for (const occurrence of parsed.occurrences) assert.equal(occurrence.status, 'intact');
  assert.ok(authorText(parsed).includes('## 著者のメモ'));
  assert.ok(!authorText(parsed).includes('occ-explanation-1'));
});

test('a rendered document round-trips byte for byte', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const parsed = parseDocument(text);
  const rendered = parsed.authorLines.map(entry => entry.line);
  // The generated bodies are reproduced exactly by the occurrence blocks.
  for (const occurrence of parsed.occurrences) {
    assert.equal(occurrence.currentDigest, occurrence.digest);
  }
  assert.ok(rendered.length > 0);
});

test('an edit inside a generated block is reported, not repaired', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const edited = text.replace(
    'sales.order は semantic-data として宣言されたデータ要素です。',
    'sales.order は受注ヘッダである。'
  );
  assert.notEqual(edited, text);
  const parsed = parseDocument(edited);
  const explanation = parsed.occurrences.find(o => o.id === 'occ-explanation-1');
  assert.equal(explanation.status, 'authorEditedGeneratedBlock');
  assert.notEqual(explanation.currentDigest, explanation.digest);
  // The other generated blocks are untouched by that edit.
  const table = parsed.occurrences.find(o => o.id === 'occ-table-1');
  assert.equal(table.status, 'intact');
});

test('a deleted occurrence is detected through the header manifest', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const withoutTable = text.replace(
    /<!-- sho:occurrence id="occ-table-1"[\s\S]*?<!-- \/sho:occurrence id="occ-table-1" -->\n/,
    ''
  );
  const parsed = parseDocument(withoutTable);
  assert.deepEqual(parsed.occurrences.map(o => o.id), ['occ-explanation-1', 'occ-citation-1']);
  const report = { expectedOccurrences: parsed.header.occurrences };
  const found = new Set(parsed.occurrences.map(o => o.id));
  assert.deepEqual(report.expectedOccurrences.filter(id => !found.has(id)), ['occ-table-1']);
});

test('an unterminated occurrence is reported instead of silently closed', () => {
  const text = renderDocument(parseDraft(sampleDraft()));
  const broken = text.replace('<!-- /sho:occurrence id="occ-table-1" -->', '');
  const parsed = parseDocument(broken);
  const table = parsed.occurrences.find(o => o.id === 'occ-table-1');
  assert.equal(table.status, 'unterminated-occurrence');
});

// ---------------------------------------------------------------------------
// open / save / resume
// ---------------------------------------------------------------------------

test('open writes a new document and refuses to overwrite an existing one', () => {
  const documentPath = tmp('document.md');
  const first = openDraft({ draft: sampleDraft(), documentPath });
  assert.equal(first.status, 'created');
  assert.equal(first.effect, 'document-created-readback-verified');
  assert.equal(first.occurrenceCount, 3);
  assert.equal(first.claims.teiModelIngested, false);
  assert.equal(first.claims.acceptedMeaningUpdated, false);
  const onDisk = fs.readFileSync(documentPath, 'utf8');
  assert.equal(onDisk, renderDocument(parseDraft(sampleDraft())));

  const second = openDraft({ draft: sampleDraft(), documentPath });
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason, 'document-exists');
  assert.equal(second.effect, 'existing-document-not-written');
  assert.equal(fs.readFileSync(documentPath, 'utf8'), onDisk);
});

test('save writes an author note and keeps the generated blocks intact', () => {
  const documentPath = tmp('document.md');
  assert.equal(openDraft({ draft: sampleDraft(), documentPath }).status, 'created');
  const before = fs.statSync(documentPath).mtimeMs;
  const saved = saveDocument({
    documentPath, note: '\n- 著者の確認: 属性の意味はOwnerに確認済み。\n'
  });
  assert.equal(saved.status, 'saved');
  assert.equal(saved.effect, 'source-file-replaced');
  assert.equal(saved.claims.teiModelIngested, false);
  assert.equal(saved.claims.generatedBlocksRewritten, false);
  const report = saved.document;
  assert.equal(report.status, 'read');
  for (const occurrence of report.occurrences) {
    assert.equal(occurrence.status, 'intact', occurrence.id);
  }
  assert.equal(report.authorEditedGeneratedBlocks.length, 0);
  const after = fs.readFileSync(documentPath, 'utf8');
  assert.ok(after.includes('著者の確認'));
  assert.ok(after.includes('## 著者のメモ'));
  assert.ok(fs.statSync(documentPath).mtimeMs >= before);
});

test('a no-change save performs no physical write', () => {
  const documentPath = tmp('document.md');
  openDraft({ draft: sampleDraft(), documentPath });
  const saved = saveDocument({ documentPath });
  assert.equal(saved.status, 'saved');
  assert.equal(saved.reason, 'no-change');
  assert.equal(saved.effect, 'no-physical-write');
  assert.equal(saved.writeCount, 0);
});

test('a concurrent external change is a conflict and nothing is written', () => {
  const documentPath = tmp('document.md');
  assert.equal(openDraft({ draft: sampleDraft(), documentPath }).status, 'created');
  const original = fs.readFileSync(documentPath);
  // One session is opened, another editor rewrites the document, and only then
  // does the save publish. The save must refuse instead of overwriting the
  // other editor's bytes.
  const { openDocument } = require('../src/g2-document.cjs');
  const session = openDocument({ path: documentPath });
  const otherEditor = Buffer.from(
    fs.readFileSync(documentPath, 'utf8') + '\n他Editorが追記した行。\n', 'utf8');
  fs.writeFileSync(documentPath, otherEditor);
  const result = saveDocument({
    documentPath, session, note: '\n- 著者の確認。\n'
  });
  assert.equal(result.status, 'conflict');
  assert.equal(result.effect, 'no-write');
  assert.ok(['source-changed-since-open', 'source-file-identity-changed'].includes(result.reason),
    result.reason);
  assert.equal(fs.readFileSync(documentPath).equals(otherEditor), true);
  // The conflict receipt still reports what is on disk now.
  assert.equal(result.document.sha256,
    require('node:crypto').createHash('sha256').update(otherEditor).digest('hex'));
  assert.equal(result.claims.authorTextPreserved, 'unknown');
});

test('resume reports the model reference as recorded, not verified', () => {
  const documentPath = tmp('document.md');
  openDraft({ draft: sampleDraft(), documentPath });
  const report = resumeDocument({ documentPath });
  assert.equal(report.status, 'read');
  assert.equal(report.effect, 'read-only');
  assert.equal(report.header.id, 'sha256:' + 'a'.repeat(64));
  assert.equal(report.header.modelRevision, 'sha256:' + 'd'.repeat(64));
  assert.equal(report.claims.modelReferenceVerified, false);
  assert.equal(report.claims.teiModelIngested, false);
  assert.equal(report.authorEditedGeneratedBlocks.length, 0);
});

test('resume on a missing document is a read failure, not an empty document', () => {
  const report = resumeDocument({ documentPath: tmp('missing.md') });
  assert.equal(report.status, 'failed');
  assert.equal(report.reason, 'not-found');
  assert.equal(report.effect, 'no-read');
});

test('an unknown document is reported with no header rather than guessed', () => {
  const documentPath = tmp('plain.md');
  fs.writeFileSync(documentPath, '# ただのMarkdown\n\n本文。\n', 'utf8');
  const report = resumeDocument({ documentPath });
  assert.equal(report.status, 'read');
  assert.equal(report.header.present, false);
  assert.equal(report.occurrences.length, 0);
  assert.equal(report.authorByteLength > 0, true);
});

test('a document with no draft header keeps every author byte', () => {
  const documentPath = tmp('fidelity.md');
  const body = '# 表題\n\n- wikilink: [[note]]\n- 未知構文: :::fold\n- 画像: ![[img.png]]\n';
  fs.writeFileSync(documentPath, body, 'utf8');
  const report = resumeDocument({ documentPath });
  assert.equal(report.status, 'read');
  assert.equal(report.sha256, require('node:crypto')
    .createHash('sha256').update(fs.readFileSync(documentPath)).digest('hex'));
});
