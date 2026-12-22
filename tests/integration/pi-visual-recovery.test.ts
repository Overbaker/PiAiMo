// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { ExecutionRecord, RunRecord } from '../../apps/cloud/src/records.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { id } from '../../apps/cloud/src/store.js';
import { actor, account, eventually } from '../../apps/cloud/test/support/round2.js';
import { CloudArtifacts } from '../../apps/connector/src/artifacts.js';
import { Journal } from '../../apps/connector/src/journal.js';
import { ConnectorEngine } from '../../apps/connector/src/engine.js';
import { DeviceSession } from '../../apps/connector/src/channel.js';
import { RouterAdapter, type RouterPort } from '../../apps/connector/src/router.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');

test('real Pi SDK resumes a persisted image result and completes review with one original host mutation', {timeout:30000},async t=>{
  const directory=mkdtempSync(join(tmpdir(),'aimo-visual-sdk-'));const origin='https://visual.test';const provider='visual-fixture',model='fixture';
  const hostId=id(),documentId=id();let turns=0,writes=0,captures=0,conversationId='',runId='';let failure:unknown;
  let service:AiMoSessionService;const cost={input:0,output:0,cacheRead:0,cacheWrite:0};
  const create=ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime,'create',async(options:Parameters<typeof ModelRuntime.create>[0])=>{
    const runtime=await create(options);
    runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text','image'],cost,contextWindow:32768,maxTokens:2048}],streamSimple:(_model,context)=>{
      const stream=createAssistantMessageEventStream();turns++;
      try {
        const targetRef=service.conversationRecord(actor,conversationId).targetReferences?.find(r=>r.target.kind==='host_selector' && r.target.scope==='RhinoDocument')?.targetRef;
        const record=service.store.require<RunRecord>('run',runId);
        const image=record.run.artifactRefs.find(ref=>service.artifacts.get(ref).kind==='image');
        const obligation=service.visual.list(record)[0];
        let name='',args:Record<string,unknown>={};
        switch(turns){
          case 1:name='aimo_discover';args={};break;
          case 2:assert.ok(targetRef);name='aimo_discover';args={targetRef,operationNames:['test_model','test_preview','run_command']};break;
          case 3:name='aimo_execute';args={targetRef,operationOrCode:{kind:'operation',name:'run_command',version:'1.0.0',parameters:{Macro:'_Zoom _Extents'}},inputBindings:[]};break;
          case 4:assert.match(JSON.stringify(context.messages.at(-1)),/execution_schema_mismatch/);name='aimo_execute';args={targetRef,operationOrCode:{kind:'operation',name:'test_model',version:'1.0.0',expectedGeneration:1,parameters:{}},inputBindings:[]};break;
          case 5:assert.equal(writes,0);assert.match(JSON.stringify(context.messages.at(-1)),/visual_declaration_required/);name='aimo_visual_review';args={action:'declare',targetRef,title:'Fixture model',criteria:['Model visible and framed'],referenceRefs:[]};break;
          case 6:name='aimo_execute';args={targetRef,operationOrCode:{kind:'operation',name:'test_model',version:'1.0.0',expectedGeneration:1,parameters:{}},inputBindings:[]};break;
          case 7:name='aimo_execute';args={targetRef,operationOrCode:{kind:'operation',name:'test_preview',version:'1.0.0',parameters:{}},inputBindings:[]};break;
          case 8:assert.ok(image,JSON.stringify({results:context.messages.filter(m=>m.role==='toolResult').slice(-2),executions:service.store.all('execution'),errors}));name='aimo_read_artifact';args={artifactRef:image};break;
          case 9:assert.ok(context.messages.some(m=>m.role==='toolResult' && m.content.some(c=>c.type==='image')));break;
          case 10:assert.match(JSON.stringify(context.messages),/cause transport/);assert.ok(obligation);name='aimo_visual_review';args={action:'review',obligationId:obligation.obligationId,previewRef:image,observation:'Fixture image read after execution.',differences:[],decision:'pass',visible:true,framed:true};break;
          case 11:assert.equal(obligation?.state,'passed');name='aimo_complete';args={summary:'Verified fixture after transport recovery',artifactRefs:[]};break;
          case 12:break;
          default:throw new Error('Unexpected repeated model work');
        }
        const stopReason=turns===9?'error':name?'toolUse':'stop';
        const message:AssistantMessage={role:'assistant',content:name?[{type:'toolCall',id:id(),name,arguments:args}]:[],api:'openai-completions',provider,model,stopReason,...(turns===9?{errorMessage:'WebSocket closed 1006'}:{}),timestamp:Date.now()+turns,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{...cost,total:0}}};
        stream.push({type:'start',partial:message});if(turns===9)stream.push({type:'error',reason:'error',error:message});else stream.push({type:'done',reason:stopReason as 'toolUse'|'stop',message});
      }catch(error){failure=error;throw error;}
      return stream;
    }});return runtime;
  });
  service=new AiMoSessionService({dataDirectory:join(directory,'cloud'),initialize:true,publicUrl:origin,accounts:[account],pi:{provider,model,apiKey:'test-only'}});
  const http=new CloudHttp(service,{publicUrl:origin});let socket:WebSocket|undefined,journal:Journal|undefined,engine:ConnectorEngine|undefined;const pending=new Set<Promise<void>>();const errors:unknown[]=[];
  try{
    await http.listen(0);const address=http.server.address();assert.ok(address && typeof address!=='string');const local='http://127.0.0.1:'+address.port;
    const project=service.createProject(actor,'Visual recovery');const pairing=service.devices.pairing(actor.principalId,'Fixture');const credentials=service.devices.pair({pairingId:pairing.pairingId,pairingCode:pairing.pairingCode,connectorInstanceId:id(),connectorVersion:'0.1.0',deviceIdentity:id()});
    journal=new Journal(join(directory,'connector.sqlite'),credentials.deviceId,true);
    const artifacts=new CloudArtifacts(origin,credentials.deviceCredential,join(directory,'workspace'),journal,64*1024*1024,async(input,init)=>{const u=new URL(input instanceof Request?input.url:String(input));assert.equal(u.origin,origin);return fetch(new URL(u.pathname+u.search,local),init);});
    const report=(request:Record<string,unknown>,payload:unknown)=>({RunId:request.runId,Status:'Succeeded',Success:true,ErrorCode:'',ErrorDetail:'',CompilationPhase:'None',CompileSucceeded:false,CompileDiagnostics:[],Effects:null,Warnings:[],TargetInfo:{RhinoDocumentId:documentId,DocumentId:documentId,TargetGeneration:1},TargetHandle:'',Payload:payload});
    const router:RouterPort={status:async()=>({State:'Ready'}),listInstances:async()=>[{HostInstanceId:hostId,Kind:'Rhino',State:'Ready',Documents:[{DocumentId:documentId,DisplayName:'Fixture'}],Lanes:[{Name:'AiMo.Rhino',State:'Ready'}]}],describeCapabilities:async()=>({Operations:[]}),execute:async request=>{
      if(request.operationName==='describe_capabilities')return report(request,{Operations:['test_model','test_preview','run_command'].map(name=>({Name:name,Version:'1.0.0',Scope:'RhinoDocument',TargetKind:'Rhino',Mutability:name==='test_model'?'Mutating':'ReadOnly',ParameterSchema:JSON.stringify({type:'object',properties:name==='run_command'?{Macro:{type:'string'}}:{},additionalProperties:false})}))});
      if(request.operationName==='test_model'){writes++;return report(request,{objects:1});}
      assert.equal(request.operationName,'test_preview');captures++;return report(request,{PngBase64:png.toString('base64'),Width:1,Height:1});
    },sequence:async()=>{throw Error('Unexpected sequence');},compose:async()=>{throw Error('Unexpected compose');},getRun:async()=>{throw Error('No host replay needed');},cancelRun:async()=>'CancelAccepted'};
    router.call = async frame => ({ V: 3, Kind: 'Result', RequestId: frame.requestId, Execution: await router.execute((frame.execute as {run:Record<string,unknown>}).run) });
    engine=new ConnectorEngine(credentials.deviceId,journal,new RouterAdapter(credentials.deviceId,router,artifacts));
    socket=new WebSocket(local.replace('http:','ws:')+'/connector/v1/channel',{headers:{Authorization:'Bearer '+credentials.deviceCredential}});const channel=new DeviceSession({credentials,cloudUrl:origin,connectorInstanceId:id(),engine},value=>socket!.send(value));
    socket.on('open',()=>socket!.send(JSON.stringify(channel.hello())));socket.on('message',bytes=>{const work=channel.receive(bytes.toString()).catch(e=>{errors.push(e);});pending.add(work);void work.finally(()=>pending.delete(work));});socket.on('error',e=>errors.push(e));
    await eventually(()=>!!channel.epoch,'No connector handshake');
    const target={kind:'host_selector' as const,deviceId:credentials.deviceId,hostInstanceId:hostId,targetKind:'Rhino' as const,scope:'RhinoDocument' as const,documentId};await service.devices.discover(credentials.deviceId,target);
    const conversation=service.createConversation(actor,project.projectId,{title:'Visual recovery',selectedTarget:target});conversationId=conversation.conversationId;
    const receipt=service.submit(actor,conversationId,{clientRequestId:id(),intent:'Build and visually check a model',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});runId=receipt.runId;
    await eventually(()=>service.getRun(actor,runId).modelState==='stopped','Model did not settle',20000);
    assert.ifError(failure);assert.deepEqual(errors,[]);const run=service.getRun(actor,runId).run;assert.equal(run.outcome,'succeeded',JSON.stringify({error:run.error,turns,messages:service.conversation(actor,conversationId).messages}));
    assert.equal(writes,1);assert.equal(captures,1);assert.equal(service.store.all<ExecutionRecord>('execution').length,2);assert.equal(run.recovery?.transportAttempts,1);
    const messages=service.conversation(actor,conversationId).messages;assert.equal(messages.filter(m=>m.role==='user').length,1);assert.equal(messages.find(m=>m.visualObligation)?.visualObligation?.state,'passed');
    const entries=readFileSync(service.conversationRecord(actor,conversationId).transcriptPath,'utf8').trim().split('\n').map(l=>JSON.parse(l));assert.equal(entries.filter(e=>e.customType==='aimo.run').length,1);
    // Two deliveries of the one preview, never a replayed or duplicated receipt: since 6456f7e an execution result that
    // attaches its image inline (turn 7) is a delivered read like the explicit aimo_read_artifact (turn 8).
    const reads=service.store.all<{callId:string;ref:{artifactId:string;version:number}}>('visual_read');assert.equal(reads.length,2);
    assert.equal(new Set(reads.map(r=>r.callId)).size,2);assert.equal(new Set(reads.map(r=>r.ref.artifactId+':'+r.ref.version)).size,1);
  }finally{socket?.terminate();await Promise.all([...pending]);await engine?.drain();await http.close();journal?.close();rmSync(directory,{recursive:true,force:true});}
});
