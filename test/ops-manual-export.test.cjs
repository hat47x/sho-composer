'use strict';
// The operation-manual exporter, tested against one runbook copy.
//
// The fixture under test/fixtures is a copy of the command lines of the real
// SHO authoring walkthrough. The real walkthrough is executed by
// test/runbook.test.cjs; this copy is not executed. The test fixes the format
// contract TEI's `tei operations-manual` reads: frontmatter keys, the
// `tei-ops-step` fence, the four table columns, and the derivation rule that
// one step comes from the last mapped command of each section.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const shoRoot = path.resolve(__dirname, '..');
const EXPORTER = path.join(shoRoot, 'bin', 'sho-ops-manual-export.cjs');
const EDIT = path.join(shoRoot, 'bin', 'sho-edit.cjs');
const RUNBOOK = path.join(shoRoot, 'test', 'fixtures', 'sho-walkthrough-runbook.md');

const run = args => spawnSync(process.execPath, [EXPORTER, ...args], { encoding: 'utf8', windowsHide: true });

// stepRows returns the action cells of every exported step row.
function stepRows(manual) {
  const rows = [];
  const lines = manual.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('| ') || line === '| step id | action | expect | note |' ||
        line === '| --- | --- | --- | --- |') continue;
    const cells = line.slice(1, -1).split('|').map(cell => cell.trim());
    if (cells.length !== 4) assert.fail('step row has ' + cells.length + ' columns: ' + line);
    rows.push({ stepId: cells[0], action: cells[1], expect: cells[2], note: cells[3] });
  }
  return rows;
}

// procedureTitles returns the `##` titles the exporter wrote.
function procedureTitles(manual) {
  return manual.split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3));
}

test('OMX01 exports one step per section with the expected action kind', () => {
  const result = run([RUNBOOK, '--verified-at', '2026-12-05']);
  assert.equal(result.status, 0, String(result.stderr));
  const manual = result.stdout;
  assert.ok(manual.startsWith('---\nmanual: sho-authoring-walkthrough\n'), 'frontmatter must name the manual');
  assert.ok(manual.includes('status: exported'), 'the manual names its provenance, not a review state');
  assert.ok(!manual.includes('verified-by:'), 'the exporter records no verification claim');
  assert.ok(manual.includes('verified-at: 2026-12-05'), 'the caller date must be carried verbatim');
  assert.ok(!manual.includes('\napplication:'), 'SHO steps are not a TEI Application, so no application is invented');
  assert.equal(procedureTitles(manual).length, 8, 'the eight command-bearing sections are exported');
  assert.ok(!manual.includes('この手順が保証しないこと'), 'a section with no command is not exported');

  const rows = stepRows(manual);
  assert.deepEqual(rows.map(row => row.action), [
    'manual:sho-doc-open',
    'screen:sho-edit-regions',
    'ui:sho-edit-display',
    'screen:sho-edit-resolve',
    'manual:sho-edit-apply-key',
    'manual:sho-doc-resume',
    'manual:tei-model-document-reconcile',
    'job:sho-edit-recover'
  ], 'each section resolves to the action of its last mapped command');
  for (const row of rows) {
    assert.equal(row.expect, '-');
    assert.equal(row.note, '-');
    assert.match(row.stepId, /^[a-z][a-z0-9_-]*$/);
  }
});

test('OMX02 the same input and flags produce the same bytes', () => {
  const first = run([RUNBOOK, '--verified-at', '2026-12-05']);
  const second = run([RUNBOOK, '--verified-at', '2026-12-05']);
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.equal(first.stdout, second.stdout, 'a checked-in export must be comparable byte for byte');
});

