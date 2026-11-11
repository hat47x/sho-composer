'use strict';
// TEST-ONLY preload for the authoring CLI (`node --require`).
//
// Purpose: give the CLI the same fault-injection seam the library tests use,
// WITHOUT adding a test hook to the shipped product code. The child process
// patches the `node:fs` module object that bin/sho-edit.cjs and
// src/g2-document.cjs later require, so every open/read/write/rename of that
// run is observable and injectable.
//
// It activates only when SHO_TEST_HOOK is set. Never load it in production.
//
//   SHO_TEST_HOOK=conflict-content   external editor rewrites the document
//                                    between the CLI's open and its save
//                                    preflight re-read
//   SHO_TEST_HOOK=conflict-identity  the document path is rebound to a
//                                    different regular file with identical
//                                    bytes at the same moment
//   SHO_TEST_HOOK=partial-write      the candidate write fails after a few
//                                    bytes (EIO)
//   SHO_TEST_HOOK=rename-fail        the publish rename fails (EACCES)
//
// SHO_TEST_TARGET must be the absolute document path under test.

const fs = require('node:fs');
const path = require('node:path');

const mode = process.env.SHO_TEST_HOOK;
const target = process.env.SHO_TEST_TARGET ? path.resolve(process.env.SHO_TEST_TARGET) : null;

if (!mode || !target) {
  // Inactive preload: nothing is patched.
} else {
  const state = { documentOpens: 0, candidateWrites: 0, candidateFd: undefined };
  let injecting = false;

  const originalOpenSync = fs.openSync;
  const originalWriteSync = fs.writeSync;
  const originalRenameSync = fs.renameSync;

  function injectExternalContentChange() {
    injecting = true;
    try {
      // A second editor rewrites the document on disk.
      fs.writeFileSync(target, Buffer.from('外部エディターによる同時変更\n', 'utf8'));
    } finally {
      injecting = false;
    }
  }

  function injectIdentityRebind() {
    injecting = true;
    try {
      const previous = target + '.previous-inode';
      fs.renameSync(target, previous);
      // Same bytes, a different regular file, the same requested path.
      fs.copyFileSync(previous, target);
      // A marker so the test can tell "the injection never fired" apart from
      // "the injection fired and the CLI still saved".
      fs.writeFileSync(target + '.hook-fired', Buffer.from('identity-rebind', 'utf8'));
    } finally {
      injecting = false;
    }
  }

  fs.openSync = function patchedOpenSync(file, flags, ...rest) {
    const resolved = path.resolve(String(file));
    if (!injecting && resolved === target && typeof flags === 'number') {
      state.documentOpens += 1;
      // The CLI opens the document once, then save() re-opens it as a
      // preflight. The second open is the last safe observation point.
      if (state.documentOpens === 2) {
        if (mode === 'conflict-content') injectExternalContentChange();
        if (mode === 'conflict-identity') injectIdentityRebind();
      }
    }
    const fd = originalOpenSync.call(fs, file, flags, ...rest);
    if (String(file).includes('.sho-tmp-')) state.candidateFd = fd;
    return fd;
  };

  fs.writeSync = function patchedWriteSync(fd, buffer, offset, length, position) {
    if (fd !== state.candidateFd) {
      return originalWriteSync.call(fs, fd, buffer, offset, length, position);
    }
    state.candidateWrites += 1;
    if (mode === 'partial-write') {
      if (state.candidateWrites === 1) {
        return originalWriteSync.call(fs, fd, buffer, offset, Math.min(length, 11), position);
      }
      const error = new Error('injected partial write failure');
      error.code = 'EIO';
      throw error;
    }
    return originalWriteSync.call(fs, fd, buffer, offset, length, position);
  };

  fs.renameSync = function patchedRenameSync(from, to) {
    if (mode === 'rename-fail' && String(from).includes('.sho-tmp-')) {
      const error = new Error('injected publish rename failure');
      error.code = 'EACCES';
      throw error;
    }
    return originalRenameSync.call(fs, from, to);
  };
}
