// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './durable-conversations-fixture.js';
import { localAgents } from '../src/local-agent/service.js';
import { CloudError, digest } from '../src/store.js';
import type { LocalAgentCommand, LocalAgentInventory, LocalAgentJob } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';

async function rig(t:test.TestContext){
  const f=await fixture();t.after(()=>f.close());
  const svc=localAgents(f.service),projectId=f.project.projectId;
  // Existing cases observe the immediate reply; the settle wait has its own cases below.
  svc.settleWait=()=>0;
  const conversation=f.service.createConversation(f.actor,projectId,{title:'Worker'});
  const conversationId=conversation.conversationId;
  f.service.store.put('device','device',{device:{deviceId:'device',ownerPrincipalId:'owner',displayName:'Local',connectionState:'online',connectorVersion:'1',observedAt:null}});
  f.service.store.put('project_folders',digest(['owner',projectId]),{principalId:'owner',projectId,revision:1,defaultWorkspaceId:'workspace',folders:[{principalId:'owner',projectId,deviceId:'device',workspaceId:'workspace',grantRevision:1,readOnly:false,label:'Design',enabled:true,availability:'available',authorizationId:'confirmed-fixture',state:'authorized'}]});
  const inventory:LocalAgentInventory={deviceId:'device',runtime:{available:true,sandbox:'docker',protocolVersion:2,mode:'tool-executor',piVersion:'1.3.0'},workspaces:[{workspaceId:'workspace',deviceId:'device',label:'Design',revision:1,readOnly:false,enabled:true,availability:'available'}],servers:[]};
  const run={projectId,principalId:'owner',modelState:'running',run:{runId:'run',acceptedAt:new Date().toISOString(),conversationId,phase:'running',outcome:null,frozenInput:{executionContext:{location:'connector',deviceId:'device',workspaceId:'workspace',grantRevision:1,mcpServerIds:[]}},frozenInputRefs:[],executionSummaries:[],artifactRefs:[]}} as unknown as RunRecord;
  f.service.store.put('run','run',run);svc.freezeRunScope(f.actor,run);f.service.store.put('durable_task_run','cloud-task','run');
  const action=svc.action.bind(svc);svc.action=(actor,runId,input,_identity,check,signal)=>action(actor,runId,{...input,requestId:'cloud-task:'+input.requestId},{taskId:'cloud-task',callId:input.requestId},check,signal);
  const commands:LocalAgentCommand[]=[];
  f.service.devices.supportsLocalAgent=()=>true;
  f.service.devices.agentCommand=async(_device,command)=>{
    commands.push(command);if(command.action==='inventory')return {requestId:command.requestId,inventory};
    if(command.action==='start'){
      const start=command.job!;const job:LocalAgentJob={jobId:start.jobId,parentRunId:'run',deviceId:'device',workspaceId:'workspace',revision:1,eventSequence:1,phase:'running',outcome:null,scopeDigest:digest(start.scope),runtimeVersion:'1.3.0',outputs:[]};return {requestId:command.requestId,job};
    }return {requestId:command.requestId};
  };
  return {...f,svc,commands,run,inventory,projectId};
}
test('concurrent delegation reserves once, changed retry conflicts, owner and scope are frozen',async t=>{
  const f=await rig(t);const input={requestId:'same',action:'start' as const,operation:{kind:'read' as const,arguments:{path:'Check project files'}}};
  const jobs=await Promise.all([f.svc.action(f.actor,'run',input),f.svc.action(f.actor,'run',input)]);
  assert.equal(jobs[0]!.jobId,jobs[1]!.jobId);assert.equal(f.commands.filter(c=>c.action==='start').length,1);
  await assert.rejects(f.svc.action(f.actor,'run',{...input,operation:{kind:'read' as const,arguments:{path:'Other task'}}}),/different content/);
  assert.throws(()=>f.svc.list(f.foreign,'run'));
  const start=f.commands.find(c=>c.action==='start')!.job!;
  assert.equal(start.scope.workspaceId,'workspace');assert.equal(start.scope.workingSetRevision,0);
  assert.equal(JSON.stringify(start).includes('credential'),false);
});
test('read-only grants reject powershell and runtime capabilities gate admission',async t=>{
  const f=await rig(t);f.inventory.workspaces[0]!.readOnly=true;
  f.inventory.runtime.operations=['read','powershell'];
  assert.deepEqual(await f.svc.validateExecutionContext(f.actor,f.projectId,f.run.run.frozenInput.executionContext),{kinds:['read']});
  await assert.rejects(f.svc.action(f.actor,'run',{requestId:'readonly',action:'start',operation:{kind:'powershell',arguments:{command:'Get-Location'}}}),error=>error instanceof CloudError&&error.status===403&&error.error.code==='local_readonly');
  f.inventory.runtime.operations=['powershell'];
  await assert.rejects(f.svc.action(f.actor,'run',{requestId:'missing-read',action:'start',operation:{kind:'read',arguments:{path:'file.txt'}}}),error=>error instanceof CloudError&&error.status===409&&error.error.code==='local_operation_unavailable');
  assert.equal(f.commands.some(c=>c.action==='start'),false);
});
test('stale workspace grants fail before dispatch and old connectors advertise unavailable',async t=>{
  const f=await rig(t);f.inventory.workspaces[0]!.revision=2;
  await assert.rejects(f.svc.action(f.actor,'run',{requestId:'stale',action:'start',operation:{kind:'read' as const,arguments:{path:'work'}}}),/unavailable/);
  assert.equal(f.commands.some(c=>c.action==='start'),false);
  f.service.devices.supportsLocalAgent=()=>false;
  const response=await f.request(`/projects/${f.projectId}/agent-workspaces?deviceId=device`);assert.equal(response.status,200);assert.equal((await response.json()).runtime.available,false);
});
test('uncertain dispatch preserves identity and status never re-submits',async t=>{
  const f=await rig(t),original=f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand=async(d,c)=>{if(c.action==='start'){f.commands.push(c);throw new Error('socket lost');}return original(d,c);};
  const first=await f.svc.action(f.actor,'run',{requestId:'once',action:'start',operation:{kind:'read' as const,arguments:{path:'work'}}});
  const again=await f.svc.action(f.actor,'run',{requestId:'once',action:'start',operation:{kind:'read' as const,arguments:{path:'work'}}});
  assert.equal(first.jobId,again.jobId);assert.equal(f.commands.filter(c=>c.action==='start').length,1);assert.equal(first.outcome,null);
});

