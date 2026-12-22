// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskProgress, loadTodoReducer } from '../src/task-progress.js';
import { Store, id, now } from '../src/store.js';
import type { RunRecord, ExecutionRecord } from '../src/records.js';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { reconcilePiToolResults } from '../src/pi.js';

function setup(t: TestContext) {
  const dir=mkdtempSync(join(tmpdir(),'aimo-progress-')),store=new Store(dir,true),progress=new TaskProgress(store,true);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const run={run:{runId:id(),conversationId:id(),frozenInput:{intent:'生成体量并检查约束'},phase:'running',cancelSummary:{requested:false},executionSummaries:[]}} as unknown as RunRecord;
  store.put('run',run.run.runId,run);
  const call=(args:unknown,key=id())=>progress.mutate(run,key,args);
  const plan=()=>progress.messages(run.run.conversationId)[0]!.taskPlan!;
  return {store,progress,run,call,plan};
}
test('pinned pure reducer loads without config or terminal modules',async()=>{
  const reduce=await loadTodoReducer();
  const result=reduce({tasks:[],nextId:1},'create',{subject:'检查约束'});
  assert.equal(result.state.tasks.length,1);
  const source=readFileSync(new URL('../src/task-progress.ts',import.meta.url),'utf8');
  assert.doesNotMatch(source,/import\(.+index\.ts|import\(.+todo\.ts/);
});
test('plan identities, dependencies, model completion and rework',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'整理约束'});
  await call({action:'create',subject:'生成体量',blockedBy:[1],delivery:'host'});
  assert.ok((await call({action:'update',id:1,addBlockedBy:[2],reason:'调整依赖'})).isError);
  assert.ok((await call({action:'update',id:2,status:'in_progress'})).isError);
  await call({action:'update',id:1,status:'in_progress',activeForm:'整理约束'});
  assert.ok((await call({action:'update',id:2,status:'in_progress'})).isError);
  await call({action:'update',id:1,status:'completed'});
  assert.equal(plan().steps[0]!.status,'verifying');
  // Associate before completing, as the real message-start hook does.
  const messageId=id();
  // Reopening is rejected; deliver the original response before explicit rework.
  assert.ok((await call({action:'update',id:1,status:'in_progress'})).isError);
  const originalMessage=id();progress.associate(run.run.runId,'message:'+originalMessage);
  progress.delivered({messageId:originalMessage,runId:run.run.runId,role:'assistant',text:'原约束已交付。',artifactRefs:[],createdAt:now()});
  assert.equal(plan().steps[0]!.status,'completed');
  await call({action:'create',subject:'补充约束证据',supersedes:1,reason:'补充交付'});
  await call({action:'update',id:3,status:'in_progress'});
  progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'场地限高 24 米。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:3,status:'completed'});
  assert.equal(plan().steps[2]!.status,'completed');
  assert.equal(plan().steps[2]!.supersedesStepId,plan().steps[0]!.stepId);
});
test('invalid inputs retain state; receipts and event publication commit atomically',async t=>{
  const {call,plan,store,progress,run}=setup(t);const key=id();
  const first=await call({action:'create',subject:'检查场地'},key),revision=plan().revision;
  assert.deepEqual(await call({action:'create',subject:'检查场地'},key),first);assert.equal(plan().revision,revision);
  await assert.rejects(call({action:'create',subject:'不同'},key));
  await assert.rejects(call({action:'create',subject:'x',metadata:{artifactRefs:['secret']}}));
  await assert.rejects(call({action:'create',subject:'x'.repeat(161)}));
  const append=store.append.bind(store);
  store.append=()=>{throw new Error('injected crash before commit');};
  await assert.rejects(call({action:'create',subject:'另一项'}));store.append=append;
  assert.equal(plan().steps.length,1);
  const recovered=new TaskProgress(store,true);assert.equal(recovered.recoveries(run.run.runId).length,1);
  assert.equal(recovered.messages(run.run.conversationId)[0]!.taskPlan!.steps.length,1);
  const other={...run,run:{...run.run,runId:id(),conversationId:id()}};
  store.put('run',other.run.runId,other);
  await progress.mutate(other,id(),{action:'create',subject:'其他会话'});
  assert.notEqual(progress.record(other.run.runId)!.plan.steps[0]!.stepId,plan().steps[0]!.stepId);
});
test('clear retains old evidence and creates fresh numeric identity scope',async t=>{
  const {call,plan}=setup(t);await call({action:'create',subject:'原步骤'});const before=plan().steps[0]!.stepId;
  assert.ok((await call({action:'clear'})).isError);
  await call({action:'clear',reason:'调整目标'});await call({action:'create',subject:'新步骤'});
  assert.equal(plan().steps[0]!.status,'skipped');assert.notEqual(plan().steps[1]!.stepId,before);
});
test('host results, missing artifacts, waiting, cancellation and unknown override intent',async t=>{
  const {call,plan,progress,run,store}=setup(t);
  await call({action:'create',subject:'生成模型',delivery:'host'});await call({action:'update',id:1,status:'in_progress'});
  const toolCallId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
  const execution={toolCallId,submit:{runId:run.run.runId},snapshot:{outcome:'unknown',dispatchState:'terminal',resultCompleteness:'incomplete',artifactRefs:[]}} as unknown as ExecutionRecord;
  store.put('execution','e',execution);await call({action:'update',id:1,status:'completed'});assert.equal(plan().steps[0]!.status,'unknown');
  run.run.phase='waiting_input';progress.refresh(run);assert.equal(plan().steps[0]!.status,'waiting_input');
  run.run.phase='running';run.run.cancelSummary.requested=true;progress.refresh(run);assert.equal(plan().steps[0]!.status,'cancelled');
  run.run.cancelSummary.requested=false;
  execution.snapshot.outcome='succeeded';execution.snapshot.resultCompleteness='complete';execution.result={report:{success:true}} as ExecutionRecord['result'];
  execution.snapshot.artifactRefs=[{artifactId:'missing',version:1}];store.put('execution','e',execution);progress.refresh(run);assert.equal(plan().steps[0]!.status,'verifying');
  store.put('artifact','missing:1',{availability:'available'});progress.refresh(run);assert.equal(plan().steps[0]!.status,'completed');
});

