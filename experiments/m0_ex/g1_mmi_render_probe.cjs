'use strict';
// Test-only M0-G1a adapter: real MMI CLI is supplied by the caller, not bundled.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fixtureDir = path.resolve(__dirname, '../../plan/research/fixtures');
const names = ['RI-L0-01.md', 'RI-L0-02.md'];
const digests = ['8868469affb2844f03759b0ea4714dcd1b923342b9aa93f1faa2b3805106548a',
  '62000b4509ea42ec6f760adefabc4206ebe0217e57fb89700183d539867811c0'];
const expected = [['a', 'b', 'a', 'c', 'd'], ['md', 'angle', 'html']]
  .map(xs => xs.map(x => 'https://example.org/' + x));
function sha(x) { return crypto.createHash('sha256').update(x).digest('hex'); }
function anchors(html) {
  const found = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;
  for (const m of html.matchAll(re)) {
    const url = m[1] === undefined ? m[2] : m[1];
    if (url.startsWith('https://example.org/')) found.push(url);
  }
  return found;
}
function probe(command, cwd, identity) {
  const data = names.map((name, i) => {
    const raw = fs.readFileSync(path.join(fixtureDir, name));
    if (sha(raw) !== digests[i]) throw new Error('Changed fixture: ' + name);
    return raw;
  });
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g1-mmi-'));
  try {
    names.forEach((name, i) => fs.writeFileSync(path.join(workspace, name), data[i], { flag: 'wx' }));
    const cases = names.map((name, i) => {
      const source = path.join(workspace, name);
      const argv = command.slice(1).concat(['render', source, '--to', 'html', '--root', workspace]);
      const r = spawnSync(command[0], argv, { cwd, shell: false, windowsHide: true,
        encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
      const html = r.stdout || '';
      const actual = anchors(html);
      let after = null;
      try { after = fs.readFileSync(source); } catch (_) { /* unknown result */ }
      const unchanged = Boolean(after && after.equals(data[i]));
      const matches = JSON.stringify(actual) === JSON.stringify(expected[i]);
      return { name, sourceSha256: sha(data[i]), afterSha256: after ? sha(after) : null,
        cmd: command[0], argv, cwd, identityClaim: identity, exit: r.status, signal: r.signal,
        spawnError: r.error ? String(r.error) : null,
        stderrExcerpt: (r.stderr || '').slice(0, 1000), htmlSha256: sha(html),
        expectedHrefs: expected[i], actualHrefs: actual, sourceUnmodified: unchanged,
        pass: r.status === 0 && !r.error && matches && unchanged };
    });
    const extra = fs.readdirSync(workspace).filter(x => !names.includes(x));
    return { kind: 'test-only G1 MMI HTML render', result: cases.every(x => x.pass) && extra.length === 0 ? 'pass' : 'fail',
      identityClaim: identity, extraWorkspaceFiles: extra, cases,
      notProven: ['MMI consumed-byte E2', 'Network/child-process egress', 'SHO Editor/Reader',
        'MMI C-01/T2', 'Browser DOM', 'PDF, source meaning or delivery qualification'] };
  } finally { fs.rmSync(workspace, { recursive: true, force: true }); }
}
function fakeSelfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g1-mock-'));
  const fake = path.join(tmp, 'fake.cjs');
  const source = [
    'const fs=require("fs");const path=require("path");',
    'const at=process.argv.indexOf("render");if(at<0)process.exit(7);',
    'const p=process.argv[at+1];if(process.env.FAKE_MODE==="fail")process.exit(8);',
    'if(process.env.FAKE_MODE==="mutate")fs.appendFileSync(p,"changed");',
    'let xs=path.basename(p)==="RI-L0-01.md"?["a","b","a","c","d"]:["md","angle","html"];',
    'if(process.env.FAKE_MODE==="missing")xs.pop();',
    'process.stdout.write(xs.map(x=>"<a href=\\"https://example.org/"+x+"\\">link</a>").join(""));'
  ].join('\n');
  try {
    fs.writeFileSync(fake, source);
    const command = [process.execPath, fake];
    for (const [mode, want] of [['', 'pass'], ['missing', 'fail'], ['fail', 'fail'], ['mutate', 'fail']]) {
      if (mode) process.env.FAKE_MODE = mode; else delete process.env.FAKE_MODE;
      const r = probe(command, tmp, 'FAKE-backend-ONLY');
      assert.equal(r.result, want, mode);
      assert.equal(r.cases.length, 2);
      if (mode === 'mutate') assert(r.cases.every(c => !c.sourceUnmodified));
      if (mode === 'missing') assert(r.cases.every(c => c.exit === 0 && !c.pass));
    }
    process.stdout.write('PASS: 4 mock-only harness checks; real MMI was NOT RUN\n');
  } finally { delete process.env.FAKE_MODE; fs.rmSync(tmp, { recursive: true, force: true }); }
}
if (require.main === module) {
  try {
    if (process.argv[2] === '--self-test') fakeSelfTest();
    else {
      const argv = process.argv.slice(2), pivot = argv.indexOf('--');
      if (pivot < 0 || pivot < 4 || argv[0] !== '--cwd' || argv[2] !== '--identity' || !argv[pivot + 1])
        throw new Error('Usage: node g1_mmi_render_probe.cjs --cwd <mmi dir> --identity <checked revision> -- <cmd> <prefix-args>');
      const output = probe(argv.slice(pivot + 1), path.resolve(argv[1]), argv[3]);
      process.stdout.write(JSON.stringify(output, null, 2) + '\n');
      if (output.result !== 'pass') process.exitCode = 1;
    }
  } catch (e) { process.stderr.write('G1 setup failure: ' + String(e) + '\n'); process.exitCode = 2; }
}
module.exports = { anchors, probe };