test('protocol rejects legacy local model callbacks',async()=>{
  const {assertContract}=await import('@aimo/contracts');
  assert.throws(()=>assertContract('DeviceEnvelope',{schemaVersion:'aimo/v1',commandId:'legacy-command',connectionEpoch:'legacy-epoch',sentAt:new Date().toISOString(),kind:'local.agent.callback',payload:{jobId:'job',callId:'call',kind:'model',payload:{context:{messages:[]}}}}));
});

test('parent admission freezes selected Rhino subset and rejects later working-set broadening',async t=>{
  const f=await rig(t);
  const a={kind:'host_selector' as const,deviceId:'device',hostInstanceId:'rhino-instance',targetKind:'Rhino' as const,scope:'RhinoDocument' as const,documentId:'rhino-a',targetGeneration:1};
  const b={...a,documentId:'rhino-b'};
  let revision=2;
  f.service.getWorkingSet=()=>({conversationId:f.run.run.conversationId,revision,routingMode:'fixed',updatedAt:new Date().toISOString(),entries:[{entryId:'a',target:a,role:'edit',label:'A'},{entryId:'b',target:b,role:'edit',label:'B'}]});
  f.service.store.delete('local_agent_run_scope','run');
  f.run.run.frozenInput.selectedTarget=a;f.service.store.put('run','run',f.run);f.svc.freezeRunScope(f.actor,f.run);
  const job=await f.svc.action(f.actor,'run',{requestId:'selected',action:'start',operation:{kind:'read' as const,arguments:{path:'work'}}});
  const started=f.commands.find(c=>c.action==='start')!.job!;
  assert.deepEqual(started.scope.targets,[a]);assert.equal(started.scope.workingSetRevision,2);
  revision=3;
  await assert.rejects(f.svc.action(f.actor,'run',{requestId:'later',action:'start',operation:{kind:'read' as const,arguments:{path:'more work'}}}),/scope.*changed/i);
});

