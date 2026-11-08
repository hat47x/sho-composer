#!/usr/bin/env node
'use strict';
// Temporary headless G1b entry, not yet a finalized public CLI contract.
const fs = require('node:fs');
const path = require('node:path');
const { inspectRaw, ReaderError, MAX_SOURCE_BYTES } =
  require('../src/g1b-reader.cjs');

// Bound memory before reading: the 2MiB check inside inspectRaw alone would
// occur only after readFileSync had already allocated the whole file.
function readBoundedRegularFile(filename) {
  // On POSIX, opening an untrusted FIFO with plain 'r' can block before
  // fstat can reject it. Nonblocking open lets us inspect the descriptor.
  // Windows keeps its previous flags; named-pipe handling needs its own gate.
  const flags = process.platform === 'win32' ? 'r' :
    (fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const fd = fs.openSync(filename, flags);
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new ReaderError('unsupported-input-type', 'Expected a regular file');
    }
    const buffer = Buffer.allocUnsafe(MAX_SOURCE_BYTES + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = fs.readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > MAX_SOURCE_BYTES) {
      throw new ReaderError('input-too-large',
        'Input exceeds ' + MAX_SOURCE_BYTES + ' bytes');
    }
    return buffer.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}

function main(args) {
  if (args.length !== 2 || args[0] !== 'inspect') {
    process.stderr.write(JSON.stringify({
      error: 'usage', message: 'Usage: node bin/sho-inspect.cjs inspect <local.md>'
    }) + '\n');
    return 2;
  }
  const absolute = path.resolve(args[1]);
  try {
    const raw = readBoundedRegularFile(absolute);
    const result = inspectRaw(raw, { requestedPath: absolute });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (error) {
    const code = error instanceof ReaderError ? error.code :
      (error.code === 'ENOENT' ? 'not-found' :
      (error.code === 'EACCES' || error.code === 'EPERM' ? 'permission-denied' :
        'read-failed'));
    process.stderr.write(JSON.stringify({
      error: code, message: String(error && error.message || error)
    }) + '\n');
    return 2;
  }
}
process.exitCode = main(process.argv.slice(2));
