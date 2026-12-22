// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { continuationChain, isNonvisualDiagnostic } from './continuation-evidence.js';
import { VisualWorkflow } from './visual-workflow.js';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createJiti } from 'jiti';
import { assertContract, assertSchema, canonicalJson } from '@aimo/contracts';
import type { Artifact, Message, TaskEvidenceReadiness, TaskPlan, TaskStep, TaskStepEvidence } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from './records.js';
import { Store, digest, fail, id, now } from './store.js';
import { targetIdentity } from './working-set.js';

interface Task { id: number; subject: string; status: TaskStep['proposedStatus']; activeForm?: string; description?: string; blockedBy?: number[] }
interface TaskState { tasks: Task[]; nextId: number }
interface StepReview { checks: string[]; deliveries: string[] }
/**
 * One declared input of a leaf. Exactly one of `artifactRef`, `executionId` or `step` (a plan-local task id). A step
 * input is a result dependency: it is also an execution dependency (`blockedBy`), with a note saying what it supplies.
 */
interface EvidenceInput { artifactRef?: {artifactId:string;version:number}; executionId?: string; step?: number; note?: string }
/**
 * `method` and `inputs` are the plan's declaration (7.1); `basis` is mechanical: when a leaf starts, the step each
 * dependency resolved to (following rework `supersedes` chains). A later rework of that dependency makes the leaf stale.
 */
interface StepPlanning { delivery?: 'host'|'response'; kind: 'group'|'execution'; parent?: number; checks: string[]; deliveries: string[]; review?: StepReview; method?: string; inputs?: EvidenceInput[]; basis?: Record<string,string> }
type Mutation = { action: string; id?: number; from?: number; to?: number; subject?: string; description?: string; activeForm?: string; status?: Task['status']; blockedBy?: number[]; addBlockedBy?: number[]; removeBlockedBy?: number[]; reason?: string; supersedes?: number; delivery?: 'host' | 'response'; planningBasis?: string; kind?: StepPlanning['kind']; parent?: number|null; checks?: string[]; deliveries?: string[]; review?: StepReview; steps?: BatchStep[]; method?: string; inputs?: EvidenceInput[] };
interface BatchInput { artifactRef?: {artifactId:string;version:number}; executionId?: string; step?: number|string; note?: string }
interface BatchStep { key:string; subject:string; description?:string; activeForm?:string; delivery?:'host'|'response'; kind?:StepPlanning['kind']; parent?:number|string; blockedBy?:(number|string)[]; checks?:string[]; deliveries?:string[]; supersedes?:number; method?:string; inputs?:BatchInput[] }
/** A plan change carried by an execution call (7.2): start one leaf, optionally completing the previous one like transition. */
export interface PlanDeclaration { start: number; complete?: number; review?: StepReview; reason?: string }
export interface TodoResult { content: {type: 'text'; text: string}[]; details: { tasks: Task[]; nextId: number; error?: string }; isError?: boolean }
/**
 * `hostSteps` records that a step reached the host; it is verification evidence only. `packages` maps a step to the
 * worker package it was delegated to (explicit `stepId` on aimo_delegate); every other step belongs to the parent
 * package, whose id is the run id. Neither is scheduling state: plan steps never admit, hold or order executions.
 */
interface PlanRecord { runId: string; conversationId: string; state: TaskState; generation: number; mapping: Record<string,string>; hostSteps: string[]; planning: Record<string,StepPlanning>; plan: TaskPlan; packages?: Record<string,string>; inheritedStepIds?: string[]; inheritedDependencies?: Record<string, Array<{ runId: string; planId: string; stepId: string }>> }
interface CallRecord { runId: string; toolCallId: string; hash: string; result: TodoResult }
/** Which package and step produced a call or message. Written once when the call starts and never re-derived. */
interface Association { runId: string; key: string; stepId?: string; host: boolean; workPackageId?: string }
/**
 * Reverse index written by the candidate save path (`subagents/bridge.ts`): which dispatch, in which plan
 * generation, produced this artifact version. The shapes are the writer's, not this file's: `taskId` is the
 * worker `TaskRecord.id`, never a plan-local task number, and `generation` is a string because that is how
 * `TaskInput.planGeneration` persists. `store.get` asserts rather than validates, so a reader that declared
 * either of them a number would compile, pass its own fabricated tests, and silently attribute nothing.
 */
interface CandidateOrigin { runId: string; taskId: string; toolCallId: string; generation: string; workPackageId?: string; stepId?: string }
export type Reducer = (state: TaskState, action: string, params: Record<string,unknown>) => { state: TaskState; op: {kind: string; message?: string} };
/** One validated-but-unpublished mutation. `publish:false` is a read (`list`/`get`) or an empty plan. */
type Committed = { record?: PlanRecord; state: TaskState; publish: boolean };
type Applied = Committed | { error: string };
let reducer: Promise<Reducer> | undefined;
/** Load only the pinned pure reducer: no package entrypoint, config, store, or TUI graph. */
export function loadTodoReducer(): Promise<Reducer> {
  return reducer ??= (async () => {
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve('@juicesharp/rpiv-todo/package.json'));
    if (require('@juicesharp/rpiv-todo/package.json').version !== '2.9.0') throw new Error('Unsupported todo package version');
    const loaded = await createJiti(import.meta.url, { moduleCache: true }).import<{applyTaskMutation:Reducer}>(join(root,'state/state-reducer.ts'));
    return loaded.applyTaskMutation;
  })();
}
const text = (maxLength:number) => ({type:'string',minLength:1,maxLength});
const ids = {type:'array',items:{type:'integer',minimum:1},maxItems:64,uniqueItems:true};
const notes = {type:'array',items:text(96),maxItems:4};
const evidenceInputs = (step:Record<string,unknown>) => ({type:'array',maxItems:16,description:'Optional input evidence of an execution leaf: each item names exactly one of artifactRef (an authorized artifact version of this project), executionId (an observation/execution of this project) or step (a result dependency; it is also added to blockedBy), with an optional note. Readiness (ready/partial/missing/stale) is derived by AiMo; missing inputs refuse start and completion, and a dependency reworked after the leaf started makes it stale.',items:{type:'object',additionalProperties:false,properties:{artifactRef:{type:'object',additionalProperties:false,required:['artifactId','version'],properties:{artifactId:text(128),version:{type:'integer',minimum:1}}},executionId:text(128),step,note:text(96)}}});
const methodSchema = {...text(160),description:'Optional method the leaf follows, e.g. a skill/resource name. A declaration, never proof of quality.'};
export const todoSchema = {type:'object',additionalProperties:false,required:['action'],properties:{
  action:{enum:['create','batch','update','list','get','delete','clear','transition']},id:{type:'integer',minimum:1},subject:text(160),description:text(2000),activeForm:text(240),
  from:{type:'integer',minimum:1,description:'For action=transition only: the step to complete.'},to:{type:'integer',minimum:1,description:'For action=transition only: the step to start in the same commit.'},
  status:{enum:['pending','in_progress','completed','deleted']},blockedBy:ids,addBlockedBy:ids,removeBlockedBy:ids,
  reason:{...text(2000),description:'Required for 调整计划 (delete/clear/deleted, or an update changing subject, dependencies, parent, kind, checks, deliveries or planningBasis, delivery, or reopening to pending) and for 新增步骤 once any step has left pending.'},supersedes:{type:'integer',minimum:1},delivery:{enum:['host','response']},planningBasis:text(500),kind:{enum:['group','execution']},
  parent:{anyOf:[{type:'integer',minimum:1},{type:'null'}]},checks:notes,deliveries:notes,method:methodSchema,inputs:evidenceInputs({type:'integer',minimum:1}),
  steps:{type:'array',minItems:1,maxItems:16,description:'For action=batch only: create 1–16 pending steps atomically. Each unique key names a batch-local step; integer dependencies/parents reference existing steps, string keys reference this batch (forward references allowed). The existing 64-step history bound applies.',items:{type:'object',additionalProperties:false,required:['key','subject'],properties:{key:text(64),subject:text(160),description:text(2000),activeForm:text(240),delivery:{enum:['host','response']},kind:{enum:['group','execution']},parent:{anyOf:[{type:'integer',minimum:1},text(64)]},blockedBy:{type:'array',items:{anyOf:[{type:'integer',minimum:1},text(64)]},maxItems:64,uniqueItems:true},checks:notes,deliveries:notes,supersedes:{type:'integer',minimum:1},method:methodSchema,inputs:evidenceInputs({anyOf:[{type:'integer',minimum:1},text(64)]})}}},
  review:{type:'object',additionalProperties:false,required:['checks','deliveries'],properties:{checks:{type:'array',items:text(240),maxItems:4},deliveries:{type:'array',items:text(240),maxItems:4}}},
}};
export const todoGuidance = [
  'Use a plan for genuinely multi-step work; skip it for simple replies. Plan by meaningful outcomes and verification boundaries, not by tool calls or a fixed todo count.',
  'A brief explanation is usually simple. Comparing architectural alternatives across constraints and then making a recommendation is multi-step work even when the deliverable is text: keep a concise plan visible. For substantial work, expose independently useful investigations, coordination decisions, production and checking as execution leaves; avoid hiding the whole implementation inside one broad description. Expand the near-term branch as understanding develops rather than enumerating every uncertain detail upfront.',
  'Adapt depth to outcome, uncertainty, coordination risk and deliverables. Architectural concept/early design usually emphasizes intent, constraints, alternatives and decisions. Developed, technical or construction work usually needs deeper production, interfaces, constructability, compliance, completeness, checking and delivery detail. Treat stage as a helpful signal, not a mandatory taxonomy.',
  'For complex work, use kind=group for a concise outline/work package and kind=execution for actionable leaves. Branches may have unequal depth: deepen risky coordination work without micro-tasking unrelated work. parent organizes meaning; blockedBy expresses execution order. A step\'s kind is fixed once created: to change it, delete that step with a reason and create the replacement.',
  'Give execution leaves concise checks and deliveries when they clarify done. They are commitments, not proof, and never waive AiMo execution, artifact, visual review or completion gates. Groups are never started or completed directly.',
  'When completing a leaf with declared checks/deliveries, include review:{checks:[...],deliveries:[...]}: one concise finding per declared item in the same order, citing the delivered response or observed evidence. This records your self-review, not automatic professional approval. If an item is unresolved, keep the step open and explain it. An empty category uses [].',
  'If stage is unclear but work can safely begin, record a short provisional planningBasis and revise with reason when evidence changes. Keep subjects specific and in the user language; use activeForm to say what is happening now.',
  'A response preparation leaf may inspect the host without accepting the future model visual outcome; final visual obligations still apply. Prefer observed read-only operations for inspection rather than custom C#. Create delivery=host leaves for model/geometry generation and response leaves for research/explanations; delivery decides which evidence verifies a leaf, never when work may run. Your own leaves form one work package: keep one of them in progress at a time so every call, artifact and message you produce belongs to exactly one leaf. A leaf handed to a worker with aimo_delegate stepId (the stepId listed on each task) belongs to that worker package and may be in progress alongside yours. AiMo serializes host writes per host process itself; plan status never holds an execution back. Deliver response findings in a normal message before marking them complete.',
  'Finishing one leaf and starting the next is one call, not two: use action=transition with from (the leaf you are completing, plus its review when it declared checks/deliveries) and to (the leaf you are starting). It commits both or neither — if either half is refused the plan is unchanged and the notice says which half refused and why. transition accepts only from, to, review and reason; anything else belongs to update. It never relaxes a gate: the leaf you start still has to pass the same verification, dependency and one-per-package rules it would have faced as a separate update.',
  'Completed is a proposal: AiMo verifies evidence. If verifiedSteps says verifying for a response leaf, deliver or resolve it before starting or completing another leaf of the same work package; other packages are not held by it. Dependencies must be verified complete. Use supersedes for rework. The current persisted state is supplied each turn; do not repeatedly list/get unchanged state. Follow its notice to supply missing evidence. Internal verification failures are not user questions: report a concrete system blocker if the available recovery cannot resolve it.',
  'A leaf may declare method and inputs (artifactRef, executionId or step results it needs). Missing inputs refuse start/completion; when a dependency is reworked (supersedes) after a leaf started, that leaf is stale: redo it on the new result and acknowledge with an update of inputs/blockedBy and a reason, or rework it. Unrelated leaves keep their verified work. A step has at most one live rework. aimo_execute/aimo_run_code accept declarations.plan {start, complete?, review?} to start the leaf that call belongs to in the same commit (exactly like transition), and declarations.visual to declare visual criteria; an invalid declaration refuses the whole call before dispatch.',
  'reason is required in two cases, and a call without it is rejected: 调整计划 (delete, clear, deleted status, or an update that changes subject, dependencies, parent, kind, checks, deliveries, delivery, planningBasis, method, inputs, or reopens a step to pending), and 新增步骤 once any existing step has left pending — that is, create after work has started.',
  'For initial dependent outcomes, use action=batch with 1–16 steps, each with a unique key. Integer blockedBy/parent references mean existing plan IDs; string keys mean batch steps, including forward references. Example: steps:[{key:"survey",subject:"调查"},{key:"model",subject:"建模",blockedBy:["survey"],delivery:"host"},{key:"save",subject:"保存",blockedBy:["model"],delivery:"host"}]. A batch creates pending steps only; updates, starting and completion use existing actions and evidence/review rules. Invalid dependencies, cycles or hierarchy reject the whole batch. Only action, steps, reason and planningBasis are accepted at the batch root. The 64-step history bound still applies. 新增步骤 requires one batch reason once any existing step has left pending.',
  'Same-run recovery reuses persisted step IDs, evidence and accepted receipts: continue the interrupted save, do not recreate its plan. priorPlans are scoped historical evidence from distinct runs, never verified progress of this run; reference their runId/planId/stepId when carrying findings forward and do not rewrite them.',
  'Use list after resuming or compaction. Tool activity and JSON belong in hidden details; user-facing messages contain only meaningful findings, changes, deliverables and blockers.',
  'REQUIRED FINISH: after delivery and all planned execution leaves complete, call aimo_complete with a concise summary and final artifactRefs (or [] for text-only work), then send the final response.',
].join('\n');

