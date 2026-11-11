'use strict';
// SHO G2-A01 authorization: the authorized workspace root ("Grant" in the
// ticket text) that a save may publish into.
//
// This is NOT an OS permission model, ACL check, sandbox or capability store.
// It is the narrow, explicit check the Writer needs before it opens a temp
// candidate: does the resolved real path of the intended document still live
// inside the root the caller named, and is it still the same resolved target
// that was watched when the document was opened?
//
// The check only ever REFUSES. It never widens what the OS allows.

const fs = require('node:fs');
const path = require('node:path');

class AuthorizationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AuthorizationError';
    this.code = code;
  }
}

function resolveRoot(root) {
  if (typeof root !== 'string' || !root) {
    throw new AuthorizationError('invalid-root', 'An authorized root path is required');
  }
  const absolute = path.resolve(root);
  let real;
  try {
    real = fs.realpathSync(absolute);
  } catch (error) {
    throw new AuthorizationError(
      error.code === 'ENOENT' ? 'root-not-found' : 'root-resolve-failed',
      'Authorized root cannot be resolved: ' + String(error.message || error)
    );
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch (error) {
    throw new AuthorizationError('root-resolve-failed', String(error.message || error));
  }
  if (!stat.isDirectory()) {
    throw new AuthorizationError('root-not-directory', 'Authorized root must be a directory');
  }
  return { requested: absolute, real };
}

function inside(realRoot, realPath) {
  if (realPath === realRoot) return true;
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  return realPath.startsWith(prefix);
}

// Resolve an intended target through its real path. A target that does not
// exist yet resolves through its closest existing parent plus the remaining
// components, so a new draft can be authorized without pretending the file
// already exists.
function resolveTarget(targetPath, { io = fs } = {}) {
  const absolute = path.resolve(targetPath);
  let existing = absolute;
  const missing = [];
  for (;;) {
    try {
      const real = io.realpathSync(existing);
      if (missing.length === 0) return { requested: absolute, real };
      const joined = path.join(real, ...missing.reverse());
      return { requested: absolute, real: path.resolve(joined) };
    } catch (error) {
      if (error.code !== 'ENOENT') return { requested: absolute, real: null, code: 'resolve-failed' };
      const parent = path.dirname(existing);
      if (parent === existing) return { requested: absolute, real: null, code: 'unresolvable' };
      missing.push(path.basename(existing));
      existing = parent;
    }
  }
}

// Same-value check: the resolved real path observed at open time must still
// name the same resolved real path now. A path swap through a symlinked
// parent changes the real path even when the requested string is unchanged.
function realPathChanged(then, now) {
  if (!then || !now) return { comparable: false, changed: false };
  return { comparable: true, changed: then !== now };
}

function describeGrant(grant) {
  // Accept both shapes: a full evaluation record `{ root, target, ... }` and
  // a spread grant that still carries `requested`/`real` at the top level.
  const rootPart = grant.root || grant;
  const targetPart = grant.target || { requested: null, real: null };
  return {
    authorizedRoot: rootPart.requested || null,
    authorizedRootReal: rootPart.real || null,
    requestedTarget: targetPart.requested || null,
    resolvedTarget: targetPart.real || null,
    withinRoot: grant.withinRoot === true,
    // These are the honest limits of this check.
    coverage: {
      osPermissionModelDelegated: true,
      aclOrSandboxProvided: false,
      symlinkEscapeDetectedToRealPath: true,
      hardlinkIdentityDetected: false,
      rootRevalidatedBeforeEveryWrite: true,
      fileReplacedBetweenRealpathAndOpenDetected: false
    }
  };
}

function createGrant(authorizedRoot, { io = fs } = {}) {
  if (io === fs) {
    return resolveRoot(authorizedRoot);
  }
  // Same rules, caller-supplied filesystem view (used by tests to inject
  // failures without touching the real disk).
  if (typeof authorizedRoot !== 'string' || !authorizedRoot) {
    throw new AuthorizationError('invalid-root', 'An authorized root path is required');
  }
  const absolute = path.resolve(authorizedRoot);
  let real;
  try {
    real = io.realpathSync(absolute);
  } catch (error) {
    throw new AuthorizationError(
      error.code === 'ENOENT' ? 'root-not-found' : 'root-resolve-failed',
      'Authorized root cannot be resolved: ' + String(error.message || error)
    );
  }
  const stat = io.statSync(real);
  if (!stat.isDirectory()) {
    throw new AuthorizationError('root-not-directory', 'Authorized root must be a directory');
  }
  return { requested: absolute, real };
}

// One evaluation of a file against a Grant. Returns a typed decision; the
// caller decides whether to refuse the save.
function evaluateTarget(grant, targetPath, { io = fs } = {}) {
  let target;
  try {
    target = io.realpathSync(targetPath);
    target = { requested: path.resolve(targetPath), real: target };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      return {
        status: 'indeterminate',
        reason: 'target-resolve-failed',
        errorCode: error.code || 'unknown',
        grant: describeGrant({ ...grant, target: { requested: path.resolve(targetPath), real: null }, withinRoot: false })
      };
    }
    target = resolveTarget(targetPath, { io });
    if (!target.real) {
      return {
        status: 'indeterminate',
        reason: target.code === 'unresolvable' ? 'target-unresolvable' : 'target-resolve-failed',
        grant: describeGrant({
          ...grant,
          target: { requested: target.requested, real: null },
          withinRoot: false
        })
      };
    }
  }
  const withinRoot = inside(grant.real, target.real);
  return {
    status: withinRoot ? 'authorized' : 'refused',
    reason: withinRoot ? 'target-within-authorized-root' : 'target-outside-authorized-root',
    grant: describeGrant({ ...grant, target, withinRoot })
  };
}

module.exports = {
  AuthorizationError,
  createGrant,
  evaluateTarget,
  resolveRoot,
  resolveTarget,
  realPathChanged,
  inside,
  describeGrant
};
