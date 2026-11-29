'use strict';
// SHO G2-A01 authorization acceptance tests.
//
// The Grant is a narrow "may this resolved path be published into this root"
// check. It is NOT an OS permission model, and these tests never claim it is:
// A-01a..d only prove that the four refusal/success cases are distinguished
// before any candidate file is created.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDocument, DocumentError, sha256Hex } = require('../src/g2-document.cjs');
const {
  createGrant, evaluateTarget, resolveTarget, inside, AuthorizationError
} = require('../src/g2-authorization.cjs');

const utf8 = str => Buffer.from(str, 'utf8');

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-auth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const docs = path.join(root, 'docs');
  fs.mkdirSync(docs);
  const doc = path.join(docs, 'note.md');
  const raw = utf8('# 認可\r\n\r\n- 本文\r\n');
  fs.writeFileSync(doc, raw);
  return { root, docs, doc, raw };
}

test('A-01a a document inside the authorized root saves normally', t => {
  const { root, doc, raw } = workspace(t);
  const session = openDocument({ path: doc, authorizedRoot: root });
  assert.equal(session.grant.real, fs.realpathSync(root));
  session.replaceText({ oldText: '本文', newText: '本文（追記）' });
  const expected = utf8('# 認可\r\n\r\n- 本文（追記）\r\n');
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.effect, 'source-file-replaced');
  assert.equal(receipt.coverage.authorizedRootProvided, true);
  assert.equal(receipt.coverage.authorizationBasis, 'explicit-root-realpath');
  assert.equal(fs.readFileSync(doc).equals(expected), true);
  assert.equal(receipt.base.sha256, sha256Hex(raw));
  assert.equal(receipt.saved.sha256, sha256Hex(expected));
  assert.equal(session.disk.sha256, sha256Hex(expected));
  assert.deepEqual(session.getBaseBytes(), expected);
  session.close();
});

test('A-01b opening a document outside the authorized root is refused up front', t => {
  const { root } = workspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-auth-out-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const outsideDoc = path.join(outside, 'elsewhere.md');
  fs.writeFileSync(outsideDoc, utf8('外の文書\n'));
  assert.throws(() => openDocument({ path: outsideDoc, authorizedRoot: root }),
    { code: 'outside-authorized-root' });
  assert.equal(fs.readFileSync(outsideDoc, 'utf8'), '外の文書\n');
});

test('A-01b2 a draft destination outside the root is refused before any file is made', t => {
  const { root, doc } = workspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-auth-draft-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const scratch = fs.readFileSync(doc);
  const session = openDocument({ path: doc, authorizedRoot: root });
  session.replaceText({ oldText: '本文', newText: '本文（下書き）' });
  const draftTarget = path.join(outside, 'draft.md');
  const receipt = session.saveDraftAs({ draftPath: draftTarget });
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'target-outside-authorized-root');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(fs.existsSync(draftTarget), false);
  assert.equal(fs.readFileSync(doc).equals(scratch), true);
  session.close();
});

test('A-01c a symlinked parent swap is detected as a changed resolved path', t => {
  const { root, docs, doc, raw } = workspace(t);
  const session = openDocument({ path: doc, authorizedRoot: root });
  session.replaceText({ oldText: '本文', newText: '本文（差替え後）' });
  // Move the directory aside and re-point the requested parent at another
  // directory INSIDE the same root: bytes and every requested string are
  // unchanged, but the resolved real path now names a different file.
  const moved = path.join(root, 'docs-moved');
  fs.renameSync(docs, moved);
  let linked = false;
  try {
    fs.symlinkSync(moved, docs, 'junction');
    linked = true;
  } catch (error) {
    try {
      fs.symlinkSync(moved, docs, 'dir');
      linked = true;
    } catch (_) {
      linked = false;
    }
  }
  if (!linked) {
    session.close();
    t.skip('This platform does not permit creating the directory link for A-01c');
    return;
  }
  const receipt = session.save();
  assert.equal(receipt.status, 'conflict');
  assert.equal(receipt.reason, 'resolved-path-changed');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(receipt.writeCount, 0);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  assert.equal(fs.readFileSync(path.join(moved, 'note.md')).equals(raw), true);
  session.close();
});

