#!/usr/bin/env node
'use strict';
// Test-only integration. Overlay adds a Go test to the pinned TEI package;
// it does not install a product bridge, authorize a write, or modify TEI.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { openDocument } = require('../src/g2-document.cjs');
const TEI_PIN = '7c4d336ec8ed9684a80b04474d2a3b3dfa56df98';
const sourceRel = 'semantic/inspection-response.tei.md';
const attribute = 'studio.inspection_response.snapshot_fingerprint';
const lines = [
  '# 編集対象ではない no', '',
  '<!-- tei: data InspectionResponse in studio -->',
  '| attribute | type | required | display |',
  '| --- | --- | --- | --- |',
  '| schemaVersion | std.text | yes | Shared |',
  '| snapshotFingerprint | std.text | no | Shared |'
];
const before = Buffer.from(lines.join('\r\n') + '\r\n');
const expected = Buffer.from([...lines.slice(0, 6),
  '| snapshotFingerprint | std.text | yes | Shared |'].join('\r\n') + '\r\n');
const digest = b => 'sha256:' + createHash('sha256').update(b).digest('hex');
function run(command, args, cwd, env = process.env) {
  const p = spawnSync(command, args, {cwd, env, encoding:'utf8',
    timeout:300000, maxBuffer:32*1024*1024, windowsHide:true});
  if (p.error || p.status !== 0) throw Error(command + ' failed: ' +
    String(p.error || (p.stdout + p.stderr)).slice(-4000));
  return p.stdout;
}
const goTest = [
  'package operations',
  'import ("encoding/json"; "os"; "testing"; "tei/internal/sourceindex"; "tei/internal/workspace"; "tei/internal/semantic")',
  'func TestSHOExternalCellSpan(t *testing.T) {',
  ' root := os.Getenv("SHO_TEST_ROOT")',
  ' subject := sourceindex.Subject{Kind:"semantic-data",ID:"studio.inspection_response"}',
  ' initial, err := InspectSubject(root, subject); if err != nil { t.Fatal(err) }',
  ' if os.Getenv("SHO_TEST_MODE") == "read" {',
  ' loaded, err := workspace.Load(root); if err != nil { t.Fatal(err) }',
  ' canonical, err := inspectCanonical(loaded.World, subject); if err != nil { t.Fatal(err) }',
  ' var data semantic.Data; if err := json.Unmarshal(canonical, &data); err != nil { t.Fatal(err) }',
  ' fields := map[string]bool{}; displays := map[string]string{}; for _, a := range data.Attributes { if _, exists := fields[string(a.ID)]; exists { t.Fatal("duplicate attribute") }; fields[string(a.ID)] = a.Required; displays[string(a.ID)] = a.Display }',
  ' raw, err := json.Marshal(struct { Fields map[string]bool; Displays map[string]string; Snapshot string }{fields,displays,initial.SnapshotFingerprint}); if err != nil { t.Fatal(err) }',
  ' if err := os.WriteFile(os.Getenv("SHO_TEST_RECEIPT"), raw, 0600); err != nil { t.Fatal(err) }; return }',
  ' var required bool; if err := json.Unmarshal([]byte(os.Getenv("SHO_TEST_REQUIRED")), &required); err != nil { t.Fatal(err) }',
  ' p, err := PlanRequiredCellAtSnapshot(root, subject.ID, os.Getenv("SHO_TEST_ATTRIBUTE"), os.Getenv("SHO_TEST_SNAPSHOT"), required)',
  ' if os.Getenv("SHO_TEST_MODE") == "reject" { if err == nil { t.Fatal("unexpected successful plan") }; want := "attribute " + os.Getenv("SHO_TEST_ATTRIBUTE") + " has 0 definitions in Data " + subject.ID; if err.Error() != want { t.Fatalf("wrong rejection: %v", err) }; if err := os.WriteFile(os.Getenv("SHO_TEST_RECEIPT"), []byte(`{"Rejected":true}`), 0600); err != nil { t.Fatal(err) }; return }',
  ' if err != nil { t.Fatal(err) }',
  ' raw, err := json.Marshal(struct { Path string; AttributeID string; Snapshot string; ModelRevision string; Start int; End int; Before string; After string; BeforeFingerprint string; AfterFingerprint string; Result []byte }{p.Path,p.AttributeID,p.Inspection.SnapshotFingerprint,p.ModelRevision,p.Plan.Start,p.Plan.End,p.Plan.Before,p.Plan.After,p.Plan.BeforeFingerprint,p.Plan.AfterFingerprint,p.Plan.ResultBytes()}); if err != nil { t.Fatal(err) }',
  ' if err := os.WriteFile(os.Getenv("SHO_TEST_RECEIPT"), raw, 0600); err != nil { t.Fatal(err) }',
  '}'
].join('\n');
// Probe the actual selected authoring provider with unsaved bytes. Deliberately
// abort the outer Load before it can return a misleading disk-bound Result.
// This is NOT a Workspace overlay API or a Source Index/acceptance proof.
const draftReaderTest = [
  'package workspace',
  'import ("bytes"; "encoding/base64"; "errors"; "os"; "testing")',
  'func TestSHOUnsavedReaderProbe(t *testing.T) {',
  ' root := os.Getenv("SHO_TEST_ROOT")',
  ' draft, err := base64.StdEncoding.DecodeString(os.Getenv("SHO_TEST_DRAFT")); if err != nil { t.Fatal(err) }',
  ' stop := errors.New("SHO_TEST_STOP_AFTER_DRAFT_PARSE")',
  ' providers := builtinAuthoringLanguageProviders()',
  ' calls := 0',
  ' for i := range providers { if providers[i].Binding.LanguageID != "tei.authoring" || providers[i].Binding.ContractVersion != "v1" { continue }; original := providers[i].Load',
  ' providers[i].Load = func(root string, r *Result, filename string, src []byte) (int,int,error) {',
  '  calls++; if bytes.Equal(src,draft) { t.Fatal("expected unsaved bytes to differ from disk") }',
  '  regions, defs, err := original(root,r,filename,draft); if err != nil { return regions,defs,err }; if regions != 1 || defs != 1 { t.Fatalf("unexpected counts %d %d",regions,defs) }',
  '  matches := 0; for _, ns := range r.World.Semantics { for _, d := range ns.Data { if string(d.ID) != "studio.inspection_response" { continue }; for _, a := range d.Attributes { if string(a.ID) == "studio.inspection_response.snapshot_fingerprint" { matches++; if !a.Required { t.Fatal("draft required was not parsed") } } } } }; if matches != 1 { t.Fatalf("draft attribute matches %d",matches) }',
  '  return regions,defs,stop',
  ' }; }',
  ' loaded, err := loadWithStackHooks(root,map[string]bool{},loadHooks{authoringProviders:providers}); if !errors.Is(err,stop) || calls != 1 { t.Fatalf("probe did not stop at selected Reader: %v calls=%d",err,calls) }; if len(loaded.World.Semantics) != 0 { t.Fatal("draft escaped as Workspace Result") }',
  '}'
].join('\n');
function main() {
  assert.equal(process.argv.length,3,'Usage: node script <absolute TEI checkout>');
  assert.ok(path.isAbsolute(process.argv[2]));
  const tei = fs.realpathSync(process.argv[2]);
  assert.equal(run('git',['rev-parse','HEAD'],tei).trim(),TEI_PIN);
  const status = () => run('git',['status','--porcelain','--untracked-files=all'],tei);
  assert.equal(status(),'');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'sho-tei-cell-span-'));
  let session;
  try {
    const root = path.join(tmp,'workspace');
    const source = path.join(root,sourceRel);
    fs.mkdirSync(path.dirname(source),{recursive:true});
    fs.writeFileSync(source,before);
    const manifest = 'workspace: studio_preview\nformatVersion: 1\nsources:\n  - semantic\nlanguages:\n  - tei.authoring/v1\n';
    const manifestPath = path.join(root,'tei.workspace.yaml');
    fs.writeFileSync(manifestPath,manifest);
    const helper = path.join(tmp,'helper.go');
    const overlay = path.join(tmp,'overlay.json');
    const receipt = path.join(tmp,'plan.json');
    fs.writeFileSync(helper,goTest);
    const virtual = path.join(tei,'internal/operations/zz_sho_external_cell_span_test.go');
    assert.equal(fs.existsSync(virtual),false);
    fs.writeFileSync(overlay,JSON.stringify({Replace:{[virtual]:helper}}));
    // vet is disabled only for the virtual test file; standard TEI CI remains independent.
    const invoke = args => {
      fs.rmSync(receipt,{force:true});
      run('go',['test','-vet=off','-count=1','-overlay='+overlay,'-run','^TestSHOExternalCellSpan$','./internal/operations'],tei,
        {...process.env,SHO_TEST_ROOT:root,SHO_TEST_RECEIPT:receipt,...args});
      return JSON.parse(fs.readFileSync(receipt,'utf8'));
    };
    const observed = invoke({SHO_TEST_MODE:'read'});
    // Test-only projection of the attribute-definition Required property,
    // not of the business attribute value. No new semantic parser.
    const controls = Object.entries(observed.Fields).map(([id,value]) => {
      assert.equal(typeof value,'boolean');
      return Object.freeze({attributeId:id,property:'required',kind:'checkbox',value});
    });
    assert.equal(controls.length,2);
    assert.deepEqual(Object.keys(observed.Displays).sort(),Object.keys(observed.Fields).sort());
    assert.deepEqual(Object.values(observed.Displays),['Shared','Shared']);
    // Both attributes deliberately share the same display label.
    const select = (rows,id) => {
      const matches = rows.filter(row => row.attributeId === id);
      assert.equal(matches.length,1,'exact attribute identity required');
      return matches[0];
    };
    assert.throws(() => select(controls,'Shared'),/exact attribute identity required/);
    assert.throws(() => select(controls,'snapshot_fingerprint'),/exact attribute identity required/);
    assert.throws(() => select([...controls,...controls],attribute),/exact attribute identity required/);
    const form = select(controls,attribute);
    // Independently materialize the table projection; shared object identity
    // must not be the reason the two editing inputs agree.
    const table = select(Object.entries(observed.Fields).reverse().map(([id,value]) =>
      Object.freeze({attributeId:id,property:'required',kind:'checkbox',value})),attribute);
    assert.deepEqual(form,{attributeId:attribute,property:'required',kind:'checkbox',value:false});
    assert.notEqual(form,table);
    assert.deepEqual(form,table);
    assert.equal(controls.find(row => row.attributeId !== attribute).value,true);
    // The selected control now drives the real planner, rather than merely
    // being compared with a precomputed plan.
    for (const invalid of ['Shared','snapshot_fingerprint','studio.inspection_response.missing']) {
      assert.deepEqual(invoke({SHO_TEST_MODE:'reject',SHO_TEST_ATTRIBUTE:invalid,
        SHO_TEST_REQUIRED:'true',SHO_TEST_SNAPSHOT:observed.Snapshot}),{Rejected:true});
      assert.deepEqual(fs.readFileSync(source),before);
    }
    const p = invoke({SHO_TEST_MODE:'plan',SHO_TEST_ATTRIBUTE:form.attributeId,
      SHO_TEST_REQUIRED:JSON.stringify(!form.value),SHO_TEST_SNAPSHOT:observed.Snapshot});
    const tablePlan = invoke({SHO_TEST_MODE:'plan',SHO_TEST_ATTRIBUTE:table.attributeId,
      SHO_TEST_REQUIRED:JSON.stringify(!table.value),SHO_TEST_SNAPSHOT:observed.Snapshot});
    assert.deepEqual(tablePlan,p);
    assert.equal(p.Snapshot,observed.Snapshot);
    assert.equal(p.Path,sourceRel);
    assert.equal(p.AttributeID,attribute);
    for (const key of ['Snapshot','ModelRevision']) assert.match(p[key],/^sha256:[0-9a-f]{64}$/);
    assert.equal(before.length,247);
    assert.equal(p.Start,232);
    assert.equal(p.End,234);
    assert.equal(p.Before,'no');
    assert.equal(p.After,'yes');
    assert.equal(p.BeforeFingerprint,digest(before));
    assert.equal(p.AfterFingerprint,digest(expected));
    assert.deepEqual(Buffer.from(p.Result,'base64'),expected);
    assert.equal(p.AttributeID,form.attributeId);
    assert.equal(p.Before,form.value ? 'yes' : 'no');
    assert.equal(p.After,!form.value ? 'yes' : 'no');
    // Independently open a table-edit session. The form session below must
    // not inherit its buffer or history, even though the Source is identical.
    const tableSession = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    try {
      const basis = tableSession.captureEditBuffer();
      assert.deepEqual(basis.bytes,before);
      tableSession.applyCapturedEdit({basis:basis.basis,startByte:tablePlan.Start,endByte:tablePlan.End,
        expectedBytes:Buffer.from(tablePlan.Before),bytes:Buffer.from(tablePlan.After)});
      assert.deepEqual(tableSession.getBytes(),expected);
      tableSession.undo();
      assert.deepEqual(tableSession.getBytes(),before);
      tableSession.redo();
      assert.deepEqual(tableSession.getBytes(),expected);
      assert.deepEqual(fs.readFileSync(source),before);
    } finally { tableSession.close(); }
    // Source-mode oracle: derive the range from the literal fixture row,
    // independently of TEI's returned coordinates and GUI projections.
    const sourceSession = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    try {
      const row = Buffer.from(lines[6]);
      const rowStart = before.indexOf(row);
      assert.ok(rowStart >= 0);
      assert.equal(before.lastIndexOf(row),rowStart);
      const start = rowStart + row.indexOf(Buffer.from(' | no | ')) + 3;
      assert.equal(before.subarray(start,start+2).toString(),'no');
      const capture = sourceSession.captureEditBuffer();
      sourceSession.applyCapturedEdit({basis:capture.basis,startByte:start,endByte:start+2,
        expectedBytes:Buffer.from('no'),bytes:Buffer.from('yes')});
      assert.deepEqual(sourceSession.getBytes(),expected);
      sourceSession.undo();
      assert.deepEqual(sourceSession.getBytes(),before);
      sourceSession.redo();
      assert.deepEqual(sourceSession.getBytes(),expected);
      assert.deepEqual(fs.readFileSync(source),before);
    } finally { sourceSession.close(); }
    // Actual TEI range is the input to the SHO edit, not the oracle above.
    session = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    // Same source and bytes do not confer authority across sessions.
    const peer = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    try {
      const foreign = peer.captureEditBuffer();
      const local = session.captureEditBuffer();
      assert.deepEqual(foreign.bytes,local.bytes);
      assert.equal(foreign.basis.bufferSha256,local.basis.bufferSha256);
      assert.equal(foreign.basis.bufferGeneration,local.basis.bufferGeneration);
      assert.notEqual(foreign.basis.sessionId,local.basis.sessionId);
      assert.throws(() => session.applyCapturedEdit({basis:foreign.basis,startByte:p.Start,endByte:p.End,
        expectedBytes:Buffer.from(p.Before),bytes:Buffer.from(p.After)}),
        error => error.code === 'stale-edit-basis');
      assert.deepEqual(session.captureEditBuffer(),local);
      assert.deepEqual(peer.captureEditBuffer(),foreign);
      assert.deepEqual(fs.readFileSync(source),before);
    } finally { peer.close(); }
    // A delayed result must not survive closure or reopening identical bytes.
    const retired = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    const old = retired.captureEditBuffer();
    retired.close();
    const delayed = {basis:old.basis,startByte:p.Start,endByte:p.End,
      expectedBytes:Buffer.from(p.Before),bytes:Buffer.from(p.After)};
    assert.equal(retired.checkEditBufferBasis(old.basis),'closed');
    assert.throws(() => retired.applyCapturedEdit(delayed),
      error => error.code === 'document-closed');
    const reopened = openDocument({path:source,authorizedRoot:root,requireAuthorizedRoot:true});
    try {
      const fresh = reopened.captureEditBuffer();
      const history = reopened.getEditHistoryState();
      assert.deepEqual(fresh.bytes,old.bytes);
      assert.equal(fresh.basis.bufferGeneration,old.basis.bufferGeneration);
      assert.equal(fresh.basis.bufferSha256,old.basis.bufferSha256);
      assert.notEqual(fresh.basis.sessionId,old.basis.sessionId);
      assert.equal(reopened.checkEditBufferBasis(old.basis),'stale');
      assert.throws(() => reopened.applyCapturedEdit(delayed),
        error => error.code === 'stale-edit-basis');
      assert.deepEqual(reopened.captureEditBuffer(),fresh);
      assert.deepEqual(reopened.getEditHistoryState(),history);
      assert.deepEqual(fs.readFileSync(source),before);
      reopened.applyCapturedEdit({...delayed,basis:fresh.basis});
      assert.deepEqual(reopened.getBytes(),expected);
      assert.deepEqual(fs.readFileSync(source),before);
    } finally { reopened.close(); }
    const captured = session.captureEditBuffer();
    assert.deepEqual(captured.bytes,before);
    session.applyCapturedEdit({basis:captured.basis,startByte:p.Start,endByte:p.End,
      expectedBytes:Buffer.from(p.Before),bytes:Buffer.from(p.After)});
    assert.deepEqual(session.getBytes(),expected);
    assert.equal(digest(session.getBytes()),p.AfterFingerprint);
    // Feed the actual SHO edit buffer, not a newly written source file, to
    // the selected TEI authoring Reader using its private test seam.
    const draftCapture = session.captureEditBuffer();
    const draftHelper = path.join(tmp,'draft-reader.go');
    const draftOverlay = path.join(tmp,'draft-overlay.json');
    const draftVirtual = path.join(tei,'internal/workspace/zz_sho_unsaved_reader_probe_test.go');
    assert.equal(fs.existsSync(draftVirtual),false);
    fs.writeFileSync(draftHelper,draftReaderTest);
    fs.writeFileSync(draftOverlay,JSON.stringify({Replace:{[draftVirtual]:draftHelper}}));
    run('go',['test','-vet=off','-count=1','-overlay='+draftOverlay,'-run','^TestSHOUnsavedReaderProbe$','./internal/workspace'],tei,
      {...process.env,SHO_TEST_ROOT:root,SHO_TEST_DRAFT:draftCapture.bytes.toString('base64')});
    assert.deepEqual(session.captureEditBuffer(),draftCapture);
    assert.deepEqual(fs.readFileSync(source),before);
    assert.deepEqual(invoke({SHO_TEST_MODE:'read'}),observed);
    session.undo();
    assert.deepEqual(session.getBytes(),before);
    assert.equal(session.checkEditBufferBasis(captured.basis),'stale');
    assert.throws(() => session.applyCapturedEdit({basis:captured.basis,startByte:p.Start,endByte:p.End,
      expectedBytes:Buffer.from(p.Before),bytes:Buffer.from(p.After)}),
      error => error.code === 'stale-edit-basis');
    assert.deepEqual(session.getBytes(),before);
    session.redo();
    assert.deepEqual(session.getBytes(),expected);
    session.undo();
    assert.deepEqual(session.getBytes(),before);
    assert.deepEqual(fs.readFileSync(source),before);
    assert.equal(fs.readFileSync(manifestPath,'utf8'),manifest);
    assert.deepEqual(fs.readdirSync(root).sort(),['semantic','tei.workspace.yaml']);
    assert.deepEqual(fs.readdirSync(path.dirname(source)),['inspection-response.tei.md']);
    assert.equal(status(),'');
    console.log(JSON.stringify({
      kind:'sho-tei-cell-span-p0',teiHead:TEI_PIN,
      shoHead:run('git',['rev-parse','HEAD'],path.resolve(__dirname,'..')).trim(),
      source:sourceRel,attribute, startByte:p.Start,endByte:p.End,
      beforeFingerprint:p.BeforeFingerprint,afterFingerprint:p.AfterFingerprint,
      teiCellRangeReceived:true,requiredControlProjectionVerified:true,controlDrivenPlanVerified:true,independentTableSessionVerified:true,independentSourceSessionVerified:true,exactAttributeIdentityVerified:true,readerDuplicateDisplayVerified:true,crossSessionBasisRejected:true,closedAndReopenedBasisRejected:true,unsavedAuthoringReaderProbeVerified:true,invalidPlannerIdentityRejected:true,localUndoRedoVerified:true,
      localUndoInvalidatesOldBasis:true,staleApplyRejected:true,workspaceUnchanged:true,
      formalAcceptCalled:false,sourceWriteAuthorized:false,productHostIntegrated:false
    },null,2));
  } finally {
    if (session) session.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
main();
,'./internal/workspace'],tei,
      {...process.env,SHO_TEST_ROOT:root,SHO_TEST_DRAFT:draftCapture.bytes.toString('base64')});
    assert.deepEqual(session.captureEditBuffer(),draftCapture);
    assert.deepEqual(fs.readFileSync(source),before);
    assert.deepEqual(invoke({SHO_TEST_MODE:'read'}),observed);

    session.undo();
    assert.deepEqual(session.getBytes(),before);
    assert.equal(session.checkEditBufferBasis(captured.basis),'stale');
    assert.throws(() => session.applyCapturedEdit({basis:captured.basis,startByte:p.Start,endByte:p.End,
      expectedBytes:Buffer.from(p.Before),bytes:Buffer.from(p.After)}),
      error => error.code === 'stale-edit-basis');
    assert.deepEqual(session.getBytes(),before);
    session.redo();
    assert.deepEqual(session.getBytes(),expected);
    session.undo();
    assert.deepEqual(session.getBytes(),before);
    assert.deepEqual(fs.readFileSync(source),before);
    assert.equal(fs.readFileSync(manifestPath,'utf8'),manifest);
    assert.deepEqual(fs.readdirSync(root).sort(),['semantic','tei.workspace.yaml']);
    assert.deepEqual(fs.readdirSync(path.dirname(source)),['inspection-response.tei.md']);
    assert.equal(status(),'');
    console.log(JSON.stringify({
      kind:'sho-tei-cell-span-p0',teiHead:TEI_PIN,
      shoHead:run('git',['rev-parse','HEAD'],path.resolve(__dirname,'..')).trim(),
      source:sourceRel,attribute, startByte:p.Start,endByte:p.End,
      beforeFingerprint:p.BeforeFingerprint,afterFingerprint:p.AfterFingerprint,
      teiCellRangeReceived:true,requiredControlProjectionVerified:true,controlDrivenPlanVerified:true,independentTableSessionVerified:true,independentSourceSessionVerified:true,exactAttributeIdentityVerified:true,readerDuplicateDisplayVerified:true,crossSessionBasisRejected:true,closedAndReopenedBasisRejected:true,invalidPlannerIdentityRejected:true,localUndoRedoVerified:true,
      localUndoInvalidatesOldBasis:true,staleApplyRejected:true,workspaceUnchanged:true,
      formalAcceptCalled:false,sourceWriteAuthorized:false,productHostIntegrated:false
    },null,2));
  } finally {
    if (session) session.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
main();
