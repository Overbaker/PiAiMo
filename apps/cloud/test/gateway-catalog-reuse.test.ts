// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WebSocket} from 'ws';
import {assertContract,type DiscoveryResult,type TargetAddress} from '@aimo/contracts';
import {CloudError,digest,id,now} from '../src/store.js';
import {connectedDevice,ManagedPiFactory,newTask,serviceAt,eventually} from './support/round2.js';

async function fixture(t:TestContext) {
  const directory=mkdtempSync(join(tmpdir(),'aimo-catalog-reuse-')),service=serviceAt(directory,new ManagedPiFactory(),true);
  const task=newTask(service),device=await connectedDevice(service,task.project.projectId,()=>assert.fail('Discovery must not dispatch host work'));
  t.after(async()=>{await device.close();rmSync(directory,{recursive:true,force:true});});
  const deviceId=device.credentials.deviceId;
  await eventually(()=>service.devices.observed(deviceId).capabilities.observedAt!==null,'Initial discovery');
  const target:TargetAddress={kind:'host_selector',deviceId,hostInstanceId:id(),targetKind:'Rhino',scope:'RhinoDocument',documentId:id(),targetGeneration:1};
  const state={generation:1,availability:'Ready' as 'Ready'|'Unknown'|'NotAdvertised',catalogVersion:1,hold:false,includeUnrequestedCatalog:false};
  const requests:{includeTargets:boolean;includeCapabilities:boolean;target?:TargetAddress}[]=[],replies:(()=>void)[]=[];
  const response=(includeCapabilities:boolean):DiscoveryResult=>({
    targets:{deviceId,observedAt:now(),completeness:'complete',targets:[{target:{...target,targetGeneration:state.generation},availability:state.availability,displayName:'Isolated Rhino',observation:{state:'available',observedAt:now()}}]},
    capabilities:{deviceId,catalogHash:digest(includeCapabilities?state.catalogVersion:[]),observedAt:includeCapabilities?now():null,completeness:includeCapabilities?'complete':'unknown',routerStatus:includeCapabilities?'Ready':'Unknown',hostStatus:includeCapabilities?'Ready':'Unknown',operations:includeCapabilities?[{name:'catalog_'+state.catalogVersion,version:'1.0.0',source:'router',targetKind:'Any',scope:'Host',parameterSchema:{type:'object',additionalProperties:false},fileParameterPointers:[],description:'Observed capability.'}]:[],codeLanes:[],supportsHostContinuation:false},
  });
  const receive=(send:(kind:string,payload:unknown,commandId:string)=>void)=>(bytes:WebSocket.RawData)=>{
    const message=JSON.parse(bytes.toString());
    if(message.kind==='discovery.request'){
      requests.push(message.payload);
      const reply=()=>send('discovery.result',response(message.payload.includeCapabilities || state.includeUnrequestedCatalog),message.commandId);
      if(state.hold)replies.push(reply);else reply();
    } else if(message.kind==='error') device.errors.push(message.payload);
  };
  device.socket.removeAllListeners('message');device.socket.on('message',receive(device.send));
  const reconnect=async()=>{
    const socket=new WebSocket(device.credentials.channelUrl.replace('127.0.0.1:3000','127.0.0.1:'+(device.http.server.address() as {port:number}).port),{headers:{Authorization:'Bearer '+device.credentials.deviceCredential}});
    let epoch='';
    socket.on('open',()=>socket.send(JSON.stringify({schemaVersion:'aimo/handshake/v1',kind:'hello',deviceId,connectorInstanceId:id(),connectorVersion:'0.1.0',supportedVersions:['aimo/v1'],capabilities:{maxConcurrentExecutions:1,supportsArtifacts:true,supportsCancel:true,supportsHostContinuation:false},unsettledExecutions:[]})));
    const handler=receive((kind,payload,commandId)=>socket.send(JSON.stringify(assertContract('DeviceEnvelope',{schemaVersion:'aimo/v1',connectionEpoch:epoch,kind,commandId,sentAt:now(),payload}))));
    socket.on('message',bytes=>{const message=JSON.parse(bytes.toString());if(message.kind==='welcome')epoch=message.connectionEpoch;else handler(bytes);});
    t.after(()=>socket.terminate());await eventually(()=>!!epoch,'Reconnected epoch');return socket;
  };
  return {service,device,deviceId,target,state,requests,replies,reconnect};
}