test('A-01d an unresolvable target is indeterminate and nothing is written', t => {
  const { root, doc, raw } = workspace(t);
  let failResolve = false;
  const io = {
    ...fs,
    constants: fs.constants,
    realpathSync(target, ...rest) {
      if (failResolve) {
        const error = new Error('injected realpath failure');
        error.code = 'EIO';
        throw error;
      }
      return fs.realpathSync(target, ...rest);
    }
  };
  const session = openDocument({ path: doc, authorizedRoot: root, io });
  session.replaceText({ oldText: '本文', newText: '本文（不能）' });
  failResolve = true;
  const receipt = session.save();
  assert.equal(receipt.status, 'indeterminate');
  assert.equal(receipt.reason, 'target-resolve-failed');
  assert.equal(receipt.effect, 'no-write');
  assert.equal(receipt.errorCode, 'EIO');
  assert.equal(receipt.writeCount, 0);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  session.close();
});

test('A-01e a missing root is a typed error, not a silent widening', t => {
  const { doc } = workspace(t);
  assert.throws(() => openDocument({ path: doc, authorizedRoot: path.join(os.tmpdir(), 'sho-g2-no-such-root') }),
    { code: 'root-not-found' });
  const fileAsRoot = path.join(os.tmpdir(), 'sho-g2-auth-file-root');
  fs.writeFileSync(fileAsRoot, 'x');
  t.after(() => fs.rmSync(fileAsRoot, { force: true }));
  assert.throws(() => createGrant(fileAsRoot), { name: 'AuthorizationError', code: 'root-not-directory' });
});

test('A-01f the grant helper resolves not-yet-existing targets through their parent', t => {
  const { root, docs } = workspace(t);
  const grant = createGrant(root);
  const future = path.join(docs, 'new-draft.md');
  const decision = evaluateTarget(grant, future);
  assert.equal(decision.status, 'authorized');
  assert.equal(decision.grant.resolvedTarget, path.join(fs.realpathSync(docs), 'new-draft.md'));
  const escaping = evaluateTarget(grant, path.join(root, '..', 'outside.md'));
  assert.equal(escaping.status, 'refused');
  assert.equal(escaping.reason, 'target-outside-authorized-root');
  assert.equal(inside(grant.real, grant.real), true);
  assert.equal(resolveTarget('relative.md').real !== null, true);
});

test('A-01g no Grant keeps the previous behaviour and says so', t => {
  const { doc } = workspace(t);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '本文', newText: '本文（無認可）' });
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.coverage.authorizedRootProvided, false);
  assert.equal(receipt.coverage.authorizationBasis, 'not-asserted-by-caller');
  session.close();
});

