// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ModelRuntime} from '@earendil-works/pi-coding-agent';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
import {assertContract} from '@aimo/contracts';
import {CloudSubagents,workerScope} from '../src/subagents/bridge.js';
import {indexWorkerTask,runWorkerTasks,workerPolicyDiagnostics} from '../src/subagents/policy-projection.js';
import {Auth,credentialHash} from '../src/auth.js';
import {Artifacts} from '../src/artifacts.js';
import {Store,id,digest} from '../src/store.js';
import type {RunRecord} from '../src/records.js';
import {terminal} from '@aimo/agent-orchestrator';
import type {TaskRecord} from '@aimo/agent-orchestrator';

/** `candidateTurns` makes the worker save a candidate on its first N turns, always under one tool call id. */
async function fixture(t:any,candidateTurns=0){
 const directory=mkdtempSync(join(tmpdir(),'worker-budget-')),store=new Store(directory,true),model={provider:'worker-budget-fixture',id:'sol'},cost={input:0,output:0,cacheRead:0,cacheWrite:0};
 const runtime=await ModelRuntime.create({authPath:join(directory,'auth.json'),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false});let observedContext:any;let turn=0;
 runtime.registerProvider(model.provider,{api:'openai-completions',baseUrl:'http://127.0.0.1:1',apiKey:'test-only',models:[{id:model.id,name:model.id,reasoning:false,input:['text'],cost,contextWindow:32768,maxTokens:1024}],streamSimple:(_model,context)=>{
  const user=context.messages.filter(message=>message.role==='user').at(-1)!;const text=typeof user.content==='string'?user.content:user.content.filter(part=>part.type==='text').map(part=>part.text).join('');observedContext=JSON.parse(text.split('Task context:\n').at(-1)!);
  const saving=++turn<=candidateTurns;
  const content=saving?[{type:'toolCall' as const,id:'candidate-call',name:'aimo_create_candidate',arguments:{name:'a.cs',content:'// candidate',lane:'CSharpCode'}}]:[{type:'text' as const,text:'Bounded fixture candidate review.'}];
  const stopReason=saving?'toolUse' as const:'stop' as const;
  const message={role:'assistant' as const,content,api:'openai-completions' as const,provider:model.provider,model:model.id,stopReason,timestamp:Date.now(),usage:{input:100,output:10,cacheRead:50,cacheWrite:0,totalTokens:160,cost:{...cost,total:0}}};const stream=createAssistantMessageEventStream();stream.push({type:'start',partial:message});stream.push({type:'done',reason:stopReason,message});return stream;
 }});await runtime.setRuntimeApiKey(model.provider,'test-only');
 const runId=id(),record={principalId:'owner',projectId:'project',run:{runId,conversationId:id(),phase:'running',cancelSummary:{requested:false},frozenInput:{intent:'fixture'}},metrics:{tokens:{input:99999999}},bundle:{manifest:{contentHash:digest('publication'),skills:[]},contents:{}}} as unknown as RunRecord;store.put('run',runId,record);
 const auth=new Auth(store,[{principalId:'owner',accountName:'owner',displayName:'Owner',credentialHash:credentialHash('test-only')}]),artifacts=new Artifacts(store,auth,'http://127.0.0.1:1',()=>{});
 const bridge={store,artifacts,candidates:artifacts,configuration:{policy:{allowed:[model],serviceFastModel:model,revision:'budget-v1'}},authorize:(row:RunRecord)=>assert.equal(row.principalId,'owner'),publish:()=>{}};
 const workers=new CloudSubagents(bridge);
 t.after(async()=>{workers.manager.shutdown();await workers.manager.settled();store.close();rmSync(directory,{recursive:true,force:true});});
 const tools=await workers.tools(runId,runtime),get=(name:string)=>tools.find(tool=>tool.name===name)!;
 const call=async(name:string,key:string,args:any)=>{const result=await get(name).execute(key,args,undefined,undefined);return {result,value:JSON.parse((result.content[0] as any).text)};};
 return {store,workers,bridge,model,record,runId,runtime,get,call,context:()=>observedContext,turns:()=>turn};
}

