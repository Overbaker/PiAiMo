// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDetailTransferValidation, hasDetailTransferBaseline, normalizeSkippedCoverage } from '../src/detail-transfer-validation.js';
import { requiresDetailTransferQuality } from '../src/detail-transfer-context.js';
import type { ExecutionRecord } from '../src/records.js';
const hash = 'A'.repeat(64);
const protectedObjects = [{ ObjectId: 'source', Fingerprint: hash }];
function fixture() {
  const reports: Record<string, unknown> = {
    baseline: { Kind: 'detail_transfer_quality', Version: '1.0.0', WholeDocumentBaseline: true, ProtectedObjects: protectedObjects, ExpectedCoverage: ['front','rear'], Passed: false },
    verify: { Kind: 'detail_transfer_quality', Version: '1.0.0', Passed: true, Failures: [], CompletedCoverage: ['front','rear'], Mappings: [{ SourceId:'source', TargetId:'target' }] },
  };
  const execution = (id: string, name: string): ExecutionRecord => ({
    submit: { executionId:id, projectId:'p', operationOrCode:{kind:'operation',name,version:'1.0.0',parameters:{ProtectedObjects:protectedObjects,ExpectedCoverage:['front','rear']}} },
    result: { snapshot:{outcome:'succeeded',resultCompleteness:'complete'}, sourceEvidence:'router_response' },
  }) as ExecutionRecord;
  const executions = [execution('baseline','verify_detail_transfer'),execution('write','create_object'),execution('verify','verify_detail_transfer')];
  const input = { required:true, executions, readReport:(e:ExecutionRecord) => ({ sourceExecutionId:e.submit.executionId,projectId:'p',payload:reports[e.submit.executionId] }) };
  return { reports, input, execution };
}
test('trusted baseline, mutation and complete quality receipt pass', () => assert.equal(evaluateDetailTransferValidation(fixture().input).passed,true));
test('visual or arbitrary code evidence cannot replace verifier', () => {
  const {input}=fixture(); input.executions[2]!.submit.operationOrCode={kind:'code',language:'csharp',code:'Passed=true'} as never;
  assert.equal(evaluateDetailTransferValidation(input).passed,false);
});
test('quality failure survives successful visual review',()=>{
  const {reports,input}=fixture(); (reports.verify as any).Failures=['solid_closure_lost'];
  assert.equal(evaluateDetailTransferValidation(input).reason,'detail_transfer_quality_failed');
});
test('late mutation invalidates proof but save and view preparation do not',()=>{
  const {input,execution}=fixture(); input.executions.push(execution('save','save_document'),execution('view','prepare_viewport'));
  assert.equal(evaluateDetailTransferValidation(input).passed,true);
  input.executions.push(execution('later','create_object'));
  assert.equal(evaluateDetailTransferValidation(input).passed,false);
});
test('forged artifact ownership, post-write baseline, omitted coverage and protection fail',()=>{
  for(const mode of ['ownership','baseline','coverage','protection']) {
    const {input,reports}=fixture();
    if(mode==='ownership') input.readReport=e=>({sourceExecutionId:'other',projectId:'p',payload:reports[e.submit.executionId]});
    if(mode==='baseline') input.executions.splice(0,1);
    if(mode==='coverage') (reports.verify as any).CompletedCoverage=['front'];
    if(mode==='protection') (input.executions[2]!.submit.operationOrCode as any).parameters.ProtectedObjects=[];
    assert.equal(evaluateDetailTransferValidation(input).passed,false,mode);
  }
});
test('undeclared general modeling is not blocked',()=>assert.equal(evaluateDetailTransferValidation({...fixture().input,required:false}).passed,true));