test('OMX03 --out writes the same content it would print', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-ops-manual-'));
  try {
    const outPath = path.join(work, 'sho.ops.md');
    const printed = run([RUNBOOK, '--verified-at', '2026-12-05']);
    const written = run([RUNBOOK, '--verified-at', '2026-12-05', '--out', outPath]);
    assert.equal(printed.status, 0, String(printed.stderr));
    assert.equal(written.status, 0, String(written.stderr));
    assert.equal(printed.stdout, fs.readFileSync(outPath, 'utf8'));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('OMX04 usage and input failures are distinguished from success', () => {
  const missing = run([]);
  assert.equal(missing.status, 2, 'a missing runbook path is a usage problem');
  assert.match(missing.stderr, /usage:/);
  const unknown = run([RUNBOOK, '--nope']);
  assert.equal(unknown.status, 2);
  const noValue = run([RUNBOOK, '--verified-at']);
  assert.equal(noValue.status, 2, 'a flag without a value is a usage problem');
  const absent = run([path.join(shoRoot, 'test', 'fixtures', 'absent.md')]);
  assert.equal(absent.status, 5, 'an unreadable path is an IO problem');
  const empty = run([path.join(shoRoot, 'test', 'fixtures', 'absent.md'), '--verified-at', '2026-12-05']);
  assert.equal(empty.status, 5);
});

test('OMX05 an input with no command section is refused, not exported empty', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-ops-manual-empty-'));
  try {
    const input = path.join(work, 'runbook.md');
    fs.writeFileSync(input, '# 手順\n\n## 説明\n\n文だけ。\n', 'utf8');
    const result = run([input]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /invalid-input:/);
    assert.equal(result.stdout, '', 'a refused export writes no manual');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// The receipt maps the exported manual bytes to the runbook bytes read. Its
// two digests are the identity mapping a SHO document revision and TEI's
// artifactDigest can be compared through.
test('OMX06 --receipt maps the manual digest to the runbook digest', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-ops-manual-receipt-'));
  try {
    const receiptPath = path.join(work, 'receipt.json');
    const result = run([RUNBOOK, '--verified-at', '2026-12-05', '--receipt', receiptPath]);
    assert.equal(result.status, 0, String(result.stderr));
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.schemaVersion, 'sho.ops-manual.export-receipt/v1');
    assert.equal(receipt.manual, 'sho-authoring-walkthrough');
    assert.equal(receipt.producedBy, 'sho-ops-manual-exporter');
    assert.equal(receipt.verifiedAt, '2026-12-05');
    const digest = bytes => 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(receipt.manualDigest, digest(Buffer.from(result.stdout, 'utf8')),
      'the manual digest must be the digest of the bytes the command printed');
    assert.equal(receipt.runbookDigest, digest(fs.readFileSync(RUNBOOK)),
      'the runbook digest must be the digest of the input bytes');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('OMX07 the receipt is deterministic and fits --out', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-ops-manual-receipt-out-'));
  try {
    const outPath = path.join(work, 'manual.ops.md');
    const receiptA = path.join(work, 'a.json');
    const receiptB = path.join(work, 'b.json');
    const first = run([RUNBOOK, '--verified-at', '2026-12-05', '--out', outPath, '--receipt', receiptA]);
    const second = run([RUNBOOK, '--verified-at', '2026-12-05', '--out', outPath, '--receipt', receiptB]);
    assert.equal(first.status, 0, String(first.stderr));
    assert.equal(second.status, 0, String(second.stderr));
    assert.equal(fs.readFileSync(receiptA, 'utf8'), fs.readFileSync(receiptB, 'utf8'));
    const receipt = JSON.parse(fs.readFileSync(receiptA, 'utf8'));
    const digest = bytes => 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(receipt.manualDigest, digest(fs.readFileSync(outPath)));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('OMX08 an unwritable receipt path is an IO failure, not a success', () => {
  const dir = os.tmpdir();
  const result = run([RUNBOOK, '--receipt', dir]);
  assert.equal(result.status, 5, String(result.stderr));
  assert.match(result.stderr, /io:/);
});

// The identity mapping is verified against SHO's own document profile: the
// digest the SHO editor reports for a saved document is the digest the
// exporter's receipt names as runbookDigest.
test('OMX09 the receipt runbookDigest is the SHO document source digest', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-ops-manual-identity-'));
  try {
    const documentPath = path.join(work, 'runbook.md');
    fs.copyFileSync(RUNBOOK, documentPath);
    const opened = spawnSync(process.execPath, [EDIT, 'open', documentPath], { encoding: 'utf8', windowsHide: true });
    assert.equal(opened.status, 0, String(opened.stderr));
    const profile = JSON.parse(opened.stdout);
    assert.equal(profile.kind, 'sho-g2-document-profile');
    const diskDigest = profile.disk.sha256;
    assert.match(diskDigest, /^[0-9a-f]{64}$/);
    const receiptPath = path.join(work, 'receipt.json');
    const exported = run([documentPath, '--verified-at', '2026-12-05', '--receipt', receiptPath]);
    assert.equal(exported.status, 0, String(exported.stderr));
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.runbookDigest, 'sha256:' + diskDigest,
      'the exporter must digest the same bytes the SHO document profile read');
    const digest = bytes => 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(receipt.manualDigest, digest(Buffer.from(exported.stdout, 'utf8')));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// OMX10 the export names its projection loss: sections without a mapped
// command are counted on stderr, not silently dropped.
test('OMX10 the export names the sections it does not export', () => {
  const result = run([RUNBOOK]);
  assert.equal(result.status, 0, String(result.stderr));
  // The fixture has 10 '##' sections; 8 name a SHO/TEI command and are exported,
  // 2 explain limitations and are not. The note names the loss either way.
  assert.match(result.stderr, /note: 2 of 10 sections name no SHO\/TEI command/,
    'the unmapped sections must be named, not dropped silently');
});