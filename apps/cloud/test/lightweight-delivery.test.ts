// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {declinesRhinoModelUpload,requestedModelFile,requestsLightweightDelivery} from '../src/continuation-evidence.js';
import {actor,newTask,serviceAt,ManagedPiFactory} from './support/round2.js';
import {id} from '../src/store.js';
import {PROGRAM_MEDIA_TYPE} from '@aimo/contracts';
import {Artifacts} from '../src/artifacts.js';
import {publishParameterProgram} from '../src/parameter-programs.js';

test('explicit lightweight delivery neither requires nor silently authorizes a full Rhino upload',()=>{
  for(const intent of ['不需要上传整个3DM模型，只需要提供截图/GH等轻量文件','仅交付截图与参数程序，Rhino模型留在本机；不要上传整个模型。','Do not upload the full Rhino model; deliver screenshots and a parameter program.'])assert.equal(declinesRhinoModelUpload(intent),true,intent);
  assert.equal(requestedModelFile('仅交付截图与参数程序，Rhino模型留在本机；不要上传整个模型。'),undefined);
  assert.equal(requestedModelFile('交付可下载的Rhino模型'),'.3dm');
  assert.equal(requestedModelFile('交付GH文件'),'.gh');
  assert.equal(declinesRhinoModelUpload('不要上传整个3DM；但现在上传整个3DM模型。'),false);
  assert.equal(declinesRhinoModelUpload('Do not upload Rhino; now upload the Rhino model.'),false);
  assert.equal(declinesRhinoModelUpload('请上传3DM，名称为“不要上传整个3DM”。'),false);
  assert.equal(requestsLightweightDelivery('不要上传 Rhino 文件，只告诉我当前对象数量'),false);
  assert.equal(requestsLightweightDelivery('不要上传 Rhino 文件，也不要提供截图，只告诉我对象数量'),false);
  assert.equal(requestsLightweightDelivery('Do not upload Rhino; do not provide screenshots, just report the object count.'),false);
  assert.equal(requestsLightweightDelivery('不需要上传整个3DM模型，只需要提供截图/GH等轻量文件'),true);
});

test('lightweight completion still requires a real generated deliverable and preserves visual verification',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lightweight-completion-')),service=serviceAt(dir,new ManagedPiFactory(),true);
  t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  const {project,conversation,intent}=newTask(service),runId=id();
  const record={projectId:project.projectId,principalId:actor.principalId,bundle:service.bundle,modelState:'running',metrics:{modelTurns:0,invalidToolCalls:0},run:{runId,conversationId:conversation.conversationId,acceptedAt:new Date().toISOString(),phase:'running',outcome:null,frozenInput:{...intent,intent:'不要上传整个3DM模型，只交付截图与参数程序。'},frozenInputRefs:[],executionSummaries:[],artifactRefs:[],cancelSummary:{requested:false}}} as any;
  service.store.put('run',runId,record);
  assert.throws(()=>(service as any).complete(runId,'已完成',[]),e=>(e as any).error?.code==='lightweight_delivery_required');
  const artifacts=new Artifacts(service.store,service.auth,'http://localhost',()=>{});
  const invalid=artifacts.createManaged(project.projectId,runId,'invalid-program.json','{}','json',PROGRAM_MEDIA_TYPE);
  const bad=service.store.require<any>('run',runId);bad.run.artifactRefs=[invalid];service.store.put('run',runId,bad);
  assert.throws(()=>(service as any).complete(runId,'无效JSON不是可复用程序',[invalid]),e=>(e as any).error?.code==='lightweight_delivery_required');
  const {programRef:ref}=publishParameterProgram(artifacts,project.projectId,runId,{title:'Lightweight program',lane:'CSharpCode',parameters:[{name:'height',label:'高度',type:'number',default:1,minimum:0,maximum:10}],template:'public class Script_Instance : AiMoCore.CSharpScriptInstance { public override AiMoCore.ScriptReturnValue Main() { return {{aimo:height}}; } }'});
  const current=service.store.require<any>('run',runId);current.run.artifactRefs=[ref];service.store.put('run',runId,current);
  service.visual.declare(current,{action:'declare',title:'appearance still required',criteria:['完整检查'],referenceRefs:[]},{kind:'router_local',deviceId:'fixture'});
  assert.throws(()=>(service as any).complete(runId,'程序存在但视觉未完成',[ref]),/visual review/);
});

test('declined native output is refused before discovery, file creation or host dispatch',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lightweight-delivery-')),service=serviceAt(dir,new ManagedPiFactory(),true);
  t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  const {project,conversation,intent}=newTask(service),runId=id();
  service.store.put('run',runId,{projectId:project.projectId,principalId:actor.principalId,bundle:service.bundle,modelState:'running',metrics:{modelTurns:0,invalidToolCalls:0},run:{runId,conversationId:conversation.conversationId,acceptedAt:new Date().toISOString(),phase:'running',outcome:null,frozenInput:{...intent,intent:'不要上传整个3DM模型，只交付截图与参数程序。'},frozenInputRefs:[],executionSummaries:[],artifactRefs:[],cancelSummary:{requested:false}}});
  t.mock.method(service.devices,'discover',async()=>assert.fail('No discovery for a declined export'));
  await assert.rejects((service as any).execute(runId,id(),{kind:'operation',name:'save_document_as',version:'1.0.0',parameters:{Path:'aimo-managed-output'}},[],undefined,'not-resolved-because-export-refused',undefined,{name:'declined.3dm'},true),e=>(e as any).error?.code==='native_model_upload_declined');
  assert.equal(service.store.all('execution').length,0);
  const original=service.store.require<any>('run',runId),continuedId=id();
  service.store.put('run',continuedId,{...original,run:{...original.run,runId:continuedId,acceptedAt:new Date(Date.parse(original.run.acceptedAt)+1000).toISOString(),frozenInput:{...original.run.frozenInput,intent:'继续'}}});
  await assert.rejects((service as any).execute(continuedId,id(),{kind:'operation',name:'save_document_as',version:'1.0.0',parameters:{Path:'aimo-managed-output'}},[],undefined,'not-resolved-because-export-refused',undefined,{name:'declined.3dm'},true),e=>(e as any).error?.code==='native_model_upload_declined');
  assert.equal(service.store.all('execution').length,0);
});
