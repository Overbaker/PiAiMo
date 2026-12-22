// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { projectFolders } from '../project-folders/service.js';
import { remainingLocalDeadline } from '../durable/delivery-policy.js';
import { serviceActor } from '../durable/snapshot-adapter.js';
import { targetIncarnation } from '../host/target-refs.js';
import { allowedLocalToolKinds, assertContract, canonicalJson, isReadOnlyLocalToolKind } from '@aimo/contracts';
import type { LocalAgentAction, LocalAgentEvent, LocalAgentInventory, LocalAgentJob, LocalAgentScope, LocalAgentStart, LocalToolKind, ScopedMcpCall } from '@aimo/contracts';
import type { CallIdentity } from '@aimo/host-api';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { RunRecord } from '../records.js';
import { CloudError, digest, fail, id } from '../store.js';
/** A job still non-terminal this long after its scope deadline is reported as unknown; nothing is replayed. */
export const LOCAL_JOB_EXPIRY_GRACE_MS = 5 * 60_000;
/** Device refusals that repeat for the same journaled job: querying again cannot change the answer. */
const UNSENDABLE_RESULT_CODES = new Set(['local_result_unsendable', 'invalid_contract', 'message_too_large']);
/** Like Pi's own tools, a call returns its result: shells wait for their own timeout, other operations for a short bound. */
const SHELL_KINDS = new Set(['bash', 'powershell']);
const SHELL_DEFAULT_TIMEOUT_S = 600, SETTLE_GRACE_MS = 30_000, QUICK_OPERATION_WAIT_MS = 120_000, CANCEL_WAIT_MS = 15_000, STATUS_REPLY_WAIT_MS = 5_000;
export function settleWaitMs(operation: LocalAgentStart['operation'] | undefined): number {
  if (!operation || !SHELL_KINDS.has(operation.kind)) return QUICK_OPERATION_WAIT_MS;
  const timeout = operation.arguments?.timeout;
  return (typeof timeout === 'number' && timeout > 0 ? Math.min(timeout, SHELL_DEFAULT_TIMEOUT_S) : SHELL_DEFAULT_TIMEOUT_S) * 1000 + SETTLE_GRACE_MS;
}
import { ScopedMcpRuntime } from './mcp.js';