test('baseline pre-write gate rejects missing or late baseline',()=>{
  const {input}=fixture();
  assert.equal(hasDetailTransferBaseline(input.executions.slice(0,1),input.readReport),true);
  assert.equal(hasDetailTransferBaseline([],input.readReport),false);
  assert.equal(hasDetailTransferBaseline([input.executions[1]!,input.executions[0]!],input.readReport),false);
});
test('frozen expected coverage and visibility policy cannot shrink',()=>{
  for(const mode of ['coverage','visibility']) {
    const {input}=fixture(); const parameters=(input.executions[2]!.submit.operationOrCode as any).parameters;
    if(mode==='coverage') parameters.ExpectedCoverage=['front']; else parameters.AllowedVisibilityChanges=['source'];
    assert.equal(evaluateDetailTransferValidation(input).passed,false);
  }
});
test('trusted display preparation sequence preserves proof',()=>{
  const {input,execution}=fixture();const view=execution('view','prepare_viewport');
  view.submit.operationOrCode={kind:'sequence',steps:[{kind:'operation',name:'prepare_viewport',version:'1.0.0',parameters:{}}]};
  (view as any).viewPreparation=true;input.executions.push(view);
  assert.equal(evaluateDetailTransferValidation(input).passed,true);
});

// Review 6.1 DT-1: a GH write that can bake into the bound Rhino document is a mutation of that document.
const rhinoOutput = { kind: 'host_selector', deviceId: 'd', hostInstanceId: 'h', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'rhino-doc' } as const;
const ghBake = (id: string, writesRhino = true): ExecutionRecord => ({
  submit: { executionId: id, projectId: 'p', operationOrCode: { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'x', version: 1 } } },
  result: { snapshot: { outcome: 'succeeded', resultCompleteness: 'complete' }, sourceEvidence: 'router_response' },
  mutatesRhino: false, mutatesGh: true, ...(writesRhino ? { writesRhinoDocument: rhinoOutput } : {}),
}) as unknown as ExecutionRecord;
test('DT-1: a GH bake into the bound Rhino output after the final verify invalidates the proof', () => {
  const {input}=fixture(); input.executions.push(ghBake('gh-bake'));
  assert.equal(evaluateDetailTransferValidation(input).reason,'detail_transfer_verification_missing_or_stale');
});
test('DT-1: a GH bake is the first mutation for the baseline gate; GH-only graph work is not', () => {
  const {input}=fixture();
  assert.equal(hasDetailTransferBaseline([ghBake('gh-bake'),input.executions[0]!],input.readReport),false,'a baseline after the bake is not pre-write evidence');
  assert.equal(evaluateDetailTransferValidation({...input,executions:[ghBake('gh-bake')]}).reason,'detail_transfer_baseline_missing');
  assert.equal(evaluateDetailTransferValidation({...input,executions:[ghBake('gh-only',false)]}).reason,'detail_transfer_mutation_missing');
});

