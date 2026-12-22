// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

for (const [error, recover] of [['WebSocket closed 1006',true],['ECONNRESET',true],['network timeout',true],['401 Unauthorized',false],['refresh_token_reused: network timeout',false],['usage limit has been reached',false],['429 quota exceeded',false],['invalid request',false],['unclassified failure',false],['length',false],['aborted',false]] as const) {
  test(`real Pi SDK ${recover ? 'recovers' : 'stops'}: ${error}`, { timeout: 15000 }, async t => {
    const directory=mkdtempSync(join(tmpdir(),'aimo-transport-'));
    const provider='recovery-test',model='fixture';const cost={input:0,output:0,cacheRead:0,cacheWrite:0};let turns=0;
    const create=ModelRuntime.create.bind(ModelRuntime);
    t.mock.method(ModelRuntime,'create',async (options:Parameters<typeof ModelRuntime.create>[0])=>{
      const runtime=await create(options);
      // Isolate Cloud transport recovery from SDK automatic compaction with the full production tool catalog.
      runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text'],cost,contextWindow:131072,maxTokens:1024}],streamSimple:(_model,context)=>{
        turns++;assert.ok(turns<=3);
        if(turns===2)assert.match(JSON.stringify(context.messages),/cause transport/);
        const content:AssistantMessage['content']=turns===1 ? [{type:'text',text:'Partial response; not delivered.'},{type:'toolCall',id:'partial-never-dispatch',name:'aimo_create_code',arguments:{name:'unsafe.cs',content:'never dispatch'}}]
          : turns===2 ? [{type:'toolCall',id:id(),name:'aimo_complete',arguments:{summary:'Recovered delivery',artifactRefs:[]}}] : [{type:'text',text:'Done.'}];
        const stopReason=turns===1?(error==='length'?'length':error==='aborted'?'aborted':'error'):turns===2?'toolUse':'stop';
        const message:AssistantMessage={role:'assistant',content,api:'openai-completions',provider,model,stopReason,...(turns===1?{errorMessage:error}:{}),timestamp:Date.now()+turns,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{...cost,total:0}}};
        const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});
        if(stopReason==='error' || stopReason==='aborted')stream.push({type:'error',reason:stopReason,error:message});else stream.push({type:'done',reason:stopReason,message});
        return stream;
      }});return runtime;
    });
    const service=new AiMoSessionService({dataDirectory:directory,initialize:true,publicUrl:'http://localhost',pi:{provider,model,apiKey:'test-only'},accounts:[{principalId:'u',accountName:'u',displayName:'u',credentialHash:credentialHash('test')}]});
    t.after(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
    const actor={kind:'user' as const,principalId:'u',sessionId:'',csrfToken:''};const project=service.createProject(actor,'test');const c=service.createConversation(actor,project.projectId,{title:'test'});
    const receipt=service.submit(actor,c.conversationId,{clientRequestId:id(),intent:'Deliver a response',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
    const until=Date.now()+10000;
    while(service.getRun(actor,receipt.runId).run.phase!=='terminal'){assert.ok(Date.now()<until);await new Promise(resolve=>setTimeout(resolve,10));}
    const run=service.getRun(actor,receipt.runId).run;
    assert.equal(run.outcome,recover?'succeeded':/401|429|refresh_token_reused|usage limit/.test(error)?'blocked':'failed',JSON.stringify(run.error));assert.equal(turns,recover?3:1);
    if (/refresh_token_reused/.test(error)) assert.equal(run.blockers?.[0].blockedBy, 'auth');
    assert.equal(service.store.all('execution').length,0);assert.equal(service.artifacts.list(project.projectId).length,0);
    const messages=service.conversation(actor,c.conversationId).messages;assert.ok(messages.some(m=>m.incomplete && m.text.startsWith('Partial')));
    assert.ok(!messages.some(m=>m.tool?.toolCallId==='partial-never-dispatch'));
    assert.ok(!JSON.stringify(run).includes(error));
    const entries=readFileSync(service.conversationRecord(actor,c.conversationId).transcriptPath,'utf8').trim().split('\n').map(l=>JSON.parse(l));
    assert.equal(entries.filter(e=>e.message?.role==='user').length,1);assert.equal(entries.filter(e=>e.customType==='aimo.run').length,1);
    if(recover){assert.equal(run.recovery?.transportAttempts,1);assert.equal(run.recovery?.attempt,1);}
  });
}
