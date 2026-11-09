'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sha256, MAX_SOURCE_BYTES } = require('../g2_byte_patch/plan.cjs');
const { createWorkingCopy, readRegularBounded } = require('./writer.cjs');
const fixture = fs.readFileSync(path.resolve(
  __dirname, '../../plan/research/fixtures/RI-L0-01.md'));
const utf8 = s => Buffer.from(s, 'utf8');
function setup(t, raw = fixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-w1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'original.md');
  const output = path.join(root, 'new-working-copy.md');
  fs.writeFileSync(source, raw);
  return { root, source, output };
}
function request(source, output, raw, oldText, newText, overrides = {}) {
  const old = utf8(oldText);
  const at = raw.indexOf(old);
  assert(at >= 0, 'Independent fixture must contain requested fragment');
  return {
    sourcePath: source, workingCopyPath: output, baseSha256: sha256(raw),
    startByte: at, endByte: at + old.length,
    expectedBytes: old, replacementBytes: utf8(newText), ...overrides
  };
}
test('W01 true disk Reader→explicit byte patch→exclusive file→reread→Reader', t => {
  const { source, output, root } = setup(t);
  const cli = path.resolve(__dirname, '../../bin/sho-inspect.cjs');
  const before = spawnSync(process.execPath, [cli, 'inspect', source], { encoding: 'utf8' });
  assert.equal(before.status, 0, before.stderr);
  const sourceIndex = JSON.parse(before.stdout);
  assert.equal(sourceIndex.source.sha256, sha256(fixture));
  assert.equal(sourceIndex.linkOccurrenceCount, 5);
  const old = '別の観点から再掲', newer = '別の観点から追記';
  const receipt = createWorkingCopy(request(source, output, fixture, old, newer));
  const expected = utf8(fixture.toString('utf8').replace(old, newer));
  assert.deepEqual(fs.readFileSync(output), expected);
  assert.deepEqual(fs.readFileSync(source), fixture);
  assert.equal(receipt.status, 'working-copy-readback-verified');
  assert.equal(receipt.effect, 'output-created-readback-verified');
  assert.equal(receipt.candidateSha256, sha256(expected));
  assert.deepEqual(fs.readdirSync(root).sort(), ['new-working-copy.md', 'original.md']);
  const after = spawnSync(process.execPath, [cli, 'inspect', output], { encoding: 'utf8' });
  assert.equal(after.status, 0, after.stderr);
  const outputIndex = JSON.parse(after.stdout);
  assert.equal(outputIndex.source.sha256, sha256(expected));
  assert.deepEqual(outputIndex.linkOccurrences.map(x => x.href),
    sourceIndex.linkOccurrences.map(x => x.href));
  assert.deepEqual(outputIndex.linkOccurrences.map(x => x.parentListItemStartLine),
    sourceIndex.linkOccurrences.map(x => x.parentListItemStartLine));
  assert.equal(receipt.sourceRevision, 'unknown');
});
test('W02 duplicate identical source fragments: only explicit second byte span changed', t => {
  const raw = utf8('- [A](x) and [A](x)\r\n');
  const { source, output } = setup(t, raw);
  const fragment = utf8('[A](x)');
  const first = raw.indexOf(fragment), second = raw.indexOf(fragment, first + 1);
  const r = createWorkingCopy({
    sourcePath: source, workingCopyPath: output, baseSha256: sha256(raw),
    startByte: second, endByte: second + fragment.length,
    expectedBytes: fragment, replacementBytes: utf8('[B](y)')
  });
  assert.equal(r.status, 'working-copy-readback-verified');
  assert.deepEqual(fs.readFileSync(output), utf8('- [A](x) and [B](y)\r\n'));
  assert.deepEqual(fs.readFileSync(source), raw);
});
test('W03 no-op edit still publishes a NEW explicit working copy; not product Save', t => {
  const { source, output } = setup(t);
  const r = createWorkingCopy(request(source, output, fixture, '重みの定義', '重みの定義'));
  assert.equal(r.status, 'working-copy-readback-verified');
  assert.equal(r.candidateChanged, false);
  assert(fs.existsSync(output));
  assert.deepEqual(fs.readFileSync(output), fixture);
  assert.deepEqual(fs.readFileSync(source), fixture);
});
test('W04 stale SHA blocks output creation before opening destination', t => {
  const { source, output } = setup(t);
  const req = request(source, output, fixture, '別の観点から再掲', '変更');
  assert.throws(() => createWorkingCopy({
    ...req, baseSha256: sha256(utf8('other')) }), { code: 'stale-base' });
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(fs.readFileSync(source), fixture);
});
test('W05 existing output never overwritten (including when expected bytes match)', t => {
  const { source, output } = setup(t);
  fs.writeFileSync(output, utf8('protected existing destination'));
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更'));
  assert.equal(receipt.status, 'rejected');
  assert.equal(receipt.reason, 'output-exists');
  assert.equal(receipt.effect, 'existing-output-not-written');
  assert.equal(fs.readFileSync(output, 'utf8'), 'protected existing destination');
});
test('W06 same source/output path does not overwrite the source', t => {
  const { source } = setup(t);
  const receipt = createWorkingCopy(request(
    source, source, fixture, '別の観点から再掲', '変更'));
  assert.equal(receipt.reason, 'output-exists');
  assert.deepEqual(fs.readFileSync(source), fixture);
});
test('W07 post-open disk failure preserves partial file and requires reconciliation', t => {
  const { source, output } = setup(t);
  let writes = 0;
  const injectedIo = {
    ...fs,
    writeSync(fd, buffer, offset, length, position) {
      writes += 1;
      if (writes === 1) {
        return fs.writeSync(fd, buffer, offset, Math.min(length, 11), position);
      }
      const error = new Error('injected partial write failure');
      error.code = 'EIO';
      throw error;
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更',
    { io: injectedIo }));
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.effect, 'output-may-exist-or-be-partial');
  assert.equal(receipt.errorCode, 'EIO');
  assert.equal(fs.readFileSync(output).length, 11);
  assert.deepEqual(fs.readFileSync(source), fixture);
  // No deletion, auto-retry or "failed => no file effect" assertion.
});
test('W08 output readback error after close: file exists but qualification is unknown', t => {
  const { source, output } = setup(t);
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === output && typeof flags === 'number') {
        const e = new Error('injected readback failure'); e.code = 'EIO'; throw e;
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'io-failed-after-output-open');
  assert(fs.existsSync(output));
  assert.equal(fs.readFileSync(output).length > 0, true);
});
test('W09 source change after candidate output: output exists but no safe adoption', t => {
  const { source, output } = setup(t);
  let sourceOpenCount = 0;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === source && typeof flags === 'number') {
        sourceOpenCount += 1;
        if (sourceOpenCount === 2) fs.writeFileSync(source, utf8('concurrent changed source'));
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(sourceOpenCount, 2);
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'source-changed-after-read');
  assert.equal(receipt.effect, 'output-created-readback-verified');
  assert(fs.existsSync(output));
  assert.equal(fs.readFileSync(source, 'utf8'), 'concurrent changed source');
});
test('W10 source final reread fails: output remains for inspection', t => {
  const { source, output } = setup(t);
  let count = 0;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === source) {
        count++;
        if (count === 2) {
          const e = new Error('injected source recheck failure');
          e.code = 'EIO'; throw e;
        }
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.errorCode, 'EIO');
  assert(fs.existsSync(output));
});
test('W11 invalid UTF-8 fragment split rejected before creating file', t => {
  const raw = utf8('🐻a');
  const { source, output } = setup(t, raw);
  assert.throws(() => createWorkingCopy({
    sourcePath: source, workingCopyPath: output, baseSha256: sha256(raw),
    startByte: 1, endByte: 4,
    expectedBytes: raw.subarray(1, 4), replacementBytes: utf8('x')
  }), { code: 'invalid-utf8' });
  assert.equal(fs.existsSync(output), false);
});
test('W12 raw input size is bounded BEFORE any candidate output file is opened', t => {
  const raw = Buffer.alloc(MAX_SOURCE_BYTES + 1, 0x61);
  const { source, output } = setup(t, raw);
  assert.throws(() => createWorkingCopy({
    sourcePath: source, workingCopyPath: output, baseSha256: sha256(raw),
    startByte: 0, endByte: 1,
    expectedBytes: utf8('a'), replacementBytes: utf8('b')
  }), { code: 'input-too-large' });
  assert.equal(fs.existsSync(output), false);
});
test('W13 uncreated parent path cannot be treated as a clean no-effect receipt', t => {
  const { source, root } = setup(t);
  const output = path.join(root, 'nonexistent-parent', 'output.md');
  const r = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更'));
  assert.equal(r.status, 'indeterminate');
  assert.equal(r.reason, 'output-open-failed');
  assert.equal(r.effect, 'output-creation-not-confirmed');
  assert.equal(fs.existsSync(output), false);
});
test('W14 writerless FIFO is rejected without waiting for writer on POSIX', {
  skip: process.platform === 'win32'
}, t => {
  const { root, output } = setup(t);
  const source = path.join(root, 'input.pipe');
  const p = spawnSync('mkfifo', [source], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.throws(() => readRegularBounded(source), { code: 'unsupported-input-type' });
  assert.equal(fs.existsSync(output), false);
});

test('W15 equal-byte source path replacement must not silently retain identity qualification', t => {
  const { source, output, root } = setup(t);
  const previous = path.join(root, 'previous-inode.md');
  const initiallyOpened = fs.statSync(source);
  let sourceOpens = 0;
  let replacementStat = null;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === source && typeof flags === 'number') {
        sourceOpens++;
        if (sourceOpens === 2) {
          // Previous source remains a separate file, while the requested
          // path now names a different regular file with identical bytes.
          fs.renameSync(source, previous);
          fs.copyFileSync(previous, source);
          replacementStat = fs.statSync(source);
        }
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更',
    { io }));
  assert.equal(sourceOpens, 2);
  assert.deepEqual(fs.readFileSync(source), fixture);
  assert.deepEqual(fs.readFileSync(previous), fixture);
  assert(fs.existsSync(output));
  const distinguishable = Number.isSafeInteger(initiallyOpened.ino) &&
    Number.isSafeInteger(replacementStat.ino) &&
    initiallyOpened.ino > 0 && replacementStat.ino > 0 &&
    (initiallyOpened.dev !== replacementStat.dev ||
     initiallyOpened.ino !== replacementStat.ino);
  if (!distinguishable) {
    t.skip('This filesystem does not expose distinguishable stable dev/ino for this case');
    return;
  }
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'source-file-identity-changed');
  assert.equal(receipt.effect, 'output-created-readback-verified');
  // This is a detectable path replacement, not a general OS-level CAS.
});
test('W16 A-B-A rewrite on same opened source identity remains unknown', t => {
  const { source, output } = setup(t);
  let sourceOpens = 0;
  let transientWasDifferent = false;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === source && typeof flags === 'number') {
        sourceOpens++;
        if (sourceOpens === 2) {
          fs.writeFileSync(source, utf8('transient B data'));
          transientWasDifferent = !fs.readFileSync(source).equals(fixture);
          fs.writeFileSync(source, fixture);
        }
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(sourceOpens, 2);
  assert.equal(transientWasDifferent, true);
  assert.deepEqual(fs.readFileSync(source), fixture);
  assert.equal(receipt.status, 'working-copy-readback-verified');
  assert.equal(receipt.sourceRevision, 'unknown');
  assert.equal(receipt.effect, 'output-created-readback-verified');
  // This test proves the historical ABA blind spot. Even fstat+hash
  // of current files does not establish continuous Source version.
});
test('W17 changed output between close and readback yields reconciliation', t => {
  const { source, output } = setup(t);
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === output && typeof flags === 'number') {
        fs.writeFileSync(output, utf8('late output tampering'));
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'readback-mismatch');
  assert.equal(receipt.effect, 'output-created-or-modified');
  assert.equal(fs.readFileSync(output, 'utf8'), 'late output tampering');
  assert.deepEqual(fs.readFileSync(source), fixture);
});

