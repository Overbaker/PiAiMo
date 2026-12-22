// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {canonicalJson} from '@aimo/contracts';
import type {ArtifactRef,ContinuationFact,Message,Run,TargetAddress,VisualObligation,WorkflowBlocker} from '@aimo/contracts';
import type {RunRecord,ExecutionRecord} from './records.js';
import {isContinuation} from './task-intent.js';
/** Continuing a task chosen on the canvas is an explicit continuation, whatever its wording; a branch starts afresh. */
export const continues=(r:RunRecord):boolean=>!!r.run.continuationOfRunId || r.run.lineage?.mode==='continue' || isContinuation(r.run.frozenInput.intent);
const sameScope=(r:RunRecord,current:RunRecord)=>r.principalId===current.principalId && r.projectId===current.projectId && r.run.conversationId===current.run.conversationId;
/** Runs admitted before explicit ancestry: same initiator/project/conversation only; a new substantive request starts a new chain. */
function inferredChain(runs: RunRecord[], current: RunRecord): RunRecord[] {
  const ordered=runs.filter(r=>sameScope(r,current) && r.run.acceptedAt<=current.run.acceptedAt).sort((a,b)=>a.run.acceptedAt.localeCompare(b.run.acceptedAt));
  if(!ordered.some(r=>r.run.runId===current.run.runId))ordered.push(current);
  let start=0;for(let i=0;i<ordered.length;i++)if(!isContinuation(ordered[i]!.run.frozenInput.intent))start=i;
  return ordered.slice(start);
}
/** Explicit ancestry (`continuationOfRunId`) wins; a legacy ancestor is inferred as before and never rewritten. */
export function continuationChain(runs: RunRecord[], current: RunRecord): RunRecord[] {
  if(!current.run.chainId)return inferredChain(runs,current);
  const byId=new Map(runs.map(r=>[r.run.runId,r])),chain=[current];
  for(let r=current;r.run.continuationOfRunId;){
    const prior=byId.get(r.run.continuationOfRunId);
    if(!prior || !sameScope(prior,current) || chain.includes(prior))break;
    if(!prior.run.chainId)return [...inferredChain(runs,prior),...chain];
    chain.unshift(prior);r=prior;
  }
  return chain;
}
/** 3.10: ancestry persisted at admission. A continuation continues the conversation's previous run. */
export function admissionAncestry(runs: RunRecord[], runId: string, intent: string, previous?: RunRecord): Pick<Run,'continuationOfRunId'|'chainId'|'ancestryInferred'> {
  if(!previous || !isContinuation(intent))return {chainId:runId};
  const inferred=!previous.run.chainId || previous.run.ancestryInferred===true;
  return {continuationOfRunId:previous.run.runId,chainId:previous.run.chainId ?? continuationChain(runs,previous)[0]!.run.runId,...(inferred?{ancestryInferred:true}:{})};
}
/** An explicit file request cannot be discharged by a text-only continuation. */
export function requestedModelFile(intent:string): '.3dm'|'.gh'|undefined {
  if(isNonvisualDiagnostic(intent))return;
  if(/^(?:请)?\s*(?:解释|讨论|分析|如何|是否)|[?？]/u.test(intent))return;
  // Keep the existing explicit Rhino-file rule; declining Rhino never removes a GH obligation.
  const save=/(?:保存|另存|导出|交付)[^。！？\n]{0,80}|(?:save|export|deliver)[^.!?\n]{0,100}/iu.exec(intent)?.[0];
  if(save && /模型|文件|可下载|\.3dm|file|model|download/iu.test(save) && /rhino|\.3dm/iu.test(save)
    && !/(?:不要|无需|不必)(?:保存|另存|导出|交付)/u.test(intent) && !declinesRhinoModelUpload(intent))return '.3dm';
  // A format mentioned in a menu/header, example or conditional offer is not a promised file.
  // Quoted file names remain usable; quoted delivery instructions are reference text.
  const text=intent.replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」/gu,quote=>/保存|另存|导出|交付|\b(?:save|export|deliver)\b/iu.test(quote)?' ':quote);
  for(const sentence of text.split(/[。！？；;\n]/u))for(const match of sentence.matchAll(/(?:保存|另存|导出|交付|\b(?:save|export|deliver)\b)[^，,。！？；;\n]{0,100}/giu)){
    const clause=match[0],prefix=sentence.slice(0,match.index);
    if(/(?:不要|无需|不必|不需要|禁止|不再|别|(?<!能|得)不|(?:do|must|should)\s+not|don't|never|no\s+need\s+to)\s*(?:再|again)?\s*$/iu.test(prefix))continue;
    if(/(?:如果|若|仅当|只有[^，,]{0,100}(?:才|生成|验证))|\b(?:if|when|unless)\b/iu.test(prefix))continue;
    if(/(?:^|[，,:：])\s*(?:示例|例如|比如|for example|e\.g\.)/iu.test(prefix))continue;
    if(/(?:可以|可选择)\s*$|\b(?:may|can)\s*$/iu.test(prefix) || /可选|任选|或者|或|如果|仅当|\b(?:or|optional|if|when|unless)\b/iu.test(clause)
      || /(?:截图|png|程序|代码|gh|grasshopper)\s*\/|\/\s*(?:截图|png|程序|代码|gh|grasshopper)/iu.test(clause))continue;
    if(/(?:grasshopper|\bgh\b)\s*(?:(?:参数化|可编辑|parametric|editable)的?\s*)?(?:文件|定义|模型|file|definition|model)|\.gh\b/iu.test(clause))return '.gh';
  }
  return;
}

/** Direct user delivery choices only; this does not grant host or artifact authority. */
export function declinesRhinoModelUpload(intent:string):boolean {
  // Quoted examples are reference text, not a delivery instruction.
  const text=intent.replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」/gu,'');
  const format='(?:\\.?3dm(?:模型|文件)?|rhino(?:模型|文件)?|整个模型|完整模型)';
  const deny=new RegExp('(?:不要|无需|不需要|不必|禁止)\\s*(?:再)?\\s*(?:上传|传输|导出|交付)\\s*(?:整个|完整|全量)?\\s*'+format,'giu');
  const allow=new RegExp('(?:^|[，。；;!\\n]|但是|但)\\s*(?:请|现在|允许|需要|可以)\\s*(?:上传|传输|导出|交付)\\s*(?:整个|完整|全量)?\\s*'+format,'giu');
  const denies=[...text.matchAll(deny),...text.matchAll(/(?:do\s+not|don't|never|no)\s+(?:upload|transfer|export|deliver)(?:ing)?\s+(?:(?:the|a|an|full|whole|entire)\s+)*(?:\.?3dm|rhino)(?:\s+(?:model|file))?/giu)];
  const allows=[...text.matchAll(allow),...text.matchAll(/(?:^|[.;,\n]|but)\s*(?:please\s+|now\s+)(?:upload|transfer|export|deliver)\s+(?:(?:the|a|an|full|whole|entire)\s+)*(?:\.?3dm|rhino)(?:\s+(?:model|file))?/giu)];
  return denies.length>0 && Math.max(...denies.map(m=>m.index!))>Math.max(-1,...allows.map(m=>m.index!));
}

/** A prohibition alone does not promise a replacement artifact. */
export function requestsLightweightDelivery(intent:string):boolean {
  const text=intent.replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」/gu,'')
    .replace(/(?:不要|无需|不需要|不必|禁止)(?:提供|交付|输出|给我)[^，。；！？\n]*|(?:do\s+not|don't|never)\s+(?:deliver|provide|return)[^,.;!?\n]*/giu,'');
  return declinesRhinoModelUpload(intent) && /(?:提供|交付|输出|给我|需要)[^。！？\n]{0,60}(?:截图|轻量文件|参数程序|\bgh\b)|(?:deliver|provide|return)[^.!?\n]{0,80}(?:screenshots?|lightweight files?|parameter programs?|\bgh\b)/iu.test(text);
}

/**
 * Serialized projection target (design D5). No tokenizer ships with the repository, so the bound is conservative for
 * identifier-heavy JSON (UUIDs tokenize far worse than prose): 2.5 ASCII characters per token, any other character 1 token.
 */
// Reserve room within the 20k provider-input budget for the skill list, preflight and message envelope.
export const PROJECTION_TOKEN_LIMIT=14_000;
export function estimateTokens(text:string):number { let ascii=0,other=0;for(let i=0;i<text.length;i++)if(text.charCodeAt(i)<128)ascii++;else other++;return Math.ceil(ascii/2.5)+other; }
type Effects={counts:Record<string,number|boolean>;ids?:Record<string,string[]>}|'unknown';
/** One unresolved execution fact. Identity and state are never truncated; details are referenced by executionId. */
export interface ProjectedFact { executionId:string; originRunId:string; state:ContinuationFact['state']; outcome:ContinuationFact['outcome']; completeness:string; code:string; stepId?:string; operation?:string; target:TargetAddress|string; effects?:Effects; message?:string }
export interface ProjectedArtifact { ref:ArtifactRef; originRunId:string; source:'result'|'candidate' }
export interface ContinuationProjection {
  schema:'aimo/continuation-projection/v1'; runId:string; chainId:string; continuationOfRunId:string|null;
  originalIntent:string; visualVerificationRequired:boolean; requiredModelFile:'.3dm'|'.gh'|null;
  facts:ProjectedFact[]; targets?:Record<string,string>; acceptedArtifacts:ProjectedArtifact[];
  obligations:{originalIntent:string; originRunId:string; requiredModelFile:'.3dm'|'.gh'|null; visualVerificationRequired:boolean; ghParametric:boolean; newDocuments:string[]; visual:{obligationId:string; originRunId:string; title:string; state:string; criteria?:string[]}[]};
  /** Message ids of each earlier run; at the most compact level the first/last ids plus the paginated index (aimo_read_history runId + cursor). */
  priorRuns:{runId:string; outcome:string|null; intent:string; messageIds:string[]; messageCount:number; messageIndex?:string}[];
  priorExecutions?:unknown[];
  budget:{estimatedTokens:number; limit:number; detailLevel:number; exceeded:boolean};
  guidance:string;
}
export interface ProjectionInput { blockers?:WorkflowBlocker[]; candidates?:ProjectedArtifact[]; visual?:(VisualObligation & {originRunId?:string})[]; history?:Message[]; limit?:number }
/** The target's full identity (device/host/kind/scope/document/component) in one string; never dropped. */
export const compactTarget=(t:TargetAddress):string=>{const m=t.kind==='host_handle'?t.metadata:t.kind==='host_selector'?t:null;
  return m?['device:'+t.deviceId,'host:'+m.hostInstanceId,m.targetKind,m.scope,...('documentId' in m && m.documentId?['document:'+m.documentId]:[]),...('componentId' in m && m.componentId?['component:'+m.componentId]:[])].join('/'):'device:'+t.deviceId+'/'+t.kind;};
function effectsOf(e:ExecutionRecord|undefined):Effects {
  const x=e?.result?.report?.effects as Record<string,unknown>|null|undefined;if(!x)return 'unknown';
  const counts:Record<string,number|boolean>={},ids:Record<string,string[]>={};
  for(const [k,v] of Object.entries(x))if(typeof v==='number'||typeof v==='boolean')counts[k]=v;else if(Array.isArray(v))ids[k]=v.filter((i):i is string=>typeof i==='string');
  return Object.keys(ids).length?{counts,ids}:{counts};
}
/**
 * 3.11: the continuation's compact projection. `facts` lists every unresolved execution fact of the earlier chain runs;
 * detail degrades level by level (history, effect IDs, targets/messages, then everything but identity and state) until the
 * serialized projection fits the budget. Identities are never dropped, so a very long chain may still exceed it (`budget.exceeded`).
 */
export function continuationProjection(runs:RunRecord[],executions:ExecutionRecord[],current:RunRecord,input:ProjectionInput={}):ContinuationProjection {
  const chain=continuationChain(runs,current),ids=new Set(chain.map(r=>r.run.runId)),head=chain[0]!,intent=head.run.frozenInput.intent,limit=input.limit??PROJECTION_TOKEN_LIMIT;
  const scoped=executions.filter(e=>ids.has(e.submit.runId) && e.submit.runId!==current.run.runId && e.submit.projectId===current.projectId && e.submit.conversationId===current.run.conversationId);
  const byId=new Map(scoped.map(e=>[e.submit.executionId,e])),seen=new Set<string>();
  const unresolved=(input.blockers??[]).filter(b=>b.state!=='resolved' && !!b.executionId && ids.has(b.runId) && b.runId!==current.run.runId && byId.has(b.executionId) && !seen.has(b.executionId) && !!seen.add(b.executionId));
  const operation=(e:ExecutionRecord)=>e.submit.operationOrCode.kind==='operation'?e.submit.operationOrCode.name:e.submit.operationOrCode.kind;
  const fact=(b:WorkflowBlocker,level:number):ProjectedFact=>{
    const e=byId.get(b.executionId!)!,effects=effectsOf(e);
    return {executionId:b.executionId!,originRunId:b.runId,state:b.state as ProjectedFact['state'],outcome:e.snapshot.outcome,completeness:e.snapshot.resultCompleteness,code:b.code,
      target:level<3?e.submit.target:targetKey(compactTarget(e.submit.target)),
      ...(level<4?{operation:operation(e),effects:effects==='unknown' || level<2?effects:{counts:effects.counts},...(b.stepId?{stepId:b.stepId}:{}),...(level<3?{message:b.message}:{})}:{})};
  };
  const artifacts=new Map<string,ProjectedArtifact>();
  for(const r of chain)if(r.run.runId!==current.run.runId)for(const ref of r.run.artifactRefs??[])artifacts.set(ref.artifactId+':'+ref.version,{ref:{artifactId:ref.artifactId,version:ref.version},originRunId:r.run.runId,source:'result'});
  for(const c of input.candidates??[])if(ids.has(c.originRunId) && c.originRunId!==current.run.runId)artifacts.set(c.ref.artifactId+':'+c.ref.version,{ref:{artifactId:c.ref.artifactId,version:c.ref.version},originRunId:c.originRunId,source:'candidate'});
  const file=requestedModelFile(intent)??null,visualRequired=!isNonvisualDiagnostic(intent);
  const visual=(input.visual??[]).filter(v=>!['passed','waived'].includes(v.state));
  const priorRuns=chain.filter(r=>r.run.runId!==current.run.runId).map(r=>{const messages=(input.history??[]).filter(m=>m.runId===r.run.runId && (m.role==='user'||m.role==='assistant'));
    return {runId:r.run.runId,outcome:r.run.outcome??null,intent:r.run.frozenInput.intent,messageIds:messages.map(m=>m.messageId),messageCount:messages.length};});
  // Compact levels intern each full target identity once (`targets`), facts name it by key; nothing of the identity is dropped.
  let targets:Record<string,string>={},keys=new Map<string,string>();
  const targetKey=(identity:string)=>{let key=keys.get(identity);if(!key){key='T'+keys.size;keys.set(identity,key);targets[key]=identity;}return key;};
  const build=(level:number):ContinuationProjection=>{targets={};keys=new Map();const facts=unresolved.map(b=>fact(b,level));return {schema:'aimo/continuation-projection/v1',runId:current.run.runId,chainId:current.run.chainId??head.run.runId,continuationOfRunId:current.run.continuationOfRunId??null,
    originalIntent:level<3?intent:intent.slice(0,2000),visualVerificationRequired:visualRequired,requiredModelFile:file,
    facts,...(level<3?{}:{targets}),acceptedArtifacts:[...artifacts.values()],
    obligations:{originalIntent:level<3?intent:intent.slice(0,2000),originRunId:head.run.runId,requiredModelFile:file,visualVerificationRequired:visualRequired,
      ghParametric:chain.some(r=>r.taskIntent?.ghParametric===true),newDocuments:[...new Set(chain.flatMap(r=>r.taskIntent?.newDocuments??[]))],
      visual:visual.map(v=>({obligationId:v.obligationId,originRunId:v.originRunId??v.runId,title:v.title,state:v.state,...(level<2?{criteria:v.criteria}:{})}))},
    // Earlier messages stay in the original transcript; they are listed by id (first and last when trimmed).
    priorRuns:priorRuns.map(p=>({...p,intent:level<1?p.intent:p.intent.slice(0,level<3?500:120),messageIds:level<4?p.messageIds:[...new Set([p.messageIds[0],p.messageIds.at(-1)].filter((m):m is string=>!!m))],...(level<4?{}:{messageIndex:'aimo_read_history runId='+p.runId+' cursor=0'})})),
    ...(level<1?{priorExecutions:scoped.slice(-32).map(e=>({operation:operation(e),...e.snapshot,sourceEvidence:e.result?.sourceEvidence??null}))}:{}),
    budget:{estimatedTokens:0,limit,detailLevel:level,exceeded:false},
    guidance:'This projection was fixed when this run started and is never rewritten; later changes of these facts arrive as aimo.continuation-update messages. facts lists every unresolved execution of the earlier runs with its origin run; they inform, they never block new work. Read a fact\'s full result with aimo_reconcile(executionId) instead of repeating it; reconcile unknown originals before redoing a write on the same document. acceptedArtifacts remain readable without a new working-set confirmation. Earlier messages are kept in the conversation transcript: read them by messageId, or page the message index of a run by runId and cursor, with aimo_read_history. Keep the original delivery obligations. A suppressed, acknowledged cancellation with complete results did not dispatch; use a new controlled execution for the remaining work. Never repeat completed modeling merely to recover a file. If visualVerificationRequired is false, verify diagnostic output without reframing or appearance acceptance; prior erroneous visual obligations remain historical. When present, targets maps each fact target key to its full device/host/document identity.'};};
  let projection=build(0);
  for(let level=0;level<=4;level++){
    projection=build(level);
    const tokens=estimateTokens(serializeProjection(projection));
    projection.budget={estimatedTokens:tokens,limit,detailLevel:level,exceeded:tokens>limit};
    if(!projection.budget.exceeded)break;
  }
  return projection;
}
export const serializeProjection=(projection:ContinuationProjection):string=>canonicalJson(projection);
/** The public, frozen fact list of a continuation run (Run.continuationFacts). */
export const continuationFacts=(projection:ContinuationProjection):ContinuationFact[]=>projection.facts.map(f=>({executionId:f.executionId,originRunId:f.originRunId,state:f.state,outcome:f.outcome,code:f.code}));
/** Compatibility entry: the projection without store-derived facts. */
export function continuationEvidence(runs:RunRecord[],executions:ExecutionRecord[],current:RunRecord,input:ProjectionInput={}):ContinuationProjection { return continuationProjection(runs,executions,current,input); }

/** User-scoped diagnostics do not promise a model appearance deliverable. This grants no execution authority. */
export function isNonvisualDiagnostic(intent:string):boolean {
  const only=/^(?:请)?(?:只|仅)(?:做|进行)?(?:输出通道|打印|诊断|日志|元数据|只读检查)|^only\s+(?:inspect metadata|diagnose|print|test (?:logging|output|metadata))/iu.test(intent.trim());
  const unchanged=/保持(?:几何|模型|视图)不变|(?:不|不要|禁止)(?:修改|改变)(?:几何|模型|视图)|without\s+(?:changing|modifying)\s+(?:geometry|model|view)/iu.test(intent);
  if(!only || !unchanged)return false;
  const positive=intent.replace(/(?:不|未|不要|禁止|无需|不必)(?:新增|删除|改变|修改|创建|生成|建模)/gu,'').replace(/without\s+(?:changing|modifying)\s+(?:geometry|model|view)/giu,'').replace(/"(?:[^"\\]|\\.)*"/g,'');
  return !/新增|创建|生成|建模|改造|重建|替换|修改|\b(?:build|create|generate|modify)\b/iu.test(positive);
}
