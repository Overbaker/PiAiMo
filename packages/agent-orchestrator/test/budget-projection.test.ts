// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {AgentOrchestrator,MemoryTaskStore} from '../src/core/index.js';
import type {RunnerEvent,TaskRecord,TaskScope,TaskStore,WorkerRunner} from '../src/core/index.js';
const scope:TaskScope={principalId:'owner',projectId:'project',conversationId:'conversation',runId:'run'};
const model={provider:'fixture',id:'sol'},policy={allowed:[model],serviceFastModel:model,revision:'budget-v1'};
const input=(instruction:string)=>({instruction,inputRefs:[]});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function fixture(){
 const store=new MemoryTaskStore(),emitters=new Map<string,(event:RunnerEvent)=>void>();
 const runner:WorkerRunner={run:async(task,signal,emit)=>{emitters.set(task.id,emit);emit({type:'model-start'});await new Promise<void>(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',()=>resolve(),{once:true});});return {text:'cancelled fixture'};}};
 const options={store,runner,id:randomUUID,hash:(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')};
 return {store,emitters,options,manager:new AgentOrchestrator(options)};
}

/**
 * No token caps (2026-09-24, harness design decision 1): usage is recorded and shown, never limited.
 * The same usage series that used to cross the old 128000 ceiling now only accumulates (PBT H1/H8).
 */
test('usage far beyond the removed token ceiling is recorded but never cancels, refuses or pauses work',async t=>{
 const {manager,emitters,options}=fixture();t.after(async()=>{manager.shutdown();await manager.settled();});const staticPolicy=manager.usagePolicy();
 assert.equal(staticPolicy.limit,null);
 const tasks=manager.submit(scope,'batch',[input('upper'),input('shops')],policy);const initial=manager.usage(scope);
 assert.equal(initial.inputEquivalent,0);assert.equal(initial.rawUsed,0);
 await tick();
 const emit=(index:number,usage:{input:number;output:number;cacheRead:number})=>emitters.get(tasks[index]!.id)!({type:'model-end',usage:{...usage,cacheWrite:0,cost:0.01}});
 emit(1,{input:3776,output:618,cacheRead:0});emit(0,{input:3743,output:618,cacheRead:0});assert.equal(manager.usage(scope).inputEquivalent,8755);
 emit(0,{input:27631,output:241,cacheRead:3584});assert.equal(manager.usage(scope).inputEquivalent,40211);
 emit(0,{input:13056,output:94,cacheRead:31104});assert.equal(manager.usage(scope).inputEquivalent,84465);
 emit(0,{input:951,output:58,cacheRead:44032});
 for(let index=0;index<20;index++)emit(0,{input:100000,output:1000,cacheRead:0});await tick();
 assert.ok(tasks.every(task=>manager.require(scope,task.id).state==='running'),'no usage stops a worker');
 assert.equal(manager.require(scope,tasks[0]!.id).failureCode,undefined);
 const used=129506+20*101000;assert.equal(manager.usage(scope).inputEquivalent,used);assert.ok(Math.abs(manager.usage(scope).cost!-0.25)<1e-9);
 assert.equal(manager.capacity(scope).admits,true);
 const extra=manager.submit(scope,'more',[input('more')],policy);assert.equal(extra.length,1);
 manager.shutdown();await manager.settled();
 assert.equal(manager.usage(scope).inputEquivalent,used,'cancellation keeps the usage that happened');assert.deepEqual(manager.usagePolicy(),staticPolicy);
 const resumed=new AgentOrchestrator(options);t.after(()=>resumed.shutdown());resumed.reopenRun(scope);
 assert.equal(resumed.submit(scope,'retry',[input('retry')],policy).length,1);assert.equal(resumed.usage(scope).inputEquivalent,used);
 const restored=new AgentOrchestrator(options);t.after(()=>restored.shutdown());assert.equal(restored.usage(scope).inputEquivalent,used);
 assert.deepEqual(restored.submit(scope,'batch',[input('upper'),input('shops')],policy).map(task=>task.id),tasks.map(task=>task.id));assert.equal(restored.usage(scope).inputEquivalent,used);
});

test('legacy token limits are accepted and ignored: they never refuse admission (H3)',async t=>{
 const store=new MemoryTaskStore();
 const manager=new AgentOrchestrator({store,runner:{run:async()=>({text:'ok'})},id:randomUUID,hash:(value:unknown)=>JSON.stringify(value),
  limits:{runTokens:1,hardRunTokens:1,reservationTokens:1} as never});
 t.after(async()=>{manager.shutdown();await manager.settled();});
 assert.equal('runTokens' in manager.limits,false);assert.equal('hardRunTokens' in manager.limits,false);assert.equal('reservationTokens' in manager.limits,false);
 const tasks=manager.submit(scope,'legacy',[input('a'),input('b'),input('c')],policy);
 const done=await manager.wait(scope,tasks.map(task=>task.id),'all',1000);
 assert.ok(done.every(task=>task.state==='succeeded'));
});

test('usage accounting isolates all scope axes and counts cache reads/writes without price conversion',async t=>{
 const {manager,emitters}=fixture();t.after(async()=>{manager.shutdown();await manager.settled();});
 const scopes=[scope,{...scope,runId:'another-run'},{...scope,principalId:'other-owner'},{...scope,projectId:'other-project'},{...scope,conversationId:'other-conversation'}];
 const tasks=scopes.map((value,index)=>manager.submit(value,'scope-'+index,[input('scope '+index)],policy)[0]!);await tick();
 tasks.forEach((task,index)=>emitters.get(task.id)!({type:'model-end',usage:{input:index+1,output:2,cacheRead:10,cacheWrite:3,cost:9999}}));
 scopes.forEach((value,index)=>assert.equal(manager.usage(value).inputEquivalent,16+index));assert.deepEqual(manager.usage(scope).basis,['input','output','cacheRead','cacheWrite']);
 assert.deepEqual(manager.usage(scope).tokens,{input:1,output:2,cacheRead:10,cacheWrite:3});
 assert.equal(manager.usage({...scope,principalId:'absent'}).inputEquivalent,0);assert.equal(manager.usage({...scope,principalId:'absent'}).rawUsed,0);
 assert.ok(manager.list(scope).every(task=>task.state==='running'),'Observed cost is not a token-limit input');
});

test('logical cancellation never clears charged usage, before or after the session settles',async t=>{
 const store=new MemoryTaskStore();let release!:()=>void;let emit!:(event:RunnerEvent)=>void;const gate=new Promise<void>(resolve=>release=resolve);
 const manager=new AgentOrchestrator({store,id:randomUUID,hash:value=>JSON.stringify(value),runner:{run:async(_task,_signal,event)=>{emit=event;await gate;return {text:'late'};}}});
 t.after(async()=>{release();manager.shutdown();await manager.settled();});const [task]=manager.submit(scope,'one',[input('one')],policy);await tick();emit({type:'model-end',usage:{input:100,output:10,cacheRead:500,cacheWrite:0,cost:null}});
 manager.cancel(scope,task!.id);assert.equal(manager.usage(scope).inputEquivalent,610);assert.equal(manager.usage(scope).cost,null);assert.equal(manager.usage(scope).priceIncomplete,true);
 emit({type:'model-end',usage:{input:5,output:0,cacheRead:0,cacheWrite:0,cost:null}});assert.equal(manager.usage(scope).inputEquivalent,615,'late usage still counts');
 release();await manager.settled();assert.equal(manager.usage(scope).inputEquivalent,615);assert.equal(manager.require(scope,task!.id).state,'cancelled');
});

/**
 * `capacity` answers the question a parent implicitly answers whenever it writes code itself instead of
 * delegating. It has to agree with what `submit` would actually do, which is why it mirrors the
 * admission rule and not the start rule: a task that only gets queued is still delegated.
 */
test('capacity agrees with what submit would do, and a queued-but-unstarted worker is still capacity spent',async t=>{
 const {manager}=fixture();t.after(async()=>{manager.shutdown();await manager.settled();});
 const idle=manager.capacity(scope);
 assert.equal(idle.admits,true);assert.equal(idle.admissionOpen,true);assert.equal(idle.queuedInRun,0);assert.equal(idle.liveInRun,0);
 assert.equal('availableForAdmission' in idle,false,'no token budget takes part in capacity');

 // Eight queued-or-running tasks spend no token budget: a ninth is still admitted, and capacity says so first.
 manager.submit(scope,'fill',[input('a'),input('b'),input('c'),input('d'),input('e'),input('f'),input('g'),input('h')],policy);
 const full=manager.capacity(scope);
 assert.equal(full.admits,true,'only queue limits can refuse');
 assert.equal(full.liveInRun,8);
 assert.equal(manager.submit(scope,'ninth',[input('i')],policy).length,1);

 // Closing the run closes admission, and capacity reports that rather than a budget number.
 const other={...scope,runId:'other-run'};
 assert.equal(manager.capacity(other).admits,true);
 manager.cancelRun(other);
 const closed=manager.capacity(other);
 assert.equal(closed.admissionOpen,false);assert.equal(closed.admits,false);
 assert.throws(()=>manager.submit(other,'after',[input('j')],policy),/worker_admission_closed/);

 // A read is a read: no task was admitted, and no existing task was touched.
 const before=manager.list(scope).map(task=>[task.id,task.state,task.revision] as const);
 manager.capacity(scope);manager.capacity(other);
 assert.equal(manager.list(scope).length,9);
 assert.deepEqual(manager.list(scope).map(task=>[task.id,task.state,task.revision] as const),before);
});

/**
 * A store that answers exactly as `MemoryTaskStore` does and records what was asked of it.
 *
 * The claim under test is about *reach*, not speed, so it is asserted on calls and on records handed
 * back. A wall-clock assertion would pass on a fast machine with the defect still in place.
 */
class CountingStore implements TaskStore {
 private readonly backing=new MemoryTaskStore();
 readonly calls={list:0,listScope:0,listLive:0,get:0};
 records=0;
 transaction<T>(work:()=>T):T{return this.backing.transaction(work);}
 get(id:string){this.calls.get++;return this.backing.get(id);}
 list(){this.calls.list++;const tasks=this.backing.list();this.records+=tasks.length;return tasks;}
 listScope(value:TaskScope){this.calls.listScope++;const tasks=this.backing.listScope(value);this.records+=tasks.length;return tasks;}
 listLive(){this.calls.listLive++;const tasks=this.backing.listLive();this.records+=tasks.length;return tasks;}
 put(task:TaskRecord){this.backing.put(task);}
 reset(){this.calls.list=0;this.calls.listScope=0;this.calls.listLive=0;this.calls.get=0;this.records=0;}
}
/** One settled task from some other run: the shape service history actually accumulates. */
const historical=(index:number):TaskRecord=>({id:'historical-'+index,batchId:'historical-batch',submissionKey:'historical-'+index,payloadHash:'hash',
 scope:{...scope,runId:'historical-run-'+index},input:{instruction:'earlier work',inputRefs:[]},requestedModel:model,resolvedModel:model,
 modelPolicyRevision:'budget-v1',modelVerification:'unverified',state:'succeeded',revision:2,acceptance:'accepted',queuedAt:1,startedAt:2,finishedAt:3,
 usage:{input:500,output:500,cacheRead:0,cacheWrite:0,cost:null},reservedTokens:16000,priceIncomplete:false,steering:[]});
const held:WorkerRunner={run:async(_task,signal)=>{await new Promise<void>(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',()=>resolve(),{once:true});});return {text:'held fixture'};}};
const counted=(store:CountingStore,limits?:Partial<import('../src/core/index.js').OrchestratorLimits>)=>
 new AgentOrchestrator({store,runner:held,id:randomUUID,hash:(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex'),now:()=>1_700_000_000_000,...(limits?{limits}:{})});

/**
 * `capacity` is asked on every generation-scale parent tool call, so its cost is paid per turn. It
 * used to walk every record the service had ever written — four times, because `budget` walked it
 * again for tokens. What a run has admitted cannot depend on what other runs did
 * months ago, so neither the reads nor the answers may move when history grows.
 */
test('capacity costs what this run costs, not what the service has ever run',async t=>{
 const store=new CountingStore(),manager=counted(store);t.after(async()=>{manager.shutdown();await manager.settled();});
 manager.submit(scope,'own',[input('a'),input('b'),input('c')],policy);
 const plant=(from:number,to:number)=>{for(let index=from;index<to;index++)store.put(historical(index));};
 plant(0,3);store.reset();
 const small=manager.capacity(scope),smallUsage=manager.usage(scope),smallCalls={...store.calls},smallRecords=store.records;
 plant(3,2003);store.reset();
 const large=manager.capacity(scope),largeUsage=manager.usage(scope);
 assert.deepEqual({...store.calls},smallCalls,'2000 more finished tasks from other runs are 2000 records nobody reads');
 assert.equal(store.records,smallRecords);
 assert.equal(store.calls.list,0,'the unscoped walk belongs to restart recovery alone');
 assert.deepEqual(large,small,'and the answer is the same one, to the field');
 assert.deepEqual(largeUsage,smallUsage);
});

/**
 * The nail. `limits.queued` is a cross-run invariant: it bounds the whole service, not each run's own
 * allowance. Answering it from this run's records would let every run queue the global maximum — a
 * limit quietly widened, which is worse than a limit slowly enforced.
 */
test('a full global queue still refuses another run that has queued nothing',async t=>{
 const store=new CountingStore(),manager=counted(store,{queued:3,perRunQueued:3,concurrent:1,perRun:1});
 t.after(async()=>{manager.shutdown();await manager.settled();});
 const other={...scope,runId:'second-run'};
 store.reset();// Discount restart recovery's one unscoped walk; what follows is the admission path.
 // The queue drains in a microtask, so everything below observes three genuinely queued tasks.
 manager.submit(scope,'fill',[input('a'),input('b'),input('c')],policy);
 const view=manager.capacity(other);
 assert.equal(view.queuedTotal,3,'the total is everyone’s queue');
 assert.equal(view.queuedInRun,0,'this run has queued nothing, and still cannot admit');
 assert.equal(view.admits,false);
 assert.throws(()=>manager.submit(other,'second',[input('d')],policy),/worker_queue_full/);
 assert.equal(store.calls.list,0,'answered from the in-flight set, not from history');
 assert.ok(store.calls.listLive>0,'and the in-flight set is what answered it');
});