test('declared host delivery keeps completion verifying until an artifact is available',async t=>{
  const {call,plan,progress,run,store}=setup(t);
  await call({action:'create',subject:'生成施工模型',delivery:'host',deliveries:['可下载模型']});
  await call({action:'update',id:1,status:'in_progress'});
  const toolCallId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
  const execution={toolCallId,submit:{runId:run.run.runId},snapshot:{outcome:'succeeded',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]},result:{report:{success:true}}} as unknown as ExecutionRecord;
  store.put('execution','declared-delivery',execution);await call({action:'update',id:1,status:'completed',review:{checks:[],deliveries:['模型已生成，等待文件到达']}});
  assert.equal(plan().steps[0]!.status,'verifying');
  assert.match(plan().steps[0]!.verificationNote??'',/等待交付/);
  execution.snapshot.artifactRefs=[{artifactId:'model-output',version:1}];store.put('execution','declared-delivery',execution);store.put('artifact','model-output:1',{availability:'available'});progress.refresh(run);
  assert.equal(plan().steps[0]!.status,'completed');
  assert.equal(plan().steps[0]!.verificationNote,undefined);
});

test('durable todo receipt repairs a pending real Pi call once after a crash',async t=>{
  const {call,run,progress}=setup(t),toolCallId=id();
  const manager=SessionManager.inMemory();
  manager.appendCustomEntry('aimo.run',{runId:run.run.runId});
  manager.appendMessage({role:'assistant',content:[{type:'toolCall',id:toolCallId,name:'todo',arguments:{action:'create',subject:'检查约束'}}],api:'openai-completions',provider:'test',model:'test',stopReason:'toolUse',timestamp:Date.now(),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
  await call({action:'create',subject:'检查约束'},toolCallId);
  const recovery=progress.recoveries(run.run.runId).map(r=>({runId:r.runId,toolCallId:r.toolCallId,toolName:'todo' as const,result:r.result}));
  assert.equal(reconcilePiToolResults(manager,recovery).length,1);
  assert.equal(reconcilePiToolResults(manager,recovery).length,0);
  const result=manager.getBranch().find(e=>e.type==='message' && e.message.role==='toolResult');
  assert.ok(result && result.type==='message' && result.message.role==='toolResult');
  assert.equal((result.message.details as {tasks:unknown[]}).tasks.length,1);
});

test('late delivery verifies a completed intent without reopening or inventing evidence',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'整理目标'});await call({action:'update',id:1,status:'in_progress'});
  await call({action:'update',id:1,status:'completed'});assert.equal(plan().steps[0]!.status,'verifying');
  assert.throws(()=>progress.assertComplete(run));
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'采光目标：提供均匀光照并控制眩光。',artifactRefs:[],createdAt:now()});
  assert.equal(plan().steps[0]!.status,'completed');assert.doesNotThrow(()=>progress.assertComplete(run));
});

