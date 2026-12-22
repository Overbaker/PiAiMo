// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Artifact, TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';
import { matchesRepair, repairableFailure } from '../src/workflow-blockers.js';
import { VisualWorkflow } from '../src/visual-workflow.js';
import { bindRhinoOutput } from '../src/working-set.js';

const target:TargetAddress={kind:'host_selector',deviceId:'device',hostInstanceId:id(),targetKind:'Grasshopper',scope:'GhComponent',documentId:id(),componentId:id()};
function missing():ExecutionRecord {
  const snapshot={executionId:id(),outcome:'failed',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]};
  return {submit:{target,operationOrCode:{kind:'code',lane:'GhCode',codeArtifactRef:{artifactId:'same-code',version:1}}},snapshot,result:{sourceEvidence:'router_response',snapshot,report:{success:false,status:'failed',code:'TargetAiMoGHNotFound',effects:null,compilation:{phase:'None',succeeded:false,diagnostics:[]}}}} as unknown as ExecutionRecord;
}
test('exact pre-session missing GH runner can retry the same code, never another target or uncertain effects',()=>{
  const e=missing(); assert.equal(repairableFailure(e),true); assert.equal(matchesRepair(e,target,e.submit.operationOrCode),true);
  assert.equal(matchesRepair(e,{...target,documentId:id()} as TargetAddress,e.submit.operationOrCode),false);
  for(const change of [
    (e:ExecutionRecord)=>{e.result!.sourceEvidence='router_query';},
    (e:ExecutionRecord)=>{e.result!.snapshot.resultCompleteness='incomplete';},
    (e:ExecutionRecord)=>{e.result!.report!.compilation.succeeded=true;},
    (e:ExecutionRecord)=>{e.result!.report!.effects={createdCount:1,deletedCount:0,createdIds:[],deletedIds:[]};},
    (e:ExecutionRecord)=>{e.submit.operationOrCode={kind:'sequence',onFailure:'Abort',steps:[e.submit.operationOrCode as never]};e.result!.report!.failedStepIndex=0;},
    (e:ExecutionRecord)=>{e.result!.report!.code='RuntimeException';},
    (e:ExecutionRecord)=>{e.submit.target={...target,scope:'GhDocument'} as TargetAddress;},
    (e:ExecutionRecord)=>{e.result!.report!.target=target;},
  ]){const invalid=missing();change(invalid);assert.equal(repairableFailure(invalid),false);}
});

test('continuation draft access stays inside the generated task chain and recorded artifact set',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aimo-facade-prior-')); const store=new Store(dir,true);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const visual=new VisualWorkflow(store);const ref={artifactId:id(),version:1};
  const first={projectId:'p',run:{runId:id(),conversationId:'c',acceptedAt:'2026-09-09T13:00:00Z',frozenInput:{intent:'Build facade'},artifactRefs:[ref]}} as unknown as RunRecord;
  const next=structuredClone(first);next.run.runId=id();next.run.acceptedAt='2026-09-09T14:00:00Z';next.run.frozenInput.intent='继续';store.put('run',first.run.runId,first);store.put('run',next.run.runId,next);
  const artifact={...ref,origin:'generated',availability:'available',projectId:'p',sourceRunId:first.run.runId,kind:'file'} as Artifact;
  assert.equal(visual.authorizesPriorArtifact(next,artifact),true);
  assert.equal(visual.authorizesPriorArtifact(next,{...artifact,projectId:'other'}),false);
  assert.equal(visual.authorizesPriorArtifact(next,{...artifact,artifactId:id()}),false);
  assert.equal(visual.authorizesPriorArtifact(next,{...artifact,sourceRunId:next.run.runId}),false);
  first.run.conversationId='other';store.put('run',first.run.runId,first);assert.equal(visual.authorizesPriorArtifact(next,artifact),false);
  first.run.conversationId='c';store.put('run',first.run.runId,first);next.run.frozenInput.intent='A different task';store.put('run',next.run.runId,next);assert.equal(visual.authorizesPriorArtifact(next,artifact),false);
});

test('preview activation needs editable Rhino permission even when GH is editable',()=>{
  const rhino={kind:'host_selector',deviceId:target.deviceId,hostInstanceId:target.hostInstanceId,targetKind:'Rhino',scope:'RhinoDocument',documentId:id()} as const;
  const document={...target,scope:'GhDocument'} as TargetAddress;
  const set={conversationId:'c',revision:0,routingMode:'auto',updatedAt:now(),entries:[{entryId:'gh',target:document,role:'edit',label:'GH',provenance:'user'},{entryId:'r',target:rhino,role:'read',label:'R',provenance:'user'}]} as const;
  const discovery={targets:{targets:[],relationships:[{hostInstanceId:rhino.hostInstanceId,ghDocumentId:target.documentId,rhinoDocumentId:rhino.documentId}]}};
  assert.throws(()=>bindRhinoOutput(set as never,document,{kind:'operation',name:'gh_prepare_preview',version:'1.1.0',parameters:{}},discovery as never),/editable Rhino/);
});

test('blocked evidence points at the preview repair and never stops on a cycle count',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aimo-facade-blocked-'));const store=new Store(dir,true);t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const visual=new VisualWorkflow(store);const run={projectId:'p',run:{runId:id(),conversationId:'c',acceptedAt:now(),frozenInput:{intent:'Build facade'},frozenInputRefs:[]}} as unknown as RunRecord;store.put('run',run.run.runId,run);
  const obligation=visual.declare(run,{action:'declare',title:'Facade',criteria:['Visible facade'],referenceRefs:[]},target);
  const key=obligation.obligationId;const saved=store.require<any>('visual_obligation',key);saved.state='blocked';saved.corrections=2;store.put('visual_obligation',key,saved);
  assert.throws(()=>visual.requireDeclared(run,target),/gh_prepare_preview/);
  assert.doesNotThrow(()=>visual.requireDeclared(run,target,undefined,true));
  assert.throws(()=>visual.assertComplete(run),/incomplete|acquired/);
  saved.state='revise';store.put('visual_obligation',key,saved);
  const e={submit:{executionId:id(),runId:run.run.runId,conversationId:'c',target,operationOrCode:{kind:'operation',name:'gh_prepare_preview',version:'1.1.0',parameters:{}}},visualChange:true} as unknown as ExecutionRecord;
  visual.changed(run,e);assert.equal(visual.list(run)[0]!.corrections,2,'a trusted preview repair is not a design correction');
  assert.equal(visual.list(run)[0]!.state,'pending');
  // 🔴 原先这里断言 corrections=3 会被拒（"three cycles"）。修订上限已随 goal 模式移除：
  // 第四轮、第十轮都不该因为次数被拦，停止只来自"画面没有变化"或"图拿不到"。
  saved.state='blocked';saved.corrections=3;store.put('visual_obligation',key,saved);
  assert.doesNotThrow(()=>visual.requireDeclared(run,target,undefined,true));
});
