#!/usr/bin/env node
'use strict';
// Test-only orchestrator for the minimal TEI → SHO document draft round trip:
//
//   real `tei model document-draft` on a synthetic Workspace
//     → real SHO draft consumer (open → save → resume)
//     → real `tei model document-reconcile`.
//
// It runs both real product entry points against ONE ephemeral directory. No
// network, no model write, no source-document overwrite, no meaning acceptance.
// A failed attempt keeps the directory for inspection.
//
// This is the local counterpart of the CI round trip: it proves the attempt can
// run end to end on one machine. The CI job is the evidence that the pinned pair
// still works; this runner is what a developer runs by hand.
//
// Usage:
//   node scripts/tei-sho-draft-roundtrip-p0.cjs --tei <absolute-path-to-tei-checkout> [--keep]
//
// The TEI checkout must be a git repository whose root is the checkout passed
// in, and its tracked files must be clean, so a synthetic checkout cannot be
// mistaken for the real product.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const shoRoot = path.resolve(__dirname, '..');
const sha256Hex = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// The synthetic Workspace this attempt uses. It contains no customer data and
// does not touch reference/workspace.
const WORKSPACE_FILES = {
  'tei.workspace.yaml':
    'workspace: tei_sho_roundtrip\nformatVersion: 1\nsources:\n  - semantic\n  - applications\n  - databases\n',
  'semantic/sales/order.tei': `namespace sales

data Order {
    attribute orderId type std.text
    attribute customerId type std.text
    attribute status type std.text
    relation customer to customer.customer one
}
`,
  'semantic/customer/customer.tei': `namespace customer

data Customer {
    attribute customerId type std.text
    attribute name type std.text
}
`,
  'semantic/sales/crud.tei': `namespace sales

capability sales.order.create {
    input order sales.order
    output sales.order
    effect create sales.order
}
`,
  'applications/order-entry/application.tei': `application order_entry {
    uses semantic sales

    database sales {
        target sales_core
        access read-write
    }
}
`,
  'databases/sales-core/database.tei':
    'database sales_core {\n    kind relational\n    ownership managed-here\n    uses semantic sales\n}\n',
  'databases/sales-core/persistence/order.tei': `persist sales_core.order {
    database sales_core
    semantic sales.order
    table public.orders
    column sales.order.order_id -> order_id storage varchar required
    column sales.order.customer_id -> customer_id storage varchar required

    primary-key sales.order.order_id
}
`
};

// The claims the receipt must keep false. A local round trip proves the attempt
// ran; it does not ingest a model, update Accepted Meaning, or accept anything.
const RECEIPT_CLAIMS = {
  teiModelIngested: false,
  acceptedMeaningUpdated: false,
  referencesResolved: false,
  ownerAcceptance: false,
  productE2E: false
};

const NOT_RUN = [
  'TEI Studio からの実組込み',
  'Owner による意味受理',
  '*.tei.md の TEI 側取込み（Parser 未束綝）',
  'Storage version fence / 3-way merge',
  '外部公開・二次配布'
];

const args = process.argv.slice(2);
const keepIndex = args.indexOf('--keep');
const keep = keepIndex >= 0;
const teiIndex = args.indexOf('--tei');
const rawTeiPath = teiIndex >= 0 ? args[teiIndex + 1] : undefined;
const shoHeadIndex = args.indexOf('--sho-head');
const shoHeadArg = shoHeadIndex >= 0 ? args[shoHeadIndex + 1] : undefined;
const positional = keep ? args.filter((_, index) => index !== keepIndex) : args;
// The grammar is exactly one --tei with an absolute path, an optional --sho-head
// for a checkout that is not a git repository (a CI tarball), and an optional
// --keep. A missing value is a usage failure, not a run against a guessed path.
const shoHeadRequested = shoHeadIndex >= 0;
if (positional.length < 2 || positional[0] !== '--tei' || teiIndex < 0 ||
    typeof rawTeiPath !== 'string' || rawTeiPath.length === 0 ||
    !path.isAbsolute(rawTeiPath) ||
    (shoHeadRequested && (typeof shoHeadArg !== 'string' || shoHeadArg.length === 0))) {
  process.stderr.write(
    'Usage: node scripts/tei-sho-draft-roundtrip-p0.cjs --tei <absolute-path-to-TEI-checkout> [--sho-head <sha>] [--keep]\n'
  );
  process.exitCode = 2;
} else {
  try {
    main(rawTeiPath, shoHeadArg);
  } catch (error) {
    process.stderr.write('TEI→SHO draft round-trip FAIL: ' +
      String(error && error.message || error) + '\n');
    process.exitCode = 1;
  }
}

