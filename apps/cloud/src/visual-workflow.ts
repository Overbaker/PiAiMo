// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { Artifact, ArtifactRef, DiscoveryResult, Message, TargetAddress, VisualObligation, VisualReviewRequest } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from './records.js';
import { Store, fail, id, now } from './store.js';
import { ACTION_OBSERVATION_MS } from './action-observation.js';
import { targetIdentity } from './working-set.js';
import { continuationChain, continues } from './continuation-evidence.js';
import { viewPreparationCapability, isTrustedViewPreparation } from './visual-policy.js';

interface ReadReceipt { conversationId:string; runId:string; ref:ArtifactRef; callId:string; at:string; }
/** 存储形状：`originRunId` 是契约字段（旧记录也总有它），`projectedRunId` 是最后一次改动它的 run（旧记录没有）。 */
type StoredObligation = VisualObligation & { originRunId:string; projectedRunId?:string };
/**
 * 显示恢复的账本。**刻意不放进 `VisualObligation`**：那个契约是 `additionalProperties:false`，
 * 而且按 obligation 记账等于给出一条清零路径——换个 stepId 重新 declare 就能拿回三次预算。
 * 这里按「任务链 origin + 目标」记，同一目标上的所有视觉条目共用一本账：显示恢复修的是视口，
 * 本来就不是按验收条目分的。续跑（isContinuation）沿用同一个 origin，所以预算跨 run 不清零；
 * 外部根因修好后**显式另起**的新任务是新 origin、新账本，旧账本原样留着，不被改写。
 */
export function visualTargetKey(target:TargetAddress):string {
  const m=target.kind==='host_handle'?target.metadata:target.kind==='host_selector'?target:null;
  // `canonicalJson` 拒绝 undefined（它刻意不把 undefined 悄悄写成 null），所以 router_local 这类
  // 没有 host metadata 的目标以前一调用这里就抛 ContractValidationError。此前没人踩到，只是因为
  // 所有调用点都被 `changesVisualResult`（router_local 恒为 false）挡在外面；显示恢复账本要按目标
  // 取键，会真的走到这条路。补 `?? null` 不会改变任何已经算得出来的键——能算出来的那些本来就没有
  // undefined——只是把一次崩溃换成一个确定的键。
  return canonicalJson([target.deviceId,m?.hostInstanceId ?? null,m?.targetKind ?? null,(m && 'documentId' in m?m.documentId:null) ?? null]);
}
const targetMetadata=(target:TargetAddress)=>target.kind==='host_handle'?target.metadata:target.kind==='host_selector'?target:null;
/**
 * GH 目标带显式 Rhino 输出绑定时，被绑定的 Rhino 文档是**另一条**可信取证 lane：烘焙后的几何
 * 可以用 Rhino 自己的 `prepare_viewport`/`capture_viewport` 截图。返回那份 Rhino 文档的视觉键。
 */