test('catalog reuse still refreshes targets, preserves exact scope and returns isolated values',async t=>{
  const f=await fixture(t);
  const first=await f.service.devices.discover(f.deviceId,f.target);
  const second=await f.service.devices.discover(f.deviceId,f.target);
  assert.deepEqual(f.requests.map(r=>[r.includeTargets,r.includeCapabilities]),[[true,true],[true,false]]);
  assert.deepEqual(f.requests.map(r=>r.target),[f.target,f.target]);
  assert.equal(second.capabilities.operations[0]!.name,'catalog_1');
  first.capabilities.operations.length=0;second.capabilities.operations[0]!.name='caller-mutated';
  const third=await f.service.devices.discover(f.deviceId,f.target);
  assert.equal(third.capabilities.operations[0]!.name,'catalog_1');
  await f.service.devices.discover(f.deviceId,{kind:'router_local',deviceId:f.deviceId});
  assert.equal(f.requests.at(-1)!.includeCapabilities,true,'A different target must fetch its own catalog');
  assert.deepEqual(f.device.errors,[]);
});

test('explicit refresh and expired catalog request capabilities again',async t=>{
  const f=await fixture(t);await f.service.devices.discover(f.deviceId,f.target);
  f.state.catalogVersion=2;
  assert.equal((await f.service.devices.discover(f.deviceId,f.target,true)).capabilities.operations[0]!.name,'catalog_2');
  assert.deepEqual(f.requests.map(r=>r.includeCapabilities),[true,true]);
  const realNow=Date.now;t.mock.method(Date,'now',()=>realNow()+31_000);
  await f.service.devices.discover(f.deviceId,f.target);
  assert.equal(f.requests.at(-1)!.includeCapabilities,true,'Catalog TTL must be bounded');
});

for(const change of ['generation','availability'] as const)test('changed '+change+' forces one full catalog before completing coalesced discovery',async t=>{
  const f=await fixture(t);await f.service.devices.discover(f.deviceId,f.target);
  if(change==='generation')f.state.generation=2;else f.state.availability='Unknown';
  f.state.catalogVersion=2;f.state.hold=true;
  const first=f.service.devices.discover(f.deviceId,f.target),second=f.service.devices.discover(f.deviceId,f.target);
  await eventually(()=>f.replies.length===1,'Coalesced live target request');
  assert.equal(f.requests.at(-1)!.includeCapabilities,false);f.replies.shift()!();
  await eventually(()=>f.replies.length===1,'Changed target triggers full discovery');
  const provisional=f.service.devices.observed(f.deviceId);
  assert.notEqual(provisional.capabilities.completeness,'complete','Unvalidated fresh target must not be paired with complete stale capabilities');
  assert.equal(f.requests.at(-1)!.includeCapabilities,true);
  f.replies.shift()!();
  const results=await Promise.all([first,second]);
  assert.deepEqual(results.map(result=>result.capabilities.operations[0]!.name),['catalog_2','catalog_2']);
  assert.deepEqual(f.requests.map(r=>r.includeCapabilities),[true,false,true]);
  results[0]!.capabilities.operations.length=0;assert.equal(results[1]!.capabilities.operations.length,1);
  assert.equal(f.service.devices.observed(f.deviceId).capabilities.operations[0]!.name,'catalog_2');
});

test('revoked devices cannot use cached catalogs or finish in-flight discovery',async t=>{
  const f=await fixture(t);await f.service.devices.discover(f.deviceId,f.target);f.state.hold=true;
  const pending=f.service.devices.discover(f.deviceId,f.target),rejection=assert.rejects(pending,(error:unknown)=>error instanceof CloudError && error.error.code==='device_revoked');
  await eventually(()=>f.replies.length===1,'Discovery in flight');f.service.devices.revoke(f.deviceId);await rejection;
  const count=f.requests.length;
  await assert.rejects(f.service.devices.discover(f.deviceId,f.target),(error:unknown)=>error instanceof CloudError && error.error.code==='device_revoked');
  assert.equal(f.requests.length,count);assert.equal(f.service.devices.observed(f.deviceId).capabilities.completeness,'unknown');
});

test('a new authenticated connection epoch cannot reuse the old catalog',async t=>{
  const f=await fixture(t);await f.service.devices.discover(f.deviceId,f.target);f.state.catalogVersion=2;
  await f.reconnect();
  const result=await f.service.devices.discover(f.deviceId,f.target);
  assert.equal(f.requests.at(-1)!.includeCapabilities,true);assert.equal(result.capabilities.operations[0]!.name,'catalog_2');
  assert.deepEqual(f.device.errors,[]);
});


