// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { GH_RHINO_CODE } from './rhino-code-validation.js';
import { canonicalJson } from '@aimo/contracts';
import type { OperationOrCode, TargetAddress, WorkflowBlocker } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from './records.js';
import { Store, fail } from './store.js';
import { targetIdentity } from './working-set.js';
import { continuationChain } from './continuation-evidence.js';

export function repairableFailure(execution: ExecutionRecord): boolean {
  const result = execution.result, report = result?.report;
  if (!result || result.snapshot.dispatchState !== 'terminal' || result.snapshot.outcome !== 'failed' || result.snapshot.resultCompleteness !== 'complete') return false;
  if (result.snapshot.error?.category === 'auth' || execution.snapshot.error?.category === 'auth') return false;
  if (result.sourceEvidence === 'not_dispatched' && report === null) return true;
  if (result.sourceEvidence !== 'router_response' || !report || report.success || report.status !== 'failed' || report.compilation.succeeded) return false;
  const target=execution.submit.target.kind==='host_handle'?execution.submit.target.metadata:execution.submit.target.kind==='host_selector'?execution.submit.target:null;
  let call = execution.submit.operationOrCode;
  if (call.kind === 'sequence') {
    const index = report.failedStepIndex;
    if (index === undefined || index < 0 || index >= call.steps.length || call.onFailure !== 'Abort'
      || call.steps.slice(0,index).some((_step,i)=>!execution.readOnlySteps?.includes(i))) return false;
    call = call.steps[index]!;
  }
  if (call.kind === 'code') return report.effects === null && (
    report.code === 'CompileFailed' && ['None','Failed'].includes(report.compilation.phase)
    || execution.submit.operationOrCode.kind === 'code' && call.lane === 'GhCode' && target?.scope === 'GhComponent'
      && target.targetKind === 'Grasshopper' && !!target.componentId && report.target == null
      && report.code === 'TargetAiMoGHNotFound' && report.compilation.phase === 'None');
  return call.kind === 'operation' && report.compilation.phase === 'None' && (
    report.effects === null && ['InvalidOperationParameters','TargetGenerationMismatch'].includes(report.code ?? '')
    || call.name === 'gh_save_document' && report.code === 'DocumentSaveAsRequired');
}
function failedCall(execution: ExecutionRecord): OperationOrCode {
  const call=execution.submit.operationOrCode;
  return call.kind==='sequence' && execution.result?.report?.failedStepIndex!==undefined ? call.steps[execution.result.report.failedStepIndex]! : call;
}
export function matchesRepair(previous: ExecutionRecord, target: TargetAddress, call: OperationOrCode): boolean {
  if (!repairableFailure(previous) || targetIdentity(previous.submit.target)!==targetIdentity(target)) return false;
  const before=failedCall(previous);
  if (call.kind === 'sequence') {
    const original = previous.submit.operationOrCode;
    const index = previous.result?.report?.failedStepIndex;
    if (original.kind !== 'sequence' || index === undefined || call.onFailure !== 'Abort' || call.steps.length !== original.steps.length) return false;
    if (call.steps.some((step, i) => i !== index && canonicalJson(step) !== canonicalJson(original.steps[i]))) return false;
    call = call.steps[index]!;
  }
  return before.kind==='code' && call.kind==='code' && before.lane===call.lane && (previous.result?.report?.code==='TargetAiMoGHNotFound' || before.codeArtifactRef.artifactId!==call.codeArtifactRef.artifactId || before.codeArtifactRef.version!==call.codeArtifactRef.version)
    || before.kind==='operation' && call.kind==='operation' && before.version===call.version && (before.name===call.name || before.name==='gh_save_document' && call.name==='gh_save_document_as');
}
/** Documents an execution can have touched: a GH document and its bound Rhino output share effects. */
export function observationDomain(target:TargetAddress):string[] {
  const m=target.kind==='host_handle'?target.metadata:target.kind==='host_selector'?target:null;
  if(!m)return [];
  const host=target.deviceId+'/'+m.hostInstanceId+'/';
  return [('documentId' in m?m.documentId:undefined),('rhinoDocumentId' in m?m.rhinoDocumentId:undefined)].filter((d):d is string=>!!d).map(d=>host+d);
}
/** Execution facts of the whole continuation chain. Facts inform the model and user; they never gate work. */
export class WorkflowFailures {
  constructor(readonly store:Store) {}
  chainExecutions(run:RunRecord):ExecutionRecord[] {
    const runs=new Set(continuationChain(this.store.byProject<RunRecord>('run',run.projectId),run).map(r=>r.run.runId));
    return this.store.all<ExecutionRecord>('execution').filter(e=>runs.has(e.submit.runId));
  }
  sync(run:RunRecord,_persist=true):WorkflowBlocker[] {
    const executions=this.chainExecutions(run);
    const repairs=new Map<string,ExecutionRecord[]>();
    for(const next of executions)if(next.repairsExecutionId && next.snapshot.outcome==='succeeded' && next.snapshot.resultCompleteness==='complete')repairs.set(next.repairsExecutionId,[...repairs.get(next.repairsExecutionId)??[],next]);
    const blockers:WorkflowBlocker[]=[];
    for(const e of executions.filter(e=>e.snapshot.outcome!=='succeeded')) {
      const repaired=repairs.get(e.submit.executionId)?.find(next=>matchesRepair(e,next.submit.target,next.submit.operationOrCode));
      const suppressed=e.snapshot.dispatchState==='suppressed' && e.snapshot.outcome==='cancelled'
        && e.snapshot.cancelState==='acknowledged' && e.snapshot.resultCompleteness==='complete'
        && e.result?.sourceEvidence==='not_dispatched' && e.result.report===null;
      const routingRefused = !e.sent && e.snapshot.dispatchState === 'terminal' && e.snapshot.outcome === 'failed'
        && e.snapshot.resultCompleteness === 'complete' && e.result?.sourceEvidence === 'not_dispatched'
        && e.result.report?.code === GH_RHINO_CODE;
      const stepId=this.step(e.submit.runId,e.toolCallId);
      blockers.push({blockerId:e.submit.executionId,runId:e.submit.runId,executionId:e.submit.executionId,...(stepId?{stepId}:{}),target:e.submit.target,
        code:e.result?.report?.code || e.snapshot.error?.code || 'execution_unresolved',
        state:repaired || suppressed || routingRefused?'resolved':e.snapshot.outcome==='unknown' || e.snapshot.resultCompleteness!=='complete'?'requires_reconciliation':repairableFailure(e)?'requires_repair':'requires_user',
        ...(repaired?{repairedByExecutionId:repaired.submit.executionId}:{}),message:repaired?'已通过关联执行修正。':routingRefused?e.result!.report!.summary:suppressed?'已确认未派发，取消完成。':repairableFailure(e)?'执行前失败，可修正后继续；保留原执行记录。':'执行结果或副作用未确认；不影响后续工作。'});
    }
    // Unresolved facts outrank resolved history within the public bound.
    run.run.workflowBlockers=[...blockers.filter(b=>b.state==='resolved'),...blockers.filter(b=>b.state!=='resolved')].slice(-128);return blockers;
  }
  step(runId:string,callId:string):string|undefined {return this.store.get<{stepId?:string}>('task_association',runId+':tool:'+callId)?.stepId;}
  /** Links a correction to the failure it repairs; never refuses the call. */
  prepare(run:RunRecord,callId:string,target:TargetAddress,call:OperationOrCode,_readOnly:boolean,explicit?:string):string|undefined {
    const candidates=this.sync(run).filter(b=>b.state==='requires_repair').map(b=>this.store.require<ExecutionRecord>('execution',b.executionId!));
    const matches=candidates.filter(e=>matchesRepair(e,target,call) && this.step(e.submit.runId,e.toolCallId)===this.step(run.run.runId,callId));
    if(explicit && !matches.some(e=>e.submit.executionId===explicit))fail(409,'repair_reference_invalid','validation','Repair must match the failed task, step, target and operation.');
    return explicit ?? (matches.length===1?matches[0]!.submit.executionId:undefined);
  }
  /**
   * A write past its deadline whose outcome is still unknown and whose observation has not yet been handed to a model:
   * never observed, observation still pending, or the same tool call retrying after the observation was produced.
   */
  unobservedUnknownWrite(run:RunRecord,target:TargetAddress,toolCallId:string,at=Date.now()):ExecutionRecord|undefined {
    const domain=new Set(observationDomain(target));
    return this.chainExecutions(run).find(e=>(!e.redoObservation?.text || e.redoObservation.toolCallId===toolCallId) && e.snapshot.outcome==='unknown' && Date.parse(e.submit.deadlineUtc)<=at
      && (e.readOnlySteps?.length ?? 0)<(e.submit.operationOrCode.kind==='sequence'?e.submit.operationOrCode.steps.length:1)
      && observationDomain(e.submit.target).some(d=>domain.has(d)));
  }
}