test('verified response state is returned and fences step switching until its text is delivered', async t => {
  const { call, plan, progress, run } = setup(t);
  await call({ action: 'create', subject: '先交付采光目标', delivery: 'response' });
  await call({ action: 'create', subject: '然后比较布局', delivery: 'response' });
  await call({ action: 'update', id: 1, status: 'in_progress' });
  const completed = await call({ action: 'update', id: 1, status: 'completed' });
  assert.equal(JSON.parse(completed.content[0]!.text).verifiedSteps?.[0]?.status, 'verifying');
  assert.ok((await call({ action: 'update', id: 2, status: 'in_progress' })).isError);
  assert.ok((await call({ action: 'update', id: 2, status: 'completed' })).isError);
  assert.equal(plan().steps[1]!.status, 'pending');
  const messageId = id(); progress.associate(run.run.runId, 'message:' + messageId);
  progress.delivered({ messageId, runId: run.run.runId, role: 'assistant', text: '采光目标已交付。', artifactRefs: [], createdAt: now() });
  assert.equal(plan().steps[0]!.status, 'completed');
  assert.equal((await call({ action: 'update', id: 2, status: 'in_progress' })).isError, undefined);
  const listed = await call({ action: 'list' });
  assert.equal(JSON.parse(listed.content[0]!.text).verifiedSteps[0].status, 'completed');
});

test('long plans remain bounded and reject the next step without losing history',async t=>{
  const {call,plan}=setup(t);
  for(let i=0;i<64;i++)await call({action:'create',subject:'任务 '+i,description:'x'.repeat(2000)});
  assert.equal(plan().steps.length,64);assert.ok(Buffer.byteLength(JSON.stringify(plan()))<262144);
  assert.ok((await call({action:'create',subject:'超限任务'})).isError);assert.equal(plan().steps.length,64);
});

test('hierarchy is generation scoped, leaf counted and restored for the model',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'施工图深化',kind:'group',planningBasis:'施工图阶段，深化接口与交付检查'});
  assert.throws(()=>progress.assertComplete(run));
  await call({action:'create',subject:'协调幕墙接口',kind:'execution',parent:1,checks:['节点接口无冲突'],deliveries:['协调记录'],delivery:'response'});
  await call({action:'create',subject:'复核出图完整性',kind:'execution',parent:1,blockedBy:[2],checks:['图纸索引完整'],deliveries:['出图清单'],delivery:'response'});
  assert.equal(plan().steps[1]!.parentStepId,plan().steps[0]!.stepId);
  assert.deepEqual(plan().steps[1]!.checks,['节点接口无冲突']);
  assert.equal(plan().planningBasis,'施工图阶段，深化接口与交付检查');
  assert.match(JSON.stringify(progress.stateForModel(run.run.runId)),/节点接口无冲突/);
  assert.ok((await call({action:'update',id:1,status:'in_progress'})).isError);
  assert.ok((await call({action:'update',id:2,parent:2,reason:'错误循环'})).isError);
  await call({action:'update',id:2,status:'in_progress'});
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'幕墙接口协调记录已交付。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:2,status:'completed',review:{checks:['交付的协调记录说明接口检查结果'],deliveries:['已交付协调记录']}});
  assert.equal(plan().steps[0]!.status,'pending');
  assert.throws(()=>progress.assertComplete(run));
  assert.ok((await call({action:'delete',id:1,reason:'不能删除非空分组'})).isError);
});

test('custom-only planning updates retain reducer state and require a reason',async t=>{
  const {call,plan}=setup(t);
  await call({action:'create',subject:'方案比较',checks:['覆盖两个方向'],deliveries:['比较结论']});
  assert.ok((await call({action:'update',id:1,checks:['覆盖三个方向']})).isError);
  await call({action:'update',id:1,checks:['覆盖三个方向'],reason:'增加第三个方案'});
  assert.deepEqual(plan().steps[0]!.checks,['覆盖三个方向']);
  assert.equal(plan().steps[0]!.title,'方案比较');
});

test('moving a group validates the whole subtree and immutable completed scope',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'分组 A',kind:'group'});
  await call({action:'create',subject:'分组 B',kind:'group',parent:1});
  await call({action:'create',subject:'叶子',parent:2});
  await call({action:'create',subject:'分组 C',kind:'group'});
  assert.ok((await call({action:'update',id:1,parent:4,reason:'超深移动'})).isError);
  assert.equal(plan().steps[0]!.parentStepId,undefined);
  assert.ok((await call({action:'update',checks:['无身份'],reason:'缺失 ID'})).isError);
  assert.ok((await call({action:'update',id:3})).isError);
  assert.ok((await call({action:'create',subject:'非法依赖',blockedBy:[1]})).isError);
  await call({action:'update',id:3,status:'in_progress'});
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'检查结果。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:3,status:'completed'});
  assert.ok((await call({action:'update',id:3,parent:4,reason:'移动已完成步骤'})).isError);
  assert.ok((await call({action:'update',id:3,kind:'group',reason:'改为分组'})).isError);
});