test('a newer complete catalog returned during a target refresh replaces the cached catalog',async t=>{
  const f=await fixture(t);await f.service.devices.discover(f.deviceId,f.target);
  f.state.catalogVersion=2;f.state.includeUnrequestedCatalog=true;
  const fresh=await f.service.devices.discover(f.deviceId,f.target);assert.equal(fresh.capabilities.operations[0]!.name,'catalog_2');
  f.state.includeUnrequestedCatalog=false;
  const reused=await f.service.devices.discover(f.deviceId,f.target);
  assert.equal(reused.capabilities.operations[0]!.name,'catalog_2','A later reuse must not restore the superseded catalog');
});

test('real SDK implicit surface and explicit discovery persist correlated gateway spans through generation refresh',async t=>{
  const f=await fixture(t);
  const {ModelRuntime}=await import('@earendil-works/pi-coding-agent');
  const {createAssistantMessageEventStream}=await import('@earendil-works/pi-ai');
  const {EmbeddedPi,loadBundle,bundleRef}=await import('../src/pi.js');
  const {recordDiagnostic}=await import('../src/workflow-metrics.js');
  const provider='route-correlation-fixture',model='scripted',zeroCost={input:0,output:0,cacheRead:0,cacheWrite:0};
  const runId=id(),conversationId=id(),toolIds=[id(),id()];let turn=0;
  f.service.store.put('route_test_metrics',runId,{modelTurns:0,invalidToolCalls:0});
  const runtime=await ModelRuntime.create({authPath:join(f.service.store.directory,'route-auth.json'),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false});
  runtime.registerProvider(provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model,name:model,reasoning:false,input:['text'],cost:zeroCost,contextWindow:131072,maxTokens:1024}],streamSimple:()=>{
    turn++;
    const message={role:'assistant' as const,content:turn<=2?[{type:'toolCall' as const,id:toolIds[turn-1]!,name:'aimo_discover',arguments:{codeLane:'CSharpCode'}}]:[{type:'text' as const,text:'ROUTE_PRIVATE_MARKER finished.'}],api:'openai-completions' as const,provider,model,stopReason:turn<=2?'toolUse' as const:'stop' as const,timestamp:Date.now(),usage:{input:10,output:3,cacheRead:0,cacheWrite:0,totalTokens:13,cost:{...zeroCost,total:0}}};
    const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});stream.push({type:'done',reason:message.stopReason,message});return stream;
  }});
  await runtime.setRuntimeApiKey(provider,'test-only');const bundle=loadBundle();
  const session=await new EmbeddedPi({modelRuntime:runtime,provider,model}).open({workingDirectory:f.service.store.directory,transcriptPath:join(f.service.store.directory,'route-session.jsonl'),bundle,callbacks:{
    toolSurface:async()=>({target:f.target,preference:'auto',discovery:await f.service.devices.discover(f.deviceId,f.target)}),
    discover:async()=>{f.state.generation=2;f.state.catalogVersion=2;return {observations:[await f.service.devices.discover(f.deviceId,f.target)],selectedTarget:f.target};},
    createCode:async()=>assert.fail('No candidate work'),execute:async()=>assert.fail('No host work'),requestInput:async()=>assert.fail('No user input'),complete:async()=>{},delta(){},syncHistory(){},
    modelTurn(){const metrics=f.service.store.require<import('../src/workflow-metrics.js').RunMetrics>('route_test_metrics',runId);metrics.modelTurns++;f.service.store.put('route_test_metrics',runId,metrics);},
    diagnostic:event=>{const metrics=f.service.store.require<import('../src/workflow-metrics.js').RunMetrics>('route_test_metrics',runId);recordDiagnostic(metrics,event);f.service.store.put('route_test_metrics',runId,metrics);},
  }});
  t.after(()=>session.dispose());
  await session.prompt('ROUTE_PRIVATE_MARKER inspect the current capability catalog.',{conversationId,runId,agentId:id(),skillBundleRef:bundleRef(bundle),authorizedArtifactRefs:[],selectedTarget:f.target,frozenInput:{clientRequestId:id(),intent:'ROUTE_PRIVATE_MARKER inspect capabilities.',boardId:id(),expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]}});
  const metrics=f.service.store.require<import('../src/workflow-metrics.js').RunMetrics>('route_test_metrics',runId),events=metrics.trace!.events;
  const spans=events.filter((event):event is import('../src/workflow-metrics.js').RouteSpan=>event.kind==='route');
  const requests=events.filter(event=>event.kind==='request_start');assert.equal(requests.length,3);
  const tools=events.filter(event=>event.kind==='tool' && event.name==='aimo_discover');assert.equal(tools.length,2);
  const surfaces=spans.filter(span=>span.phase==='surface'),discoveries=spans.filter(span=>span.phase==='discovery');
  assert.equal(surfaces.length,3,'One initial surface and one refresh per discovery tool');
  assert.equal(discoveries.length,6,'Initial + two explicit + two implicit + one generation fallback');
  assert.equal(new Set(spans.map(span=>span.id)).size,spans.length,'Every span has an independent identity');
  const initial=surfaces.find(span=>span.parentId===undefined)!;assert.ok(initial);assert.equal(initial.requestId,undefined);
  const initialDiscovery=discoveries.find(span=>span.parentId===initial.id)!;assert.ok(initialDiscovery,'Initial gateway discovery must link to its emitted surface span');assert.equal(initialDiscovery.trigger,'surface:initial-or-recovery');assert.equal(initialDiscovery.reuse,'remote');assert.equal(initialDiscovery.requestId,undefined);
  for(const [index,toolId] of toolIds.entries()){
    const tool=tools.find(event=>event.kind==='tool' && event.toolCallId===toolId)!;assert.ok(tool && tool.kind==='tool');
    assert.equal(tool.requestId,requests[index]!.requestId);
    const surface=surfaces.find(span=>span.parentId===toolId)!;assert.ok(surface);assert.equal(surface.trigger,'aimo_discover');assert.equal(surface.requestId,tool.requestId);
    const implicit=discoveries.find(span=>span.parentId===surface.id)!;assert.ok(implicit);assert.equal(implicit.trigger,'surface:aimo_discover');assert.equal(implicit.requestId,tool.requestId);assert.equal(implicit.reuse,'catalog');
    const explicit=discoveries.filter(span=>span.parentId===toolId);assert.equal(explicit.length,index===0?2:1);
    for(const span of explicit){assert.equal(span.requestId,tool.requestId);assert.equal(span.trigger,'aimo_discover');}
  }
  const forced=discoveries.find(span=>span.reason==='fresh-required')!;assert.ok(forced);assert.equal(forced.parentId,toolIds[0]);assert.equal(forced.requestId,requests[0]!.requestId);assert.equal(forced.catalogHash,digest(2));
  assert.deepEqual(f.requests.map(request=>request.includeCapabilities),[true,false,true,false,false,false]);
  assert.equal(new Set(discoveries.map(span=>span.epoch)).size,1);assert.equal(new Set(discoveries.map(span=>span.targetKey)).size,1);
  assert.ok(discoveries.every(span=>span.deviceId===f.deviceId && span.durationMs>=0 && Number.isFinite(Date.parse(span.startedAt))));
  assert.equal(metrics.trace!.dropped,0);assert.doesNotMatch(JSON.stringify(metrics),/ROUTE_PRIVATE_MARKER|apiKey|Authorization|arguments/);
});

