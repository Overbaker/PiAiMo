// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {actor,newTask,serviceAt,ManagedPiFactory} from './support/round2.js';
import {id} from '../src/store.js';
import {Artifacts} from '../src/artifacts.js';
for(const intent of ['继续','用一句话解释自然采光'])test('continued file obligation: '+intent,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'continued-file-')),service=serviceAt(dir,new ManagedPiFactory(),true);t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
 const {project,conversation,intent:base}=newTask(service),priorId=id(),runId=id();
 const source={projectId:project.projectId,principalId:actor.principalId,bundle:service.bundle,modelState:'stopped',metrics:{modelTurns:0,invalidToolCalls:0},run:{runId:priorId,conversationId:conversation.conversationId,acceptedAt:'2026-09-15T10:00:00Z',phase:'terminal',outcome:'cancelled',frozenInput:{...base,intent:'把模型右边细节应用到左边，保存可下载的Rhino模型。'},frozenInputRefs:[],executionSummaries:[],artifactRefs:[],cancelSummary:{requested:true}}};
 const current={...source,modelState:'running',run:{...source.run,runId,acceptedAt:'2026-09-15T11:00:00Z',phase:'running',outcome:null,frozenInput:{...base,intent},cancelSummary:{requested:false}}};
 service.store.put('run',priorId,source);service.store.put('run',runId,current);
 const complete=(service as any).complete.bind(service);
 if(intent==='继续'){
   assert.throws(()=>complete(runId,'文件尚未交付',[]),/model file|模型文件/);
   const ref=new Artifacts(service.store,service.auth,'http://localhost',()=>{}).createManaged(project.projectId,runId,'delivered.3dm','fixture-model','model','application/octet-stream');
   const updated=service.store.require<any>('run',runId);updated.run.artifactRefs=[ref];service.store.put('run',runId,updated);
   assert.throws(()=>complete(runId,'无执行证据的模型不算交付',[ref]),/model file|模型文件/);
   const executionId=id(),snapshot={executionId,outcome:'succeeded',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[ref],revision:1,cancelState:'none'};
   service.store.put('execution',executionId,{submit:{runId,conversationId:conversation.conversationId,projectId:project.projectId,executionId,operationOrCode:{kind:'operation',name:'save_document_as'},target:{kind:'router_local',deviceId:'fixture'}},snapshot,result:{snapshot,report:{success:true}}});
   const artifact=service.store.require<any>('artifact',ref.artifactId+':1');service.store.put('artifact',ref.artifactId+':1',{...artifact,sourceExecutionId:executionId});
   assert.doesNotThrow(()=>complete(runId,'文件已交付',[ref]));
 }
 else assert.doesNotThrow(()=>complete(runId,'自然光来自太阳。',[]));
});


test('continuation context serializes cancelled executions with no result and excludes foreign work',async()=>{
 const {continuationEvidence}=await import('../src/continuation-evidence.js');const {canonicalJson}=await import('@aimo/contracts');
 const source={principalId:'u',projectId:'p',run:{runId:'old',conversationId:'c',acceptedAt:'2026-09-15T10:00:00Z',frozenInput:{intent:'检查模型'}}} as any;
 const current={...source,run:{...source.run,runId:'new',acceptedAt:'2026-09-15T11:00:00Z',frozenInput:{intent:'继续'}}};
 const execution={submit:{runId:'old',projectId:'p',conversationId:'c',operationOrCode:{kind:'operation',name:'save_document_as'}},snapshot:{executionId:'original-save',dispatchState:'suppressed',outcome:'cancelled',cancelState:'acknowledged',resultCompleteness:'complete'}} as any;
 const value=continuationEvidence([source,current],[execution,{...execution,submit:{...execution.submit,conversationId:'foreign'},snapshot:{...execution.snapshot,executionId:'foreign-secret'}}],current);
 const serialized=canonicalJson(value);assert.match(serialized,/original-save/);assert.doesNotMatch(serialized,/foreign-secret/);assert.match(serialized,/"requiredModelFile":null/);
});

for(const diagnostic of [true,false])test('appearance gate follows the user deliverable: '+diagnostic,async t=>{
 const dir=mkdtempSync(join(tmpdir(),'nonvisual-')),service=serviceAt(dir,new ManagedPiFactory(),true);t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
 const {project,conversation,intent:base}=newTask(service),runId=id();
 const record={projectId:project.projectId,principalId:actor.principalId,bundle:service.bundle,modelState:'running',metrics:{modelTurns:0,invalidToolCalls:0},run:{runId,conversationId:conversation.conversationId,acceptedAt:new Date().toISOString(),phase:'running',outcome:null,frozenInput:{...base,intent:diagnostic?'只做打印通道诊断，执行Print并返回true，保持几何不变。':'生成一栋建筑并核验外观'},frozenInputRefs:[],executionSummaries:[],artifactRefs:[],cancelSummary:{requested:false}}} as any;
 service.store.put('run',runId,record);
 service.visual.declare(record,{action:'declare',title:'legacy appearance obligation',criteria:['完整模型'],referenceRefs:[]},{kind:'router_local',deviceId:'fixture'});
 if(diagnostic)assert.doesNotThrow(()=>(service as any).complete(runId,'打印结果已交付',[]));
 else assert.throws(()=>(service as any).complete(runId,'模型外观未验收',[]),/visual review/);
});


test('nonvisual scope does not waive appearance for mixed or ordinary modeling requests',async()=>{
 const {isNonvisualDiagnostic}=await import('../src/continuation-evidence.js');
 assert.equal(isNonvisualDiagnostic('只做输出通道验收：Print("生成楼体")，保持几何不变。'),true);
 assert.equal(isNonvisualDiagnostic('只做诊断，同时生成一栋楼，保持几何不变。'),false);
 assert.equal(isNonvisualDiagnostic('生成立面模型，代码说明为只读诊断'),false);
 assert.equal(isNonvisualDiagnostic('只做渲染测试，保持模型不变。'),false);
});
