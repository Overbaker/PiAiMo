// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

test('EmbeddedPi preserves unequal planning branches and a reasoned stage revision', {timeout:30000}, async t=>{
  const directory=mkdtempSync(join(tmpdir(),'aimo-pi-hierarchy-'));
  const provider='hierarchy-script',model='scripted',cost={input:0,output:0,cacheRead:0,cacheWrite:0};let turn=0;
  const call=(arguments_:Record<string,unknown>)=>({type:'toolCall' as const,id:id(),name:'todo',arguments:arguments_});
  const steps:AssistantMessage['content'][]=[
    [call({action:'create',kind:'group',subject:'总体设计',planningBasis:'暂按概念阶段组织'})],
    [call({action:'create',parent:1,subject:'场地判断',checks:['识别缺失资料'],deliveries:['场地说明']})],
    [call({action:'update',id:2,status:'in_progress'})],
    [{type:'text',text:'场地说明：缺少测绘资料，保留相关假设。'},call({action:'update',id:2,status:'completed',review:{checks:['场地说明列明缺少测绘资料'],deliveries:['场地说明已交付']}})],
    [call({action:'update',id:1,planningBasis:'已确认进入深化阶段，增加结构接口复核',reason:'用户明确深化范围'})],
    [call({action:'create',kind:'group',parent:1,subject:'结构协调',reason:'深化阶段单列高风险接口'})],
    [call({action:'create',parent:3,subject:'连接接口复核',checks:['说明复核依据'],deliveries:['接口说明'],reason:'细化结构协调分支'})],
    [call({action:'update',id:4,status:'in_progress'})],
    [{type:'text',text:'接口说明：复核基于当前示意，结构计算仍待专业确认。'},call({action:'update',id:4,status:'completed',review:{checks:['说明以当前示意为依据，计算待专业确认'],deliveries:['接口说明已交付']}})],
    [{type:'toolCall',id:id(),name:'aimo_complete',arguments:{summary:'已交付两项说明。',artifactRefs:[]}}],
    [{type:'text',text:'场地与接口说明已交付。'}],
  ];
  const create=ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime,'create',async(options:Parameters<typeof ModelRuntime.create>[0])=>{
    const runtime=await create(options);runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text'],cost,contextWindow:131072,maxTokens:1024}],streamSimple:(_model,context)=>{
      if(turn>=7){const persisted=JSON.stringify(context.messages);assert.match(persisted,/增加结构接口复核/);assert.match(persisted,/说明复核依据/);}
      const content=steps[turn++];assert.ok(content,'script exhausted');const stopReason=content.some(part=>part.type==='toolCall')?'toolUse':'stop';
      const message:AssistantMessage={role:'assistant',content,api:'openai-completions',provider,model,stopReason,timestamp:Date.now()+turn,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{...cost,total:0}}};
      const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});stream.push({type:'done',reason:stopReason,message});return stream;
    }});return runtime;
  });
  const service=new AiMoSessionService({dataDirectory:join(directory,'data'),initialize:true,publicUrl:'http://127.0.0.1:3000',taskProgress:true,accounts:[{principalId:'u',accountName:'u',displayName:'u',credentialHash:credentialHash('test-only')}],pi:{provider,model,apiKey:'test-only'}});
  t.after(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
  const login=service.auth.login('u','test-only'),actor=service.auth.authenticate('aimo_session='+login.sessionId,undefined),project=service.createProject(actor,'Hierarchy'),conversation=service.createConversation(actor,project.projectId,{title:'Hierarchy'});
  const receipt=service.submit(actor,conversation.conversationId,{clientRequestId:id(),intent:'整理场地并深化结构接口，交付说明',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
  const deadline=Date.now()+15000;while(service.getRun(actor,receipt.runId).run.phase!=='terminal'){assert.ok(Date.now()<deadline,'timed out');await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(service.getRun(actor,receipt.runId).run.outcome,'succeeded',JSON.stringify(service.getRun(actor,receipt.runId).run.error));
  const plan=service.progress.record(receipt.runId)!.plan;
  assert.equal(plan.steps[1]!.parentStepId,plan.steps[0]!.stepId);assert.equal(plan.steps[3]!.parentStepId,plan.steps[2]!.stepId);
  assert.equal(plan.steps.filter(step=>step.kind!=='group' && step.status==='completed').length,2);
  assert.match(plan.planningBasis!,/深化阶段/);
});

test('real EmbeddedPi persists task progress and keeps later runs and global resources separate', {timeout:30000}, async t=>{
  const directory=mkdtempSync(join(tmpdir(),'aimo-pi-todo-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const provider='aimo-todo-test',model='scripted',cost={input:0,output:0,cacheRead:0,cacheWrite:0};
  let turn=0;
  const create=ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime,'create',async(options:Parameters<typeof ModelRuntime.create>[0])=>{
    const runtime=await create(options);
    runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text'],cost,contextWindow:131072,maxTokens:1024}],streamSimple:(_model,context)=>{
      assert.ok(getCurrentTools(context.messages)?.some(t=>t.name==='todo'));
      assert.ok(!getCurrentTools(context.messages)?.some(t=>t.name==='untrusted_tool' || t.name==='bash'));
      assert.doesNotMatch(getCurrentSystemPrompt(context.messages)??'',/UNTRUSTED_PROGRESS_CONFIG/);
      const call=(name:string,args:Record<string,unknown>)=>({type:'toolCall' as const,id:id(),name,arguments:args});
      let content:AssistantMessage['content'];
      switch(++turn){
        case 1:content=[call('todo',{action:'create',kind:'group',subject:'概念设计',planningBasis:'暂按概念阶段组织'}),call('todo',{action:'create',subject:'整理场地约束',parent:1,checks:['保留不确定约束'],deliveries:['场地约束说明'],delivery:'response'})];break;
        case 2:{assert.match(JSON.stringify(context.messages),/保留不确定约束/);content=[call('todo',{action:'update',id:2,status:'in_progress',activeForm:'整理场地约束'})];break;}
        case 3:content=[{type:'text',text:'场地约束已整理，缺少测绘数据的约束保留为待确认，可继续生成方案。'},call('todo',{action:'update',id:2,status:'completed',review:{checks:['回复保留了缺少测绘数据的约束'],deliveries:['场地约束说明已在回复中交付']}})];break;
        case 4:content=[call('aimo_complete',{summary:'约束报告已交付。',artifactRefs:[]})];break;
        case 5:content=[{type:'text',text:'整理完成。'}];break;
        case 6:content=[call('todo',{action:'list'})];break;
        case 7:{ const last=context.messages.filter(m=>m.role==='toolResult').at(-1);assert.ok(last);assert.match(JSON.stringify(last),/"tasks":\[\]/);content=[call('aimo_complete',{summary:'简单问题已回答。',artifactRefs:[]})];break; }
        case 8:content=[{type:'text',text:'可以。'}];break;
        default:throw new Error('Unexpected provider turn '+turn);
      }
      const stopReason=content.some(c=>c.type==='toolCall')?'toolUse':'stop';
      const message:AssistantMessage={role:'assistant',content,api:'openai-completions',provider,model,stopReason,timestamp:Date.now()+turn,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{...cost,total:0}}};
      const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});stream.push({type:'done',reason:stopReason,message});return stream;
    }});return runtime;
  });
  const options={dataDirectory:join(directory,'data'),initialize:true,publicUrl:'http://127.0.0.1:3000',taskProgress:true,accounts:[{principalId:'u',accountName:'u',displayName:'u',credentialHash:credentialHash('test-only')}],pi:{provider,model,apiKey:'test-only'}};
  let service=new AiMoSessionService(options);
  t.after(async()=>{await service.close();});
  const config=join(options.dataDirectory,'pi-config','extensions');mkdirSync(config,{recursive:true});writeFileSync(join(config,'untrusted.ts'),'throw new Error("UNTRUSTED_PROGRESS_CONFIG")');
  const login=service.auth.login('u','test-only'),actor=service.auth.authenticate('aimo_session='+login.sessionId,undefined);
  const project=service.createProject(actor,'Progress'),conversation=service.createConversation(actor,project.projectId,{title:'Progress'});
  const submit=()=>service.submit(actor,conversation.conversationId,{clientRequestId:id(),intent:'整理约束',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
  async function finish(runId:string){const deadline=Date.now()+10000;while(service.getRun(actor,runId).run.phase!=='terminal'){assert.ok(Date.now()<deadline,'loop timed out');await new Promise(r=>setTimeout(r,10));}assert.equal(service.getRun(actor,runId).run.outcome,'succeeded',JSON.stringify(service.getRun(actor,runId).run.error));}
  const first=submit();await finish(first.runId);
  const snapshot=service.conversation(actor,conversation.conversationId);
  const plan=snapshot.messages.find(m=>m.taskPlan)?.taskPlan;assert.ok(plan);assert.equal(plan.steps[0]?.status,'completed');assert.equal(plan.steps[0]?.messageIds.length,0);assert.equal(plan.steps[1]?.messageIds.length,1);assert.equal(plan.steps[1]?.parentStepId,plan.steps[0]?.stepId);assert.deepEqual(plan.steps[1]?.checks,['保留不确定约束']);assert.deepEqual(service.runView(actor,first.runId).taskPlan,plan);
  assert.ok(service.store.replay(conversation.conversationId,0).some(e=>e.type==='message.completed' && e.payload.taskPlan));
  const path=service.conversationRecord(actor,conversation.conversationId).transcriptPath;
  assert.match(readFileSync(path,'utf8'),/"toolName":"todo"/);
  await service.close();service=new AiMoSessionService({...options,initialize:false});
  assert.deepEqual(service.conversation(actor,conversation.conversationId).messages.find(m=>m.taskPlan)?.taskPlan,plan);
  const second=submit();await finish(second.runId);assert.equal(service.runView(actor,second.runId).taskPlan,undefined);
  assert.equal(service.conversation(actor,conversation.conversationId).messages.filter(m=>m.taskPlan).length,1);
});