interface JobRecord {start:LocalAgentStart; job:LocalAgentJob; requestDigest:string;projectFolderAuthorization?:true}
interface FrozenLocalTargets {workingSetRevision:number;targets:LocalAgentScope['targets'];mcpRevisions?:Record<string,number>}
const services=new WeakMap<AiMoSessionService['store'],LocalAgentService>();
export function localAgents(sessions:AiMoSessionService):LocalAgentService {
  let service=services.get(sessions.store);if(!service){service=new LocalAgentService(sessions);services.set(sessions.store,service);}return service;
}
export class LocalAgentService {
  private monitor?:NodeJS.Timeout;
  private checking=false;
  private readonly settled=new Map<string,Set<()=>void>>();
  /** How long a call waits for its job; replaceable so tests can observe the immediate reply. */
  settleWait:(operation:LocalAgentStart['operation']|undefined,action:'start'|'result'|'cancel')=>number=(operation,action)=>action==='cancel'?CANCEL_WAIT_MS:settleWaitMs(operation);
  mcp?:ScopedMcpRuntime;
  constructor(readonly sessions:AiMoSessionService){
    sessions.devices.localAgentEvent=(device,event)=>this.event(device,event);
  }
  configure(dataDirectory:string){this.mcp=new ScopedMcpRuntime(this.sessions.store,dataDirectory);
    if(!this.monitor){this.monitor=setInterval(()=>{this.expire();if(!this.checking){this.checking=true;void this.reconcileAuthorization().catch(()=>{}).finally(()=>{this.checking=false;});}},2000);this.monitor.unref();}}
  close(){if(this.monitor)clearInterval(this.monitor);this.monitor=undefined;}
  /** Synchronous and independent of device replies, so one unresponsive device cannot delay another job's expiry. */
  private expire(){for(const row of this.sessions.store.all<JobRecord>('local_agent_job'))if(row.job.phase!=='terminal')this.expired(row);}
  private expired(row:JobRecord){if(Date.now()<=Date.parse(row.start.scope.deadlineUtc)+LOCAL_JOB_EXPIRY_GRACE_MS)return false;this.converge(row.job.jobId,'local_agent_unreachable_after_deadline');return true;}
  private async reconcileAuthorization(){
    for(const row of this.sessions.store.all<JobRecord>('local_agent_job')){
      if(row.job.phase==='terminal')continue;
      if(this.expired(row))continue;
      let authorized=true;
      try{this.currentScope(row);}catch{authorized=false;}
      if(!this.sessions.devices.supportsLocalAgent(row.start.scope.deviceId))continue;
      try{
        const reply=await this.sessions.devices.agentCommand(row.start.scope.deviceId,{action:authorized?'status':'cancel',requestId:(authorized?'reconcile:':'authorization:')+row.job.jobId,projectId:row.start.scope.projectId,jobId:row.job.jobId});
        if(reply.job)this.update(row.start.scope.deviceId,reply.job);
      }catch(error){this.unsendable(row.job.jobId,error);/* Otherwise keep the original journal identity; a transport failure never replays the operation. */}
    }
  }
  private principal(actor:Actor,projectId:string):string {this.sessions.project(actor,projectId);if(actor.kind!=='user')fail(403,'user_required','auth','User context required.');return actor.principalId;}
  async validateExecutionContext(actor:Actor,projectId:string,context:import('@aimo/contracts').AgentExecutionContext|undefined):Promise<{kinds:LocalToolKind[];reason?:string}|undefined>{
    this.principal(actor,projectId);
    if(!context)return;
    assertContract('AgentExecutionContext',context);
    const selected=context.mcpServerIds??[];
    let local:LocalAgentInventory|undefined;
    let tools:{kinds:LocalToolKind[];reason?:string}|undefined;
    if(context.location==='connector'){
      projectFolders(this.sessions).assertGrant(this.principal(actor,projectId),projectId,context.deviceId!,context.workspaceId!,context.grantRevision!);
      local=await this.inventory(actor,projectId,context.deviceId!,context.workspaceId);
      const grant=local.workspaces.find(w=>w.workspaceId===context.workspaceId&&w.revision===context.grantRevision&&w.enabled&&w.availability==='available');
      if(!grant)fail(409,'local_workspace_unavailable','capability','Selected workspace grant is unavailable.');
      const kinds=allowedLocalToolKinds(local.runtime,grant.readOnly);
      tools=kinds.length?{kinds}:{kinds,reason:local.runtime.available?'the Connector runtime offers no operation this grant permits':local.runtime.reason??'the Connector sandbox runtime is unavailable'};
    }
    if(local)this.sessions.store.put('local_agent_context',digest([projectId,this.principal(actor,projectId),context]),Object.fromEntries(local.servers.filter(s=>selected.includes(s.serverId)).map(s=>[s.serverId,s.revision])));
    if(selected.length){
      const servers=[...(await this.mcp?.list(projectId)??[]),...(local?.servers??[])];
      if(selected.some(id=>servers.filter(server=>server.serverId===id).length!==1||!servers.some(server=>server.serverId===id&&server.enabled&&['connected','configured'].includes(server.status))))fail(409,'mcp_scope_unavailable','capability','A selected MCP server is unavailable or not enabled in this execution location.');
    }
    return tools;
  }
  async inventory(actor:Actor,projectId:string,deviceId:string,workspaceId?:string):Promise<LocalAgentInventory>{
    const principal=this.principal(actor,projectId);this.sessions.auth.useDevice(principal,deviceId,projectId);
    const unavailable=(reason:string):LocalAgentInventory=>({deviceId,runtime:{available:false,sandbox:'docker',protocolVersion:2,mode:'tool-executor',reason},workspaces:[],servers:[]});
    if(!this.sessions.devices.supportsLocalAgent(deviceId))return unavailable('Connector is offline or needs a local-agent runtime update.');
    const reply=await this.sessions.devices.agentCommand(deviceId,{action:'inventory',requestId:id(),projectId,principalId:principal,...(workspaceId?{workspaceId}:{})});
    this.principal(actor,projectId);this.sessions.auth.useDevice(principal,deviceId,projectId);
    if(reply.error||!reply.inventory)return unavailable(reply.error??'Connector inventory unavailable.');
    if(reply.inventory.deviceId!==deviceId||reply.inventory.workspaces.some(w=>w.deviceId!==deviceId)||reply.inventory.servers.some(s=>s.location!=='connector'||s.deviceId!==deviceId))fail(403,'local_inventory_identity','auth','Inventory belongs to another device.');
    const inventory=reply.inventory;
    inventory.workspaces=inventory.workspaces.filter(workspace=>{try{projectFolders(this.sessions).assertGrant(principal,projectId,deviceId,workspace.workspaceId,workspace.revision);return true;}catch{return false;}});
    if(!inventory.workspaces.length)inventory.servers=[];
    return inventory;
  }
  freezeRunScope(actor:Actor,run:RunRecord):void {
    const execution=run.run.frozenInput.executionContext;
    this.principal(actor,run.projectId);
    this.mcp?.freeze(run.projectId,run.run.runId,execution?.mcpServerIds??[]);
    if(execution?.location!=='connector')return;
    this.principal(actor,run.projectId);
    const working=this.sessions.getWorkingSet(actor,run.run.conversationId),selected=run.run.frozenInput.selectedTarget;
    const entries=working.entries.filter(entry=>entry.target?.deviceId===execution.deviceId);
    const chosen=selected?entries.filter(entry=>targetIncarnation(entry.target!)===targetIncarnation(selected)):entries;
    if(selected&&(selected.deviceId!==execution.deviceId||!chosen.length))fail(403,'local_target_scope','auth','Selected Rhino/GH target is not authorized in this Connector working set.');
    const targets=[...new Map(chosen.flatMap(entry=>[entry.target,...(entry.outputTarget?.deviceId===execution.deviceId?[entry.outputTarget]:[])]).filter((value):value is LocalAgentScope['targets'][number]=>!!value).map(target=>[targetIncarnation(target),target])).values()];
    const frozen:FrozenLocalTargets={workingSetRevision:working.revision,targets,mcpRevisions:this.sessions.store.get<Record<string,number>>('local_agent_context',digest([run.projectId,run.principalId,execution]))??{}};
    const prior=this.sessions.store.get<FrozenLocalTargets>('local_agent_run_scope',run.run.runId);
    if(prior&&canonicalJson(prior)!==canonicalJson(frozen))fail(409,'local_scope_changed','conflict','Previously admitted local host scope cannot be replaced.');
    if(!prior)this.sessions.store.put('local_agent_run_scope',run.run.runId,frozen);
  }
  private run(actor:Actor,runId:string,active=false):RunRecord {
    const run=this.sessions.getRun(actor,runId);const principal=this.principal(actor,run.projectId);
    if(run.principalId!==principal)fail(403,'local_run_forbidden','auth','Run belongs to another principal.');
    if(active&&(['terminal','cancelling'].includes(run.run.phase)||run.modelState==='stopped'))fail(409,'local_parent_inactive','conflict','Parent run is no longer active.');
    return run;
  }
  list(actor:Actor,runId:string){const run=this.run(actor,runId);return {jobs:this.sessions.store.all<JobRecord>('local_agent_job').filter(row=>row.start.scope.parentRunId===runId&&row.start.scope.principalId===run.principalId).map(row=>row.job)};}
  private currentScope(row:JobRecord):RunRecord {
    row=this.sessions.store.require<JobRecord>('local_agent_job',row.job.jobId);
    const scope=row.start.scope,run=this.sessions.store.require<RunRecord>('run',scope.parentRunId);
    this.sessions.auth.useDevice(scope.principalId,scope.deviceId,scope.projectId);
    if(run.projectId!==scope.projectId||run.principalId!==scope.principalId||run.run.conversationId!==scope.conversationId||run.run.phase==='terminal'||run.run.phase==='cancelling'||run.modelState==='stopped'||Date.parse(scope.deadlineUtc)<=Date.now()||row.job.phase==='terminal')fail(403,'local_job_inactive','auth','Local job is no longer authorized for new calls.');
    if(row.projectFolderAuthorization)projectFolders(this.sessions).assertGrant(scope.principalId,scope.projectId,scope.deviceId,scope.workspaceId,scope.grantRevision);
    const actor=this.actor(scope);
    const ws=this.sessions.getWorkingSet(actor,scope.conversationId);
    if(ws.revision!==scope.workingSetRevision||digest(run.run.frozenInput.designBasis??null)!==(scope.designBasisDigest??digest(null)))fail(409,'local_scope_changed','conflict','Frozen local job scope changed; new effects require a new job.');
    return run;
  }
  private actor(scope:LocalAgentScope):Actor {
    // Use the existing service actor resolver, with current project/owner checks in every operation.
    return serviceActor({tenant:scope.projectId,principalId:scope.principalId,projectId:scope.projectId,conversationId:scope.conversationId});
  }
  async action(actor:Actor,runId:string,input:LocalAgentAction,identity?:CallIdentity,stillAuthorized:()=>void=()=>{},signal?:AbortSignal):Promise<LocalAgentJob>{
    stillAuthorized();
    input=assertContract('LocalAgentAction',input);
    const run=this.run(actor,runId,input.action==='start');
    if(input.action==='start'){
      if(!identity||this.sessions.store.get<string>('durable_task_run',identity.taskId)!==runId)fail(403,'cloud_loop_required','auth','Only the owning cloud Durable task may choose a local tool operation.');
      if(input.requestId!==identity.taskId+':'+identity.callId)fail(409,'local_call_identity','conflict','Operation identity must match the cloud Durable call.');
      if(!input.operation)fail(400,'local_operation_required','validation','An explicit tool operation is required.');
      const context=run.run.frozenInput.executionContext;
      if(context?.location!=='connector'||!context.deviceId||!context.workspaceId||context.grantRevision===undefined)fail(409,'local_scope_required','capability','Choose a Connector workspace when starting this run.');
      const requestKey=digest([runId,input.requestId]),requestDigest=digest(input);
      const existingId=this.sessions.store.get<string>('local_agent_request',requestKey);
      if(existingId){const saved=this.sessions.store.require<JobRecord>('local_agent_job',existingId);if(saved.requestDigest!==requestDigest)fail(409,'local_identity_conflict','conflict','Request identity has different content.');return (await this.untilSettled(existingId,Date.now()+this.settleWait(saved.start.operation,'start'),signal)).job;}
      const inventory=await this.inventory(actor,run.projectId,context.deviceId,context.workspaceId);
      stillAuthorized();
      this.run(actor,runId,true);
      const grant=inventory.workspaces.find(w=>w.workspaceId===context.workspaceId&&w.revision===context.grantRevision&&w.enabled&&w.availability==='available');
      if(!grant||!inventory.runtime.available||!inventory.runtime.piVersion)fail(409,'local_workspace_unavailable','capability','Authorized workspace or sandbox runtime is unavailable.');
      if(inventory.runtime.protocolVersion!==2||inventory.runtime.mode!=='tool-executor')fail(409,'local_runtime_upgrade','capability','Connector requires the cloud-owned tool executor runtime.');
      if(!allowedLocalToolKinds(inventory.runtime,grant.readOnly).includes(input.operation.kind)){
        if(grant.readOnly&&!isReadOnlyLocalToolKind(input.operation.kind))fail(403,'local_readonly','auth','This workspace only permits read operations.');
        fail(409,'local_operation_unavailable','capability','This Connector runtime does not provide that operation.');
      }
      if(input.operation.kind.startsWith('mcp_')&&(!input.operation.serverId||!(context.mcpServerIds??[]).includes(input.operation.serverId)||!inventory.servers.some(s=>s.serverId===input.operation!.serverId&&s.enabled)))fail(403,'mcp_scope_forbidden','auth','Local MCP operation requires a selected registered server.');
      this.mcp?.freeze(run.projectId,runId,context.mcpServerIds??[]);
      const workingSet=this.sessions.getWorkingSet(actor,run.run.conversationId);
      const frozenTargets=this.sessions.store.get<FrozenLocalTargets>('local_agent_run_scope',runId);
      if(!frozenTargets||frozenTargets.workingSetRevision!==workingSet.revision)fail(409,'local_scope_changed','conflict','Parent run host scope is absent or changed; accept a new run before local dispatch.');
      if(input.operation.kind.startsWith('mcp_')&&frozenTargets.mcpRevisions?.[input.operation.serverId!]!==inventory.servers.find(s=>s.serverId===input.operation!.serverId)?.revision)fail(409,'mcp_configuration_changed','conflict','Local MCP registration changed since parent admission.');
      const scope:LocalAgentScope={principalId:run.principalId,projectId:run.projectId,conversationId:run.run.conversationId,parentRunId:runId,deviceId:context.deviceId,workspaceId:grant.workspaceId,grantRevision:grant.revision,readOnly:grant.readOnly,workingSetRevision:frozenTargets.workingSetRevision,targets:frozenTargets.targets,mcpServerIds:(context.mcpServerIds??[]).filter(id=>inventory.servers.some(server=>server.serverId===id&&server.location==='connector'&&server.deviceId===context.deviceId)),mcpServerRevisions:{...frozenTargets.mcpRevisions},designBasisDigest:digest(run.run.frozenInput.designBasis??null),runtimeVersion:inventory.runtime.piVersion,durableTaskId:identity.taskId,durableCallId:identity.callId,deadlineUtc:remainingLocalDeadline(run.run)};
      const start:LocalAgentStart={jobId:id(),requestId:input.requestId,operation:input.operation,scope};
      const job:LocalAgentJob={jobId:start.jobId,parentRunId:runId,deviceId:scope.deviceId,workspaceId:scope.workspaceId,revision:0,eventSequence:0,phase:'accepted',outcome:null,scopeDigest:digest(scope),runtimeVersion:scope.runtimeVersion,outputs:[]};
      // Recheck/reserve synchronously after inventory; concurrent same-id callers must reuse the same job.
      const raced=this.sessions.store.get<string>('local_agent_request',requestKey);
      if(raced){const saved=this.sessions.store.require<JobRecord>('local_agent_job',raced);if(saved.requestDigest!==requestDigest)fail(409,'local_identity_conflict','conflict','Request identity has different content.');return (await this.untilSettled(raced,Date.now()+this.settleWait(saved.start.operation,'start'),signal)).job;}
      stillAuthorized();
      this.sessions.store.transaction(()=>{this.sessions.store.put('local_agent_job',start.jobId,{start,job,requestDigest,projectFolderAuthorization:true});this.sessions.store.put('local_agent_request',requestKey,start.jobId);});
      stillAuthorized();
      const until=Date.now()+this.settleWait(start.operation,'start');
      const dispatched=this.sessions.devices.agentCommand(scope.deviceId,{action:'start',requestId:input.requestId,projectId:scope.projectId,job:start})
        .then(reply=>{if(reply.job)this.update(scope.deviceId,reply.job);else if(reply.error)this.refuse(start.jobId,reply.error);})
        .catch(()=>{/* Durable accepted identity survives uncertain dispatch. Query reconciles; never start twice. */});
      await this.acknowledged(dispatched,until,signal);
      return (await this.untilSettled(start.jobId,until,signal)).job;
    }
    if(!input.jobId)fail(400,'local_job_required','validation','Job identity is required.');
    const row=this.sessions.store.require<JobRecord>('local_agent_job',input.jobId);
    if(row.start.scope.parentRunId!==runId||row.start.scope.principalId!==run.principalId)fail(403,'local_job_forbidden','auth','Job belongs to another run.');
    stillAuthorized();
    // A settled job is a stored fact; asking the device again cannot change it.
    if(row.job.phase==='terminal')return row.job;
    const until=Date.now()+(input.action==='status'?STATUS_REPLY_WAIT_MS:this.settleWait(row.start.operation,input.action));
    const reply=this.sessions.devices.agentCommand(row.start.scope.deviceId,{action:input.action,requestId:input.requestId,projectId:run.projectId,jobId:input.jobId})
      .then(reply=>{if(reply.job)this.update(row.start.scope.deviceId,reply.job);})
      .catch(error=>{this.unsendable(row.job.jobId,error);/* Otherwise disconnection does not transfer ownership or replay an uncertain effect. */});
    await this.acknowledged(reply,until,signal);
    // status answers with what is known now; result keeps waiting like the original call; cancel waits for observed termination.
    if(input.action==='status')return this.sessions.store.require<JobRecord>('local_agent_job',input.jobId).job;
    return (await this.untilSettled(input.jobId,until,signal)).job;
  }
  private notify(jobId:string){const waiters=this.settled.get(jobId);if(!waiters||this.sessions.store.get<JobRecord>('local_agent_job',jobId)?.job.phase!=='terminal')return;this.settled.delete(jobId);for(const wake of waiters)wake();}
  /** Resolves when the job is terminal, the bound or the scope deadline passes, or the caller is aborted; never fails the call. */
  private async untilSettled(jobId:string,until:number,signal?:AbortSignal):Promise<JobRecord>{
    const row=this.sessions.store.require<JobRecord>('local_agent_job',jobId);
    const waitMs=Math.min(until,Date.parse(row.start.scope.deadlineUtc)+LOCAL_JOB_EXPIRY_GRACE_MS)-Date.now();
    if(row.job.phase!=='terminal'&&waitMs>0&&!signal?.aborted)await new Promise<void>(resolve=>{
      const waiters=this.settled.get(jobId)??new Set<()=>void>();this.settled.set(jobId,waiters);
      const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);waiters.delete(done);if(!waiters.size&&this.settled.get(jobId)===waiters)this.settled.delete(jobId);resolve();};
      const timer=setTimeout(done,waitMs);timer.unref?.();waiters.add(done);signal?.addEventListener('abort',done,{once:true});
    });
    return this.sessions.store.require<JobRecord>('local_agent_job',jobId);
  }
  /** The device acknowledgement counts against the same bound; a late reply still lands through its own continuation. */
  private async acknowledged(reply:Promise<unknown>,until:number,signal?:AbortSignal):Promise<void>{
    let timer:ReturnType<typeof setTimeout>|undefined;let onAbort:(()=>void)|undefined;
    try{await Promise.race([reply,new Promise<void>(resolve=>{const wake=()=>resolve();timer=setTimeout(wake,Math.max(0,until-Date.now()));timer.unref?.();onAbort=wake;if(signal?.aborted)wake();else signal?.addEventListener('abort',wake,{once:true});})]);}
    finally{clearTimeout(timer);if(onAbort)signal?.removeEventListener('abort',onAbort);}
  }
  private unsendable(jobId:string,error:unknown){const code=error instanceof CloudError?error.error.code:undefined;if(code&&UNSENDABLE_RESULT_CODES.has(code))this.converge(jobId,'local_result_unsendable:'+code);}
  /** Terminal unknown, never success: the effect may have happened, so delivery still treats the job as unresolved. */
  private converge(jobId:string,error:string){const row=this.sessions.store.require<JobRecord>('local_agent_job',jobId);if(row.job.phase==='terminal')return;row.job={...row.job,phase:'terminal',outcome:'unknown',error,revision:row.job.revision+1};this.sessions.store.put('local_agent_job',jobId,row);this.notify(jobId);}
  private refuse(jobId:string,error:string){const row=this.sessions.store.require<JobRecord>('local_agent_job',jobId);row.job={...row.job,phase:'terminal',outcome:'failed',error:error.slice(0,2048),revision:row.job.revision+1};this.sessions.store.put('local_agent_job',jobId,row);this.notify(jobId);}
  private update(deviceId:string,job:LocalAgentJob){const row=this.sessions.store.require<JobRecord>('local_agent_job',job.jobId);if(deviceId!==row.start.scope.deviceId||job.deviceId!==deviceId||job.parentRunId!==row.job.parentRunId||job.scopeDigest!==row.job.scopeDigest||job.workspaceId!==row.job.workspaceId||job.runtimeVersion!==row.job.runtimeVersion)fail(403,'local_job_identity','auth','Local result identity differs from admission.');if(job.revision<=row.job.revision)return;if(row.job.phase==='terminal')return;
    if(row.projectFolderAuthorization){
      try{projectFolders(this.sessions).assertGrant(row.start.scope.principalId,row.start.scope.projectId,deviceId,row.start.scope.workspaceId,row.start.scope.grantRevision);}
      catch{const {result:_result,summary:_summary,...observed}=job;job={...observed,outputs:[],error:'Project folder authorization was revoked; new output is withheld.'};}
    }
    row.job=job;this.sessions.store.put('local_agent_job',job.jobId,row);this.notify(job.jobId);}
  private event(deviceId:string,event:LocalAgentEvent){if(event.jobId!==event.job.jobId||event.sequence!==event.job.eventSequence)throw new Error('Local event identity mismatch.');this.update(deviceId,event.job);}
  async servers(actor:Actor,projectId:string,deviceId?:string,workspaceId?:string){this.principal(actor,projectId);const cloud=await this.mcp?.list(projectId)??[];return {servers:[...cloud,...(deviceId?(await this.inventory(actor,projectId,deviceId,workspaceId)).servers:[])]};}
  async mcpList(actor:Actor,runId:string,identity:CallIdentity,serverId?:string,stillAuthorized:()=>void=()=>{},signal?:AbortSignal){
    stillAuthorized();
    const run=this.run(actor,runId,true),context=run.run.frozenInput.executionContext,allowed=context?.mcpServerIds??[];
    if(serverId&&!allowed.includes(serverId))fail(403,'mcp_scope_forbidden','auth','MCP server was not selected for this run.');
    if(serverId&&!serverId.startsWith('cloud:'))return this.action(actor,runId,{action:'start',requestId:identity.taskId+':'+identity.callId,operation:{kind:'mcp_list',serverId,arguments:{}}},identity,stillAuthorized,signal);
    const servers=await this.servers(actor,run.projectId,context?.deviceId);
    stillAuthorized();
    return {servers:servers.servers.filter(server=>allowed.includes(server.serverId)&&(!serverId||server.serverId===serverId))};
  }
  async mcpCall(actor:Actor,runId:string,input:ScopedMcpCall,identity?:CallIdentity,stillAuthorized:()=>void=()=>{},signal?:AbortSignal){
    stillAuthorized();
    const run=this.run(actor,runId,true),allowed=run.run.frozenInput.executionContext?.mcpServerIds??[];
    assertContract('ScopedMcpCall',input);
    if(!allowed.includes(input.serverId))fail(403,'mcp_scope_forbidden','auth','MCP server was not selected for this run.');
    if(!input.serverId.startsWith('cloud:'))return this.action(actor,runId,{action:'start',requestId:input.requestId,operation:{kind:'mcp_call',serverId:input.serverId,arguments:{toolName:input.toolName,arguments:input.arguments}}},identity,stillAuthorized,signal);
    if(!this.mcp)fail(503,'mcp_unavailable','capability','MCP runtime unavailable.');
    return this.mcp.call(run.projectId,runId,allowed,input,undefined,()=>{stillAuthorized();this.run(actor,runId,true);});
  }
}
