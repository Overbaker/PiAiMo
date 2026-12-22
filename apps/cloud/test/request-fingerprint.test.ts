// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { collapseSystemMessages } from '@earendil-works/pi-ai/utils/transcript';
import assert from 'node:assert/strict';
import type { SessionRunContext } from '@aimo/contracts';
import {requestFingerprinter} from '../src/request-fingerprint.js';
import {recordDiagnostic,requestCoverage,type RunMetrics} from '../src/workflow-metrics.js';
test('request diagnostics distinguish a changed prefix from append-only history without content',()=>{
 const observe=requestFingerprinter(),body={model:'test',instructions:'private instructions',tools:[],prompt_cache_key:'secret-key',input:[{role:'user',content:'private text'}]};
 const first=observe(body);assert.equal(first.commonPrefixItems,0);
 const second=observe({...body,input:[...body.input,{role:'assistant',content:'answer'}]});assert.equal(second.commonPrefixItems,1);assert.equal(second.headerChanged,false);
 const changed=observe({...body,instructions:'new',input:[{role:'user',content:'changed'}]});assert.equal(changed.commonPrefixItems,0);assert.equal(changed.headerChanged,true);
 assert.equal(first.firstChangedIndex,undefined);assert.equal(second.firstChangedIndex,undefined,'append-only history has no changed item');
 assert.equal(changed.firstChangedIndex,0);assert.equal(changed.firstChangedType,'user');
 const grown=observe({...body,input:[{role:'user',content:'changed'},{type:'function_call',call_id:'private-call',arguments:'{}'},{type:'message',role:'assistant',content:'answer'}]});assert.equal(grown.firstChangedIndex,undefined);
 const rewritten=observe({...body,input:[{role:'user',content:'changed'},{type:'function_call',call_id:'private-call',arguments:'{"x":1}'},{type:'message',role:'assistant',content:'answer'}]});
 assert.equal(rewritten.firstChangedIndex,1);assert.equal(rewritten.firstChangedType,'function_call');assert.equal(rewritten.commonPrefixItems,1);
 const shorter=observe({...body,input:[{role:'user',content:'changed'}]});assert.equal(shorter.firstChangedIndex,1);assert.equal(shorter.firstChangedType,'removed');
 assert.doesNotMatch(JSON.stringify([first,second,changed,grown,rewritten,shorter]),/private|secret-key|answer/);
 const coverage=requestCoverage({modelTurns:3,invalidToolCalls:0,requests:[second,{...rewritten,requestId:'r2'},shorter]});
 assert.equal(coverage.prefixBreaks,2);assert.deepEqual(coverage.firstPrefixBreak,{requestId:'r2',index:1,type:'function_call'});assert.equal(coverage.prefixStability,'broken');
 assert.equal(requestCoverage({modelTurns:1,invalidToolCalls:0,requests:[shorter]}).firstPrefixBreak?.requestId,null,'a break without a request id stays readable');
 assert.equal(requestCoverage({modelTurns:1,invalidToolCalls:0,requests:[second]}).prefixStability,'stable');assert.equal(requestCoverage({modelTurns:2,invalidToolCalls:0,requests:[second]}).prefixStability,'unknown');
 assert.equal('prefixBreaks' in requestCoverage({modelTurns:1,invalidToolCalls:0,requests:[second]}),false);
 const metrics:RunMetrics={modelTurns:0,invalidToolCalls:0};for(let i=0;i<70;i++)recordDiagnostic(metrics,second);assert.equal(metrics.requests?.length,64);
 for(const name of ['todo','aimo_working_set','aimo_inspect_target'])recordDiagnostic(metrics,{kind:'tool',name,durationMs:1,isError:false,source:'cloud'});
 assert.equal(metrics.tools?.todo?.calls,1);assert.equal(metrics.tools?.unregistered,undefined);
});

test('EmbeddedPi appends persisted plan snapshots without rewriting earlier model requests',{timeout:15000},async t=>{
 const {mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {ModelRuntime}=await import('@earendil-works/pi-coding-agent');
 const {createAssistantMessageEventStream}=await import('@earendil-works/pi-ai');
 const {EmbeddedPi,loadBundle,bundleRef}=await import('../src/pi.js');
 const {id}=await import('../src/store.js');
 const dir=mkdtempSync(join(tmpdir(),'aimo-prefix-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const provider='prefix-test',model='fixture';let turn=0,state=0,previous:unknown[]=[];
 const create=ModelRuntime.create.bind(ModelRuntime);
 t.mock.method(ModelRuntime,'create',async(options:Parameters<typeof ModelRuntime.create>[0])=>{
   const runtime=await create(options);runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:131072,maxTokens:1024}],streamSimple:(_model,context)=>{
     context=collapseSystemMessages(context);
     assert.deepEqual(context.messages.slice(0,previous.length),previous,'an earlier request must remain an identical prefix');previous=structuredClone(context.messages);
     const content=++turn<4?[{type:'toolCall' as const,id:id(),name:'todo',arguments:{action:'list'}}]:[{type:'text' as const,text:'完成'}];
     const message={role:'assistant' as const,content,api:'openai-completions' as const,provider,model,stopReason:turn<4?'toolUse' as const:'stop' as const,timestamp:Date.now(),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
     const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});stream.push({type:'done',reason:message.stopReason,message});return stream;
   }});return runtime;
 });
 const pi=new EmbeddedPi({provider,model,apiKey:'test-only'});
 const bundle=loadBundle();
 const session=await pi.open({workingDirectory:dir,transcriptPath:join(dir,'test.jsonl'),bundle,callbacks:{
  todo:async()=>({content:[{type:'text',text:JSON.stringify({revision:++state})}],details:{tasks:[],nextId:1}}),todoState:()=>({revision:state}),
  discover:async()=>({}),execute:async()=>({}),requestInput:async()=>[],createCode:async()=>({artifactId:id(),version:1}),complete:async()=>{},delta(){},syncHistory(){},modelTurn(){},
 }});
 const context:SessionRunContext={runId:id(),conversationId:id(),agentId:id(),skillBundleRef:bundleRef(bundle),authorizedArtifactRefs:[],
  frozenInput:{clientRequestId:id(),intent:'检查缓存',boardId:id(),expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]}};
 try{await session.prompt(context.frozenInput.intent,context);assert.equal(turn,4);}finally{await session.dispose();}
});