test('W18 identical output bytes after output path is rebound still require reconciliation', t => {
  const { source, output, root } = setup(t);
  const oldOutput = path.join(root, 'old-output-with-same-bytes.md');
  let tamperedAtOpen = false;
  let beforeStat, afterStat;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === output && typeof flags === 'number') {
        beforeStat = fs.statSync(output);
        fs.renameSync(output, oldOutput);
        fs.copyFileSync(oldOutput, output);
        afterStat = fs.statSync(output);
        tamperedAtOpen = true;
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(tamperedAtOpen, true);
  assert(fs.existsSync(output));
  assert(fs.existsSync(oldOutput));
  assert.deepEqual(fs.readFileSync(output), fs.readFileSync(oldOutput));
  assert.deepEqual(fs.readFileSync(source), fixture);
  const comparable = Number.isSafeInteger(beforeStat.ino) &&
    Number.isSafeInteger(afterStat.ino) && beforeStat.ino > 0 &&
    afterStat.ino > 0 &&
    (beforeStat.ino !== afterStat.ino || beforeStat.dev !== afterStat.dev);
  if (!comparable) {
    t.skip('No distinguishable file identity from this filesystem');
    return;
  }
  assert.equal(receipt.status, 'needs-reconciliation');
  assert.equal(receipt.reason, 'output-file-identity-changed');
  assert.equal(receipt.effect, 'output-created-or-rebound');
});
test('W19 output A-B-A between close and readback remains historically unknown', t => {
  const { source, output } = setup(t);
  let rewritePerformed = false;
  const io = {
    ...fs,
    openSync(file, flags) {
      if (file === output && typeof flags === 'number') {
        const original = fs.readFileSync(output);
        fs.writeFileSync(output, utf8('temporary different bytes'));
        assert.notDeepEqual(fs.readFileSync(output), original);
        fs.writeFileSync(output, original);
        rewritePerformed = true;
      }
      return fs.openSync(file, flags);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(rewritePerformed, true);
  assert.equal(receipt.status, 'working-copy-readback-verified');
  assert.equal(receipt.sourceRevision, 'unknown');
  assert.deepEqual(fs.readFileSync(source), fixture);
  // Output identical bytes and same observed file identity cannot disprove ABA.
});
test('W20 unavailable output file identity is explicitly marked unknown', t => {
  const { source, output } = setup(t);
  let outputFd = null;
  const io = {
    ...fs,
    openSync(file, flags) {
      const fd = fs.openSync(file, flags);
      if (file === output) outputFd = fd;
      return fd;
    },
    fstatSync(fd) {
      const stat = fs.fstatSync(fd);
      // Preserve Stats.isFile() and all prototype methods while simulating
      // an unavailable inode. Spreading Stats drops methods and would test
      // the mock rather than the intended unknown-identity behavior.
      if (fd === outputFd) stat.ino = 0;
      return stat;
    },
    closeSync(fd) {
      if (fd === outputFd) outputFd = null;
      return fs.closeSync(fd);
    }
  };
  const receipt = createWorkingCopy(request(
    source, output, fixture, '別の観点から再掲', '変更', { io }));
  assert.equal(receipt.status, 'working-copy-readback-verified');
  assert.equal(receipt.outputIdentityComparison, 'unknown');
  assert(fs.existsSync(output));
  assert.deepEqual(fs.readFileSync(source), fixture);
  // Byte readback success != a durable File identity or publication receipt.
});