test('declared criteria require a model review as well as delivered evidence',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'接口检查',checks:['核对接口'],deliveries:['协调说明']});
  await call({action:'update',id:1,status:'in_progress'});
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'协调说明：接口已核对。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:1,status:'completed'});
  assert.equal(plan().steps[0]!.status,'verifying');
  assert.throws(()=>progress.assertComplete(run));
  assert.ok((await call({action:'update',id:1,review:{checks:[],deliveries:[]}})).isError);
  assert.ok((await call({action:'update',id:1,checks:[],deliveries:[],reason:'删掉检查绕过自查'})).isError);
  await call({action:'update',id:1,review:{checks:['协调说明中已核对接口'],deliveries:['协调说明已回复给用户']}});
  assert.equal(plan().steps[0]!.status,'completed');
  assert.match(plan().steps[0]!.reviewSummary??'',/模型自查/);
  assert.doesNotThrow(()=>progress.assertComplete(run));
});

test('cloud artifacts and late execution artifacts retain the original step association',async t=>{
  const {call,plan,progress,run,store}=setup(t);
  await call({action:'create',subject:'编写参数程序'});await call({action:'update',id:1,status:'in_progress'});
  const toolCallId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
  store.put('execution','original',{toolCallId,submit:{runId:run.run.runId},snapshot:{outcome:'unknown',dispatchState:'terminal',resultCompleteness:'incomplete',artifactRefs:[]}});
  progress.artifactAvailable({artifactId:'code',version:1,sourceRunId:run.run.runId} as never);
  await call({action:'update',id:1,status:'pending',reason:'等待执行证据'});
  await call({action:'create',subject:'整理补充信息',reason:'补充说明'});await call({action:'update',id:2,status:'in_progress'});
  progress.artifactAvailable({artifactId:'model',version:1,sourceRunId:run.run.runId,sourceExecutionId:'original'} as never);
  assert.deepEqual(plan().steps[0]!.artifactRefs.map(r=>r.artifactId),['code','model']);assert.equal(plan().steps[1]!.artifactRefs.length,0);
});