test('A-01h a no-change save inside the root is still a no-op, and outside it is refused', t => {
  const { root, doc, raw } = workspace(t);
  const inside = openDocument({ path: doc, authorizedRoot: root });
  const ok = inside.save({ reason: 'no-change-inside-root' });
  assert.equal(ok.status, 'saved');
  assert.equal(ok.reason, 'no-change');
  assert.equal(ok.effect, 'no-physical-write');
  assert.equal(ok.writeCount, 0);
  assert.equal(ok.coverage.authorizedRootProvided, true);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  inside.close();

  // Move the document out of the root and re-point the requested parent at it
  // through a link, so the file still EXISTS at the requested path but now
  // resolves outside the authorized root. The Grant is re-evaluated even for a
  // no-change save, and the receipt cannot describe a document that left.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-auth-noop-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const session = openDocument({ path: doc, authorizedRoot: root });
  fs.renameSync(path.dirname(doc), path.join(outside, 'docs'));
  let linked = false;
  try {
    fs.symlinkSync(path.join(outside, 'docs'), path.join(root, 'docs'), 'junction');
    linked = true;
  } catch (error) {
    try {
      fs.symlinkSync(path.join(outside, 'docs'), path.join(root, 'docs'), 'dir');
      linked = true;
    } catch (_) {
      linked = false;
    }
  }
  if (!linked) {
    session.close();
    t.skip('This platform does not permit creating the directory link for A-01h');
    return;
  }
  // Sanity: the bytes are still reachable at the requested path.
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  const refused = session.save({ reason: 'no-change-outside-root' });
  assert.equal(refused.status, 'conflict');
  assert.equal(refused.reason, 'target-outside-authorized-root');
  assert.equal(refused.effect, 'no-write');
  assert.equal(refused.writeCount, 0);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  session.close();
});

test('A-01i a draft inside the authorized root is created and never overwrites', t => {
  const { root, doc, raw } = workspace(t);
  const session = openDocument({ path: doc, authorizedRoot: root });
  session.replaceText({ oldText: '本文', newText: '本文（下書き）' });
  const draft = path.join(root, 'drafts', 'note-draft.md');
  fs.mkdirSync(path.dirname(draft), { recursive: true });
  const receipt = session.saveDraftAs({ draftPath: draft });
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.effect, 'draft-file-created-readback-verified');
  assert.equal(fs.readFileSync(draft).equals(session.getBytes()), true);
  assert.equal(fs.readFileSync(doc).equals(raw), true);
  // A draft whose parent is outside the root is refused by the same Grant.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sho-g2-auth-dr2-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const escaped = session.saveDraftAs({ draftPath: path.join(outside, 'draft.md') });
  assert.equal(escaped.status, 'conflict');
  assert.equal(escaped.reason, 'target-outside-authorized-root');
  assert.equal(fs.existsSync(path.join(outside, 'draft.md')), false);
  session.close();
});

// ---- Decision (Owner proxy, 2026-11-11): the Grant is optional by default,
// ---- and a caller that needs the hard guarantee asks for it explicitly.

test('A-01j requireAuthorizedRoot refuses to open without a named root', t => {
  const { doc, raw } = workspace(t);
  assert.throws(() => openDocument({ path: doc, requireAuthorizedRoot: true }),
    { code: 'authorization-missing' });
  // The document is untouched and no session exists.
  assert.equal(fs.readFileSync(doc).equals(raw), true);
});

test('A-01j2 requireAuthorizedRoot with a valid root behaves exactly like A-01a', t => {
  const { root, doc } = workspace(t);
  const session = openDocument({
    path: doc, authorizedRoot: root, requireAuthorizedRoot: true
  });
  session.replaceText({ oldText: '本文', newText: '本文（必須root）' });
  const receipt = session.save();
  assert.equal(receipt.status, 'saved');
  assert.equal(receipt.coverage.authorizedRootProvided, true);
  assert.equal(receipt.coverage.authorizationRequired, true);
  assert.equal(fs.readFileSync(doc).toString('utf8').includes('本文（必須root）'), true);
  session.close();
});

test('A-01j3 the no-Grant receipt states that authorization was not required', t => {
  const { doc } = workspace(t);
  const session = openDocument({ path: doc });
  session.replaceText({ oldText: '本文', newText: '本文（任意root）' });
  const receipt = session.save();
  assert.equal(receipt.coverage.authorizedRootProvided, false);
  assert.equal(receipt.coverage.authorizationRequired, false);
  assert.equal(receipt.coverage.authorizationBasis, 'not-asserted-by-caller');
  session.close();

  const required = openDocument({ path: doc, requireAuthorizedRoot: false });
  const plain = required.save();
  assert.equal(plain.coverage.authorizationRequired, false);
  required.close();
});