test('local MCP dispatch stays in the owning cloud task and returns operation results',async t=>{
  const f=await rig(t);
  f.run.run.frozenInput.executionContext!.mcpServerIds=['local:measure'];f.service.store.put('run','run',f.run);
  f.inventory.servers.push({serverId:'local:measure',name:'Measure',revision:1,location:'connector',deviceId:'device',enabled:true,status:'configured'});
  await f.svc.validateExecutionContext(f.actor,f.projectId,f.run.run.frozenInput.executionContext);f.service.store.delete('local_agent_run_scope','run');f.svc.freezeRunScope(f.actor,f.run);
  const job=await f.svc.mcpCall(f.actor,'run',{requestId:'measure',serverId:'local:measure',toolName:'area',arguments:{}});
  assert.equal('jobId' in job,true);
  const start=f.commands.find(c=>c.action==='start')!.job!;
  assert.deepEqual(start.operation,{kind:'mcp_call',serverId:'local:measure',arguments:{toolName:'area',arguments:{}}});
  assert.equal(start.scope.durableTaskId,'cloud-task');assert.equal('model' in start.scope,false);
  assert.deepEqual(start.scope.mcpServerRevisions,{'local:measure':1});
  await assert.rejects(f.svc.mcpCall(f.actor,'run',{requestId:'other',serverId:'local:forbidden',toolName:'area',arguments:{}}),/not selected/);
});

test('late local dispatch inherits parent objective and expired new jobs never dispatch', async t => {
  const f = await rig(t);
  const admitted = Date.now() - 590_000;
  f.run.run.acceptedAt = new Date(admitted).toISOString();
  f.run.run.frozenInput.deliveryProfile = 'short';
  f.service.store.put('run', 'run', f.run);
  await f.svc.action(f.actor, 'run', { action: 'start', requestId: 'bounded', operation:{kind:'read' as const,arguments:{path:'Finish'}} });
  assert.equal(f.commands.find(c => c.action === 'start')!.job!.scope.deadlineUtc, new Date(admitted + 600_000).toISOString());
  f.run.run.acceptedAt = new Date(Date.now() - 601_000).toISOString();
  f.service.store.put('run', 'run', f.run);
  await assert.rejects(f.svc.action(f.actor, 'run', { action: 'start', requestId: 'expired', operation:{kind:'read' as const,arguments:{path:'More'}} }), /expired/);
  assert.equal(f.commands.filter(c => c.action === 'start').length, 1);
});

test('HTTP-shaped start cannot choose tools outside the cloud Durable loop',async t=>{
  const f=await rig(t);
  const direct=Object.getPrototypeOf(f.svc).action.bind(f.svc);
  await assert.rejects(direct(f.actor,'run',{action:'start',requestId:'manual',operation:{kind:'bash',arguments:{command:'echo bad'}}}),/owning cloud Durable/);
  assert.equal(f.commands.filter(c=>c.action==='start').length,0);
});

test('cloud takeover reconciles original operation and actual result without redispatch',async t=>{
  const f=await rig(t);
  const first=await f.svc.action(f.actor,'run',{requestId:'recover',action:'start',operation:{kind:'read',arguments:{path:'README.md'}}});
  const original=f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand=async(device,command)=>{
    if(command.action==='status'){
      f.commands.push(command);
      return {requestId:command.requestId,job:{...first,revision:first.revision+1,eventSequence:2,phase:'terminal',outcome:'succeeded',result:{content:'actual workspace data'}}};
    }
    return original(device,command);
  };
  const {LocalAgentService}=await import('../src/local-agent/service.js');
  const recovered=new LocalAgentService(f.service);
  await (recovered as unknown as {reconcileAuthorization():Promise<void>}).reconcileAuthorization();
  const result=recovered.list(f.actor,'run').jobs[0]!;
  assert.equal(result.jobId,first.jobId);assert.deepEqual(result.result,{content:'actual workspace data'});
  assert.equal(f.commands.filter(c=>c.action==='start').length,1);
});

test('changed local MCP registration cannot inherit old parent authority',async t=>{
  const f=await rig(t);
  f.run.run.frozenInput.executionContext!.mcpServerIds=['local:one'];f.service.store.put('run','run',f.run);
  f.inventory.servers.push({serverId:'local:one',name:'One',revision:1,location:'connector',deviceId:'device',enabled:true,status:'configured'});
  await f.svc.validateExecutionContext(f.actor,f.projectId,f.run.run.frozenInput.executionContext);
  f.service.store.delete('local_agent_run_scope','run');f.svc.freezeRunScope(f.actor,f.run);
  f.inventory.servers[0]!.revision=2;
  await assert.rejects(f.svc.action(f.actor,'run',{requestId:'changed',action:'start',operation:{kind:'mcp_call',serverId:'local:one',arguments:{toolName:'write',arguments:{}}}}),/registration changed/);
  assert.equal(f.commands.filter(c=>c.action==='start').length,0);
});