test('concurrent route contexts persist separate caller correlation for one coalesced RPC',async t=>{
  const f=await fixture(t);const {routeContext}=await import('../src/route-observation.js');const {recordDiagnostic}=await import('../src/workflow-metrics.js');
  const identities=[{parentId:id(),requestId:id(),trigger:'explicit-test-discovery'},{parentId:id(),requestId:id(),trigger:'implicit-test-surface'}];
  for(const context of identities)f.service.store.put('route_test_metrics',context.requestId,{modelTurns:0,invalidToolCalls:0});
  const values=await Promise.all(identities.map(context=>routeContext.run({...context,observe:event=>{
    const metrics=f.service.store.require<import('../src/workflow-metrics.js').RunMetrics>('route_test_metrics',context.requestId);recordDiagnostic(metrics,event);f.service.store.put('route_test_metrics',context.requestId,metrics);
  }},()=>f.service.devices.discover(f.deviceId,f.target))));
  assert.equal(f.requests.length,1);assert.deepEqual(values[0],values[1]);
  const spans=identities.map(context=>{
    const metrics=f.service.store.require<import('../src/workflow-metrics.js').RunMetrics>('route_test_metrics',context.requestId);assert.equal(metrics.trace!.events.length,1);
    const span=metrics.trace!.events[0]!;assert.ok(span.kind==='route');assert.equal(span.parentId,context.parentId);assert.equal(span.requestId,context.requestId);assert.equal(span.trigger,context.trigger);return span;
  });
  assert.deepEqual(new Set(spans.map(span=>span.reuse)),new Set(['remote','coalesced']));assert.notEqual(spans[0]!.id,spans[1]!.id);assert.equal(spans[0]!.targetKey,spans[1]!.targetKey);assert.equal(spans[0]!.epoch,spans[1]!.epoch);
});