// Regression from a8a6af57: read-only preparation must not wait for the future facade.
test('response preparation advances while the task retains its final visual obligation', async t=>{
  const {call,plan,progress,run,store}=setup(t);
  await call({action:'create',subject:'核对范围',delivery:'response'});
  await call({action:'create',subject:'生成立面',delivery:'host',blockedBy:[1]});
  await call({action:'update',id:1,status:'in_progress'});
  const toolCallId=id(), executionId=id(); progress.associate(run.run.runId,'tool:'+toolCallId,true);
  const target={kind:'host_selector',deviceId:id(),hostInstanceId:id(),targetKind:'Rhino',scope:'RhinoDocument',documentId:id(),targetGeneration:1} as const;
  store.put('execution',executionId,{toolCallId,visualChange:true,submit:{runId:run.run.runId,conversationId:run.run.conversationId,executionId,target},snapshot:{outcome:'succeeded',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]},result:{report:{success:true}}});
  const {VisualWorkflow}=await import('../src/visual-workflow.js'); const visual=new VisualWorkflow(store);
  visual.declare(run,{action:'declare',title:'新立面',criteria:['左侧有新窗格'],referenceRefs:[]},target,plan().steps[0]!.stepId);
  const msg=id();progress.associate(run.run.runId,'message:'+msg);progress.delivered({messageId:msg,runId:run.run.runId,role:'assistant',text:'范围已核对，原体量保留。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:1,status:'completed'});
  assert.equal(plan().steps[0]!.status,'completed');
  assert.equal((await call({action:'update',id:2,status:'in_progress'})).isError,undefined);
  assert.throws(()=>visual.assertComplete(run),/visual review/);
});

test('response preparation never hides an unresolved execution',async t=>{
 const {call,plan,progress,run,store}=setup(t);
 await call({action:'create',subject:'核对',delivery:'response'}); await call({action:'update',id:1,status:'in_progress'});
 const toolCallId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
 store.put('execution','unknown-response',{toolCallId,submit:{runId:run.run.runId},snapshot:{outcome:'unknown',dispatchState:'terminal',resultCompleteness:'incomplete',artifactRefs:[]}});
 const msg=id();progress.associate(run.run.runId,'message:'+msg);progress.delivered({messageId:msg,runId:run.run.runId,role:'assistant',text:'核对说明',artifactRefs:[],createdAt:now()});
 await call({action:'update',id:1,status:'completed'});assert.equal(plan().steps[0]!.status,'unknown');
});

test('atomic batch allocates dependent outcomes once and supports forward local references',async t=>{
  const {call,plan,progress,run,store}=setup(t),key=id();
  const input={action:'batch',steps:[{key:'save',subject:'保存',blockedBy:['model'],delivery:'host'},{key:'survey',subject:'调查',checks:['范围完整'],deliveries:['调查结论']},{key:'model',subject:'建模',blockedBy:['survey'],delivery:'host'}]};
  const before=store.cursor(run.run.conversationId),result=await call(input,key);
  assert.equal(result.isError,undefined);assert.equal(plan().revision,1);assert.equal(store.cursor(run.run.conversationId),before+1);
  assert.deepEqual(plan().steps[0]!.dependencies,[plan().steps[2]!.stepId]);
  assert.deepEqual(plan().steps[2]!.dependencies,[plan().steps[1]!.stepId]);
  assert.deepEqual(plan().steps.map(step=>step.status),['pending','pending','pending']);
  run.run.phase='interrupted';store.put('run',run.run.runId,run);
  const recovered=new TaskProgress(store,true);
  assert.deepEqual(await recovered.mutate(run,key,input),result);assert.equal(recovered.recoveries(run.run.runId).length,1);
  assert.equal(plan().steps.length,3);assert.equal(plan().revision,1);
  await assert.rejects(recovered.mutate(run,key,{...input,reason:'different'}));
  assert.ok((await (async()=>{run.run.phase='running';store.put('run',run.run.runId,run);return call({action:'update',id:1,status:'in_progress'});})()).isError);
  assert.ok(progress.record(run.run.runId));
});

test('invalid batch leaves the complete prior plan, revision and event cursor unchanged',async t=>{
  const {call,plan,store,run}=setup(t);await call({action:'create',subject:'既有步骤'});
  const cases=[
    [{key:'a',subject:'A',blockedBy:['missing']}],
    [{key:'a',subject:'A',blockedBy:['b']},{key:'b',subject:'B',blockedBy:['a']}],
    [{key:'a',subject:'A',blockedBy:['a']}],
    [{key:'a',subject:'A'},{key:'a',subject:'重复'}],
    [{key:'a',subject:'A',blockedBy:[99]}],
    [{key:'a',subject:'A',parent:'b'},{key:'b',subject:'B'}],
    [{key:'a',subject:'A',kind:'group',parent:'b'},{key:'b',subject:'B',kind:'group',parent:'a'}],
    [{key:'a',subject:'A',kind:'group'},{key:'b',subject:'B',blockedBy:['a']}],
    [{key:'a',subject:'A',kind:'group',delivery:'host'}],
    [{key:'a',subject:'A',kind:'group'},{key:'b',subject:'B',kind:'group',parent:'a'},{key:'c',subject:'C',kind:'group',parent:'b'},{key:'d',subject:'D',parent:'c'}],
  ];
  for(const steps of cases){
    const original=structuredClone(plan()),cursor=store.cursor(run.run.conversationId);
    const result=await call({action:'batch',steps});assert.equal(result.isError,true,JSON.stringify(steps));
    assert.deepEqual(plan(),original);assert.equal(store.cursor(run.run.conversationId),cursor);
  }
});

test('batch bounds, reason parity and completion evidence match single-step creation',async t=>{
  const {call,plan,run,progress}=setup(t);
  await assert.rejects(call({action:'batch',steps:Array.from({length:17},(_,i)=>({key:String(i),subject:'X'}))}));
  await assert.rejects(call({action:'batch',steps:[{key:'a',subject:'A',status:'completed'}]}));
  assert.ok((await call({action:'batch'})).isError);
  assert.ok((await call({action:'batch',subject:'ignored',steps:[{key:'a',subject:'A'}]})).isError);
  await call({action:'batch',steps:[{key:'group',subject:'调查包',kind:'group'},{key:'survey',subject:'调查',parent:'group',checks:['核对范围'],deliveries:['调查结论']}]});
  await call({action:'update',id:2,status:'in_progress'});
  assert.ok((await call({action:'batch',steps:[{key:'save',subject:'保存'}]})).isError);
  const added=await call({action:'batch',reason:'调查后补充交付',steps:[{key:'save',subject:'保存',blockedBy:[2],delivery:'host'}]});assert.equal(added.isError,undefined);
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);
  progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'调查结论已交付。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:2,status:'completed'});assert.equal(plan().steps[1]!.status,'verifying');
  assert.ok((await call({action:'update',id:3,status:'in_progress'})).isError);
  await call({action:'update',id:2,review:{checks:['范围已核对'],deliveries:['调查结论已回复']}});
  assert.equal(plan().steps[1]!.status,'completed');assert.equal(plan().steps[0]!.status,'completed');
  assert.equal((await call({action:'update',id:3,status:'in_progress'})).isError,undefined);
  await call({action:'update',id:3,status:'completed'});assert.equal(plan().steps[2]!.status,'verifying');
});

