'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  inspectSaveAsLinkImpact, classifyHref
} = require('./relocation.cjs');

const raw = Buffer.from(
  '# 試験文書\n' +
  '[図](./img/x.png)\n' +
  '[仕様](../spec.md)\n' +
  '[外部](https://example.org/a)\n' +
  '[節](#part)\n' +
  '<a href="./unparsed.html">raw HTML</a>\n' +
  '![[internal-asset]]\n', 'utf8');
const arg = (sourceDocumentPath='docs/a/report.md',
             saveAsDocumentPath='drafts/b/report.md',
             sourceBytes=raw) => ({
  sourceBytes, sourceDocumentPath, saveAsDocumentPath
});
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

test('SAS-01: same raw bytes, two distinct local targets after Save As', () => {
  const copy = Buffer.from(raw);
  const r = inspectSaveAsLinkImpact(arg());
  assert.equal(r.status, 'save-as-link-preflight-only');
  assert.equal(r.sourceSha256, sha(copy));
  assert.equal(r.rawByteLength, copy.length);
  assert.equal(r.linkOccurrenceCountWithinParserScope, 4);
  assert.deepEqual(r.observations.slice(0, 2).map(x => [
    x.classification, x.fromNominalPath, x.toNominalPath
  ]), [
    ['requires-review', 'docs/a/img/x.png', 'drafts/b/img/x.png'],
    ['requires-review', 'docs/spec.md', 'drafts/spec.md']
  ]);
  assert.deepEqual(raw, copy);
  assert.equal(r.coverage.actualTargetFilesOpened, false);
  assert.equal(r.coverage.saveAsFileCreated, false);
});
test('SAS-02: same directory but different document name keeps nominal links', () => {
  const r = inspectSaveAsLinkImpact(
    arg('docs/a/report.md', 'docs/a/report-v2.md'));
  assert.equal(r.observations[0].classification, 'same-nominal-target');
  assert.equal(r.observations[1].classification, 'same-nominal-target');
  assert.equal(r.coverage.sourceOrReviewIdentityTransferred, false);
});
test('SAS-03: network href is not fetched or claimed to be local', () => {
  const r = inspectSaveAsLinkImpact(arg());
  assert.equal(r.observations[2].classification, 'unassessed');
  assert.equal(r.observations[2].reason,
    'external-or-scheme-reference-not-fetched');
  assert.equal(r.coverage.externalSourcesAcquired, false);
});
test('SAS-04: document-local anchor now refers to another document', () => {
  const r = inspectSaveAsLinkImpact(arg());
  assert.equal(r.observations[3].classification, 'requires-review');
  assert.equal(r.observations[3].reason,
    'document-local-fragment-now-refers-to-new-document');
});
test('SAS-05: raw HTML and custom wiki embeds remain out of grammar scope', () => {
  const r = inspectSaveAsLinkImpact(arg());
  assert.equal(r.linkOccurrenceCountWithinParserScope, 4);
  assert.equal(r.coverage.allDocumentReferencesEnumerated, false);
  assert.equal(r.coverage.imageAndNonLinkGrammarEnumerated, false);
});
test('SAS-06: duplicate relative URLs are not merged into one occurrence', () => {
  const two = Buffer.from('[A](../spec.md)\n[B](../spec.md)\n');
  const r = inspectSaveAsLinkImpact(arg('docs/a/r.md','drafts/b/r.md',two));
  assert.equal(r.linkOccurrenceCountWithinParserScope, 2);
  assert.deepEqual(r.observations.map(x => x.ordinal), [1, 2]);
  assert.deepEqual(r.observations.map(x => x.classification),
    ['requires-review', 'requires-review']);
});
test('SAS-07: outside-root nominal target is unknown, not authorized', () => {
  const r = inspectSaveAsLinkImpact(arg('docs/a/r.md','drafts/b/r.md',
    Buffer.from('[secret](../../../secret.md)')));
  assert.equal(r.observations[0].classification, 'unknown');
  assert.equal(r.observations[0].reason, 'nominal-reference-outside-root');
  assert.equal(r.coverage.workspaceAuthorizationChecked, false);
});
test('SAS-08: percent, query and absolute references require a resolver', () => {
  for (const href of ['./%E6%97%A5.md','./a.md?rev=1','/root/asset.md']) {
    const r = classifyHref(href, 'docs/a/r.md','drafts/b/r.md');
    assert.equal(r.classification, 'unknown', href);
  }
});
test('SAS-09: unnormalized/absolute/same-path Save As is refused', () => {
  const tests = [
    arg('/tmp/a.md','drafts/b/r.md'),
    arg('docs/a/../b.md','drafts/b/r.md'),
    arg('docs/a/r.md','../escaped/r.md'),
    arg('docs/a/r.md','docs/a/r.md'),
    arg('C:\\secret.md','docs/a/r.md')
  ];
  for (const input of tests) {
    assert.throws(() => inspectSaveAsLinkImpact(input));
  }
});
test('SAS-10: success with no scoped links is not a reference-closure claim', () => {
  const r = inspectSaveAsLinkImpact(arg('docs/a/r.md','drafts/b/r.md',
    Buffer.from('# No links\n')));
  assert.equal(r.linkOccurrenceCountWithinParserScope, 0);
  assert.equal(r.observations.length, 0);
  assert.equal(r.coverage.allDocumentReferencesEnumerated, false);
  assert.equal(r.sourceRevision, 'unknown');
});
test('SAS-11: raw content and exact Parser profile remain observable', () => {
  const r = inspectSaveAsLinkImpact(arg());
  assert.equal(r.parser.package, 'markdown-it');
  assert.equal(r.parser.exactVersion, '14.3.3');
  assert.match(r.parser.grammarScope, /link_open/);
  assert.equal(r.coverage.sourceReadPerformedByThisHelper, false);
  assert.equal(r.coverage.sourceWriterInvoked, false);
});