test('legacy receipts gain a timestamped projection without changing their old fields or another run usage',async t=>{
 const f=await fixture(t),scope=workerScope(f.record);const submitted=await f.call('aimo_delegate','one',{tasks:[{instruction:'Review input.',inputRefs:[]}]});const taskId=submitted.value.tasks[0].taskId;await f.workers.manager.wait(scope,[taskId]);await f.workers.manager.settled();
 const args={taskIds:[taskId],wait:'none'},old=f.workers.list(scope,args as never);f.store.put('worker_tool_receipt',f.runId+':legacy',{runId:f.runId,toolCallId:'legacy',toolName:'aimo_subagent_results',payloadHash:digest({name:'aimo_subagent_results',args}),result:old,workerReceiptIds:[]});
 const projected=await f.call('aimo_subagent_results','legacy',args);assert.deepEqual(projected.value.tasks,old.tasks);assert.equal(projected.value.usage.inputEquivalent,160);assert.equal(typeof projected.value.usage.observedAt,'number');assert.deepEqual(f.store.require<any>('worker_tool_receipt',f.runId+':legacy').result,old);
 const first=await f.call('aimo_subagent_results','new-receipt',args);const stored=f.store.require<TaskRecord>('worker_task',taskId);stored.usage.cacheRead+=20;stored.budgetTokens=(stored.budgetTokens??160)+20;f.store.transaction(()=>{f.store.put('worker_task',taskId,stored);indexWorkerTask(f.store,stored);});
 assert.deepEqual((await f.call('aimo_subagent_results','new-receipt',args)).value,first.value,'Replay retains the original observation timestamp and does not double count');
 assert.equal((await f.call('aimo_subagent_results','fresh',args)).value.usage.inputEquivalent,180);
 const other={...f.record,run:{...f.record.run,runId:id(),conversationId:id()}};f.store.put('run',other.run.runId,other);const tools=await f.workers.tools(other.run.runId,f.runtime);const result=await tools.find(tool=>tool.name==='aimo_subagent_results')!.execute('other',{wait:'none'},undefined,undefined);assert.equal(JSON.parse((result.content[0] as any).text).usage.inputEquivalent,0);
});

/** One settled task belonging to some other run: the shape service history actually accumulates. */
const historical=(index:number,model:{provider:string;id:string}):TaskRecord=>({id:'historical-'+index,batchId:'historical-batch',submissionKey:'historical-'+index,payloadHash:'hash',
 scope:{principalId:'owner',projectId:'project',conversationId:'historical-conversation-'+index,runId:'historical-run-'+index},input:{instruction:'earlier work',inputRefs:[]},
 requestedModel:model,resolvedModel:model,modelPolicyRevision:'budget-v1',modelVerification:'unverified',state:'succeeded',revision:2,acceptance:'accepted',
 queuedAt:1,startedAt:2,finishedAt:3,usage:{input:500,output:500,cacheRead:0,cacheWrite:0,cost:null},reservedTokens:16000,priceIncomplete:false,steering:[]});
const withoutClock=({observedAt:_observedAt,...rest}:Record<string,unknown>)=>rest;

/**
 * `worker_task` is keyed by task id alone, so every run-scoped question used to be a full parse of
 * every record the service had ever written — on `capacity`, which the parent pays once per
 * generation-scale tool call. The answers must not move when other runs pile up, and neither may
 * the reads: a correct answer computed by reading everything is still the defect.
 */
test('run-scoped worker reads answer from the run index, never from service history',async t=>{
 const f=await fixture(t),scope=workerScope(f.record);
 const submitted=await f.call('aimo_delegate','delegate',{tasks:[{instruction:'Review one ready module.',inputRefs:[]}]});
 const taskId=submitted.value.tasks[0].taskId;await f.workers.manager.wait(scope,[taskId]);await f.workers.manager.settled();
 const observe=()=>({capacity:withoutClock(f.workers.capacity(f.record) as unknown as Record<string,unknown>),
  snapshot:f.workers.snapshot(f.runId),recoveries:f.workers.recoveries(f.runId),
  evidence:workerPolicyDiagnostics(f.store,f.runId).requestEvidence});
 const quiet=observe();
 // Five hundred finished tasks from other runs, written exactly the way the bridge writes its own.
 f.store.transaction(()=>{for(let index=0;index<500;index++){const task=historical(index,f.model);f.store.put('worker_task',task.id,task);indexWorkerTask(f.store,task);}});
 const scanned:string[]=[],all=f.store.all.bind(f.store);
 (f.store as unknown as {all:(bucket:string)=>unknown[]}).all=(bucket:string)=>{scanned.push(bucket);return all(bucket);};
 const loud=observe();
 (f.store as unknown as {all:unknown}).all=all;
 assert.deepEqual(loud,quiet,'nothing another run did changes what this run is told');
 assert.equal(scanned.filter(bucket=>bucket==='worker_task').length,0,'and not one of those reads parsed the shared bucket');
 assert.equal(runWorkerTasks(f.store,f.runId).length,1);
 assert.equal(f.store.all<TaskRecord>('worker_task').length,501,'the history is really there to be read');
});

/**
 * The indexes are derived state, so they are allowed to be wrong — briefly. A release that did not
 * maintain them, or a rollback to one, leaves entries missing and entries stranded, and a missing
 * live entry would understate the global queue and widen a cross-run limit. Construction therefore
 * rebuilds both from the records rather than repairing what it finds.
 */
