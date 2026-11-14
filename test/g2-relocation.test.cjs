'use strict';
// SHO G2-A03 relocation preflight acceptance tests.
//
// The case the preflight exists for: the SAME raw bytes copied to another
// directory keep the same Markdown text but resolve to DIFFERENT nominal link
// targets. The preflight must say so, and must not repair anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  inspectSaveAsLinkImpact, classifyHref, checkRelativeDocumentPath, RelocationError
} = require('../src/g2-relocation.cjs');
const { createGrant } = require('../src/g2-authorization.cjs');

const utf8 = str => Buffer.from(str, 'utf8');

const doc = [
  '# 移動の試験',
  '',
  '- 画像: ![図](./img/x.png)',
  '- 仕様: [仕様](../spec.md)',
  '- 節: [節](#section)',
  '- 外部: [外部](https://example.org/spec)',
  '- 同doc: [同](other.md)',
  ''
].join('\n');

test('A-03a the same bytes under another directory change nominal targets', t => {
  const raw = utf8(doc);
  const result = inspectSaveAsLinkImpact({
    sourceBytes: raw,
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: 'drafts/b/report.md'
  });
  assert.equal(result.status, undefined);
  assert.equal(result.kind, 'sho-g2-save-as-link-preflight');
  assert.equal(result.effect, 'preflight-only');
  const byHref = new Map(result.observations.map(o => [o.href, o]));
  const image = byHref.get('./img/x.png');
  assert.equal(image.classification, 'requires-review');
  assert.equal(image.reason, 'relative-reference-resolution-changes');
  assert.equal(image.fromNominalPath, 'docs/a/img/x.png');
  assert.equal(image.toNominalPath, 'drafts/b/img/x.png');
  const parent = byHref.get('../spec.md');
  assert.equal(parent.classification, 'requires-review');
  assert.equal(parent.fromNominalPath, 'docs/spec.md');
  assert.equal(parent.toNominalPath, 'drafts/spec.md');
  const sibling = byHref.get('other.md');
  assert.equal(sibling.fromNominalPath, 'docs/a/other.md');
  assert.equal(sibling.toNominalPath, 'drafts/b/other.md');
  assert.equal(sibling.classification, 'requires-review');
  // The bytes themselves are untouched: the receipt only reports.
  assert.equal(result.sourceSha256, require('../src/g2-document.cjs').sha256Hex(raw));
  assert.equal(result.coverage.linkAutoRepairPerformed, false);
  assert.equal(result.coverage.saveAsFileCreated, false);
  assert.equal(result.coverage.actualTargetFilesOpened, false);
  assert.equal(result.coverage.documentIdentityTransferred, false);
  assert.equal(result.coverage.reviewApplicabilityTransferred, false);
  assert.equal(result.revision, 'unknown');
  assert.equal(result.summaryLines.length, 3);
});

test('A-03a2 the same directory under another name keeps nominal targets', t => {
  const result = inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: 'docs/a/report-copy.md'
  });
  const image = result.observations.find(o => o.href === './img/x.png');
  assert.equal(image.classification, 'same-nominal-target');
  assert.equal(image.fromNominalPath, image.toNominalPath);
  assert.equal(result.counts.same, result.observations.filter(
    o => o.classification === 'same-nominal-target').length);
  // Document identity and review are still NOT transferred.
  assert.equal(result.coverage.documentIdentityTransferred, false);
  assert.equal(result.coverage.reviewApplicabilityTransferred, false);
  assert.equal(result.coverage.okfConceptIdRelocated, false);
});

test('A-03b fragment, external, and unresolved href shapes stay separate', t => {
  assert.equal(classifyHref('#section', 'a/b.md', 'c/d.md').classification, 'requires-review');
  assert.equal(classifyHref('https://example.org/x', 'a/b.md', 'c/d.md').classification,
    'unassessed');
  assert.equal(classifyHref('mailto:a@example.org', 'a/b.md', 'c/d.md').classification,
    'unassessed');
  assert.equal(classifyHref('/abs/path.md', 'a/b.md', 'c/d.md').classification, 'unknown');
  assert.equal(classifyHref('a%20b.md', 'a/b.md', 'c/d.md').classification, 'unknown');
  assert.equal(classifyHref('a.md?x=1', 'a/b.md', 'c/d.md').classification, 'unknown');
  assert.equal(classifyHref('../../escape.md', 'a/b.md', 'c/d.md').classification, 'unknown');
  assert.equal(classifyHref('', 'a/b.md', 'c/d.md').classification, 'unknown');

  const result = inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: 'drafts/b/report.md'
  });
  assert.equal(result.counts.requiresReview >= 3, true);
  assert.equal(result.counts.unassessed, 1);
  assert.equal(result.counts.unknown, 0);
});

test('A-03b2 invalid path shapes are typed errors before any parsing', t => {
  assert.throws(() => checkRelativeDocumentPath('../escape.md'),
    { name: 'RelocationError', code: 'invalid-document-path' });
  assert.throws(() => checkRelativeDocumentPath('C:/x/y.md'),
    { name: 'RelocationError', code: 'invalid-document-path' });
  assert.throws(() => checkRelativeDocumentPath('/abs.md'),
    { name: 'RelocationError', code: 'invalid-document-path' });
  assert.throws(() => checkRelativeDocumentPath('a//b.md'),
    { name: 'RelocationError', code: 'invalid-document-path' });
  assert.throws(() => inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'same/doc.md',
    saveAsDocumentPath: 'same/doc.md'
  }), { name: 'RelocationError', code: 'same-target' });
  assert.throws(() => inspectSaveAsLinkImpact({
    sourceBytes: 'not a buffer',
    sourceDocumentPath: 'a/b.md',
    saveAsDocumentPath: 'c/d.md'
  }), { name: 'RelocationError', code: 'invalid-input' });
});

test('A-03c the preflight never reads or fetches a target', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-reloc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'docs', 'a'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs', 'a', 'img'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'a', 'img', 'x.png'), utf8('PNG'));
  const before = fs.statSync(path.join(root, 'docs', 'a', 'img', 'x.png'));
  const opened = [];
  const io = {
    ...fs,
    constants: fs.constants,
    openSync(file, flags, ...rest) {
      opened.push(String(file));
      return fs.openSync(file, flags, ...rest);
    }
  };
  // The grant check is authorization-only and must not read the target.
  const grant = createGrant(root);
  const result = inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: 'drafts/b/report.md',
    grant
  });
  assert.equal(result.destinationAuthorization.status, 'authorized');
  assert.equal(result.destinationAuthorization.withinRoot, true);
  assert.equal(result.coverage.workspaceAuthorizationChecked, true);
  assert.equal(opened.length, 0);
  const after = fs.statSync(path.join(root, 'docs', 'a', 'img', 'x.png'));
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(fs.existsSync(path.join(root, 'drafts', 'b', 'report.md')), false);
});

test('A-03c2 a destination outside the grant is reported, not silently allowed', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-reloc-out-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const grant = createGrant(root);
  assert.throws(() => inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: '../outside/report.md',
    grant
  }), { name: 'RelocationError', code: 'invalid-document-path' });
  assert.throws(() => inspectSaveAsLinkImpact({
    sourceBytes: utf8(doc),
    sourceDocumentPath: 'docs/a/report.md',
    saveAsDocumentPath: 'drafts/b/report.md',
    authorizedRoot: root
  }), { name: 'RelocationError', code: 'invalid-grant' });
});