test('aborted cloud Durable call cannot dispatch or journal after delayed Connector inventory',async t=>{
  const f=await rig(t),controller=new AbortController();
  const {captureSessionCommitFence,commitAfterAwait}=await import('../src/host/commit-after-await.js');
  const context={tenant:f.projectId,principalId:'owner',projectId:f.projectId,conversationId:f.run.run.conversationId,signal:controller.signal};
  const fence=captureSessionCommitFence(f.service,context);
  const check=()=>{const result=commitAfterAwait(fence,()=>undefined);if(!result.ok)throw new Error(result.error.message);};
  let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand=async(device,command)=>{if(command.action==='inventory'){entered();await gate;}return original(device,command);};
  const direct=Object.getPrototypeOf(f.svc).action.bind(f.svc);
  const pending=direct(f.actor,'run',{action:'start',requestId:'cloud-task:fenced',operation:{kind:'write',arguments:{path:'result.txt',content:'effect'}}},{taskId:'cloud-task',callId:'fenced'},check);
  await ready;controller.abort();release();
  await assert.rejects(pending,/aborted/);
  assert.equal(f.commands.filter(c=>c.action==='start').length,0);
  assert.equal(f.service.store.all('local_agent_job').length,0);
});


test('project folder admission is independent of sandbox availability while tool dispatch remains guarded', async t => {
  const f = await rig(t); f.inventory.runtime.available = false;
  assert.deepEqual((await f.svc.validateExecutionContext(f.actor, f.projectId, f.run.run.frozenInput.executionContext))?.kinds, []);
  await assert.rejects(f.svc.action(f.actor, 'run', { requestId: 'no-sandbox', action: 'start', operation: { kind: 'read', arguments: { path: 'file.txt' } } }), /unavailable/);
  assert.equal(f.commands.some(command => command.action === 'start'), false);
});

test('revoked project permission withholds newly returned tool content while retaining the observed outcome', async t => {
  const f = await rig(t), original = f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand = async (device, command) => {
    const reply = await original(device, command);
    if (command.action !== 'start' || !reply.job) return reply;
    f.service.store.delete('project_folders', digest(['owner', f.projectId]));
    reply.job = { ...reply.job, phase: 'terminal', outcome: 'succeeded', result: { secret: 'newly read bytes' }, summary: 'newly read bytes', outputs: [{ relativePath: 'data.txt', size: 20, sha256: 'sha256:' + 'a'.repeat(64) }] };
    return reply;
  };
  const job = await f.svc.action(f.actor, 'run', { requestId: 'revoked-result', action: 'start', operation: { kind: 'read', arguments: { path: 'data.txt' } } });
  assert.equal(job.outcome, 'succeeded'); assert.deepEqual(job.outputs, []);
  assert.equal(job.result, undefined); assert.equal(job.summary, undefined);
  assert.match(job.error!, /authorization was revoked/);
});
test('a refused unsendable result converges to unknown at once while transport loss keeps the job running', async t => {
  const f = await rig(t), original = f.service.devices.agentCommand.bind(f.service.devices);
  const job = await f.svc.action(f.actor, 'run', { requestId: 'big', action: 'start', operation: { kind: 'read', arguments: { path: 'large.json' } } });
  let failure: unknown = new Error('socket lost');
  f.service.devices.agentCommand = async (d, c) => { if (c.action === 'status' || c.action === 'cancel') throw failure; return original(d, c); };
  assert.equal((await f.svc.action(f.actor, 'run', { requestId: 'q1', action: 'status', jobId: job.jobId })).phase, 'running');
  failure = new CloudError(502, 'invalid_contract', 'validation', 'Invalid LocalAgentReply.');
  const settled = await f.svc.action(f.actor, 'run', { requestId: 'q2', action: 'status', jobId: job.jobId });
  assert.equal(settled.phase, 'terminal'); assert.equal(settled.outcome, 'unknown'); assert.equal(settled.error, 'local_result_unsendable:invalid_contract');
  assert.equal(f.commands.filter(c => c.action === 'start').length, 1, 'convergence never replays the operation');
});
test('a job long past its scope deadline is reported unknown even when the device is unreachable', async t => {
  const f = await rig(t);
  const job = await f.svc.action(f.actor, 'run', { requestId: 'late', action: 'start', operation: { kind: 'read', arguments: { path: 'work' } } });
  const row = f.service.store.require<{ start: { scope: { deadlineUtc: string } }; job: LocalAgentJob }>('local_agent_job', job.jobId);
  row.start.scope.deadlineUtc = new Date(Date.now() - 6 * 60_000).toISOString(); f.service.store.put('local_agent_job', job.jobId, row);
  f.service.devices.supportsLocalAgent = () => false;
  await (f.svc as unknown as { reconcileAuthorization(): Promise<void> }).reconcileAuthorization();
  const after = f.service.store.require<{ job: LocalAgentJob }>('local_agent_job', job.jobId).job;
  assert.equal(after.phase, 'terminal'); assert.equal(after.outcome, 'unknown'); assert.equal(after.error, 'local_agent_unreachable_after_deadline');
});