test('both worker indexes are rebuilt from the records themselves at construction',async t=>{
 const f=await fixture(t),scope=workerScope(f.record);
 await f.call('aimo_delegate','delegate',{tasks:[{instruction:'Review one module.',inputRefs:[]},{instruction:'Review another module.',inputRefs:[]}]});
 // Read both at the same instant: whatever has not finished yet is exactly what the live index holds.
 assert.deepEqual(f.store.all<string>('worker_task_live').slice().sort(),
  f.store.all<TaskRecord>('worker_task').filter(task=>!terminal(task.state)).map(task=>task.id).sort());
 await f.workers.manager.wait(scope,f.workers.manager.list(scope).map(task=>task.id));await f.workers.manager.settled();
 assert.deepEqual(f.store.all<string>('worker_task_live'),[],'a terminal write releases its live entry');

 for(const task of f.store.all<TaskRecord>('worker_task'))f.store.delete('worker_task_run',task.scope.runId+':'+task.id);
 f.store.put('worker_task_run','ghost-run:ghost','ghost');f.store.put('worker_task_live','ghost','ghost');
 assert.deepEqual(f.workers.snapshot(f.runId),[],'the tampered index is genuinely broken before the rebuild');

 // Stopped inline rather than in a hook: the fixture's own hook closes the store first.
 const rebuilt=new CloudSubagents(f.bridge);try{
 const records=f.store.all<TaskRecord>('worker_task');
 assert.deepEqual(f.store.all<string>('worker_task_run').slice().sort(),records.map(task=>task.id).sort(),'every record is indexed again and the stray one is gone');
 assert.deepEqual(f.store.all<string>('worker_task_live').slice().sort(),records.filter(task=>!terminal(task.state)).map(task=>task.id).sort());
 assert.deepEqual(rebuilt.snapshot(f.runId).map(task=>task.taskId),records.filter(task=>task.scope.runId===f.runId).map(task=>task.id));
 assert.deepEqual(rebuilt.manager.list(scope).map(task=>task.id).sort(),records.filter(task=>task.scope.runId===f.runId).map(task=>task.id).sort());
 }finally{rebuilt.manager.shutdown();await rebuilt.manager.settled();}
});

const origins=(store:Store)=>(store.db.prepare('SELECT id,data FROM records WHERE bucket=? ORDER BY rowid').all('candidate_origin') as {id:string;data:string}[])
 .map(row=>({key:row.id,value:JSON.parse(row.data) as Record<string,unknown>}));

/**
 * A candidate arrives when its worker finishes, which is not when it was asked for. Attributing it by
 * arrival credits one leaf's output to whichever leaf happens to be active, so the dispatch that
 * produced it is written down where the candidate is written down. Both fields are copied from what
 * dispatch already persisted — `submissionKey` is the `aimo_delegate` call id, `planGeneration` rides
 * on the task — so this records provenance rather than recomputing it.
 */
test('saving a candidate records which dispatch produced it',async t=>{
 const f=await fixture(t,1),scope=workerScope(f.record);
 f.store.put('task_plan',f.runId,{generation:7});
 const submitted=await f.call('aimo_delegate','origin-call',{tasks:[{instruction:'Write a candidate.',inputRefs:[]}]});
 const taskId=submitted.value.tasks[0].taskId;await f.workers.manager.wait(scope,[taskId]);await f.workers.manager.settled();
 const task=f.store.require<TaskRecord>('worker_task',taskId);
 const candidates=f.store.require<{artifactId:string;version:number}[]>('worker_candidates',taskId);
 assert.equal(candidates.length,1);
 // The work package travels with the candidate (add8c81), so its attribution never depends on arrival time.
 const link=f.store.require<{workPackageId:string;stepId?:string}>('worker_task_package',taskId);
 assert.deepEqual(origins(f.store),[{key:candidates[0]!.artifactId+':'+candidates[0]!.version,
  value:{runId:f.runId,taskId,toolCallId:'origin-call',generation:'7',workPackageId:link.workPackageId,...(link.stepId?{stepId:link.stepId}:{})}}]);
 assert.equal(task.submissionKey,'origin-call','the recorded call id is the dispatch key, not a second identity');
 assert.equal(task.input.planGeneration,'7');
});

/**
 * Provenance is as immutable as the candidate it describes: a repeated save returns the original
 * artifact, so it must neither add a second origin nor rewrite the first.
 */
test('a repeated candidate save neither adds nor rewrites an origin',async t=>{
 const f=await fixture(t,2),scope=workerScope(f.record);
 const submitted=await f.call('aimo_delegate','origin-call',{tasks:[{instruction:'Write a candidate.',inputRefs:[]}]});
 const taskId=submitted.value.tasks[0].taskId;await f.workers.manager.wait(scope,[taskId]);await f.workers.manager.settled();
 assert.equal(f.store.require<unknown[]>('worker_candidates',taskId).length,1,'the replay returned the original artifact');
 assert.equal(origins(f.store).length,1);
 assert.equal(origins(f.store)[0]!.value.taskId,taskId);
 assert.equal(f.turns(),3,'the worker really did save twice under one call id: two tool turns and a final answer');
});

/** A candidate saved before this bucket existed has no origin, and nothing invents one for it. */
test('candidates with no recorded origin leave the bucket empty rather than guessing',async t=>{
 const f=await fixture(t,0),scope=workerScope(f.record);
 const submitted=await f.call('aimo_delegate','origin-call',{tasks:[{instruction:'Review one module.',inputRefs:[]}]});
 await f.workers.manager.wait(scope,[submitted.value.tasks[0].taskId]);await f.workers.manager.settled();
 assert.deepEqual(origins(f.store),[]);
});
