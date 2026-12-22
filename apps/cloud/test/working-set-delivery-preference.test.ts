// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ConversationWorkingSet,WorkingSetProposalRequest,TargetAddress} from '@aimo/contracts';
import {redundantRhinoDeliveryPreference} from '../src/task-intent.js';
import {requireWorkingTarget,bindRhinoOutput} from '../src/working-set.js';
import {actor,eventually,ManagedPiFactory,newTask,serviceAt,waitForAbort} from './support/round2.js';
import {id,now} from '../src/store.js';

const target:TargetAddress={kind:'host_selector',deviceId:'device-scope',hostInstanceId:id(),targetKind:'Rhino',scope:'RhinoDocument',documentId:id(),targetGeneration:1};
const current:ConversationWorkingSet={conversationId:id(),revision:1,routingMode:'auto',deliveryMode:'auto',entries:[{entryId:id(),target,role:'edit',label:'User selected target',provenance:'user'}],updatedAt:now()};
const change:WorkingSetProposalRequest={expectedRevision:1,routingMode:'auto',deliveryMode:'rhino_geometry',entries:structuredClone(current.entries),reason:'PNG and successful Rhino programs are the requested output.'};

test('PNG/program format suggestion is redundant even when label and entry ID presentation differ',()=>{
 assert.equal(redundantRhinoDeliveryPreference(current,change,false),true);
 assert.equal(redundantRhinoDeliveryPreference(current,{...change,entries:change.entries.map(entry=>({...entry,entryId:id(),label:'Renamed display label'}))},false),true);
 assert.equal(redundantRhinoDeliveryPreference({...current,routingMode:'fixed'},{...change,routingMode:'fixed'},false),true);
 assert.equal(current.deliveryMode,'auto');assert.equal(change.deliveryMode,'rhino_geometry');
});

test('delivery-only correction never swallows stale revision, changed authority or an existing GH commitment',()=>{
 for(const modified of [
  {...change,expectedRevision:0},
  {...change,routingMode:'fixed' as const},
  {...change,entries:change.entries.map(entry=>({...entry,role:'output' as const}))},
  {...change,entries:change.entries.map(entry=>({...entry,target:{...target,documentId:id()} as TargetAddress}))},
  {...change,entries:change.entries.map(entry=>({...entry,outputTarget:{...target,documentId:id()} as TargetAddress}))},
  {...change,entries:[...change.entries,{entryId:id(),artifactRef:{artifactId:id(),version:1},role:'reference' as const,label:'New source',provenance:'user' as const}]},
  {...change,entries:[]},
  {...change,deliveryMode:'gh_parametric' as const},
 ])assert.equal(redundantRhinoDeliveryPreference(current,modified,false),false,JSON.stringify(modified));
 assert.equal(redundantRhinoDeliveryPreference(current,change,true),false);
 assert.equal(redundantRhinoDeliveryPreference({...current,deliveryMode:'gh_parametric'},change,false),false);
});

test('file preferences neither authorize read-to-edit changes nor GH Bake output',()=>{
 const read={...current,entries:current.entries.map(entry=>({...entry,role:'read' as const}))};
 assert.equal(redundantRhinoDeliveryPreference(read,{...change,entries:current.entries},false),false);
 const gh:TargetAddress={kind:'host_selector',deviceId:target.deviceId,hostInstanceId:target.hostInstanceId,targetKind:'Grasshopper',scope:'GhDocument',documentId:id()};
 const set={...read,deliveryMode:'gh_parametric' as const,entries:[...read.entries,{entryId:id(),target:gh,role:'edit' as const,label:'GH',provenance:'user' as const}]};
 const code={kind:'code' as const,lane:'GhCode' as const,codeArtifactRef:{artifactId:id(),version:1}};
 assert.throws(()=>requireWorkingTarget(read,target,code),/read-only/);
 assert.throws(()=>bindRhinoOutput(set,gh,code,{targets:{targets:[],relationships:[{hostInstanceId:target.hostInstanceId,ghDocumentId:gh.documentId,rhinoDocumentId:target.documentId,source:'native',observedAt:now()}]}} as never),/Bake permission/);
});

for(const mode of ['same_scope','cosmetic','legacy_gh_continuation','foreign_gh_history'] as const)test(`real session working-set correction: ${mode}`,async()=>{
 const directory=mkdtempSync(join(tmpdir(),'aimo-delivery-preference-'));let received:any,service:ReturnType<typeof serviceAt>;
 const factory=new ManagedPiFactory(async(_manager,callbacks,context,signal)=>{
  const set=service.getWorkingSet(actor,context.conversationId);
  received=await callbacks.workingSet!({expectedRevision:set.revision,routingMode:set.routingMode,deliveryMode:'rhino_geometry',entries:mode==='cosmetic'?set.entries.map(entry=>({...entry,entryId:id(),label:'Same target with another label'})):set.entries,reason:'Only PNG previews and executed Rhino parameter programs are requested.'},signal,'delivery-preference-tool');
  await waitForAbort(signal);
 });
 service=serviceAt(directory,factory,true);
 try{
  const task=newTask(service),set={...structuredClone(current),conversationId:task.conversation.conversationId};
  service.store.put('working_set',task.conversation.conversationId,set);
  if(mode==='legacy_gh_continuation'||mode==='foreign_gh_history')service.store.put('run',id(),{
   principalId:mode==='foreign_gh_history'?'other':actor.principalId,projectId:task.project.projectId,
   run:{runId:id(),conversationId:task.conversation.conversationId,phase:'terminal',outcome:'failed',acceptedAt:'2026-01-01T00:00:00.000Z',frozenInput:{...task.intent,intent:'用GH复刻建筑立面'}},
  });
  const receipt=service.submit(actor,task.conversation.conversationId,{...task.intent,intent:mode.endsWith('history')||mode==='legacy_gh_continuation'?'继续':'只交付PNG截图和成功执行的Rhino参数程序，不上传整个3DM。'});
  await eventually(()=>received!==undefined||service.getRun(actor,receipt.runId).run.phase==='waiting_input','Scope correction did not settle');
  const actual=service.getRun(actor,receipt.runId);
  if(mode==='legacy_gh_continuation'){
   assert.equal(received,undefined);assert.equal(actual.run.phase,'waiting_input');assert.ok(actual.workingSetProposalId);assert.equal(service.store.all('working_set_proposal').length,1);
  }else{
   assert.ok(received,'Equivalent-scope output preference must not open a user question');assert.equal(received.adjustment,'not_needed');assert.match(received.guidance,/not a file-export selector/);
   assert.equal(actual.run.phase,'running');assert.equal(actual.run.inputRequest,undefined);assert.equal(actual.workingSetProposalId,undefined);assert.equal(service.store.all('working_set_proposal').length,0);assert.equal(service.store.all('input_answer').length,0);
  }
  assert.deepEqual(service.getWorkingSet(actor,task.conversation.conversationId),set,'No preference, entry, target, role or working-set revision may change');
  assert.equal(service.store.all('execution').length,0);
 }finally{await service.close();rmSync(directory,{recursive:true,force:true});}
});
