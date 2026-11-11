#!/usr/bin/env node
'use strict';
// Temporary headless G1b/G1c entry, not yet a finalized public CLI contract.
const fs = require('node:fs');
const path = require('node:path');
const { inspectRaw, ReaderError, MAX_SOURCE_BYTES } =
  require('../src/g1b-reader.cjs');
const { receiveHandoff, writeHandoffReceipt, HandoffError } = require('../src/handoff_envelope.cjs');

const USAGE = [
  'Usage: node bin/sho-inspect.cjs inspect <local.md>',
  '       node bin/sho-inspect.cjs handoff <ticket.json> [--harness <name>] [--session <label>]',
  '                                            [--receipt-out <absolute-dir>]',
].join('\n');

function parseHandoffArgs(args) {
  const options = { harness: null, sessionLabel: null, receiptOut: null };
  const rest = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--harness' || arg === '--session' || arg === '--receipt-out') {
      const value = args[index + 1];
      if (typeof value !== 'string' || value.length === 0) {
        return { error: `usage`, message: `${arg} requires a non-empty value` };
      }
      if (arg === '--harness') options.harness = value;
      else if (arg === '--session') options.sessionLabel = value;
      else options.receiptOut = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--')) return { error: 'usage', message: `unknown option ${arg}` };
    rest.push(arg);
  }
  if (rest.length !== 1) return { error: 'usage', message: 'exactly one ticket path is required' };
  return { ticketPath: rest[0], options };
}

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
  if (args.length === 0 || (args[0] !== 'inspect' && args[0] !== 'handoff')) {
    process.stderr.write(JSON.stringify({ error: 'usage', message: USAGE }) + '\n');
    return 2;
  }
  if (args[0] === 'inspect') {
    if (args.length !== 2) {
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
  const parsed = parseHandoffArgs(args.slice(1));
  if (parsed.error !== undefined) {
    process.stderr.write(JSON.stringify({
      error: parsed.error, message: parsed.message + '\n' + USAGE
    }) + '\n');
    return 2;
  }
  try {
    const receipt = receiveHandoff(parsed.ticketPath, parsed.options);
    let receiptWrite = null;
    if (parsed.options.receiptOut !== null) {
      // An explicit request only. No receipt means no receipt file: a failed
      // receive throws above, and this branch is never reached.
      receiptWrite = writeHandoffReceipt(receipt, parsed.options.receiptOut);
    }
    const output = receiptWrite === null ? receipt : { ...receipt, receiptWrite };
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    return 0;
  } catch (error) {
    const code = error instanceof HandoffError ? error.code : 'handoff-read-failed';
    process.stderr.write(JSON.stringify({
      error: code, message: String(error && error.message || error)
    }) + '\n');
    return 2;
  }
}
process.exitCode = main(process.argv.slice(2));