export function boundRhinoVisualKey(target:TargetAddress):string|undefined {
  const m=targetMetadata(target);
  if(m?.targetKind!=='Grasshopper' || !m.rhinoDocumentId)return undefined;
  return canonicalJson([target.deviceId,m.hostInstanceId ?? null,'Rhino',m.rhinoDocumentId]);
}
/** D22: the operations that acquire a visual preview (AiMo.Grasshopper `gh_capture_preview`, AiMo.Rhino `capture_viewport`). */
const captureOperationNames=['gh_capture_preview','capture_viewport'];
const refKey=(ref:ArtifactRef)=>ref.artifactId+':'+ref.version;
const sameRef=(a:ArtifactRef,b:ArtifactRef)=>refKey(a)===refKey(b);
export class VisualWorkflow {
  constructor(readonly store:Store) {}
  private origin(run:RunRecord):string {
    if (run.run.chainId) return continuationChain(this.store.all<RunRecord>('run'), run)[0]!.run.runId;
    const runs=this.store.all<RunRecord>('run').filter(r=>r.run.conversationId===run.run.conversationId && r.run.acceptedAt<=run.run.acceptedAt).sort((a,b)=>a.run.acceptedAt.localeCompare(b.run.acceptedAt));
    let origin=run.run.runId;
    for(const r of runs)if(!continues(r))origin=r.run.runId;
    return origin;
  }
  /**
   * 图本身不可用（`visible`/`framed` 为假）= 证据采集问题；图可用但仍有差异 = 设计问题。
   * 这两种失败的下一步动作完全不同，所以必须分得开。
   *
   * 判据取自 review 本身，**不再有任何账本或计数**：先前的实现按"显示恢复预算是否耗尽"来分类，
   * 而预算本身已随 goal 模式移除——再修几次拿不到图，取决于能不能修好，不取决于试了几次。
   */
  private acquisitionBlocked(value:VisualObligation):boolean {
    const latest=value.reviews.at(-1);
    return value.state==='blocked' && !!latest && (latest.acquisition==='no_capture_operation' || !latest.visible || !latest.framed);
  }
  /**
   * D22 (run 2b65b942): capture operations the device's latest observed catalog offers for this target. Scope is
   * deliberately ignored, so a capture at any scope of the same host kind counts. `undefined` means no complete
   * catalog was observed: an absence there is not evidence, so a preview-less blocked review stays refused.
   */
  private captureOperations(target:TargetAddress):string[]|undefined {
    const m=targetMetadata(target);
    const observation=this.store.get<DiscoveryResult>('discovery',target.deviceId), catalog=observation?.capabilities;
    const current=(at:string|null|undefined)=>!!at && Date.now()-Date.parse(at)>=0 && Date.now()-Date.parse(at)<ACTION_OBSERVATION_MS;
    if(!m || !catalog || catalog.deviceId!==target.deviceId || catalog.completeness!=='complete' || catalog.hostStatus!=='Ready' || !current(catalog.observedAt)
      || observation?.targets.deviceId!==target.deviceId || observation.targets.completeness!=='complete' || !current(observation.targets.observedAt)
      || !observation.targets.targets.some(entry=>entry.availability==='Ready' && targetIdentity(entry.target)===targetIdentity(target)))return undefined;
    return [...new Set(catalog.operations.filter(o=>o.source==='host' && captureOperationNames.includes(o.name) && (o.targetKind==='Any' || o.targetKind===m.targetKind)).map(o=>o.name))];
  }
  /**
   * 2026-09-23 真机 run 1580d00f：GH 预览两次截到空白视口（数据侧 118 项输出俱在），条目被判
   * 采集受阻；随后把几何烘焙进已绑定 Rhino 文档的写入也被同一把闸挡住——而那恰是换一条 lane
   * 取证的唯一途径，于是任务只能以 visual_evidence_blocked 收场。
   *
   * 采集受阻的 GH 条目若带 Rhino 输出绑定，就允许继续写入（把结果落到 Rhino），并在绑定文档上
   * 有一条**晚于该 GH 条目全部写入**的已通过 Rhino 复核时视为已由 Rhino 证据取代。
   * 只放行「图拿不到」，不放行「图拿到了但设计不对」：后者仍然必须按差异修正。
   */
  private rhinoLaneOpen(value:VisualObligation):boolean {
    const latest=value.reviews.at(-1);
    return !!boundRhinoVisualKey(value.target) && !!latest && (!latest.visible || !latest.framed);
  }
  private supersededByRhino(run:RunRecord,value:VisualObligation,executions:ExecutionRecord[]):boolean {
    const rhino=boundRhinoVisualKey(value.target);
    if(!rhino || !this.rhinoLaneOpen(value))return false;
    const lastWrite=Math.max(-1,...value.modelExecutionIds.map(executionId=>executions.findIndex(e=>e.submit.executionId===executionId)));
    return this.list(run).some(w=>w.state==='passed' && visualTargetKey(w.target)===rhino
      && executions.findIndex(e=>e.submit.executionId===w.reviews.at(-1)?.captureExecutionId)>lastWrite);
  }
  /**
   * 列表投影带 `originRunId`（任务链起点）；每条 review 自带做出它的 `runId`。续跑里模型据此分得清
   * 「这条观察是本轮的」还是「上一轮留下的历史」（aimo-continuation-integrity 4.8）。
   * `projectedRunId` 只是存储侧记账（最后一次改动它的 run），不外露。
   */
  list(run:RunRecord):VisualObligation[] {
    const origin=this.origin(run);
    return this.store.all<StoredObligation>('visual_obligation').filter(v=>v.conversationId===run.run.conversationId && v.originRunId===origin).map(stored=>{
      const {projectedRunId:_,...v}=stored;this.carry(run,stored);return v;
    });
  }
  /** `runId` 的受理时刻；未知 run 视为最早，只会被向前投影覆盖。 */
  private acceptedAt(runId:string|undefined):string {return (runId && this.store.get<RunRecord>('run',runId)?.run.acceptedAt) || '';}
  /**
   * 续跑一看到被带过来的条目就从它的视角投影一次（受理后首次 list、原样重复 declare 都走这里），不必等一次写入。
   * 只改展示归属 `projectedRunId` 并补一条实时消息；`runId`、每条 review 的 `runId` 与 `updatedAt` 都不动——
   * 历史归属不被改写。只向前投影：拿更早的 run 调 list 不会把卡片拉回旧 run。
   */
  private carry(run:RunRecord,stored:StoredObligation):void {
    const shown=stored.projectedRunId ?? stored.reviews.at(-1)?.runId ?? stored.runId;
    if(shown===run.run.runId || this.acceptedAt(shown)>=run.run.acceptedAt)return;
    const {projectedRunId:_,...value}=stored;
    this.store.put('visual_obligation',stored.obligationId,{...stored,projectedRunId:run.run.runId} satisfies StoredObligation);
    this.store.append(run.run.conversationId,'message.completed',this.message(value,run.run.runId),run.run.runId);
  }
  authorizesPriorImage(run:RunRecord,artifact:Artifact):boolean {
    if(!continues(run) || artifact.kind!=='image' || !this.list(run).length)return false;
    if(this.list(run).some(v=>v.referenceRefs.some(ref=>sameRef(ref,artifact))))return true;
    const source=artifact.sourceRunId?this.store.get<RunRecord>('run',artifact.sourceRunId):undefined;
    return !!source && source.projectId===run.projectId && source.run.conversationId===run.run.conversationId && this.origin(source)===this.origin(run);
  }
  /**
   * A continuation may read what the user already gave this task.
   *
   * `authorizesPriorImage` only covers generated images or images a visual obligation already
   * cites, and `authorizesPriorArtifact` is limited to `origin: 'generated'`. A reference image
   * the user uploaded and the assistant already analysed matches neither, so "继续" made it
   * unreadable: on 2026-09-14 the model had to open a working-set proposal and the task sat 18
   * minutes waiting for approval to re-read an image from its own first turn.
   *
   * This grants **read only**. It adds no working-set entry, no modification authority, no
   * delivery change and no target selection — re-reading a reference is not a new permission.
   */
  authorizesPriorInput(run:RunRecord,artifact:Artifact):boolean {
    if(!continues(run) || artifact.availability!=='available' || artifact.projectId!==run.projectId)return false;
    // Same conversation and same task chain: a later, unrelated task in this conversation must
    // not inherit reading rights over an earlier one's inputs.
    const origin=this.origin(run);
    return this.store.all<RunRecord>('run').some(source=>
      source.projectId===run.projectId
      && source.run.conversationId===run.run.conversationId
      && source.run.acceptedAt<run.run.acceptedAt
      && this.origin(source)===origin
      && source.run.frozenInputRefs.some(ref=>sameRef(ref,artifact)));
  }
  authorizesPriorArtifact(run:RunRecord,artifact:Artifact):boolean {
    if(!continues(run) || artifact.origin!=='generated' || artifact.availability!=='available' || artifact.projectId!==run.projectId)return false;
    const source=artifact.sourceRunId?this.store.get<RunRecord>('run',artifact.sourceRunId):undefined;
    return !!source && source.run.acceptedAt<run.run.acceptedAt && source.projectId===run.projectId
      && source.run.conversationId===run.run.conversationId && this.origin(source)===this.origin(run)
      && [...source.run.artifactRefs,...(source.run.deliverableRefs ?? [])].some(ref=>sameRef(ref,artifact));
  }
  observeTarget(run:RunRecord,target:TargetAddress):void {
    const metadata=target.kind==='host_handle'?target.metadata:target.kind==='host_selector'?target:null;
    if(!metadata?.targetGeneration)return;
    for(const v of this.list(run).filter(v=>v.state==='passed' && visualTargetKey(v.target)===visualTargetKey(target))){
      const review=v.reviews.at(-1);const capture=review?.captureExecutionId?this.store.get<ExecutionRecord>('execution',review.captureExecutionId):undefined;
      const captured=capture?.result?.report?.target ?? capture?.submit.target;
      const cm=captured?.kind==='host_handle'?captured.metadata:captured?.kind==='host_selector'?captured:null;
      if(cm?.targetGeneration && cm.targetGeneration!==metadata.targetGeneration){v.state='pending';this.save(run,v);}
    }
  }
  read(run:RunRecord,ref:ArtifactRef,callId:string):void {
    this.store.put('visual_read',run.run.runId+':'+callId,{conversationId:run.run.conversationId,runId:run.run.runId,ref,callId,at:now()} satisfies ReadReceipt);
  }
  private save(run:RunRecord,value:VisualObligation):void {
    const originRunId=this.origin(run);value.updatedAt=now();value.originRunId=originRunId;assertContract('VisualObligation',value);
    this.store.put('visual_obligation',value.obligationId,{...value,originRunId,projectedRunId:run.run.runId} satisfies StoredObligation);
    this.store.append(run.run.conversationId,'message.completed',this.message(value,run.run.runId),run.run.runId);
  }
  /**
   * 以 `runId` 这一轮的视角投影。最后一条 review 若出自更早的 run，它是**历史**：标「上一轮」，
   * 未通过的条目显示「待本轮复核」—— 2026-09 事故里 run 2 把 run 1 的「effects_require_review 阻止写入」
   * 当成当前状态展示，模型与用户都以为这一轮又被挡住了。
   */
  message(value:VisualObligation,runId=value.runId):Message {
    const latest=value.reviews.at(-1);
    const earlier=!!latest && latest.runId!==runId;
    const awaiting=earlier && value.state!=='passed' && value.state!=='waived';
    // 阻塞原因要在展示层就分得开：图没拿到 ≠ 模型做错了。上一轮的采集故障不是本轮的状态。
    const acquisition=!earlier && this.acquisitionBlocked(value);
    const status=awaiting?'待本轮复核':{pending:'视觉待复核',revise:'需要调整',passed:'视觉已复核',blocked:acquisition?'视觉证据采集受阻':'视觉复核受阻',waived:'已按用户范围变更解除'}[value.state];
    const observation=latest?'\n'+(earlier?'上一轮复核（'+{pass:'通过',revise:'需调整',blocked:'受阻'}[latest.decision]+'）：':'')+latest.observation:'';
    return {messageId:'visual-'+value.obligationId,runId,role:'assistant',text:value.title+' · '+status+(acquisition?'（最后一张预览不可见或未取景，属证据采集故障，不是几何差异）':'')+observation,createdAt:value.updatedAt,
      artifactRefs:[...value.referenceRefs,...value.reviews.flatMap(r=>r.previewRef?[r.previewRef]:[])].filter((r,i,a)=>a.findIndex(x=>sameRef(x,r))===i),visualObligation:value};
  }
  /**
   * 快照投影（conversation() 用它）：条目归到**同一任务链里最新受理的 run** —— 续跑一受理，卡片就以它的视角出现，
   * 不必等它先写入或先 list。链上没有更晚的 run 时回落到最后一次投影/改动它的 run。
   */
  messages(conversationId:string):Message[] {
    const runs=this.store.all<RunRecord>('run').filter(r=>r.run.conversationId===conversationId);
    return this.store.all<StoredObligation>('visual_obligation').filter(v=>v.conversationId===conversationId).map(({projectedRunId,...v})=>{
      const fallback=projectedRunId ?? v.reviews.at(-1)?.runId ?? v.runId;
      const latest=runs.filter(r=>this.origin(r)===v.originRunId && r.run.acceptedAt>this.acceptedAt(fallback)).sort((a,b)=>a.run.acceptedAt.localeCompare(b.run.acceptedAt)).at(-1);
      return this.message(v,latest?.run.runId ?? fallback);
    });
  }
  declare(run:RunRecord,args:VisualReviewRequest,target:TargetAddress,stepId?:string):VisualObligation {
    if(!args.title?.trim() || !args.criteria?.length)fail(400,'visual_criteria_required','validation','Declare the visible outcome and at least one acceptance criterion.');
    const existing=this.list(run).find(v=>(stepId===undefined || v.stepId===stepId) && visualTargetKey(v.target)===visualTargetKey(target) && v.state!=='waived');
    if(existing){
      const criteria=[...new Set([...existing.criteria,...args.criteria])];
      const referenceRefs=[...existing.referenceRefs,...(args.referenceRefs ?? [])].filter((ref,i,all)=>all.findIndex(other=>sameRef(ref,other))===i);
      if(criteria.length>16 || referenceRefs.length>16)fail(400,'visual_criteria_limit','validation','Visual criteria and references must remain bounded.');
      if(criteria.length!==existing.criteria.length || referenceRefs.length!==existing.referenceRefs.length){existing.criteria=criteria;existing.referenceRefs=referenceRefs;existing.state='pending';this.save(run,existing);}
      return existing;
    }
    const refs=args.referenceRefs ?? run.run.frozenInputRefs.filter(ref=>this.store.get<Artifact>('artifact',refKey(ref))?.kind==='image');
    for(const ref of refs){const a=this.store.require<Artifact>('artifact',refKey(ref));if(a.projectId!==run.projectId || !a.mediaType.startsWith('image/'))fail(403,'visual_reference_invalid','auth','Visual references must be authorized images.');}
    const value:VisualObligation={obligationId:id(),conversationId:run.run.conversationId,runId:run.run.runId,...(stepId?{stepId}:{}),target,title:args.title,criteria:args.criteria,referenceRefs:refs,state:'pending',corrections:0,modelExecutionIds:[],reviews:[],updatedAt:now()};
    this.store.admit();this.save(run,value);return value;
  }
  requireDeclared(run:RunRecord,target:TargetAddress,stepId?:string,previewPreparation=false):void {
    const values=this.list(run).filter(v=>visualTargetKey(v.target)===visualTargetKey(target) && v.state!=='waived');
    if(!values.length)fail(409,'visual_declaration_required','validation','Before modeling, use aimo_visual_review action=declare with the current targetRef, visible outcomes, referenceRefs and criteria.');
    const executions=this.store.all<ExecutionRecord>('execution').filter(e=>e.submit.conversationId===run.run.conversationId);
    for(const v of values){
      if(!v.modelExecutionIds.length)continue;
      const lastChange=Math.max(...v.modelExecutionIds.map(executionId=>executions.findIndex(e=>e.submit.executionId===executionId)));
      const capture=executions.filter((e,index)=>(index>lastChange || index===lastChange && e.viewPreparation===true) && visualTargetKey(e.submit.target)===visualTargetKey(v.target) && e.snapshot.outcome==='succeeded' && e.snapshot.resultCompleteness==='complete'
        && e.snapshot.artifactRefs.some(ref=>this.store.get<Artifact>('artifact',refKey(ref))?.kind==='image')).at(-1);
      if(!previewPreparation && capture && !v.reviews.some(review=>review.captureExecutionId===capture.submit.executionId)){
        const preview=capture.snapshot.artifactRefs.find(ref=>this.store.get<Artifact>('artifact',refKey(ref))?.kind==='image')!;
        fail(409,'visual_observation_required','validation',`Before another model/view change, read preview ${preview.artifactId} version ${preview.version} and record aimo_visual_review with observation, differences and pass/revise/blocked. Do not adjust without recording what the image shows.`);
      }
    }
    // 🔴 这里**刻意没有修订次数上限**。原先是"设计修订最多三次"，而 2026-09-16 的真机 run
    // `e9fffc16` 三次全部耗在一个截图 API 缺陷上，最终 blocked、无交付——1058 个有效实体白建。
    // 计数器决定何时放弃，本身就是错的形状：它既不知道这一轮有没有真的改变什么，也不知道
    // 目标有没有更接近达成。取而代之的是目标导向的两个判据：
    //   1. 每一轮必须产生**可观察的变化**（review 里按 preview 内容哈希判定，见 review()）；
    //   2. 任务级的续跑与 deadline 上限仍然生效（workflow-recovery 的 attempts/stalls）。
    // 拿不到可信图像**不是**设计迭代，它是能力缺口：照实报告，而不是消耗什么预算。
    if(!previewPreparation && values.some(v=>v.state==='blocked' && !this.rhinoLaneOpen(v))){
      const exit=viewPreparationCapability(target);
      const uncapturable=values.some(v=>v.state==='blocked' && v.reviews.at(-1)?.acquisition==='no_capture_operation');
      const repair=uncapturable
        ? 'No capture operation is observed for this target, so the result cannot be inspected here: report the missing capture capability and the partial results instead of changing the model further.'
        : exit
        ? `Use the observed ${exit} to repair visibility, capture and read a fresh image, then submit aimo_visual_review with the remaining differences and nextAction before another change.`
        : 'This target has no trusted view-preparation operation yet, so display problems cannot be repaired through a controlled path here: report the acquisition problem and the missing capability instead of rebuilding geometry on the strength of an unusable image.';
      fail(409,'visual_review_blocked','execution','Visual evidence is blocked. '+repair+' Do not repeat aimo_complete or ask the user to bypass the guard.');
    }
  }
  changed(run:RunRecord,execution:ExecutionRecord,stepId?:string):void {
    // 可信只读查询（`changesVisualResult` 判为 false）在这里就返回：它既不扣设计修订，也不扣显示恢复。
    if(!execution.visualChange)return;
    const call=execution.submit.operationOrCode;
    const recovery=execution.viewPreparation ?? isTrustedViewPreparation(call);
    // GH 写入经 Rhino 输出绑定会改动那份 Rhino 文档，它上面已通过的画面同样作废。
    const keys=[visualTargetKey(execution.submit.target),boundRhinoVisualKey(execution.submit.target)].filter(Boolean);
    const affected=this.list(run).filter(v=>keys.includes(visualTargetKey(v.target)) && v.state!=='waived');
    // 受控 view-preparation 走**另一本账**，并且不管条目当前是不是 revise 都记一次：只在 revise
    // 时记的话，prepare→capture→prepare 这种不写 review 的循环永远扣不到预算（previewPreparation
    // 恰好绕过 visual_observation_required），等于没有上限。目标上没有视觉条目时不记：那时预算
    // 没有归属对象，扣了也只是噪声。
    for(const v of affected){
      if(v.modelExecutionIds.includes(execution.submit.executionId))continue;
      if (v.stepId === undefined && stepId !== undefined) v.stepId = stepId;
      // `corrections` 仍然累加，但它现在**只是可观察的计数**，不再是闸门：没有任何判定读它来
      // 决定停不停。保留是因为契约里有这个字段，且"改了几轮"对人和对轨迹都有意义。
      if(!recovery && v.state==='revise')v.corrections=Math.min(16,v.corrections+1);
      // Any related write invalidates a prior picture, including writes that later fail.
      v.state='pending';v.modelExecutionIds.push(execution.submit.executionId);this.save(run,v);
    }
  }
  review(run:RunRecord,args:VisualReviewRequest):VisualObligation {
    const v=this.list(run).find(v=>v.obligationId===args.obligationId);
    if(!v)fail(403,'visual_obligation_forbidden','auth','Review belongs to another task.');
    if(args.decision==='blocked' && !args.previewRef)return this.reviewUncapturable(run,v,args);
    if(!args.previewRef || !args.observation?.trim() || !args.decision || args.visible===undefined || args.framed===undefined || !args.differences)fail(400,'visual_review_incomplete','validation','Supply previewRef, observation, differences, decision, visible and framed.');
    if(args.decision==='pass' && (!args.visible || !args.framed || args.differences.length))fail(409,'visual_review_required','validation','Empty, cropped or materially different results cannot pass. Record revise or blocked and a concrete next action.');
    if(args.decision!=='pass' && !args.nextAction?.trim())fail(400,'visual_action_required','validation','Explain the adjustment or concrete blocker.');
    const reads=this.store.all<ReadReceipt>('visual_read').filter(r=>r.conversationId===run.run.conversationId);
    const read=reads.filter(r=>sameRef(r.ref,args.previewRef!)).at(-1);
    if(!read || v.referenceRefs.some(ref=>!reads.some(r=>sameRef(r.ref,ref))))fail(409,'visual_image_not_read','validation','Read the preview and each reference image with aimo_read_artifact before reviewing.');
    const artifact=this.store.require<Artifact>('artifact',refKey(args.previewRef));
    const capture=artifact.sourceExecutionId?this.store.get<ExecutionRecord>('execution',artifact.sourceExecutionId):undefined;
    if(artifact.projectId!==run.projectId || !artifact.mediaType.startsWith('image/') || artifact.availability!=='available' || !capture || capture.submit.conversationId!==run.run.conversationId
      || capture.snapshot.outcome!=='succeeded' || capture.snapshot.resultCompleteness!=='complete' || !capture.snapshot.artifactRefs.some(ref=>sameRef(ref,args.previewRef!))
      || visualTargetKey(capture.submit.target)!==visualTargetKey(v.target))fail(409,'visual_preview_invalid','validation','Use a successful current preview from this authorized target.');
    // 空白截图（宿主判定器 invalid_blank）是「采集受阻」的证据，不是设计结果：无论模型怎么填 visible/framed，
    // 都不能凭它通过（aimo-continuation-integrity 4.7）。未分类（旧宿主 unknown）不在此拦，仍须真的读过图。
    if(args.decision==='pass' && capture.result?.report?.captureValidity==='invalid_blank')fail(409,'visual_preview_blank','validation','This preview was classified blank by the host (background only). A blank capture cannot pass: record blocked or revise with the acquisition problem, prepare the view and capture again.');
    const executions=this.store.all<ExecutionRecord>('execution').filter(e=>e.submit.conversationId===run.run.conversationId);
    const captureIndex=executions.findIndex(e=>e.submit.executionId===capture.submit.executionId);
    if(args.decision!=='blocked' && (v.modelExecutionIds.length===0 || v.modelExecutionIds.some(executionId=>{
      const index=executions.findIndex(e=>e.submit.executionId===executionId);return index<0 || index>captureIndex || index===captureIndex && capture.viewPreparation!==true || executions[index]!.snapshot.outcome==='unknown';
    })))fail(409,'visual_preview_stale','validation','Capture a new preview after the latest model/view changes.');
    const target=capture.result?.report?.target ?? capture.submit.target;
    const m=target.kind==='host_handle'?target.metadata:target.kind==='host_selector'?target:null;
    const latest=executions.filter(e=>visualTargetKey(e.submit.target)===visualTargetKey(v.target)).at(-1);
    const lastTarget=latest?.result?.report?.target;const lm=lastTarget?.kind==='host_handle'?lastTarget.metadata:lastTarget?.kind==='host_selector'?lastTarget:null;
    if(args.decision!=='blocked' && m?.targetGeneration && lm?.targetGeneration && m.targetGeneration!==lm.targetGeneration)fail(409,'visual_preview_stale','validation','Observed target generation changed after the preview.');
    if(v.reviews.length>=16)fail(409,'visual_review_limit','validation','Visual review history reached its limit.');
    if(args.decision!=='blocked' && v.reviews.some(r=>!!r.previewRef && sameRef(r.previewRef,args.previewRef!)))fail(409,'visual_preview_reused','validation','This preview already has a review; do not count repeated inspection as progress.');

    // 目标导向的停止判据，替代原先的"最多三次修订"。
    //
    // 一个新的 artifactRef 不代表画面变了：同一个视口重拍一次就是新 ref。真正能机器校验的是
    // **内容**有没有变。若这一轮的 preview 与此前某一轮逐字节相同，说明上一次改动没有产生任何
    // 可观察的效果。一次可能是巧合（例如改动在视野外），**连续两次**就是空转，此时继续迭代不会
    // 让目标更近，应当如实报告而不是再试。
    //
    // 注意这不是预算：只要每一轮都真的改变了画面，迭代次数不受此处限制，由任务级的续跑与
    // deadline 上限承担。
    const unchangedFrom=v.reviews.find(r=>{
      const prior=r.previewRef?this.store.get<Artifact>('artifact',refKey(r.previewRef)):undefined;
      return prior?.contentHash && prior.contentHash===artifact.contentHash;
    });
    if(args.decision!=='blocked' && unchangedFrom && v.reviews.at(-1)?.unchangedFrom)
      fail(409,'visual_no_observable_change','execution',`This preview is byte-identical to review ${unchangedFrom.reviewId}, and the previous cycle already produced no observable change. Two consecutive changes moved nothing in the image: report what is blocking the result together with the partial work instead of adjusting again.`);
    v.reviews.push({reviewId:id(),runId:run.run.runId,previewRef:args.previewRef,captureExecutionId:capture.submit.executionId,readCallId:read.callId,observedAt:now(),observation:args.observation,differences:args.differences,decision:args.decision,visible:args.visible,framed:args.framed,...(unchangedFrom?{unchangedFrom:unchangedFrom.reviewId}:{}),...(args.nextAction?{nextAction:args.nextAction}:{}),modelExecutionIds:[...v.modelExecutionIds]});
    v.state=args.decision==='pass'?'passed':args.decision==='blocked'?'blocked':'revise';this.save(run,v);return v;
  }
  /**
   * D22: a blocked review without a preview. Without it, a target that cannot be captured at all left completion
   * failing with the repairable `visual_review_required` while the review demanded a preview that could not exist
   * (run 2b65b942). Accepted only with a next action and when the current catalog observes no capture operation for
   * the target; the item then counts as an acquisition blocker, so completion stops with `visual_evidence_blocked`.
   */
  private reviewUncapturable(run:RunRecord,v:VisualObligation,args:VisualReviewRequest):VisualObligation {
    if(!args.observation?.trim() || !args.nextAction?.trim())fail(400,'visual_review_incomplete','validation','A blocked review without previewRef needs observation and nextAction, and is accepted only when no capture operation is observed for the target.');
    const captures=this.captureOperations(v.target);
    if(!captures)fail(400,'visual_review_incomplete','validation','No complete current catalog is observed for this target, so a missing capture operation cannot be confirmed. Discover the target, then capture and read a preview and supply previewRef, or record blocked again if no capture operation is observed.');
    if(captures.length)fail(400,'visual_review_incomplete','validation',`This target observes ${captures.join(' and ')}: capture a preview with it, read it and supply previewRef, observation, differences, decision, visible and framed.`);
    if(v.reviews.length>=16)fail(409,'visual_review_limit','validation','Visual review history reached its limit.');
    v.reviews.push({reviewId:id(),runId:run.run.runId,observedAt:now(),observation:args.observation,differences:args.differences ?? [],decision:'blocked',visible:false,framed:false,acquisition:'no_capture_operation',nextAction:args.nextAction,modelExecutionIds:[...v.modelExecutionIds]});
    v.state='blocked';this.save(run,v);return v;
  }
  assertComplete(run:RunRecord, collect = false): import('@aimo/contracts').CompletionUnmet[] {
    const executions=this.store.all<ExecutionRecord>('execution').filter(e=>e.submit.conversationId===run.run.conversationId);
    const unfinished=this.list(run).filter(v=>!['passed','waived'].includes(v.state) && !this.supersededByRhino(run,v,executions));
    const unmet: import('@aimo/contracts').CompletionUnmet[] = unfinished.map(v => {
      const blocked = this.acquisitionBlocked(v);
      return { id: 'visual:' + v.obligationId, kind: 'visual', code: blocked ? 'visual_evidence_blocked' : 'visual_review_required',
        obligationId: v.obligationId, ...(v.stepId ? { stepId: v.stepId } : {}),
        message: blocked ? 'Visual evidence could not be acquired: the preview is not visible/framed or no capture operation is observed.' : 'Required visual review is incomplete.',
        next: { tool: 'aimo_visual_review', hint: blocked
          ? 'Report the acquisition blocker and partial results. For a bound Rhino output, bake and verify a current Rhino preview with prepare_viewport and capture_viewport.'
          : 'Inspect the differences, adjust as needed, capture/read a current preview and review.' } };
    });
    if (!collect && unmet.length) {
      const primary = unmet.find(item => item.code === 'visual_evidence_blocked') ?? unmet[0]!;
      fail(409, primary.code, primary.code === 'visual_evidence_blocked' ? 'execution' : 'validation', primary.message + ' ' + primary.next.hint);
    }
    return unmet;
  }
}