test('start returns the settled result like a Pi tool, while status answers at once and abort returns the running job', async t => {
  const f = await rig(t);
  f.svc.settleWait = (operation, action) => action === 'cancel' ? 1000 : 5000;
  const deliver = (jobId: string, revision: number, phase: LocalAgentJob['phase'], outcome: LocalAgentJob['outcome']) => setTimeout(() => {
    const row = f.service.store.require<{ start: { scope: unknown }; job: LocalAgentJob }>('local_agent_job', jobId);
    f.service.devices.localAgentEvent!('device', { jobId, sequence: revision, type: 'result', job: { ...row.job, revision, eventSequence: revision, phase, outcome, result: { content: [{ type: 'text', text: 'listing' }] } } });
  }, 50);
  const original = f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand = async (d, c) => { const reply = await original(d, c); if (c.action === 'start' && reply.job) deliver(reply.job.jobId, 2, 'terminal', 'succeeded'); return reply; };
  const started = Date.now();
  const job = await f.svc.action(f.actor, 'run', { requestId: 'sync', action: 'start', operation: { kind: 'read', arguments: { path: 'notes.md' } } });
  assert.equal(job.phase, 'terminal'); assert.equal(job.outcome, 'succeeded'); assert.deepEqual(job.result, { content: [{ type: 'text', text: 'listing' }] });
  assert.ok(Date.now() - started < 4000, 'returned when the job settled, not at the bound');
  f.service.devices.agentCommand = original;
  const slow = await (async () => { const abort = new AbortController(); setTimeout(() => abort.abort(), 100);
    return f.svc.action(f.actor, 'run', { requestId: 'slow', action: 'start', operation: { kind: 'read', arguments: { path: 'big.md' } } }, undefined, undefined, abort.signal); })();
  assert.equal(slow.phase, 'running', 'an aborted caller gets the running job back');
  const before = Date.now();
  assert.equal((await f.svc.action(f.actor, 'run', { requestId: 'look', action: 'status', jobId: slow.jobId })).phase, 'running');
  assert.ok(Date.now() - before < 1000, 'status never waits');
});
test('a slow device acknowledgement counts against the bound and abort, and settled jobs answer without the device', async t => {
  const f = await rig(t);
  const job = await f.svc.action(f.actor, 'run', { requestId: 'done', action: 'start', operation: { kind: 'read', arguments: { path: 'a.md' } } });
  const row = f.service.store.require<{ job: LocalAgentJob }>('local_agent_job', job.jobId);
  row.job = { ...row.job, revision: row.job.revision + 1, phase: 'terminal', outcome: 'succeeded' }; f.service.store.put('local_agent_job', job.jobId, row);
  const before = f.commands.length;
  assert.equal((await f.svc.action(f.actor, 'run', { requestId: 'again', action: 'status', jobId: job.jobId })).phase, 'terminal');
  assert.equal(f.commands.length, before, 'a settled job is answered from the store');
  f.svc.settleWait = () => 30_000;
  const original = f.service.devices.agentCommand.bind(f.service.devices);
  f.service.devices.agentCommand = async (d, c) => c.action === 'start' ? new Promise(() => {}) : original(d, c);
  const abort = new AbortController(); setTimeout(() => abort.abort(), 100);
  const started = Date.now();
  const pending = await f.svc.action(f.actor, 'run', { requestId: 'hung', action: 'start', operation: { kind: 'read', arguments: { path: 'b.md' } } }, undefined, undefined, abort.signal);
  assert.equal(pending.phase, 'accepted'); assert.ok(Date.now() - started < 5000, 'abort released the caller during the acknowledgement wait');
});