/**
 * The recorded identity of a call or message key (`tool:<id>` / `message:<id>`), read from the store for readers that
 * hold only the store (workflow node evidence). Same record as `TaskProgress.attribution`; never re-derived.
 */
export function recordedAttribution(store:Store,runId:string,key:string):{stepId?:string;workPackageId:string}|undefined {
  const association=store.get<Association>('task_association',runId+':'+key);
  return association ? {...(association.stepId?{stepId:association.stepId}:{}),workPackageId:association.workPackageId??runId} : undefined;
}
/** Plans and accepted todo receipts commit together; Pi replay never re-executes a mutation. */
export class TaskProgress {
  constructor(private readonly store:Store, readonly enabled:boolean) {}
  record(runId:string):PlanRecord|undefined {
    const existing = this.store.get<PlanRecord>('task_plan', runId);
    if (existing) return existing;
    const run = this.store.get<RunRecord>('run', runId);
    if (!run) return undefined;
    const chain = continuationChain(this.store.all<RunRecord>('run'), run);
    if (!chain.slice(0, -1).some(prior => prior.run.outcome === 'blocked')) return undefined;
    const source = chain.slice(0, -1).reverse().map(prior => this.store.get<PlanRecord>('task_plan', prior.run.runId)).find(Boolean);
    if (!source) return undefined;
    const record = structuredClone(source);
    record.runId = runId; record.conversationId = run.run.conversationId; record.packages = {};
    const active = new Set(source.plan.steps.filter(step => !['completed', 'skipped'].includes(step.status)).map(step => step.stepId));
    const activeTasks = new Set(source.state.tasks.filter(task => active.has(source.mapping[task.id]!)).map(task => task.id));
    record.inheritedStepIds = [...active];
    record.inheritedDependencies = {};
    record.plan.steps = record.plan.steps.filter(step => active.has(step.stepId));
    record.state.tasks = record.state.tasks.filter(task => activeTasks.has(task.id));
    record.mapping = Object.fromEntries(Object.entries(record.mapping).filter(([task]) => activeTasks.has(Number(task))));
    record.planning = Object.fromEntries(Object.entries(record.planning).filter(([task]) => activeTasks.has(Number(task))));
    record.hostSteps = record.hostSteps.filter(step => active.has(step));
    for (const task of record.state.tasks) {
      const stepId = record.mapping[task.id]!;
      const planning = record.planning[task.id];
      const oldDependencies = new Set([...(task.blockedBy ?? []), ...(planning?.inputs ?? []).flatMap(input => input.step === undefined ? [] : [input.step])]);
      record.inheritedDependencies[stepId] = [
        ...(source.inheritedDependencies?.[stepId] ?? []),
        ...[...oldDependencies].filter(dep => !activeTasks.has(dep) && source.mapping[dep]).map(dep => ({ runId: source.runId, planId: source.plan.planId, stepId: source.mapping[dep]! })),
      ];
      task.blockedBy = task.blockedBy?.filter(dep => activeTasks.has(dep));
      if (planning) {
        planning.inputs = planning.inputs?.filter(input => input.step === undefined || activeTasks.has(input.step));
        if (planning.parent !== undefined && !activeTasks.has(planning.parent)) delete planning.parent;
        if (planning.basis) planning.basis = Object.fromEntries(Object.entries(planning.basis).filter(([step]) => active.has(step)));
      }
    }
    for (const step of record.plan.steps) {
      step.dependencies = step.dependencies.filter(dep => active.has(dep));
      if (step.parentStepId && !active.has(step.parentStepId)) delete step.parentStepId;
    }
    record.plan = { ...record.plan, planId: id(), runId, revision: 0, updatedAt: now() };
    // Keep IDs and declarations so todo can explicitly complete, supersede or remove each inherited obligation.
    for (const task of record.state.tasks) {
      const step = record.plan.steps.find(step => step.stepId === record.mapping[task.id]);
      if (step && !['completed', 'skipped'].includes(step.status)) {
        task.status = 'pending'; step.proposedStatus = 'pending'; step.status = 'pending';
        step.messageIds = []; step.toolCallIds = [];
        const planning = record.planning[task.id]; if (planning) delete planning.review;
      }
    }
    this.store.put('task_plan', runId, record);
    return record;
  }
  /** Plan as projected to clients: steps run by a worker package carry its workPackageId. */
  planView(runId:string):TaskPlan|undefined { const record=this.record(runId); return record ? this.projectPlan(record) : undefined; }
  private projectPlan(record:PlanRecord):TaskPlan { return {...record.plan,steps:record.plan.steps.map(step=>{const pkg=this.packageOf(record,step.stepId);return pkg!==record.runId?{...step,workPackageId:pkg}:step;})}; }
  stateForModel(runId:string):unknown {
    const record=this.record(runId);
    const state=record?.state??{tasks:[],nextId:1};
    const run=this.store.get<RunRecord>('run',runId);
    const priorPlans=run ? continuationChain(this.store.all<RunRecord>('run'),run).filter(prior=>prior.run.runId!==runId).map(prior=>this.record(prior.run.runId)).filter((prior):prior is PlanRecord=>!!prior).slice(-8).map(prior=>({runId:prior.runId,planId:prior.plan.planId,revision:prior.plan.revision,totalSteps:prior.plan.steps.length,omittedSteps:Math.max(0,prior.plan.steps.length-16),steps:prior.plan.steps.slice(-16).map(step=>({stepId:step.stepId,title:step.title,status:step.status,artifactRefs:step.artifactRefs.slice(-4),messageIds:step.messageIds.slice(-4),toolCallIds:step.toolCallIds.slice(-4),omittedEvidence:{artifacts:Math.max(0,step.artifactRefs.length-4),messages:Math.max(0,step.messageIds.length-4),tools:Math.max(0,step.toolCallIds.length-4)}}))})) : [];
    return {...(priorPlans.length?{priorPlans}:{}),...(record?.inheritedDependencies ? { inheritedDependencies: record.inheritedDependencies } : {}),tasks:state.tasks.map(task=>{const stepId=record?.mapping[task.id],pkg=record&&stepId?this.packageOf(record,stepId):undefined;const {basis:_basis,...planning}=record?.planning?.[task.id]??{} as Partial<StepPlanning>;return {...task,...planning,...(stepId?{stepId}:{}),...(pkg&&pkg!==record!.runId?{workPackageId:pkg}:{})};}),nextId:state.nextId,...(record?.plan.planningBasis?{planningBasis:record.plan.planningBasis}:{}),verifiedSteps:record?.state.tasks.map(task=>{const step=record.plan.steps.find(step=>step.stepId===record.mapping[task.id]);return {id:task.id,status:step?.status,...(step?.readiness?{readiness:step.readiness}:{}),...(step?.inputEvidence?.some(entry=>entry.readiness!=='ready')?{evidence:step.inputEvidence.filter(entry=>entry.readiness!=='ready')}:{}),...(step?.verificationNote?{notice:step.verificationNote}:{}),...(step?.supersedesStepId?{supersedes:Number(Object.keys(record.mapping).find(id=>record.mapping[id]===step.supersedesStepId))}:{})};}) ?? []};
  }
  recoveries(runId:string):CallRecord[] { return this.store.all<CallRecord>('todo_call').filter(x=>x.runId===runId); }
  /** The plan-local task id of a step id (0 when unmapped, e.g. a cleared generation). */
  private taskIdOf(record:PlanRecord,stepId:string):number { return Number(Object.keys(record.mapping).find(key=>record.mapping[key]===stepId) ?? 0); }
  /** The live (not deleted) rework that directly supersedes a step, if any. At most one is admitted. */
  private liveRework(record:PlanRecord,stepId:string|undefined):string|undefined {
    return stepId===undefined?undefined:[...record.plan.steps].reverse().find(step=>step.supersedesStepId===stepId && step.proposedStatus!=='deleted' && step.status!=='skipped')?.stepId;
  }
  /** The step that currently stands for a result: follow live reworks from `stepId` to the newest. */
  private resolveRework(record:PlanRecord,stepId:string):string {
    let current=stepId;const seen=new Set([stepId]);
    for(let next=this.liveRework(record,current);next && !seen.has(next);next=this.liveRework(record,current)){seen.add(next);current=next;}
    return current;
  }
  /** Declared references must name something this project can read; readiness of what exists is derived later. */
  private invalidInput(run:RunRecord,record:PlanRecord|undefined,state:TaskState,inputs:EvidenceInput[],selfId:number|undefined):string|undefined {
    for(const input of inputs){
      if([input.artifactRef,input.executionId,input.step].filter(value=>value!==undefined).length!==1)return 'inputs 每项必须且只能给出 artifactRef、executionId 或 step 之一。';
      if(input.step!==undefined){
        if(input.step===selfId)return '步骤不能以自身作为输入。';
        if(!state.tasks.some(task=>task.id===input.step && task.status!=='deleted'))return 'inputs.step #'+input.step+' 不在当前计划中。';
        if(record?.planning?.[input.step]?.kind==='group')return 'inputs.step 必须引用执行步骤，不能引用分组。';
      }
      if(input.artifactRef && this.store.get<Artifact>('artifact',input.artifactRef.artifactId+':'+input.artifactRef.version)?.projectId!==run.projectId)return '输入产物不存在或不属于本项目：'+input.artifactRef.artifactId+' v'+input.artifactRef.version+'。';
      if(input.executionId!==undefined){
        const execution=this.store.get<ExecutionRecord>('execution',input.executionId);
        if(!execution || this.store.get<RunRecord>('run',execution.submit.runId)?.projectId!==run.projectId)return '输入执行不存在或不属于本项目：'+input.executionId+'。';
      }
    }
    return undefined;
  }
  private artifactReadiness(run:RunRecord,ref:{artifactId:string;version:number}):{readiness:TaskEvidenceReadiness;readinessNote?:string} {
    const artifact=this.store.get<Artifact>('artifact',ref.artifactId+':'+ref.version);
    if(!artifact || artifact.projectId!==run.projectId)return {readiness:'missing',readinessNote:'产物不存在或不属于本项目。'};
    if(artifact.availability!=='available')return {readiness:'missing',readinessNote:'产物当前不可用。'};
    if(this.store.get<Artifact>('artifact',ref.artifactId+':'+(ref.version+1)))return {readiness:'stale',readinessNote:'该产物已有更新版本 v'+(ref.version+1)+'。'};
    return {readiness:'ready'};
  }
  /**
   * An observation is ready once it completed successfully, and stale once a later write that may have applied reached
   * the same document from outside this leaf (the leaf's own writes are its work, not a change of its input).
   */
  private executionReadiness(run:RunRecord,executionId:string,stepId:string|undefined,all:ExecutionRecord[]):{readiness:TaskEvidenceReadiness;readinessNote?:string} {
    const execution=this.store.get<ExecutionRecord>('execution',executionId);
    if(!execution || this.store.get<RunRecord>('run',execution.submit.runId)?.projectId!==run.projectId)return {readiness:'missing',readinessNote:'执行不存在或不属于本项目。'};
    const snapshot=execution.snapshot;
    if(!['terminal','suppressed'].includes(snapshot.dispatchState) || snapshot.outcome==='unknown' || snapshot.resultCompleteness!=='complete')return {readiness:'partial',readinessNote:'执行尚未得到完整结果。'};
    if(snapshot.outcome!=='succeeded')return {readiness:'missing',readinessNote:'执行未成功（'+snapshot.outcome+'）。'};
    const key=targetIdentity(execution.submit.target),index=all.findIndex(value=>value.submit.executionId===executionId);
    const later=all.slice(index+1).find(value=>value.sent && (value.mutatesRhino || value.mutatesGh) && ['succeeded','unknown'].includes(value.snapshot.outcome) && targetIdentity(value.submit.target)===key
      && (stepId===undefined || this.store.get<Association>('task_association',value.submit.runId+':tool:'+value.toolCallId)?.stepId!==stepId));
    return later ? {readiness:'stale',readinessNote:('之后同一文档有写入（执行 '+later.submit.executionId+'）。').slice(0,160)} : {readiness:'ready'};
  }
  /**
   * Evidence of one leaf: its declared inputs and its dependencies, each with a derived readiness, plus the aggregate
   * (stale > missing > partial > ready). A leaf that started records which result each dependency resolved to; a
   * rework of that dependency afterwards makes exactly the leaves that consumed it stale.
   */
  private evidenceOf(record:PlanRecord,run:RunRecord,step:TaskStep,all:()=>ExecutionRecord[]):{entries:TaskStepEvidence[];readiness?:TaskEvidenceReadiness} {
    const planning=this.planningOf(record,step.stepId),inputs=planning?.inputs??[];
    if(!inputs.length && !step.dependencies.length)return {entries:[]};
    const started=['in_progress','completed'].includes(step.proposedStatus);
    const declaredSteps=new Map(inputs.flatMap(input=>input.step!==undefined && record.mapping[input.step]?[[record.mapping[input.step]!,input]]:[]));
    const entries:TaskStepEvidence[]=[];
    for(const input of inputs){
      if(input.step!==undefined)continue;
      const view=input.artifactRef?this.artifactReadiness(run,input.artifactRef):this.executionReadiness(run,input.executionId!,step.stepId,all());
      entries.push({kind:input.artifactRef?'artifact':'execution',...(input.artifactRef?{artifactRef:input.artifactRef}:{executionId:input.executionId!}),...(input.note?{note:input.note}:{}),...view});
    }
    for(const dependency of step.dependencies){
      const basis=started?planning?.basis?.[dependency]??dependency:undefined,current=this.resolveRework(record,dependency);
      let view:{readiness:TaskEvidenceReadiness;readinessNote?:string};
      if(basis!==undefined && current!==basis)view={readiness:'stale',readinessNote:'开始后该结果已被返工 #'+this.taskIdOf(record,current)+' 取代。'};
      else{
        const status=record.plan.steps.find(candidate=>candidate.stepId===(basis??current))?.status;
        view=status==='completed'?{readiness:'ready'}:['skipped','cancelled','blocked'].includes(status??'skipped')?{readiness:'missing',readinessNote:'依赖步骤未完成（'+(status??'不存在')+'）。'}:{readiness:'partial',readinessNote:(current!==dependency?'返工 #'+this.taskIdOf(record,current)+' ':'')+'尚未核验完成。'};
      }
      const note=declaredSteps.get(dependency)?.note;
      entries.push({kind:'step',stepId:dependency,...(note?{note}:{}),...view});
    }
    const rank:TaskEvidenceReadiness[]=['stale','missing','partial','ready'];
    const readiness=rank.find(value=>entries.some(entry=>entry.readiness===value));
    // Declared inputs always show; undeclared dependencies only when they explain why the leaf is not ready.
    const shown=entries.filter(entry=>entry.kind!=='step' || declaredSteps.has(entry.stepId!) || entry.readiness!=='ready').slice(0,16);
    return {entries:shown,...(readiness?{readiness}:{})};
  }
  /** The planning entry behind a step id. `mapping` is the only index from step id back to the plan-local task id. */
  private planningOf(record:PlanRecord|undefined,stepId:string|undefined):StepPlanning|undefined {
    if(!record || !stepId)return undefined;
    const taskId=Object.keys(record.mapping).find(key=>record.mapping[key]===stepId);
    return taskId===undefined?undefined:record.planning?.[taskId];
  }
  /**
   * How a leaf is verified, not when it may run. The declaration decides, so a leaf declared host after it was
   * created is held to execution evidence and a response leaf that merely inspected the host is not. A leaf that
   * never declared a delivery falls back to `hostSteps`, so an undeclared leaf that really wrote to the host keeps
   * its execution gate.
   */
  private hostDelivery(record:PlanRecord,stepId:string):boolean {
    const delivery=this.planningOf(record,stepId)?.delivery;
    return delivery==='host' || (delivery===undefined && record.hostSteps.includes(stepId));
  }
  declaresHostDelivery(runId: string): boolean {
    const record = this.record(runId);
    return !!record && record.plan.steps.some(step => step.status !== 'skipped' && this.planningOf(record, step.stepId)?.delivery === 'host');
  }
  /** The work package a step belongs to: the worker package it was delegated to, otherwise the parent package (the run id). */
  private packageOf(record:PlanRecord,stepId:string):string { return record.packages?.[stepId] ?? record.runId; }
  /** A step of the current plan generation, or undefined; used to validate an explicit delegated `stepId`. */
  step(runId:string,stepId:string):TaskStep|undefined {
    const record=this.record(runId);
    return record && Object.values(record.mapping).includes(stepId) ? record.plan.steps.find(step=>step.stepId===stepId && step.kind!=='group') : undefined;
  }
  /**
   * Bind a step to the worker package it was explicitly delegated to. First binding wins: a later package for the
   * same step is a follow-up or retry of the same work and is recorded by the bridge as lineage, not here.
   */
  bindStep(runId:string,stepId:string,workPackageId:string):void {
    const record=this.record(runId); if(!record || !this.step(runId,stepId) || record.packages?.[stepId])return;
    (record.packages??={})[stepId]=workPackageId; this.store.put('task_plan',runId,record);
  }
  private message(record:PlanRecord):Message {
    const leaves=record.plan.steps.filter(s=>s.kind!=='group' && s.status!=='skipped'),completed=leaves.filter(s=>s.status==='completed').length;
    const current = leaves.find(s=>['running','verifying','waiting_input','unknown','blocked'].includes(s.status));
    return {messageId:record.plan.planId,runId:record.runId,role:'assistant',text:`${record.plan.goal} · 已完成 ${completed}/${leaves.length} 个步骤${current ? ' · '+(current.activity || current.title):''}`,artifactRefs:[],createdAt:record.plan.updatedAt,taskPlan:this.projectPlan(record)};
  }
  messages(conversationId:string):Message[] { return this.store.all<PlanRecord>('task_plan').filter(p=>p.conversationId===conversationId).map(p=>this.message(p)); }
  private publish(record:PlanRecord):void {
    if (Buffer.byteLength(canonicalJson(record.plan))>262144) fail(400,'plan_too_large','validation','任务计划过大，请减少步骤和说明。');
    assertContract('TaskPlan',record.plan);
    this.store.put('task_plan',record.runId,record);
    this.store.put('task_plan_revision',record.plan.planId+':'+record.plan.revision,record.plan);
    this.store.append(record.conversationId,'message.completed',this.message(record),record.runId);
  }
  async mutate(run:RunRecord,toolCallId:string,input:unknown):Promise<TodoResult> {
    if (!this.enabled) fail(409,'progress_disabled','capability','任务计划当前未启用。');
    assertSchema(todoSchema,input); const args=input as Mutation;
    const hash=digest(args),key=run.run.runId+':'+toolCallId;
    const prior=this.store.get<CallRecord>('todo_call',key);
    if(prior){ if(prior.hash!==hash) fail(409,'todo_call_conflict','conflict','任务更新身份冲突。'); return prior.result; }
    const apply=await loadTodoReducer();
    return this.store.transaction(()=>{
      const replay=this.store.get<CallRecord>('todo_call',key); if(replay){if(replay.hash!==hash) fail(409,'todo_call_conflict','conflict','任务更新身份冲突。');return replay.result;}
      const currentRun=this.store.require<RunRecord>('run',run.run.runId);
      if(currentRun.run.phase!=='running' || currentRun.run.cancelSummary.requested) fail(409,'run_not_dispatchable','conflict','任务已停止，不能新增计划更新。');
      this.store.admit();
      if(args.action==='batch')return this.createBatch(currentRun,toolCallId,args,apply,hash,key);
      const state=this.record(run.run.runId)?.state ?? {tasks:[],nextId:1};
      const receipt=(result:TodoResult):TodoResult=>{this.store.put('todo_call',key,{runId:run.run.runId,toolCallId,hash,result} satisfies CallRecord);return result;};
      const reject=(error:string):TodoResult=>{
        const result:TodoResult={content:[{type:'text',text:error+'\n'+canonicalJson(this.stateForModel(run.run.runId))}],details:{...state,error},isError:true};
        receipt(result);
        // 拒绝时读一份干净的计划：被拒的那次改动只存在于 applyOne 的内存副本里，从没落过盘。
        const record=this.record(run.run.runId);
        if(record){record.plan.notice=error.slice(0,240);record.plan.revision++;record.plan.updatedAt=now();this.publish(record);}
        return result;
      };
      // 一次转移就是"完成这个、开始那个"。两半必须同生共死：只完成不开始会把计划停在无人
      // 在进行的状态，只开始不完成会让同一工作包同时出现两个在进行的叶，证据归属就不再唯一。
      // 任一半不通过就整次拒绝，留下的 notice 必须说清卡在哪一半，否则模型只能靠猜重试。
      const applied=this.applyAction(run,args,apply);
      if('error' in applied) return reject(applied.error);
      return receipt(this.commit(run,applied,args));
    });
  }
  /** One non-batch mutation, validated in memory; a transition is its two halves, all or nothing. */
  private applyAction(run:RunRecord,args:Mutation,apply:Reducer):Applied {
    if(args.action!=='transition')return this.applyOne(run,args,apply,undefined);
    if(args.from===undefined || args.to===undefined) return {error:'transition 需要 from（要完成的步骤）与 to（要开始的步骤）。'};
    if(args.from===args.to) return {error:'transition 的 from 与 to 不能是同一个步骤。'};
    const stray=['id','status','subject','description','activeForm','blockedBy','addBlockedBy','removeBlockedBy','supersedes','delivery','kind','parent','checks','deliveries','planningBasis','method','inputs'].find(field=>(args as Record<string,unknown>)[field]!==undefined);
    if(stray) return {error:'transition 只接受 from、to、review 和 reason，'+stray+' 请用 update。'};
    const complete=this.applyOne(run,{action:'update',id:args.from,status:'completed',...(args.review?{review:args.review}:{}),...(args.reason?{reason:args.reason}:{})},apply,undefined);
    if('error' in complete) return {error:'完成 #'+args.from+' 未通过：'+complete.error};
    // 先把完成这一半的派生状态算出来，第二半才看得到"等待核验"这类门，和分两次调用一致。
    if(complete.record) this.derive(complete.record,run);
    const start=this.applyOne(run,{action:'update',id:args.to,status:'in_progress'},apply,complete.record);
    if('error' in start) return {error:'开始 #'+args.to+' 未通过，#'+args.from+' 的完成也一并未提交：'+start.error};
    return start;
  }
  /**
   * A plan declaration carried by an execution call (7.2). It passes exactly the gates of the equivalent todo
   * update/transition and publishes one revision; a refusal throws, so the caller's transaction commits nothing and
   * the host call is never dispatched. Must run inside the caller's store transaction; `apply` is preloaded.
   */
  declare(run:RunRecord,plan:PlanDeclaration,apply:Reducer):void {
    if(!this.enabled) fail(409,'progress_disabled','capability','任务计划当前未启用。');
    const args:Mutation=plan.complete!==undefined
      ? {action:'transition',from:plan.complete,to:plan.start,...(plan.review?{review:plan.review}:{}),...(plan.reason?{reason:plan.reason}:{})}
      : {action:'update',id:plan.start,status:'in_progress',...(plan.reason?{reason:plan.reason}:{})};
    if(plan.complete===undefined && plan.review) fail(400,'plan_declaration_invalid','validation','declarations.plan.review 只随 complete 一起提交。');
    this.store.admit();
    const applied=this.applyAction(run,args,apply);
    if('error' in applied) fail(409,'plan_declaration_rejected','validation',applied.error);
    this.commit(run,applied,args);
  }
  /**
   * Workflow nodes (7.1): record each node step's method once, in one revision, without replaying the accepted
   * batch (its todo receipt must keep its original hash for recovery). Steps that already declare one keep it.
   */
  annotateMethods(run:RunRecord,methods:Record<string,string>):void {
    if(!this.enabled)return;
    this.store.transaction(()=>{
      const record=this.record(run.run.runId);if(!record)return;
      let changed=false;
      for(const [stepId,method] of Object.entries(methods)){
        const taskId=this.taskIdOf(record,stepId),planning=record.planning?.[taskId];
        if(!planning || planning.kind==='group' || planning.method)continue;
        planning.method=method.slice(0,160);changed=true;
      }
      if(!changed)return;
      this.derive(record,run);record.plan.revision++;record.plan.updatedAt=now();this.publish(record);
    });
  }
  /** Publish one plan revision for an already-validated mutation and shape the model-facing result. */
  private commit(run:RunRecord,applied:Committed,args:Mutation):TodoResult {
    const result:TodoResult={content:[{type:'text',text:canonicalJson(applied.state)}],details:applied.state};
    if(args.action==='get') result.content=[{type:'text',text:canonicalJson({...applied.state.tasks.find((t:Task)=>t.id===args.id),...applied.record?.planning?.[args.id!]})}];
    if(applied.publish && applied.record){
      const record=applied.record;
      if (args.action === 'clear') {
        const previous = this.store.get<PlanRecord>('task_plan', run.run.runId);
        if (previous?.inheritedStepIds?.length) this.store.put('task_plan_clear', record.plan.planId + ':' + (record.plan.revision + 1), { plan: previous.plan, reason: args.reason });
      }
      this.derive(record,run);record.plan.revision++;record.plan.updatedAt=now();this.publish(record);
    }
    if(args.action!=='get')result.content=[{type:'text',text:canonicalJson(this.stateForModel(run.run.runId))}];
    return result;
  }
  /**
   * Validate and apply exactly one mutation in memory. Nothing here writes: the caller decides whether
   * the result becomes a published revision, which is what lets a transition run two of these and still
   * be all-or-nothing. `carried` threads the first half's in-memory plan into the second.
   */
  private applyOne(run:RunRecord,args:Mutation,apply:Reducer,carried:PlanRecord|undefined):Applied {
    let record=carried ?? this.record(run.run.runId);
    const state=record?.state ?? {tasks:[],nextId:1};
    const reject=(error:string):Applied=>({error});
    if(args.steps!==undefined)return reject('steps 只能用于 action=batch。');
    if((args.kind!==undefined || args.parent!==undefined || args.checks!==undefined || args.deliveries!==undefined || args.planningBasis!==undefined || args.review!==undefined || args.method!==undefined || args.inputs!==undefined) && !['create','update'].includes(args.action)) return reject('计划层级和检查信息只能在 create 或 update 时设置。');
    const targetId=args.action==='create'?state.nextId:args.id;
    if(args.action==='update' && args.id===undefined) return reject('id required for update');
    if(args.action==='update' && targetId!==undefined && !state.tasks.some(task=>task.id===targetId)) return reject('#'+targetId+' not found');
    const originalTask=state.tasks.find(task=>task.id===targetId);
    if (record && targetId !== undefined) {
      const stepId = record.mapping[targetId];
      if (stepId && args.reason?.trim() && (args.blockedBy !== undefined || args.inputs !== undefined)) delete record.inheritedDependencies?.[stepId];
      if (stepId && ['in_progress', 'completed'].includes(args.status ?? '') && record.inheritedDependencies?.[stepId]?.some(ref =>
        this.store.get<PlanRecord>('task_plan', ref.runId)?.plan.steps.find(step => step.stepId === ref.stepId)?.status !== 'completed'))
        return reject('历史依赖步骤尚未核验完成；请以 reason 显式调整 blockedBy/inputs 后继续。');
    }
    if(args.inputs!==undefined){
      const invalid=this.invalidInput(run,record,state,args.inputs,targetId);
      if(invalid) return reject(invalid);
      // A step input is a result dependency, so it is also an execution dependency; the reducer checks cycles.
      const results=args.inputs.flatMap(input=>input.step!==undefined?[input.step]:[]);
      if(results.length){
        args={...args};
        if(args.action==='create')args.blockedBy=[...new Set([...(args.blockedBy??[]),...results])];
        else{const add=results.filter(dep=>!(originalTask?.blockedBy??[]).includes(dep) && !(args.removeBlockedBy??[]).includes(dep));if(add.length)args.addBlockedBy=[...new Set([...(args.addBlockedBy??[]),...add])];}
      }
    }
    const evidenceEdit=args.method!==undefined && args.method!==record?.planning?.[targetId!]?.method || args.inputs!==undefined;
    const planningEdit=args.delivery!==undefined && args.delivery!==record?.planning?.[targetId!]?.delivery || args.kind!==undefined || args.parent!==undefined || args.checks!==undefined || args.deliveries!==undefined || evidenceEdit;
    if(args.action==='update' && originalTask?.status==='deleted') return reject('已删除步骤不能更新。');
    if(args.action==='update' && originalTask?.status==='completed' && planningEdit && (record?.plan.steps.find(step=>step.stepId===record!.mapping[targetId!])?.status==='completed' || args.kind!==undefined || args.parent!==undefined || args.checks!==undefined || args.deliveries!==undefined || evidenceEdit)) return reject('已完成步骤的规划与证据保持不变，请创建 supersedes 返工步骤。');
    if(args.action==='update' && args.kind && args.kind!==(record?.planning?.[targetId!]?.kind??'execution')) return reject('步骤类型不能更改，请新建替代步骤。');
    const currentPlanning=targetId===undefined?undefined:record?.planning?.[targetId];
    if(currentPlanning && args.kind && args.kind!==currentPlanning.kind) return reject('已创建步骤的 kind 不能更改，请用 reason 删除并新建替代步骤。');
    const nextPlanning:StepPlanning={delivery:args.delivery??currentPlanning?.delivery,kind:args.kind??currentPlanning?.kind??'execution',checks:args.checks??currentPlanning?.checks??[],deliveries:args.deliveries??currentPlanning?.deliveries??[],...((args.parent===null)?{}:{parent:args.parent??currentPlanning?.parent})};
    const method=args.method??currentPlanning?.method,inputs=args.inputs??currentPlanning?.inputs;
    if(method!==undefined)nextPlanning.method=method;
    if(inputs?.length)nextPlanning.inputs=inputs;
    if(currentPlanning?.basis)nextPlanning.basis=currentPlanning.basis;
    if(args.review)nextPlanning.review=args.review;
    else if(args.checks===undefined && args.deliveries===undefined && currentPlanning?.review)nextPlanning.review=currentPlanning.review;
    if(args.review && (args.action!=='update' || nextPlanning.kind==='group'))return reject('review 只用于更新执行步骤。');
    if(args.review && (args.review.checks.length!==nextPlanning.checks.length || args.review.deliveries.length!==nextPlanning.deliveries.length))return reject('review 需要按声明顺序逐项提供检查结论和交付说明。');
    if(args.review && record && record.plan.steps.find(step=>step.stepId===record!.mapping[targetId!])?.status==='completed')return reject('已核验步骤的自查记录保留在历史中，请新建返工步骤。');
    if(nextPlanning.kind==='group' && (nextPlanning.checks.length || nextPlanning.deliveries.length || args.delivery || args.blockedBy?.length || args.addBlockedBy?.length || nextPlanning.inputs?.length || nextPlanning.method)) return reject('分组只组织计划结构，不能承载执行依赖、检查、交付、方法、输入或 delivery。');
    if(nextPlanning.kind==='group' && ['in_progress','completed'].includes(args.status??'')) return reject('分组不能直接开始或完成，请更新其执行叶子步骤。');
    if(nextPlanning.parent!==undefined){
      const parent=state.tasks.find(task=>task.id===nextPlanning.parent);
      if(!parent || parent.status==='deleted') return reject('parent 必须引用当前计划中存在的分组。');
      if((record?.planning?.[nextPlanning.parent]?.kind??'execution')!=='group') return reject('parent 必须引用 kind=group 的步骤。');
      let cursor:number|undefined=nextPlanning.parent,depth=1;const seen=new Set<number>(targetId===undefined?[]:[targetId]);
      while(cursor!==undefined){if(seen.has(cursor))return reject('parent 不能形成循环。');seen.add(cursor);cursor=record?.planning?.[cursor]?.parent;if(++depth>3)return reject('计划层级最多三层。');}
    }
    if(planningEdit && targetId!==undefined){
      const proposed:Record<string,StepPlanning>={...record?.planning,[targetId]:nextPlanning};
      for(const taskId of [...state.tasks.filter(task=>task.status!=='deleted').map(task=>task.id),targetId]){
        const seen=new Set<number>();let cursor:number|undefined=taskId;
        while(cursor!==undefined){
          if(seen.has(cursor))return reject('parent 不能形成循环。');
          seen.add(cursor);if(seen.size>3)return reject('移动后子树超过计划三层上限。');
          cursor=proposed[cursor]?.parent;
        }
      }
    }
    if([...(args.blockedBy??[]),...(args.addBlockedBy??[])].some(dep=>record?.planning?.[dep]?.kind==='group')) return reject('执行依赖必须引用执行步骤，不能引用分组。');
    if((args.action==='delete' || args.status==='deleted') && targetId!==undefined && (record?.planning?.[targetId]?.kind==='group') && Object.entries(record?.planning??{}).some(([childId,meta])=>meta.parent===targetId && state.tasks.find(task=>task.id===Number(childId))?.status!=='deleted')) return reject('请先调整或删除分组下的步骤。');
    // 应答栅栏只在同一工作包内生效：一个包在等待交付的应答步骤不拦另一个包的步骤。
    const targetStepId=targetId===undefined?undefined:record?.mapping[targetId];
    const targetPackage=record && targetStepId ? this.packageOf(record,targetStepId) : run.run.runId;
    const awaitingDelivery=record?.plan.steps.find(step=>step.kind!=='group' && step.status==='verifying' && step.proposedStatus==='completed' && !this.hostDelivery(record!,step.stepId) && this.packageOf(record!,step.stepId)===targetPackage);
    if(awaitingDelivery && args.action==='update' && ['in_progress','completed'].includes(args.status??'') && record!.mapping[args.id!]!==awaitingDelivery.stepId) return reject('请先交付并核验“'+awaitingDelivery.title+'”；已交付时请补齐 review 或当前核验提示，再开始其他步骤，不要重开当前步骤。');
    if (['delete','clear'].includes(args.action) || args.status==='deleted' || args.action==='update' && (args.subject || args.addBlockedBy || args.removeBlockedBy || args.status==='pending' || args.parent!==undefined || args.kind || args.checks || args.deliveries || args.planningBasis || args.delivery || args.method!==undefined || args.inputs!==undefined)) {
      if(!args.reason?.trim()) return reject('调整计划需要说明 reason。');
    }
    if(args.supersedes!==undefined && (args.action!=='create' || !state.tasks.some(t=>t.id===args.supersedes && t.status==='completed'))) return reject('返工必须关联当前计划中已完成的步骤。');
    if(args.supersedes!==undefined && record){const live=this.liveRework(record,record.mapping[args.supersedes]);if(live)return reject('#'+args.supersedes+' 已有返工步骤 #'+this.taskIdOf(record,live)+'：请继续或在该返工上再返工，不要对同一结果重复叠加返工。');}
    if(args.action==='create' && record?.state.tasks.some(task=>task.status!=='pending') && !args.reason?.trim()) return reject('新增步骤需要说明 reason。');
    if(args.action==='create' && record && record.plan.steps.length>=64) return reject('每个任务最多保留 64 个步骤，请在后续任务继续。');
    const reducerMutation=['subject','description','activeForm','status','blockedBy','addBlockedBy','removeBlockedBy'].some(field=>(args as Record<string,unknown>)[field]!==undefined);
    const next=args.action==='update' && !reducerMutation && (planningEdit || args.planningBasis!==undefined || args.review!==undefined) ? {state:structuredClone(state),op:{kind:'update'}} : apply(structuredClone(state),args.action,args as unknown as Record<string,unknown>);
    if(next.op.kind==='error') return reject(next.op.message ?? '任务更新无效。');
    // 计划步骤不参与调度：执行的准入与串行由宿主进程队列负责，计划状态从不拦执行。这里只保证同一工作包
    // 同一时刻至多一个在进行的叶——这是按标识归属证据的前提：父自己的调用只能归到父包唯一在进行的那个叶。
    const perPackage=new Map<string,number>();
    for(const task of next.state.tasks.filter(t=>t.status==='in_progress')){
      const stepId=record?.mapping[task.id],pkg=record && stepId ? this.packageOf(record,stepId) : run.run.runId;
      perPackage.set(pkg,(perPackage.get(pkg)??0)+1);
    }
    if([...perPackage.values()].some(count=>count>1)) return reject('同一工作包同一时刻只能有一个步骤在进行，请先完成或暂停当前步骤；用 aimo_delegate stepId 委派给子代理的步骤属于其工作包，可以同时进行。');
    for(const task of next.state.tasks.filter(t=>t.status==='in_progress' || t.status==='completed')){
      if((task.blockedBy??[]).some(dep=>record?.plan.steps.find(s=>s.stepId===record!.mapping[dep])?.status!=='completed')) return reject('前置步骤尚未核验完成。');
    }
    // Evidence gates apply only to a leaf entering in_progress/completed in this mutation, so a later rework of a
    // dependency never wedges unrelated plan updates. Only mechanically decidable facts refuse: a dependency whose
    // live rework is not verified yet, a declared input that is missing, completing on a result reworked since start.
    const before=new Map(state.tasks.map(task=>[task.id,task.status]));
    let allExecutions:ExecutionRecord[]|undefined;
    const executions=()=>allExecutions??=this.store.all<ExecutionRecord>('execution');
    for(const task of next.state.tasks){
      if(task.status===before.get(task.id) || !['in_progress','completed'].includes(task.status))continue;
      const planning=task.id===targetId?nextPlanning:record?.planning?.[task.id];
      if(record && task.status==='in_progress')for(const dep of task.blockedBy??[]){
        const declared=record.mapping[dep];if(!declared)continue;
        const latest=this.resolveRework(record,declared);
        if(latest!==declared && record.plan.steps.find(step=>step.stepId===latest)?.status!=='completed')return reject('前置步骤 #'+dep+' 已被返工 #'+this.taskIdOf(record,latest)+' 取代，返工尚未核验完成。');
      }
      for(const input of planning?.inputs??[]){
        if(input.step!==undefined)continue;
        const view=input.artifactRef?this.artifactReadiness(run,input.artifactRef):this.executionReadiness(run,input.executionId!,record?.mapping[task.id],executions());
        if(view.readiness==='missing')return reject('#'+task.id+' 的输入证据缺失：'+(input.artifactRef?'产物 '+input.artifactRef.artifactId+' v'+input.artifactRef.version:'执行 '+input.executionId)+'（'+view.readinessNote+'）请补齐，或以 reason 更新 inputs。');
      }
      if(task.status==='completed' && record && planning?.basis)for(const [dep,basis] of Object.entries(planning.basis)){
        if(this.resolveRework(record,dep)!==basis)return reject('#'+task.id+' 开始后，其依赖 #'+this.taskIdOf(record,dep)+' 已被返工取代：请在新结果上重做，并以 reason 更新 inputs 或 blockedBy 确认，或删除该步骤。');
      }
    }
    if(!['list','get'].includes(args.action) && (record || next.state.tasks.length)) {
      record ??= {runId:run.run.runId,conversationId:run.run.conversationId,state:{tasks:[],nextId:1},generation:0,mapping:{},hostSteps:[],planning:{},plan:{schemaVersion:'aimo/task-plan/v1',planId:id(),runId:run.run.runId,revision:0,goal:run.run.frozenInput.intent.slice(0,160)||'任务计划',steps:[],updatedAt:now()}};
      record.planning??={};
      if(args.action==='clear'){
        record.generation++;record.mapping={};record.planning={};
        for(const step of record.plan.steps)if(step.status!=='completed'){step.status='skipped';step.proposedStatus='deleted';step.reason=args.reason;}
        // Retired inherited work stays in the ancestor plan and this revision snapshot, not in the new run's step allowance.
        if (record.inheritedStepIds?.length) {
          const inherited = new Set(record.inheritedStepIds);
          record.plan.steps = record.plan.steps.filter(step => !inherited.has(step.stepId));
          record.hostSteps = record.hostSteps.filter(step => !inherited.has(step));
          record.inheritedStepIds = []; record.inheritedDependencies = {};
        }
      }
      else if(targetId!==undefined && ['create','update'].includes(args.action)) record.planning[targetId]=nextPlanning;
      if(args.planningBasis)record.plan.planningBasis=args.planningBasis;
      for(const task of next.state.tasks){
        const stepId=record.mapping[task.id] ??= id();
        let step=record.plan.steps.find(s=>s.stepId===stepId);
        if(!step){step={stepId,title:task.subject,activity:'',proposedStatus:task.status,status:'pending',dependencies:[],artifactRefs:[],messageIds:[],toolCallIds:[]};record.plan.steps.push(step);if(args.delivery==='host')record.hostSteps.push(stepId);if(args.supersedes)step.supersedesStepId=record.mapping[args.supersedes];}
        Object.assign(step,{title:task.subject,activity:task.activeForm??'',proposedStatus:task.status,dependencies:(task.blockedBy??[]).map(dep=>record!.mapping[dep]!)});
        const planning=record.planning[task.id];if(planning){step.kind=planning.kind;step.checks=planning.checks;step.deliveries=planning.deliveries;if(planning.parent!==undefined)step.parentStepId=record.mapping[planning.parent];else delete step.parentStepId;}
        if(planning?.review)step.reviewSummary=('模型自查（非专业签审）：'+[...planning.review.checks,...planning.review.deliveries].join('；')).slice(0,2000);else delete step.reviewSummary;
        if(task.description)step.description=task.description;
        if(args.reason && (task.id===args.id || task.id===next.state.nextId-1))step.reason=args.reason;
      }
      // Bind the evidence basis mechanically when a leaf starts, or when an explicit dependency/input update acknowledges new results.
      for(const task of next.state.tasks){
        const planning=record.planning[task.id];if(!planning || planning.kind==='group' || task.status!=='in_progress')continue;
        const acknowledged=task.id===targetId && args.action==='update' && (args.inputs!==undefined || args.addBlockedBy!==undefined || args.removeBlockedBy!==undefined || args.blockedBy!==undefined);
        if(before.get(task.id)!=='in_progress' || acknowledged)planning.basis=Object.fromEntries((task.blockedBy??[]).flatMap(dep=>record!.mapping[dep]?[[record!.mapping[dep]!,this.resolveRework(record!,record!.mapping[dep]!)]]:[]));
      }
      record.state=next.state; if(args.reason) record.plan.changeReason=args.reason; delete record.plan.notice;
      return {record,state:next.state,publish:true};
    }
    return {record,state:next.state,publish:false};
  }
  /** Validate a complete draft in memory; publish exactly one revision and receipt. */
  private createBatch(run:RunRecord,toolCallId:string,args:Mutation,apply:Reducer,hash:string,key:string):TodoResult {
    const original=this.record(run.run.runId),state=original?.state??{tasks:[],nextId:1};
    const reject=(error:string):TodoResult=>{
      const result:TodoResult={content:[{type:'text',text:error+'\n'+canonicalJson(this.stateForModel(run.run.runId))}],details:{...state,error},isError:true};
      this.store.put('todo_call',key,{runId:run.run.runId,toolCallId,hash,result} satisfies CallRecord);
      return result;
    };
    if(Object.keys(args).some(field=>!['action','steps','reason','planningBasis'].includes(field)))return reject('batch 根对象只接受 action、steps、reason 和 planningBasis。');
    if(!args.steps?.length)return reject('batch 需要 1–16 个 steps。');
    if((original?.plan.steps.length??0)+args.steps.length>64)return reject('每个任务最多保留 64 个步骤，请在后续任务继续。');
    if(state.tasks.some(task=>task.status!=='pending') && !args.reason?.trim())return reject('新增步骤需要说明 reason。');
    const local=new Map<string,number>();
    for(const [index,step] of args.steps.entries()){
      if(!step.key.trim() || local.has(step.key))return reject('batch key 必须非空且唯一。');
      local.set(step.key,state.nextId+index);
    }
    const resolve=(ref:number|string):number|undefined=>typeof ref==='string'?local.get(ref):state.tasks.some(task=>task.id===ref && task.status!=='deleted')?ref:undefined;
    const record:PlanRecord=original?structuredClone(original):{runId:run.run.runId,conversationId:run.run.conversationId,state:{tasks:[],nextId:1},generation:0,mapping:{},hostSteps:[],planning:{},plan:{schemaVersion:'aimo/task-plan/v1',planId:id(),runId:run.run.runId,revision:0,goal:run.run.frozenInput.intent.slice(0,160)||'任务计划',steps:[],updatedAt:now()}};
    record.planning??={};
    let draft=structuredClone(state);
    // First allocate every pending step. The pinned reducer then validates the complete dependency graph.
    for(const step of args.steps){
      const taskId=local.get(step.key)!,next=apply(draft,'create',{subject:step.subject,description:step.description,activeForm:step.activeForm});
      if(next.op.kind==='error')return reject(next.op.message??'任务创建无效。');
      draft=next.state;
      const parent=step.parent===undefined?undefined:resolve(step.parent);
      if(step.parent!==undefined && parent===undefined)return reject('parent 必须引用当前计划或批次中存在的分组。');
      const planning:StepPlanning={kind:step.kind??'execution',checks:step.checks??[],deliveries:step.deliveries??[],...(step.delivery?{delivery:step.delivery}:{}),...(parent!==undefined?{parent}:{})};
      if(planning.kind==='group' && (planning.checks.length || planning.deliveries.length || step.delivery || step.blockedBy?.length || step.inputs?.length || step.method))return reject('分组只组织计划结构，不能承载执行依赖、检查、交付、方法、输入或 delivery。');
      if(step.supersedes!==undefined && !state.tasks.some(task=>task.id===step.supersedes && task.status==='completed'))return reject('返工必须关联当前计划中已完成的步骤。');
      if(step.supersedes!==undefined && (original && this.liveRework(original,original.mapping[step.supersedes]) || args.steps.filter(other=>other.supersedes===step.supersedes).length>1))return reject('#'+step.supersedes+' 已有返工步骤：请继续或在该返工上再返工，不要对同一结果重复叠加返工。');
      const inputs:EvidenceInput[]=[];
      for(const input of step.inputs??[]){
        if(input.step===undefined){inputs.push({...input} as EvidenceInput);continue;}
        const ref=resolve(input.step);
        if(ref===undefined || ref===taskId)return reject('inputs.step 必须引用当前计划或批次中其他存在的执行步骤。');
        inputs.push({step:ref,...(input.note?{note:input.note}:{})});
      }
      const invalid=this.invalidInput(run,original,state,inputs.filter(input=>input.step===undefined),taskId);
      if(invalid)return reject(invalid);
      if(inputs.length)planning.inputs=inputs;
      if(step.method)planning.method=step.method;
      record.planning[taskId]=planning;record.mapping[taskId]=id();
    }
    for(const step of args.steps){
      const taskId=local.get(step.key)!,planning=record.planning[taskId]!;
      if(planning.parent!==undefined && record.planning[planning.parent]?.kind!=='group')return reject('parent 必须引用 kind=group 的步骤。');
      const seen=new Set<number>();let cursor:number|undefined=taskId;
      while(cursor!==undefined){
        if(seen.has(cursor))return reject('parent 不能形成循环。');
        seen.add(cursor);if(seen.size>3)return reject('计划层级最多三层。');cursor=record.planning[cursor]?.parent;
      }
      // Step inputs are result dependencies and join blockedBy; the reducer validates the whole graph.
      const dependencies=[...new Set([...(step.blockedBy??[]),...(step.inputs??[]).flatMap(input=>input.step!==undefined?[input.step]:[])].map(resolve))];
      if(dependencies.some(dep=>dep===undefined))return reject('blockedBy 必须引用当前计划或批次中存在的执行步骤。');
      if(dependencies.some(dep=>record.planning[dep!]?.kind==='group'))return reject('执行依赖必须引用执行步骤，不能引用分组。');
      if(dependencies.length){
        const next=apply(draft,'update',{id:taskId,addBlockedBy:dependencies});
        if(next.op.kind==='error')return reject(next.op.message??'任务依赖无效。');draft=next.state;
      }
    }
    for(const step of args.steps){
      const taskId=local.get(step.key)!,task=draft.tasks.find(task=>task.id===taskId)!,planning=record.planning[taskId]!,stepId=record.mapping[taskId]!;
      record.plan.steps.push({stepId,title:task.subject,activity:task.activeForm??'',proposedStatus:'pending',status:'pending',dependencies:(task.blockedBy??[]).map(dep=>record.mapping[dep]!),artifactRefs:[],messageIds:[],toolCallIds:[],kind:planning.kind,checks:planning.checks,deliveries:planning.deliveries,...(task.description?{description:task.description}:{}),...(planning.parent!==undefined?{parentStepId:record.mapping[planning.parent]}:{}),...(step.supersedes!==undefined?{supersedesStepId:record.mapping[step.supersedes]}:{}),...(args.reason?{reason:args.reason}:{})});
      if(planning.delivery==='host')record.hostSteps.push(stepId);
    }
    record.state=draft;if(args.reason)record.plan.changeReason=args.reason;if(args.planningBasis)record.plan.planningBasis=args.planningBasis;delete record.plan.notice;
    this.derive(record,run);record.plan.revision++;record.plan.updatedAt=now();this.publish(record);
    const result:TodoResult={content:[{type:'text',text:canonicalJson({...this.stateForModel(run.run.runId) as object,batchStepIds:Object.fromEntries(local)})}],details:draft};
    this.store.put('todo_call',key,{runId:run.run.runId,toolCallId,hash,result} satisfies CallRecord);
    return result;
  }
  /**
   * The parent's own leaf when one of its calls or messages starts. The parent package keeps at most one leaf in
   * progress (applyOne enforces it), so this is a lookup by package identity rather than a guess across lanes. A
   * reply goes first to the one response leaf that proposed completion and still owes its delivery — in any package,
   * because the parent delivers a delegated leaf's response too; a call goes to the parent's running leaf. Steps of
   * worker packages never receive the parent's calls. Ambiguity attributes nothing rather than picking one.
   */
  private parentStep(record:PlanRecord|undefined,reply=false):TaskStep|undefined {
    if(!record)return undefined;
    const leaves=record.plan.steps.filter(s=>s.kind!=='group'),parent=(s:TaskStep)=>this.packageOf(record,s.stepId)===record.runId;
    const live=leaves.filter(s=>parent(s) && s.proposedStatus==='in_progress');
    const awaiting=leaves.filter(s=>s.proposedStatus==='completed' && s.status==='verifying' && !this.hostDelivery(record,s.stepId) && (reply || parent(s)));
    if(reply && awaiting.length===1)return awaiting[0];
    return live.length===1?live[0]:!live.length && awaiting.length===1?awaiting[0]:undefined;
  }
  /** A parent call or message: attributed to the parent package and its current leaf, once, when it starts. */
  associate(runId:string,key:string,host=false):void {
    if(!this.enabled || this.store.get('task_association',runId+':'+key))return;
    const record=this.record(runId);
    this.writeAssociation(record,runId,key,this.parentStep(record,key.startsWith('message:'))?.stepId,runId,host);
  }
  /**
   * A call made on behalf of an explicit package and step (worker calls, parent-initiated undo). The identity is
   * recorded as given and never re-derived from what is in progress; a step outside the current plan generation is
   * recorded without a step rather than reassigned.
   */
  attribute(runId:string,key:string,stepId:string|undefined,workPackageId:string,host=false):void {
    if(!this.enabled || this.store.get('task_association',runId+':'+key))return;
    const record=this.record(runId);
    this.writeAssociation(record,runId,key,stepId && record && Object.values(record.mapping).includes(stepId)?stepId:undefined,workPackageId,host);
  }
  /** The recorded identity of a call or message key (`tool:<id>` / `message:<id>`). */
  attribution(runId:string,key:string):{stepId?:string;workPackageId:string}|undefined { return recordedAttribution(this.store,runId,key); }
  private writeAssociation(record:PlanRecord|undefined,runId:string,key:string,stepId:string|undefined,workPackageId:string,host:boolean):void {
    this.store.put('task_association',runId+':'+key,{runId,key,stepId,host,workPackageId} satisfies Association);
    const step=stepId?record?.plan.steps.find(s=>s.stepId===stepId):undefined;
    if(record && step){if(key.startsWith('tool:') && step.toolCallIds.length<256)step.toolCallIds.push(key.slice(5));if(host && !record.hostSteps.includes(step.stepId))record.hostSteps.push(step.stepId);this.store.put('task_plan',runId,record);}
  }
  decorate(message:Message):Message {
    if(!message.runId)return message;
    const key=message.tool ? 'tool:'+message.tool.toolCallId:'message:'+message.messageId;
    const association=this.store.get<Association>('task_association',message.runId+':'+key);
    return association ? {...message,...(association.stepId?{stepId:association.stepId}:{}),...(association.workPackageId&&association.workPackageId!==message.runId?{workPackageId:association.workPackageId}:{})}:message;
  }
  artifactAvailable(artifact:Artifact):void {
    if(!artifact.sourceRunId)return;
    const record=this.record(artifact.sourceRunId);if(!record)return;
    const execution=artifact.sourceExecutionId ? this.store.get<ExecutionRecord>('execution',artifact.sourceExecutionId) : undefined;
    const association=execution ? this.store.get<Association>('task_association',record.runId+':tool:'+execution.toolCallId) : undefined;
    // 归属只按标识：执行产物跟随该执行调用记下的包与步骤；候选跟随派发时记下的包与步骤（旧记录只有派发调用，
    // 按该调用的归属回查）；其余产物是父在自己的调用里同步生成的，归父包当前那一个叶。到达时间与进行中状态不参与。
    const origin=artifact.sourceExecutionId?undefined:this.store.get<CandidateOrigin>('candidate_origin',artifact.artifactId+':'+artifact.version);
    if(origin && (origin.runId!==record.runId || origin.generation!==String(record.generation)))return;
    const originStepId=origin && (origin.stepId ?? this.store.get<Association>('task_association',record.runId+':tool:'+origin.toolCallId)?.stepId);
    const step=artifact.sourceExecutionId ? record.plan.steps.find(s=>s.stepId===association?.stepId)
      : origin ? record.plan.steps.find(s=>s.stepId===originStepId)
      : this.parentStep(record);
    if(!step)return;
    const ref={artifactId:artifact.artifactId,version:artifact.version};
    if(!step.artifactRefs.some(r=>r.artifactId===ref.artifactId && r.version===ref.version) && step.artifactRefs.length<128){step.artifactRefs.push(ref);record.plan.revision++;record.plan.updatedAt=now();this.store.transaction(()=>this.publish(record));}
  }
  delivered(message:Message):void {
    if(message.role!=='assistant' || message.incomplete || !message.runId || !message.text.trim())return;
    const linked=this.decorate(message),record=this.record(message.runId),step=record?.plan.steps.find(s=>s.stepId===linked.stepId);
    if(record && step && !step.messageIds.includes(message.messageId) && step.messageIds.length<128){step.messageIds.push(message.messageId);this.store.put('task_plan',message.runId,record);this.refresh(this.store.require<RunRecord>('run',message.runId));}
  }
  refresh(run:RunRecord):void {
    const record=this.record(run.run.runId);if(!record)return;
    const before=canonicalJson(record.plan);this.derive(record,run);
    if(before!==canonicalJson(record.plan)){record.plan.revision++;record.plan.updatedAt=now();this.store.transaction(()=>this.publish(record));}
  }
  assertComplete(run:RunRecord, collect = false): import('@aimo/contracts').CompletionUnmet[] {
    this.refresh(run); const record=this.record(run.run.runId);
    const unmet: import('@aimo/contracts').CompletionUnmet[] = (record?.plan.steps ?? [])
      .filter(step => !['completed','skipped'].includes(step.status))
      .map(step => ({ id: 'plan:' + step.stepId, kind: 'plan', code: 'plan_incomplete', stepId: step.stepId,
        message: ('请交付并核验剩余任务步骤：' + step.title).slice(0,1024), next: { tool: 'todo', hint: 'Deliver and verify this step, or explicitly remove it with a reason.' } }));
    if (!collect && unmet.length) fail(409, unmet[0]!.code, 'validation', unmet[0]!.message);
    return unmet;
  }
  private derive(record:PlanRecord,run:RunRecord):void {
    const visualRequired = !isNonvisualDiagnostic(continuationChain(this.store.all<RunRecord>('run'), run)[0]!.run.frozenInput.intent);
    const allExecutions=this.store.all<ExecutionRecord>('execution');
    const executions=allExecutions.filter(e=>e.submit.runId===record.runId);
    for(const step of record.plan.steps){
      if(step.kind==='group')continue;
      delete step.verificationNote;delete step.method;delete step.inputEvidence;delete step.readiness;
      if(step.proposedStatus==='deleted'){step.status='skipped';continue;}
      const own=executions.filter(e=>this.store.get<Association>('task_association',record.runId+':tool:'+e.toolCallId)?.stepId===step.stepId);
      step.artifactRefs=[...new Map([...step.artifactRefs,...own.flatMap(e=>e.snapshot.artifactRefs)].map(ref=>[canonicalJson(ref),ref])).values()].slice(0,128);
      step.status=step.proposedStatus==='pending'?'pending':step.proposedStatus==='in_progress'?'running':'verifying';
      if(own.some(e=>e.snapshot.outcome==='unknown' || e.snapshot.resultCompleteness!=='complete'))step.status=run.run.phase==='running' && own.some(e=>!['terminal','suppressed'].includes(e.snapshot.dispatchState))?'running':'unknown';
      else if(own.length && own.at(-1)!.snapshot.outcome!=='succeeded')step.status=own.at(-1)!.snapshot.outcome==='cancelled'?'cancelled':'blocked';
      else if(step.proposedStatus==='completed'){
        const planning=this.planningOf(record,step.stepId);
        const reviewComplete=!planning || (!planning.checks.length && !planning.deliveries.length) || !!planning.review && planning.review.checks.length===planning.checks.length && planning.review.deliveries.length===planning.deliveries.length;
        const artifactsAvailable=step.artifactRefs.every(ref=>{try{return this.store.require<{availability:string}>('artifact',ref.artifactId+':'+ref.version).availability==='available';}catch{return false;}});
        // Host delivery is decided by the declaration: a response leaf that only inspected the host is no longer
        // held to execution evidence, and a leaf declared host after creation now is. A leaf that declared nothing
        // and still reached the host keeps its execution gate, because `hostDelivery` falls back to that evidence.
        if(this.hostDelivery(record,step.stepId)){
          const declaredDeliveryAvailable=!step.deliveries?.length || step.artifactRefs.length>0;
          if(own.length && artifactsAvailable && declaredDeliveryAvailable && own.at(-1)?.result?.report?.success === true)step.status='completed';
          else if(!declaredDeliveryAvailable)step.verificationNote='等待交付：'+step.deliveries!.join('；').slice(0,234);
        }else if(step.messageIds.length && artifactsAvailable)step.status='completed';else if(step.checks?.length || step.deliveries?.length)step.verificationNote='等待交付内容覆盖已声明的检查与交付项。';
        if(!reviewComplete){step.status='verifying';step.verificationNote='等待模型逐项自查：请通过 review 对齐已声明的检查和交付项。';}
      }
      const method=this.planningOf(record,step.stepId)?.method;
      if(method)step.method=method;
      const evidence=this.evidenceOf(record,run,step,()=>allExecutions);
      if(evidence.entries.length)step.inputEvidence=evidence.entries;
      if(evidence.readiness)step.readiness=evidence.readiness;
      if(evidence.readiness==='stale' && step.status==='completed')step.verificationNote='输入已变化：所用结果已被返工或更新，需在新结果上返工（supersedes）后再交付。';
      const responseDelivery=this.planningOf(record,step.stepId)?.delivery==='response';
      if (step.status === 'completed' && visualRequired && !responseDelivery && new VisualWorkflow(this.store).list(run).some(v => (v.stepId === step.stepId || own.some(e => v.modelExecutionIds.includes(e.submit.executionId))) && !['passed', 'waived'].includes(v.state))) {
        step.status = 'verifying';
        step.verificationNote='等待当前成果的视觉核验：读取最新预览并提交 aimo_visual_review；准备阶段的基线不能代替最终成果。';
      }
      if(step.status!=='completed' && step.status!=='pending'){
        if(run.run.phase==='waiting_input')step.status='waiting_input';
        else if(run.run.cancelSummary.requested)step.status='cancelled';
        else if(['interrupted','recovery_required'].includes(run.run.phase))step.status='unknown';
        else if(run.run.phase==='terminal' && run.run.outcome!=='succeeded')step.status='blocked';
      }
    }
    const groups=record.plan.steps.filter(step=>step.kind==='group').reverse();
    for(const group of groups){
      delete group.verificationNote;
      if(group.proposedStatus==='deleted'){group.status='skipped';continue;}
      const children=record.plan.steps.filter(step=>{
        if(step.kind==='group' || step.status==='skipped')return false;
        let parent=step.parentStepId;const seen=new Set<string>();
        while(parent && !seen.has(parent)){if(parent===group.stepId)return true;seen.add(parent);parent=record.plan.steps.find(candidate=>candidate.stepId===parent)?.parentStepId;}
        return false;
      });
      if(!children.length){group.status='pending';continue;}
      group.status=children.every(step=>step.status==='completed')?'completed':children.find(step=>['waiting_input','blocked','unknown','cancelled','verifying','running'].includes(step.status))?.status??'pending';
    }
  }
}
