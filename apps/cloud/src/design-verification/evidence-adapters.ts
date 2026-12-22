// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readHostHumanReviewReceipt } from './host-human-review.js';
import { readHumanReviewReceipt } from './human-review.js';
import { readFileSync } from 'node:fs';
import { parseJson, type DesignAnchorObservation, type DesignBasisScope, type DesignCriterion, type GhAnchorRecord, type TargetAddress, type VisualObligation, type ArtifactRef } from '@aimo/contracts';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { Actor } from '../auth.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { parseHostWrite } from '../design-workflows/gh-anchors.js';
import type { ProjectResource } from '../design-workflows/model.js';
import { designEvaluationFingerprint, type AuthorizedDesignEvidence } from './model.js';
import type { DesignEvidenceSnapshot } from './evidence-snapshot.js';
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const metadata=(t:TargetAddress)=>t.kind==='host_handle'?t.metadata:t.kind==='host_selector'?t:undefined;
function documentMatches(target:TargetAddress, resource:Pick<ProjectResource,'liveDocument'>):boolean {
  const m=metadata(target),d=resource.liveDocument;
  return !!d&&!!m&&'documentId' in m&&m.documentId===d.documentId&&target.deviceId===d.deviceId&&m.hostInstanceId===d.hostInstanceId;
}
function trustedExecution(e:ExecutionRecord):boolean {
  return e.sent && e.result?.snapshot.outcome==='succeeded' && e.result.snapshot.resultCompleteness==='complete' && ['router_response','router_query'].includes(e.result.sourceEvidence) && e.result.report?.success===true && e.result.report.status==='succeeded';
}
const captureCache=new WeakMap<AiMoSessionService,Map<string,Record<string,unknown>>>();
function payloadFor(sessions:AiMoSessionService,actor:Actor,projectId:string,e:ExecutionRecord):Record<string,unknown>|undefined {
  const ref=e.result?.report?.dataArtifactRef;if(!ref)return;
  try{
    const artifact=sessions.artifacts.authorize(actor,ref);
    if(artifact.projectId!==projectId||artifact.sourceExecutionId!==e.submit.executionId||artifact.sourceRunId!==e.submit.runId||artifact.availability!=='available'||artifact.size>524288)return;
    let cache=captureCache.get(sessions);if(!cache){cache=new Map();captureCache.set(sessions,cache);}
    const key=ref.artifactId+':'+ref.version;const cached=cache.get(key);if(cached)return cached;
    const value=parseJson<unknown>(readFileSync(sessions.artifacts.path(ref),'utf8'));
    if(!object(value))return;
    if(cache.size>=128)cache.delete(cache.keys().next().value!);cache.set(key,value);return value;
  }catch{return;}
}
function inputCovers(sessions:AiMoSessionService,actor:Actor,e:ExecutionRecord,c:DesignCriterion,projectId:string):boolean {
  return c.targets.every(t=>{
    if(t.projectId!==projectId)return false;
    if(t.liveDocument)return documentMatches(e.submit.target,{liveDocument:t.liveDocument});
    const canonical=/^artifact:(.+)@(\d+)$/.exec(t.version);
    const resource=canonical?undefined:sessions.store.get<ProjectResource>('design_resource',t.resourceId);
    if(resource?.projectId===projectId&&resource.liveDocument)return documentMatches(e.submit.target,resource);
    const ref=canonical?{artifactId:canonical[1]!,version:Number(canonical[2])}:resource?.projectId===projectId?resource.artifactRef:undefined;
    if(!ref||![String(ref.version),`artifact:${ref.artifactId}@${ref.version}`].includes(t.version)||!e.submit.inputBindings.some(b=>b.artifactRef.artifactId===ref.artifactId&&b.artifactRef.version===ref.version))return false;
    try{const artifact=sessions.artifacts.authorize(actor,ref);return artifact.projectId===projectId&&artifact.availability==='available';}catch{return false;}
  });
}
function historicalAnchor(sessions:AiMoSessionService,actor:Actor,projectId:string,target:DesignCriterion['targets'][number]):GhAnchorRecord|undefined {
  if(!target.anchorId)return;
  const current=sessions.store.get<GhAnchorRecord>('design_gh_anchor',target.anchorId);
  if(current&&(current.projectId!==projectId||current.resourceId!==target.resourceId))return;
  if(current&&String(current.revision)===target.bindingRevision&&(!target.liveDocument||JSON.stringify(current.liveDocument)===JSON.stringify(target.liveDocument)))return current;
  const liveDocument=target.liveDocument??current?.liveDocument;if(!liveDocument)return;
  for(const execution of sessions.store.all<ExecutionRecord>('execution')){
    const consumed=sessions.store.get<{projectId:string;anchorId:string;revision:number}>('design_gh_anchor_execution',execution.submit.executionId);
    const call=execution.submit.operationOrCode;
    if(consumed?.projectId!==projectId||consumed.anchorId!==target.anchorId||String(consumed.revision)!==target.bindingRevision||call.kind!=='operation'||!['gh_anchor_set','gh_anchor_rebind'].includes(call.name)||call.version!=='1.0.0'||execution.submit.projectId!==projectId||!trustedExecution(execution))continue;
    const payload=payloadFor(sessions,actor,projectId,execution);if(!payload)continue;
    try{const host=parseHostWrite(payload);if(host.accepted&&host.anchor&&host.documentId===liveDocument.documentId&&documentMatches(execution.submit.target,{liveDocument}))return {anchorId:target.anchorId!,projectId,resourceId:target.resourceId,liveDocument,name:host.name,...host.anchor,revision:consumed.revision,documentGeneration:host.currentGeneration,sourceExecutionId:execution.submit.executionId,updatedAt:execution.finishedAt??current?.updatedAt??''};}catch{/* Missing/corrupt history stays unavailable. */}
  }
  return;
}
/** Bind the frozen definition to host-attested observation versions, retaining the accepted object identities. */
function observedCriterion(sessions:AiMoSessionService,e:ExecutionRecord,accepted:DesignCriterion,data?:Record<string,unknown>):DesignCriterion|undefined {
  const call=e.submit.operationOrCode, steps=call.kind==='sequence'?call.steps:[call];
  const readOnly=steps.length>0 && steps.every((_,i)=>e.readOnlySteps?.includes(i));
  const knownAnchor=call.kind==='operation' && call.name==='gh_anchor_resolve' && call.version==='1.0.0';
  const reported=metadata(e.result?.report?.target ?? e.submit.target);
  const generation=knownAnchor ? data?.CurrentGeneration : readOnly ? reported?.targetGeneration : undefined;
  const targets=accepted.targets.map(target=>{
    if(target.version.startsWith('artifact:'))return target;
    const resource=target.liveDocument?{liveDocument:target.liveDocument}:sessions.store.get<ProjectResource>('design_resource',target.resourceId);
    if(!resource?.liveDocument)return target;
    if(!documentMatches(e.submit.target,resource)||typeof generation!=='number'||!Number.isSafeInteger(generation)||generation<=0)return undefined;
    return {...target,version:`generation:${generation}`};
  });
  if(targets.some(t=>!t))return undefined;
  return {...accepted,targets:targets as DesignCriterion['targets']};
}
/** Read existing authorized receipts only. This function cannot dispatch, acquire, rebind or write. */
export function collectDesignEvidence(sessions:AiMoSessionService,actor:Actor,projectId:string,criterion:DesignCriterion,scope:DesignBasisScope,now:Date,snapshot?:DesignEvidenceSnapshot):{evidence:AuthorizedDesignEvidence[];anchors:DesignAnchorObservation[]} {
  sessions.auth.authorize(actor,projectId);
  if(scope.projectId!==projectId)return {evidence:[],anchors:[]};
  if(snapshot){snapshot.assertScope(sessions,actor,projectId,scope);sessions=snapshot.sessions;}
  const evidence:AuthorizedDesignEvidence[]=[],anchors:DesignAnchorObservation[]=[];
  const executions=(snapshot?snapshot.forCriterion(criterion.criterionId):sessions.store.all<ExecutionRecord>('execution')).filter(e=>e.submit.projectId===projectId&&trustedExecution(e));
  for(const execution of executions){
    const run=sessions.store.get<RunRecord>('run',execution.submit.runId);
    const basis=run?.run.frozenInput.designBasis;
    if(!run||run.projectId!==projectId||!basis||basis.scope.projectId!==projectId||basis.scope.directionId!==scope.directionId)continue;
    const frozen=basis.criteria.find(c=>c.criterionId===criterion.criterionId);
    const data=payloadFor(sessions,actor,projectId,execution);
    const accepted=frozen?observedCriterion(sessions,execution,frozen,data):undefined;
    if(!accepted||!inputCovers(sessions,actor,execution,accepted,projectId))continue;
    const observedAt=execution.finishedAt;
    if(!observedAt||!Number.isFinite(Date.parse(observedAt)))continue;
    const live=accepted.targets.some(t=>!!t.liveDocument||t.version.startsWith('generation:'));
    const base:AuthorizedDesignEvidence={admitted:true,criterion:accepted,evidenceRef:'execution:'+execution.submit.executionId,dependencyFingerprint:designEvaluationFingerprint(basis.scope,accepted),observedAt,...(live?{freshUntil:new Date(Date.parse(observedAt)+30_000).toISOString()}:{} )};
    if(accepted.method.kind==='numeric'&&Array.isArray(data?.designMeasurements)){
      const rows=data.designMeasurements;
      if(rows.length>1000||!rows.every(r=>object(r)&&typeof r.metric==='string'&&typeof r.unit==='string'&&typeof r.value==='number'&&Number.isFinite(r.value)&&typeof r.resourceId==='string'&&typeof r.version==='string'))continue;
      evidence.push({...base,measurements:(rows as NonNullable<AuthorizedDesignEvidence['measurements']>).map(row=>{const t=accepted.targets.find(t=>t.resourceId===row.resourceId);return t?{...row,version:t.version}:row;})});
    }
    const call=execution.submit.operationOrCode;
    if(call.kind==='operation'&&call.name==='gh_get_wire_graph'&&call.version==='1.0.0'&&data&&accepted.method.kind==='wire'&&accepted.method.acceptanceMethod==='wire-connections') {
      const required=accepted.method.connections;
      if(!required?.length||data.Source!=='LiveDocument'||data.Truncated!==false||!Array.isArray(data.Objects)||!Array.isArray(data.Wires)||data.TotalObjectCount!==data.Objects.length||data.TotalWireCount!==data.Wires.length||!Array.isArray(data.UnavailableFields)||data.UnavailableFields.length)continue;
      const byAnchor=new Map<string,GhAnchorRecord>();
      for(const target of accepted.targets){const anchor=historicalAnchor(sessions,actor,projectId,target);if(anchor&&anchor.projectId===projectId&&anchor.resourceId===target.resourceId&&String(anchor.revision)===target.bindingRevision)byAnchor.set(anchor.anchorId,anchor);}
      const connections=required.map(pair=>({from:byAnchor.get(pair.from.anchorId),to:byAnchor.get(pair.to.anchorId),pair}));
      if(connections.some(c=>!c.from||!c.to))continue;
      const objects=data.Objects;const wires=data.Wires;
      if(!objects.every(o=>object(o)&&typeof o.Id==='string')||!wires.every(w=>object(w)&&object(w.From)&&object(w.To)&&typeof w.From.ObjectId==='string'&&typeof w.To.ObjectId==='string'&&typeof w.From.PortName==='string'&&typeof w.To.PortName==='string'))continue;
      const ids=new Set(objects.map(o=>(o as Record<string,unknown>).Id));
      const matches=connections.every(c=>ids.has(c.from!.instanceGuid)&&ids.has(c.to!.instanceGuid)&&wires.some(w=>{const edge=w as {From:{ObjectId:string;PortName:string};To:{ObjectId:string;PortName:string}};return edge.From.ObjectId===c.from!.instanceGuid&&edge.To.ObjectId===c.to!.instanceGuid&&edge.From.PortName===c.pair.from.portName&&edge.To.PortName===c.pair.to.portName;}));
      evidence.push({...base,fact:{accepted:matches,acceptanceMethod:'wire-connections',complete:true}});
    }
    if(call.kind!=='operation'||call.name!=='gh_anchor_resolve'||!data||accepted.targets.length!==1)continue;
    const target=accepted.targets[0]!;
    const anchor=historicalAnchor(sessions,actor,projectId,target);
    const m=metadata(execution.submit.target);
    if(!anchor||anchor.projectId!==projectId||anchor.resourceId!==target.resourceId||!m||!('documentId' in m)||data.DocumentId!==m.documentId||data.Name!==anchor.name||String(anchor.revision)!==target.bindingRevision)continue;
    const status=data.Status;
    if(!['found','candidates','rebind_proposed','anchor_not_found'].includes(String(status)))continue;
    const generation=data.CurrentGeneration;
    if(typeof generation!=='number'||!Number.isSafeInteger(generation)||generation<=0)continue;
    const obj=object(data.Object)?data.Object:undefined;
    if(status==='found'&&obj?.InstanceGuid!==anchor.instanceGuid)continue;
    const currentTarget=criterion.targets.find(t=>t.resourceId===target.resourceId&&t.anchorId===target.anchorId);
    const freshness=currentTarget?.version==='unavailable'||currentTarget?.bindingRevision==='unavailable'?'unavailable':currentTarget?.version!==target.version||currentTarget?.bindingRevision!==target.bindingRevision||base.freshUntil&&Date.parse(base.freshUntil)<=now.getTime()?'stale':'current';
    anchors.push({target,resolution:status as DesignAnchorObservation['resolution'],freshness,observedAt,generation:String(generation)});
    if(accepted.method.kind==='object'&&accepted.method.acceptanceMethod==='exists'&&(status==='found'||status==='anchor_not_found'))evidence.push({...base,fact:{accepted:status==='found',acceptanceMethod:'exists',complete:true}});
    if(accepted.method.kind==='wire'&&accepted.method.acceptanceMethod.startsWith('wire-signature:')&&status==='found'&&typeof obj?.WireSignature==='string')evidence.push({...base,fact:{accepted:obj.WireSignature===accepted.method.acceptanceMethod.slice('wire-signature:'.length),acceptanceMethod:accepted.method.acceptanceMethod,complete:true}});
  }
  // Existing ledger is the sole review authority; arbitrary reviewer names in source files never enter here.
  if(criterion.method.kind==='review'&&criterion.method.acceptanceMethod==='visual-review'){
    const obligation=sessions.store.get<VisualObligation>('visual_obligation',criterion.method.obligationId);
    if(obligation&&['passed','revise'].includes(obligation.state)){
      const review=obligation.reviews.at(-1);
      const run=review?sessions.store.get<RunRecord>('run',review.runId):undefined;
      const basis=run?.run.frozenInput.designBasis;
      const frozen=basis?.criteria.find(c=>c.criterionId===criterion.criterionId);
      const capture=review?.captureExecutionId?sessions.store.get<ExecutionRecord>('execution',review.captureExecutionId):undefined;
      const accepted=capture&&frozen?observedCriterion(sessions,capture,frozen):undefined;
      if(review&&run?.projectId===projectId&&basis?.scope.projectId===projectId&&basis.scope.directionId===scope.directionId&&accepted?.method.kind==='review'&&accepted.method.obligationId===obligation.obligationId&&capture&&trustedExecution(capture)&&inputCovers(sessions,actor,capture,accepted,projectId)&&review.previewRef&&review.decision!=='blocked'){
        const same=(a:ArtifactRef,b:ArtifactRef)=>a.artifactId===b.artifactId&&a.version===b.version;
        const reads=sessions.store.all<{conversationId:string;ref:ArtifactRef;callId:string}>('visual_read').filter(r=>r.conversationId===run.run.conversationId);
        const read=reads.some(r=>r.callId===review.readCallId&&same(r.ref,review.previewRef!));
        try{
          const preview=sessions.artifacts.authorize(actor,review.previewRef);
          if(read&&obligation.referenceRefs.every(ref=>reads.some(r=>same(r.ref,ref)))&&preview.projectId===projectId&&preview.sourceExecutionId===capture.submit.executionId&&preview.mediaType.startsWith('image/')&&capture.result?.report?.captureValidity!=='invalid_blank'&&capture.snapshot.artifactRefs.some(r=>same(r,review.previewRef!))){
            evidence.push({admitted:true,criterion:accepted,evidenceRef:'visual-review:'+review.reviewId,dependencyFingerprint:designEvaluationFingerprint(basis.scope,accepted),observedAt:review.observedAt,...(accepted.targets.some(t=>!!t.liveDocument||t.version.startsWith('generation:'))?{freshUntil:new Date(Date.parse(review.observedAt)+30_000).toISOString()}:{}),review:{accepted:review.decision==='pass'&&review.visible&&review.framed&&!review.differences.length,acceptanceMethod:'visual-review',obligationId:obligation.obligationId}});
          }
        }catch{/* Unauthorized/missing immutable source is unavailable, never a pass. */}
      }
    }
  }
  if(criterion.method.kind==='review'&&criterion.method.acceptanceMethod==='human-review'){
    const reviewMethod=criterion.method;
    const sources=[...sessions.store.all<import('../records.js').InputAnswerRecord>('input_answer').map(answer=>({reference:'input-answer:'+answer.runId+':'+answer.inputRequestId+'#'+reviewMethod.obligationId,receipt:readHumanReviewReceipt(sessions,actor,projectId,answer.runId+':'+answer.inputRequestId+'#'+reviewMethod.obligationId)})),
      ...sessions.store.all<import('../host/question-service.js').HostQuestionRecord>('host_question').map(question=>({reference:'host-question:'+(question.designReviewScope?.runId??'')+':'+question.requestId+'#'+reviewMethod.obligationId,receipt:readHostHumanReviewReceipt(sessions,actor,projectId,(question.designReviewScope?.runId??'')+':'+question.requestId+'#'+reviewMethod.obligationId)}))];
    for(const source of sources){
      const receipt=source.receipt;
      if(!receipt||receipt.questionId!==criterion.method.obligationId)continue;
      const run=sessions.store.get<RunRecord>('run',receipt.runId);const basis=run?.run.frozenInput.designBasis;
      const frozen=basis?.criteria.find(c=>c.criterionId===criterion.criterionId&&c.definitionDigest===receipt.binding.definitionDigest);
      const accepted=frozen&&receipt.binding.artifactRefs?.length===frozen.targets.length?{...frozen,targets:frozen.targets.map((target,index)=>{const ref=receipt.binding.artifactRefs![index]!;return {...target,version:`artifact:${ref.artifactId}@${ref.version}`};}) as DesignCriterion['targets']}:undefined;
      if(!basis||basis.scope.directionId!==scope.directionId||!accepted)continue;
      // Only immutable pinned artifacts were admitted by bindHumanReviewQuestions; no live TTL is invented here.
      evidence.push({admitted:true,criterion:accepted,evidenceRef:source.reference,dependencyFingerprint:designEvaluationFingerprint(basis.scope,accepted),observedAt:receipt.acceptedAt,review:{accepted:receipt.decision==='pass',acceptanceMethod:'human-review',obligationId:receipt.questionId}});
    }
  }
  return {evidence,anchors};
}