test('batch failure during publication rolls back every step and its receipt',async t=>{
  const {call,plan,store,progress,run}=setup(t);await call({action:'create',subject:'原步骤'});
  const original=structuredClone(plan()),key=id(),input={action:'batch',steps:[{key:'a',subject:'A'},{key:'b',subject:'B',blockedBy:['a']}]};
  const append=store.append.bind(store);store.append=()=>{throw new Error('crash during batch publish');};
  await assert.rejects(call(input,key),/crash/);store.append=append;
  assert.deepEqual(plan(),original);assert.equal(progress.recoveries(run.run.runId).length,1);
  assert.equal((await call(input,key)).isError,undefined);assert.equal(plan().steps.length,3);
});

test('same-run save recovery retains original steps and cross-run continuation exposes lineage without copying evidence',async t=>{
  const {call,plan,progress,run,store}=setup(t);
  run.principalId='owner';run.projectId='project';run.run.acceptedAt='2026-09-15T10:00:00Z';store.put('run',run.run.runId,run);
  await call({action:'batch',steps:[{key:'model',subject:'模型核验',delivery:'response'},{key:'save',subject:'保存',blockedBy:['model'],delivery:'host',deliveries:['模型文件']}]});
  await call({action:'update',id:1,status:'in_progress'});
  const messageId=id();progress.associate(run.run.runId,'message:'+messageId);progress.delivered({messageId,runId:run.run.runId,role:'assistant',text:'建模已核验。',artifactRefs:[],createdAt:now()});
  await call({action:'update',id:1,status:'completed'});await call({action:'update',id:2,status:'in_progress'});
  const toolCallId=id(),executionId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
  const execution={toolCallId,submit:{executionId,runId:run.run.runId},snapshot:{outcome:'unknown',dispatchState:'terminal',resultCompleteness:'incomplete',artifactRefs:[]}} as unknown as ExecutionRecord;store.put('execution',executionId,execution);
  run.run.phase='recovery_required';store.put('run',run.run.runId,run);progress.refresh(run);
  const interrupted=structuredClone(plan());assert.equal(interrupted.steps[0]!.status,'completed');assert.equal(interrupted.steps[1]!.status,'unknown');
  const recovered=new TaskProgress(store,true);assert.deepEqual(recovered.record(run.run.runId)!.plan,interrupted);
  run.run.phase='running';store.put('run',run.run.runId,run);
  execution.snapshot={...execution.snapshot,outcome:'succeeded',resultCompleteness:'complete',artifactRefs:[{artifactId:'saved-model',version:1}]};execution.result={report:{success:true}} as ExecutionRecord['result'];store.put('execution',executionId,execution);store.put('artifact','saved-model:1',{availability:'available'});
  await recovered.mutate(run,id(),{action:'update',id:2,status:'completed',review:{checks:[],deliveries:['模型文件已传输']}});
  assert.deepEqual(plan().steps.map(step=>step.stepId),interrupted.steps.map(step=>step.stepId));assert.equal(plan().steps[1]!.status,'completed');assert.deepEqual(plan().steps[1]!.toolCallIds,[toolCallId]);
  const completed=structuredClone(plan());
  const other:RunRecord={...run,run:{...run.run,runId:id(),acceptedAt:'2026-09-15T11:00:00Z',frozenInput:{...run.run.frozenInput,intent:'继续'}}};store.put('run',other.run.runId,other);
  await recovered.mutate(other,id(),{action:'batch',steps:[{key:'check',subject:'复查交付'}]});
  const state=recovered.stateForModel(other.run.runId) as {priorPlans:{runId:string;planId:string;steps:{stepId:string;status:string;artifactRefs:unknown[]}[]}[]};
  assert.equal(state.priorPlans[0]!.runId,run.run.runId);assert.equal(state.priorPlans[0]!.planId,completed.planId);assert.deepEqual(state.priorPlans[0]!.steps[1]!.artifactRefs,[{artifactId:'saved-model',version:1}]);
  const newStep=recovered.record(other.run.runId)!.plan.steps[0]!;assert.equal(newStep.status,'pending');assert.deepEqual(newStep.artifactRefs,[]);assert.notEqual(newStep.stepId,completed.steps[0]!.stepId);assert.deepEqual(plan(),completed);
  const unrelated={...other,principalId:'other-owner'};store.put('run',other.run.runId,unrelated);assert.equal((recovered.stateForModel(other.run.runId) as {priorPlans?:unknown}).priorPlans,undefined);
});

test('batch history bound counts all retained steps and rejection never rewrites failed history',async t=>{
  const {call,plan,progress,run,store}=setup(t);
  for(let batch=0;batch<4;batch++)assert.equal((await call({action:'batch',steps:Array.from({length:16},(_,i)=>({key:String(i),subject:'任务 '+batch+'-'+i}))})).isError,undefined);
  assert.equal(plan().steps.length,64);
  await call({action:'update',id:1,status:'in_progress'});const toolCallId=id();progress.associate(run.run.runId,'tool:'+toolCallId,true);
  store.put('execution','failed',{toolCallId,submit:{runId:run.run.runId},snapshot:{outcome:'failed',dispatchState:'terminal',resultCompleteness:'complete',artifactRefs:[]},result:{report:{success:false}}});progress.refresh(run);
  assert.equal(plan().steps[0]!.status,'blocked');const before=structuredClone(plan());
  assert.ok((await call({action:'batch',reason:'新工作',steps:[{key:'overflow',subject:'超限'}]})).isError);assert.deepEqual(plan(),before);
});