function execute(program, argv, cwd, extraEnv = {}) {
  const child = spawnSync(program, argv, {
    cwd, env: { ...process.env, ...extraEnv }, encoding: 'utf8',
    timeout: 300_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true
  });
  if (child.error || child.status !== 0) {
    throw new Error('Child command failed (' + path.basename(program) + ', exit ' +
      child.status + '): ' + String(child.error || child.stderr || child.stdout).slice(-2400));
  }
  return child.stdout;
}

function headAndClean(dir) {
  const head = execute('git', ['rev-parse', 'HEAD'], dir).trim();
  const status = execute('git', ['status', '--porcelain', '--untracked-files=no'], dir);
  if (status.trim().length !== 0) {
    throw new Error('Tracked files are modified in ' + dir + '; cannot qualify an exact input');
  }
  return head;
}

function main(rawTei, shoHeadArg) {
  const tei = fs.realpathSync(rawTei);
  if (!fs.statSync(tei).isDirectory()) throw new Error('TEI checkout is not a directory');
  if (!fs.existsSync(path.join(tei, 'cmd', 'tei'))) {
    throw new Error('TEI checkout lacks cmd/tei; pass the repository root');
  }
  const goMod = fs.readFileSync(path.join(tei, 'go.mod'), 'utf8');
  if (!/^module tei$/m.test(goMod)) throw new Error('TEI checkout go.mod is not this module');
  const teiHead = headAndClean(tei);
  // The SHO side is normally this checkout, whose HEAD and cleanliness are both
  // verified. A CI job extracts a tarball instead, which has no git metadata, so
  // the caller pins the SHA it asked for and the workflow asserts it against the
  // tarball URL. A tarball without a pin is refused rather than recorded as an
  // unknown identity.
  const shoIsGitRepository = fs.existsSync(path.join(shoRoot, '.git'));
  let shoHead;
  let shoWorktreeClean;
  if (shoIsGitRepository) {
    shoHead = headAndClean(shoRoot);
    shoWorktreeClean = true;
  } else {
    if (typeof shoHeadArg !== 'string' || shoHeadArg.length === 0) {
      throw new Error('The SHO directory is not a git repository; pass --sho-head to pin the identity');
    }
    shoHead = shoHeadArg;
    shoWorktreeClean = null;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tei-sho-draft-'));
  let completed = false;
  try {
    // ---- 1. Synthetic Workspace on disk --------------------------------
    const workspace = path.join(tmp, 'workspace');
    for (const [relative, body] of Object.entries(WORKSPACE_FILES)) {
      const target = path.join(workspace, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body, 'utf8');
    }
    const orderBefore = sha256Hex(
      fs.readFileSync(path.join(workspace, 'semantic', 'sales', 'order.tei')));

    // ---- 2. Real TEI CLI: element draft --------------------------------
    const binary = path.join(tmp, process.platform === 'win32' ? 'tei.exe' : 'tei');
    execute('go', ['build', '-o', binary, './cmd/tei'], tei, {
      GOMODCACHE: process.env.GOMODCACHE || '',
      GOPATH: process.env.GOPATH || '',
      GOCACHE: process.env.GOCACHE || '',
      GOTMPDIR: process.env.GOTMPDIR || os.tmpdir()
    });
    const elementRaw = execute(binary, [
      'model', 'document-draft', '-workspace', workspace,
      '-subject-kind', 'semantic-data', '-subject-id', 'sales.order',
      '-relation-id', 'sales.order.customer'
    ], tmp);
    const elementEnvelope = JSON.parse(elementRaw);
    if (!elementEnvelope.ok || !elementEnvelope.result) {
      throw new Error('TEI document-draft did not answer a draft: ' + elementRaw.slice(0, 800));
    }
    if (elementEnvelope.result.documentKind !== 'element-explanation') {
      throw new Error('Unexpected document kind: ' + elementEnvelope.result.documentKind);
    }
    fs.writeFileSync(path.join(tmp, 'element-draft.json'), elementRaw, 'utf8');

    // ---- 3. Real TEI CLI: CRUD draft -----------------------------------
    const crudRaw = execute(binary, [
      'model', 'document-draft', '-workspace', workspace,
      '-document-kind', 'crud-table', '-application', 'order_entry'
    ], tmp);
    const crudEnvelope = JSON.parse(crudRaw);
    if (!crudEnvelope.ok || !crudEnvelope.result ||
        crudEnvelope.result.documentKind !== 'crud-table') {
      throw new Error('TEI crud-table draft did not answer a draft: ' + crudRaw.slice(0, 800));
    }
    fs.writeFileSync(path.join(tmp, 'crud-draft.json'), crudRaw, 'utf8');

    // ---- 4. Real SHO CLI: open / save / resume -------------------------
    const sho = process.execPath;
    const shoDoc = path.join(shoRoot, 'bin', 'sho-doc.cjs');
    const elementDoc = path.join(tmp, 'element.md');
    const crudDoc = path.join(tmp, 'crud.md');
    const openReceipts = [];
    for (const [draft, document] of [
      ['element-draft.json', elementDoc], ['crud-draft.json', crudDoc]
    ]) {
      const out = execute(sho, [
        shoDoc, 'open', path.join(tmp, draft), document
      ], shoRoot);
      const receipt = JSON.parse(out);
      if (receipt.status !== 'created') {
        throw new Error('SHO open did not create the document: ' + out.slice(0, 800));
      }
      openReceipts.push(receipt);
      // A save with an author note must not touch the generated blocks.
      const saved = JSON.parse(execute(sho, [
        shoDoc, 'save', document, '--note', '\n- 著者の確認メモ。\n'
      ], shoRoot));
      if (saved.status !== 'saved') {
        throw new Error('SHO save did not succeed: ' + JSON.stringify(saved).slice(0, 800));
      }
      if (saved.claims.teiModelIngested !== false ||
          saved.claims.acceptedMeaningUpdated !== false) {
        throw new Error('A save receipt claimed model ingestion or meaning update');
      }
      const report = JSON.parse(execute(sho, [shoDoc, 'resume', document], shoRoot));
      if (report.status !== 'read') throw new Error('SHO resume did not read the document');
      for (const occurrence of report.occurrences) {
        if (occurrence.status !== 'intact') {
          throw new Error('Occurrence ' + occurrence.id + ' is ' + occurrence.status +
            ' after an author note; a generated block was rewritten');
        }
      }
    }

    // ---- 5. Real TEI CLI: reconcile before a model change ---------------
    const beforeReconcile = JSON.parse(execute(binary, [
      'model', 'document-reconcile', '-workspace', workspace,
      '-draft', path.join(tmp, 'crud-draft.json')
    ], tmp));
    if (!beforeReconcile.ok || beforeReconcile.result.modelReference.status !== 'current') {
      throw new Error('Reconcile did not report current before a change: ' +
        JSON.stringify(beforeReconcile).slice(0, 800));
    }
    if (beforeReconcile.result.needsReconfirmation.length !== 0) {
      throw new Error('An unchanged model produced reconfirmation items');
    }

    // ---- 6. Negative: model change moves only what it affects ----------
    const persistencePath = path.join(
      workspace, 'databases', 'sales-core', 'persistence', 'order.tei');
    const originalPersistence = fs.readFileSync(persistencePath, 'utf8');
    fs.writeFileSync(
      persistencePath,
      originalPersistence.replace('table public.orders', 'table public.orders_v2'),
      'utf8');
    const afterReconcile = JSON.parse(execute(binary, [
      'model', 'document-reconcile', '-workspace', workspace,
      '-draft', path.join(tmp, 'crud-draft.json')
    ], tmp));
    if (!afterReconcile.ok ||
        afterReconcile.result.modelReference.status !== 'stale') {
      throw new Error('A changed model did not report stale: ' +
        JSON.stringify(afterReconcile).slice(0, 800));
    }
    const statuses = {};
    for (const occurrence of afterReconcile.result.occurrences) {
      statuses[occurrence.occurrenceId] = occurrence.status;
    }
    if (statuses['occ-table-1'] !== 'content-changed') {
      throw new Error('The CRUD matrix did not report a content change: ' +
        JSON.stringify(statuses));
    }
    if (afterReconcile.result.needsReconfirmation.length === 0) {
      throw new Error('A changed model produced nothing to reconfirm');
    }
    // The saved document is untouched by the model change: its generated blocks
    // are still what SHO wrote, and the author note survives.
    const resumed = JSON.parse(execute(sho, [shoDoc, 'resume', crudDoc], shoRoot));
    for (const occurrence of resumed.occurrences) {
      if (occurrence.status !== 'intact') {
        throw new Error('Occurrence ' + occurrence.id + ' changed after a model change');
      }
    }
    if (!fs.readFileSync(crudDoc, 'utf8').includes('著者の確認メモ')) {
      throw new Error('The author note was lost');
    }
    // The stored draft file is not rewritten by the reconciliation.
    if (sha256Hex(fs.readFileSync(path.join(tmp, 'crud-draft.json'))) !==
        sha256Hex(Buffer.from(crudRaw, 'utf8'))) {
      throw new Error('Reconcile rewrote the stored draft');
    }

    // ---- 7. The Workspace source the draft read from is unchanged -------
    if (sha256Hex(fs.readFileSync(
      path.join(workspace, 'semantic', 'sales', 'order.tei'))) !== orderBefore) {
      throw new Error('The round trip modified the semantic source');
    }

    const receipt = {
      kind: 'sho-tei-draft-roundtrip-receipt',
      teiHead,
      shoHead,
      shoCheckoutIsGitRepository: shoIsGitRepository,
      shoWorktreeClean,
      teiBinarySha256: sha256Hex(fs.readFileSync(binary)),
      checks: {
        teiElementDraftProduced: true,
        teiCRUDDraftProduced: true,
        shoOpenCreatedDocument: openReceipts.length === 2,
        shoSaveWithAuthorNote: true,
        shoResumeAllOccurrencesIntact: true,
        saveClaimedNoModelIngestion: true,
        reconcileCurrentBeforeChange: true,
        reconcileStaleAfterChange: true,
        matrixReportedContentChange: true,
        authorNoteSurvivedModelChange: true,
        storedDraftNotRewritten: true,
        semanticSourceUnchanged: true
      },
      claims: RECEIPT_CLAIMS,
      notRun: NOT_RUN
    };
    completed = true;
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    if (completed && !keep) {
      fs.rmSync(tmp, { recursive: true, force: true });
    } else if (!completed) {
      process.stderr.write('Attempt directory kept for inspection: ' + tmp + '\n');
    } else {
      process.stderr.write('Attempt directory kept (--keep): ' + tmp + '\n');
    }
  }
}