// Review 6.1 DT-2: empty target documents, explicit exclusions with a reason.
test('DT-2a: an empty target document records "not applicable" instead of blocking', () => {
  const {reports,input}=fixture(); (reports.baseline as Record<string,unknown>).ProtectedObjects=[];
  assert.equal(hasDetailTransferBaseline(input.executions.slice(0,1),input.readReport),true);
  const result=evaluateDetailTransferValidation({...input,executions:input.executions.slice(0,2)});
  assert.deepEqual(result,{passed:true,notApplicable:true,reason:'detail_transfer_not_applicable_empty_document'});
  // A partial capture (not whole-document) proves nothing about emptiness.
  (reports.baseline as Record<string,unknown>).WholeDocumentBaseline=false;
  assert.equal(hasDetailTransferBaseline(input.executions.slice(0,1),input.readReport),false);
});
test('DT-2b: coverage skipped with a reason is an accepted, reported exclusion; a bare skip or a protection failure is not', () => {
  const skip = (reason: string | undefined, extraFailures: string[] = [], mapped = false) => {
    const {reports,input}=fixture(); const verify=input.executions[2]!;
    const parameters=(verify.submit.operationOrCode as any).parameters; parameters.SkippedCoverage=['rear'];
    if(reason!==undefined) verify.skippedCoverageReasons={rear:reason};
    Object.assign(reports.verify as object,{Passed:false,CompletedCoverage:['front'],Failures:['coverage_unresolved:rear','coverage_skipped:rear',...extraFailures],
      Mappings:[{CoverageKey:'front',SourceId:'source',TargetId:'target'},...(mapped?[{CoverageKey:'rear',SourceId:'source',TargetId:'t2'}]:[])]});
    return evaluateDetailTransferValidation(input);
  };
  assert.deepEqual(skip('Rear bay is demolished in this scheme'),{passed:true,verificationExecutionId:'verify',excluded:[{coverageKey:'rear',reason:'Rear bay is demolished in this scheme'}]});
  assert.equal(skip(undefined).passed,false,'a bare key stays unresolved');
  assert.equal(skip('  ').passed,false,'a blank reason is no reason');
  assert.equal(skip('ok',['protected_object_changed:source']).passed,false,'an exclusion never covers a protected object');
  assert.equal(skip('ok',[],true).passed,false,'a key cannot be both mapped and excluded');
});
test('DT-2b: every region excluded with reasons passes without mappings, protection still checked', () => {
  const {reports,input}=fixture(); const verify=input.executions[2]!;
  (verify.submit.operationOrCode as any).parameters.SkippedCoverage=['front','rear']; verify.skippedCoverageReasons={front:'n/a',rear:'n/a'};
  Object.assign(reports.verify as object,{Passed:false,CompletedCoverage:[],Mappings:[],Failures:['mappings_missing','coverage_unresolved:front','coverage_unresolved:rear','coverage_skipped:front','coverage_skipped:rear']});
  assert.equal(evaluateDetailTransferValidation(input).passed,true);
  (reports.verify as any).Failures.push('baseline_object_missing:source');
  assert.equal(evaluateDetailTransferValidation(input).passed,false);
});
test('DT-2b: model-facing {CoverageKey, Reason} skips are normalized to native keys before dispatch', () => {
  const call={kind:'operation',name:'verify_detail_transfer',version:'1.0.0',parameters:{SkippedCoverage:[{CoverageKey:'rear',Reason:' demolished '},'side']}} as never;
  assert.deepEqual(normalizeSkippedCoverage(call),{rear:'demolished'});
  assert.deepEqual((call as any).parameters.SkippedCoverage,['rear','side']);
  assert.equal(normalizeSkippedCoverage({kind:'operation',name:'test_write',version:'1.0.0',parameters:{SkippedCoverage:[{CoverageKey:'x',Reason:'y'}]}} as never),undefined);
});
test('DT-2d: the transfer intent classifier is recall-first and documented', () => {
  for (const intent of ['Transfer the facade detail from bay A onto bay B.','Apply the window details from bay A to bays B-F','Replicate the facade detail on the east wing','Duplicate the mullion detail onto the podium','Propagate the corner detail to every tower','把A段的立面细节复制到B段','套用这个构件到其它楼层','In a new document build a tower and reuse the facade component style'])
    assert.equal(requiresDetailTransferQuality(intent),true,intent);
  for (const intent of ['Apply a red material to the facade','Create a new tower massing with 12 floors','Check whether the model has naked edges','画一个十层的塔楼体量'])
    assert.equal(requiresDetailTransferQuality(intent),false,intent);
});

test('document units and tolerance cannot change behind preserved object hashes', () => {
  for (const key of ['Units', 'Tolerance']) {
    const {reports,input}=fixture();
    (reports.baseline as Record<string,unknown>)[key]=key==='Units'?'Millimeters':0.001;
    (reports.verify as Record<string,unknown>)[key]=key==='Units'?'Meters':1;
    assert.equal(evaluateDetailTransferValidation(input).reason,'detail_transfer_document_settings_changed');
  }
});