// Lane scheduling was removed (harness-orchestration add8c81, design decisions 6/7): plan status never holds an execution
// back, delivery=host decides verification only, and each work package keeps at most one leaf in progress so evidence
// is attributed by package identity. A leaf bound to a worker package runs alongside the parent's own leaf.
test('one leaf in progress per work package, whatever its delivery; a worker package leaf runs alongside the parent',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'生成变体三',delivery:'host'});
  await call({action:'create',subject:'准备变体四候选'});
  await call({action:'create',subject:'生成变体四',delivery:'host'});
  await call({action:'update',id:1,status:'in_progress',activeForm:'生成变体三'});
  const sameResponse=await call({action:'update',id:2,status:'in_progress'});
  assert.ok(sameResponse.isError,'a response leaf of the parent package waits like any other');
  assert.match((sameResponse.content[0] as {text:string}).text,/同一工作包/,'the reason names the per-package rule');
  const sameHost=await call({action:'update',id:3,status:'in_progress'});
  assert.ok(sameHost.isError,'so does a second host leaf of the same package');
  // The pipeline win now comes from delegation: the candidate is prepared in a worker package.
  progress.bindStep(run.run.runId,plan().steps[1]!.stepId,'worker-package');
  assert.ok(!(await call({action:'update',id:2,status:'in_progress',activeForm:'准备变体四候选'})).isError,'a leaf of another package need not wait');
  const running=plan().steps.filter(step=>step.status==='running');
  assert.equal(running.length,2,'both leaves are shown in progress');
  assert.equal(plan().steps[1]!.workPackageId,'worker-package');
  assert.ok((await call({action:'update',id:3,status:'in_progress'})).isError,'the parent package is still one at a time');
});

test('evidence follows the recorded package and step identity and is never guessed',async t=>{
  const {call,progress,run,store,plan}=setup(t);
  await call({action:'create',subject:'执行变体三',delivery:'host'});
  await call({action:'create',subject:'准备变体四候选'});
  await call({action:'update',id:1,status:'in_progress'});
  const prepStep=plan().steps[1]!.stepId;progress.bindStep(run.run.runId,prepStep,'worker-package');
  await call({action:'update',id:2,status:'in_progress'});
  const hostCall=id(); progress.associate(run.run.runId,'tool:'+hostCall,true);
  const prepCall=id(); progress.attribute(run.run.runId,'tool:'+prepCall,prepStep,'worker-package');
  const steps=plan().steps;
  assert.deepEqual(steps[0]!.toolCallIds,[hostCall],'the parent call belongs to the parent package leaf');
  assert.deepEqual(steps[1]!.toolCallIds,[prepCall],'the worker call belongs to the step it was dispatched for');
  assert.deepEqual(progress.attribution(run.run.runId,'tool:'+prepCall),{stepId:prepStep,workPackageId:'worker-package'});
  // A candidate follows the package and step recorded when it was dispatched.
  const candidate=id(),generation=String(progress.record(run.run.runId)!.generation);
  store.put('candidate_origin',candidate+':1',{runId:run.run.runId,taskId:'task',toolCallId:prepCall,generation,workPackageId:'worker-package',stepId:prepStep});
  progress.artifactAvailable({artifactId:candidate,version:1,sourceRunId:run.run.runId,kind:'code'} as never);
  assert.equal(plan().steps[0]!.artifactRefs.length,0,'the host leaf did not produce the candidate');
  assert.equal(plan().steps[1]!.artifactRefs.length,1);
  // An artifact produced by the host execution follows that execution's own association.
  const executionId=id();
  store.put('execution',executionId,{toolCallId:hostCall,submit:{executionId},snapshot:{artifactRefs:[]}} as unknown as ExecutionRecord);
  progress.artifactAvailable({artifactId:id(),version:1,sourceRunId:run.run.runId,sourceExecutionId:executionId,kind:'image'} as never);
  assert.equal(plan().steps[0]!.artifactRefs.length,1,'the preview belongs to the leaf whose execution made it');
  assert.equal(plan().steps[1]!.artifactRefs.length,1,'and not to the leaf that merely ran alongside');
});

