// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { Store, id } from '../src/store.js';
import { matchesRepair, repairableFailure, WorkflowFailures } from '../src/workflow-blockers.js';
const target={kind:'host_selector',deviceId:'device',hostInstanceId:id(),targetKind:'Grasshopper',scope:'GhComponent',documentId:id(),componentId:id()} as const;
function failed():ExecutionRecord {
  const executionId=id();
  return {submit:{executionId,runId:'run',projectId:'project',target,operationOrCode:{kind:'code',lane:'GhCode',codeArtifactRef:{artifactId:'bad-code',version:1}}},toolCallId:'failed-call',snapshot:{executionId,outcome:'failed',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]},result:{sourceEvidence:'router_response',snapshot:{executionId,outcome:'failed',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]},report:{success:false,status:'failed',code:'CompileFailed',effects:null,compilation:{succeeded:false,phase:'None',diagnostics:[]}}}} as unknown as ExecutionRecord;
}
test('repair matching requires exact target and corrected operation, not an unrelated success',()=>{
  const e=failed();assert.ok(repairableFailure(e));
  const corrected={kind:'code',lane:'GhCode',codeArtifactRef:{artifactId:'corrected',version:1}} as const;
  assert.ok(matchesRepair(e,target,corrected));assert.equal(matchesRepair(e,{...target,documentId:id()},corrected),false);
  assert.equal(matchesRepair(e,target,{kind:'operation',name:'gh_get_document_info',version:'1.0.0',parameters:{}}),false);
  e.result!.sourceEvidence='router_query';assert.equal(repairableFailure(e),false);
});
test('read-only prefix before first-save failure is distinct from a prefix that wrote',()=>{
  const e=failed();e.submit.operationOrCode={kind:'sequence',onFailure:'Abort',steps:[{kind:'operation',name:'gh_get_document_info',version:'1.0.0',parameters:{}},{kind:'operation',name:'gh_save_document',version:'1.0.0',parameters:{}}]};
  e.result!.report!.code='DocumentSaveAsRequired';e.result!.report!.failedStepIndex=1;e.readOnlySteps=[0];assert.ok(repairableFailure(e));
  e.readOnlySteps=[];assert.equal(repairableFailure(e),false);
  e.readOnlySteps=[0];e.result!.report!.code='OperationExecutionFailed';assert.equal(repairableFailure(e),false);
  e.result!.snapshot.resultCompleteness='incomplete';assert.equal(repairableFailure(e),false);
});

test('an effect-free sequence can repair its failed step while preserving the other steps',()=>{
  const e=failed();e.submit.operationOrCode={kind:'sequence',onFailure:'Abort',steps:[{kind:'operation',name:'gh_get_document_info',version:'1.0.0',parameters:{}},{kind:'operation',name:'gh_add_component',version:'1.0.0',parameters:{}}]};
  e.result!.report!.code='TargetGenerationMismatch';e.result!.report!.failedStepIndex=1;e.readOnlySteps=[0];
  const corrected=structuredClone(e.submit.operationOrCode);corrected.steps[1]!.expectedGeneration=1;
  assert.ok(matchesRepair(e,target,corrected));
  corrected.steps[0]={kind:'operation',name:'another_operation',version:'1.0.0',parameters:{}};assert.equal(matchesRepair(e,target,corrected),false);
  e.readOnlySteps=[];assert.equal(matchesRepair(e,target,e.submit.operationOrCode),false);
});
test('resolved blockers retain original failed execution and require same-step repair',t=>{
  const path=mkdtempSync(join(tmpdir(),'aimo-blocker-'));const store=new Store(path,true);t.after(()=>{store.close();rmSync(path,{recursive:true,force:true});});
  const failures=new WorkflowFailures(store), e=failed();store.put('execution',e.submit.executionId,e);
  const run={principalId:'principal',projectId:'project',run:{runId:'run',conversationId:'conversation',acceptedAt:new Date().toISOString(),frozenInput:{intent:'fixture task'},workflowBlockers:[]}} as unknown as RunRecord;store.put('run','run',run);
  store.put('task_association','run:tool:failed-call',{stepId:'step-one'});store.put('task_association','run:tool:repair-call',{stepId:'step-two'});
  const call={kind:'code',lane:'GhCode',codeArtifactRef:{artifactId:'corrected',version:1}} as const;
  assert.throws(()=>failures.prepare(run,'repair-call',target,call,false,e.submit.executionId),/step/);
  store.put('task_association','run:tool:repair-call',{stepId:'step-one'});
  const repairs=failures.prepare(run,'repair-call',target,call,false,e.submit.executionId);assert.equal(repairs,e.submit.executionId);
  const next=structuredClone(e);next.submit.executionId=id();next.submit.operationOrCode=call;next.toolCallId='repair-call';next.repairsExecutionId=repairs;next.snapshot.outcome='succeeded';next.result!.snapshot.outcome='succeeded';next.result!.report!.success=true;store.put('execution',next.submit.executionId,next);
  assert.equal(failures.sync(run)[0]!.state,'resolved');assert.equal(store.require<ExecutionRecord>('execution',e.submit.executionId).snapshot.outcome,'failed');
});
