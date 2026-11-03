'use strict';
// Independent test-only Node markdown-it parity probe; not SHO/MMI product code.
// Run after installing pinned markdown-it@14.3.3 in this directory:
//   node experiments/m0_ex/probe_node_markdown_it.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const MarkdownIt = require('markdown-it');

const root = path.resolve(__dirname, '../..');
const input1 = fs.readFileSync(path.join(root, 'plan/research/fixtures/RI-L0-01.md'), 'utf8');
const input2 = fs.readFileSync(path.join(root, 'plan/research/fixtures/RI-L0-02.md'), 'utf8');
const expected = JSON.parse(fs.readFileSync(
  path.join(root, 'plan/research/fixtures/RI-L0-01.expected.json'), 'utf8'
));

function inspect(src, preset = 'commonmark', opts = {}) {
  const md = new MarkdownIt(preset, opts);
  const stack = [];
  const links = [];
  for (const token of md.parse(src, {})) {
    if (token.type === 'list_item_open') stack.push(token.map[0] + 1);
    else if (token.type === 'list_item_close') stack.pop();
    else if (token.type === 'inline') {
      const kids = token.children || [];
      for (let i = 0; i < kids.length; i++) {
        if (kids[i].type !== 'link_open') continue;
        const text = [];
        for (let j = i + 1; j < kids.length && kids[j].type !== 'link_close'; j++) {
          if (kids[j].type === 'text' || kids[j].type === 'code_inline') text.push(kids[j].content);
        }
        links.push({
          href: kids[i].attrGet('href'),
          label: text.join(''),
          blockLine: token.map ? token.map[0] + 1 : null,
          listItemLine: stack.at(-1) || null,
          parentListItemLine: stack.length > 1 ? stack.at(-2) : null
        });
      }
    }
  }
  return { links, html: md.render(src) };
}

let checks = 0;
function check(name, fn) {
  fn(); checks++;
  console.log('PASS ' + name);
}
const a = inspect(input1);
check('L0-01 independent expected occurrence order and hrefs', () => {
  assert.equal(a.links.length, 5);
  assert.equal(new Set(a.links.map(x => x.href)).size, 4);
  assert.deepEqual(a.links.map(x => x.href),
    expected.linkOccurrences.map(x => x.resolvedHref));
  assert.deepEqual(a.links.map(x => x.label),
    expected.linkOccurrences.map(x => x.label));
  assert.deepEqual(a.links.map(x => x.blockLine),
    expected.linkOccurrences.map(x => x.line));
});
check('L0-01 nested Link versus document list-item containment', () => {
  assert.equal(a.links[1].parentListItemLine, 4);
  assert.equal(a.links[0].parentListItemLine, 3);
  assert.equal(a.links[3].listItemLine, a.links[4].listItemLine);
});
check('L0-01 code fence and undefined reference are not links', () => {
  assert(!a.links.some(x => x.href.includes('/fake')));
  assert(!a.links.some(x => x.href.includes('/other-b')));
});
check('L0-01 remote reference definition changes the resolved href', () => {
  const changed = input1.replace('[paper-b]: https://example.org/b ',
    '[paper-b]: https://example.org/new-b ');
  assert.equal(inspect(changed).links[1].href, 'https://example.org/new-b');
  assert.equal(a.links[1].href, 'https://example.org/b');
});
check('L0-01 reindent changes ancestry but not href sequence', () => {
  const changed = input1.replace('    - [補足B]', '  - [補足B]');
  const b = inspect(changed);
  assert.deepEqual(a.links.map(x => x.href), b.links.map(x => x.href));
  assert.equal(b.links[1].parentListItemLine, 3);
});
check('L0-02 declared grammar only indexes two Markdown links', () => {
  const b = inspect(input2);
  assert.deepEqual(b.links.map(x => x.href), [
    'https://example.org/md', 'https://example.org/angle'
  ]);
});
check('L0-02 renderer profile alters HTML anchors without altering grammar links', () => {
  const common = inspect(input2, 'commonmark', {html:true, linkify:false});
  const safe = inspect(input2, 'default', {html:false, linkify:false});
  assert.equal(common.links.length, 2);
  assert.equal(safe.links.length, 2);
  assert.equal((common.html.match(/<a href=/g)||[]).length, 3);
  assert.equal((safe.html.match(/<a href=/g)||[]).length, 2);
});
check('equivalent index does not imply equivalent original source bytes', () => {
  const crlf = '# Index\r\n- [A](https://example.org/a)\r\n';
  const lf = '# Index\n- [A](https://example.org/a)\n';
  assert.deepEqual(inspect(crlf).links, inspect(lf).links);
  assert.notEqual(Buffer.from(crlf).toString('hex'), Buffer.from(lf).toString('hex'));
});
console.log(JSON.stringify({
  status: 'PASS',
  scope: 'independent Node markdown-it test-only parser; NOT SHO/MMI product',
  nodeVersion: process.versions.node,
  parserVersion: require('markdown-it/package.json').version,
  checks
}));