test('a transition commits completing one leaf and starting the next, or neither',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'整理约束'});
  await call({action:'create',subject:'写出结论'});
  await call({action:'update',id:1,status:'in_progress'});
  // #1 delivers its finding first; a leaf that has not delivered cannot hand over, by design.
  const first=id(); progress.associate(run.run.runId,'message:'+first);
  progress.delivered({messageId:first,runId:run.run.runId,role:'assistant',text:'约束已整理。',artifactRefs:[],createdAt:now()});

  const moved=await call({action:'transition',from:1,to:2});
  assert.ok(!moved.isError,(moved.content[0] as {text:string}).text);
  const leaves=plan().steps;
  assert.equal(leaves.find(step=>step.title==='整理约束')!.status,'completed');
  assert.equal(leaves.find(step=>step.title==='写出结论')!.proposedStatus,'in_progress');
  assert.equal(leaves.filter(step=>step.status==='running').length,1,'exactly one leaf is in progress after the move');

  // A second leaf in the same lane is still one at a time, so the transition refuses — and because it
  // refuses, the completion half must not have landed either.
  await call({action:'create',subject:'再写一段',reason:'车道验证'});
  await call({action:'create',subject:'又一段',reason:'车道验证'});
  const second=id(); progress.associate(run.run.runId,'message:'+second);
  progress.delivered({messageId:second,runId:run.run.runId,role:'assistant',text:'结论已写出。',artifactRefs:[],createdAt:now()});
  const before=plan().revision;
  const refused=await call({action:'transition',from:2,to:3});
  assert.ok(!refused.isError,'the in-progress leaf may hand over to the next one');
  const blocked=await call({action:'transition',from:4,to:3});
  assert.ok(blocked.isError,'#4 was never started, so there is nothing to complete');
  assert.equal(plan().steps.filter(step=>step.status==='running').length,1);
  assert.ok(plan().revision>before);
});

test('a refused transition names the half that refused and leaves the plan untouched',async t=>{
  const {call,plan,progress,run}=setup(t);
  await call({action:'create',subject:'体量方案',kind:'group'});
  await call({action:'create',subject:'建模',parent:1,reason:'建组'});
  await call({action:'create',subject:'说明',reason:'建组'});
  await call({action:'update',id:2,status:'in_progress'});
  const delivered=id(); progress.associate(run.run.runId,'message:'+delivered);
  progress.delivered({messageId:delivered,runId:run.run.runId,role:'assistant',text:'建模说明。',artifactRefs:[],createdAt:now()});
  const snapshot=plan().steps.map(step=>[step.title,step.proposedStatus] as const);

  // A group cannot be completed at all, so the completing half refuses first.
  const groupHalf=await call({action:'transition',from:1,to:3});
  assert.ok(groupHalf.isError);
  assert.match((groupHalf.content[0] as {text:string}).text,/完成 #1 未通过/,'the notice says which half refused');
  assert.deepEqual(plan().steps.map(step=>[step.title,step.proposedStatus] as const),snapshot,'neither half was applied');
  assert.match(plan().notice!,/完成 #1 未通过/);

  // Here the starting half is the one that fails: #9 does not exist.
  const noTarget=await call({action:'transition',from:2,to:9});
  assert.ok(noTarget.isError);
  assert.match((noTarget.content[0] as {text:string}).text,/开始 #9 未通过/);
  assert.match((noTarget.content[0] as {text:string}).text,/#2 的完成也一并未提交/,'the parent is told its completion did not land either');
  assert.deepEqual(plan().steps.map(step=>[step.title,step.proposedStatus] as const),snapshot);
});

test('transition accepts only its own fields, and a completion that does not verify stops the start',async t=>{
  const {call,plan}=setup(t);
  await call({action:'create',subject:'建模',deliveries:['体量模型']});
  await call({action:'create',subject:'写出结论'});
  await call({action:'update',id:1,status:'in_progress'});

  for (const [args,pattern] of [
    [{action:'transition',from:1},/需要 from/],
    [{action:'transition',from:1,to:1},/不能是同一个步骤/],
    [{action:'transition',from:1,to:2,status:'completed'},/status 请用 update/],
    [{action:'transition',from:1,to:2,subject:'改个名'},/subject 请用 update/],
  ] as const) {
    const refused=await call(args);
    assert.ok(refused.isError,JSON.stringify(args));
    assert.match((refused.content[0] as {text:string}).text,pattern);
  }

  // #1 declared a delivery it has not reviewed, so completing it only reaches verifying — and a leaf
  // awaiting verification still fences the next one, exactly as it would across two separate calls.
  const unverified=await call({action:'transition',from:1,to:2});
  assert.ok(unverified.isError);
  assert.match((unverified.content[0] as {text:string}).text,/开始 #2 未通过/);
  assert.equal(plan().steps.find(step=>step.title==='建模')!.proposedStatus,'in_progress','the unverifiable completion was not committed');
  assert.equal(plan().steps.filter(step=>step.status==='running').length,1);
});
