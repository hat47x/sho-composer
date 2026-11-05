#!/usr/bin/env node
'use strict';
// Temporary headless G1b entry, not yet a finalized public CLI contract.
const fs = require('node:fs');
const path = require('node:path');
const { inspectRaw, ReaderError } = require('../src/g1b-reader.cjs');

function main(args) {
  if (args.length !== 2 || args[0] !== 'inspect') {
    process.stderr.write(JSON.stringify({
      error: 'usage', message: 'Usage: node bin/sho-inspect.cjs inspect <local.md>'
    }) + '\n');
    return 2;
  }
  const absolute = path.resolve(args[1]);
  try {
    const raw = fs.readFileSync(absolute);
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
