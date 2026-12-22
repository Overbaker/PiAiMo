// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesignCriterion } from '@aimo/contracts';
import type { AiMoSessionService } from '../src/sessions.js';
import { collectDesignEvidence } from '../src/design-verification/evidence-adapters.js';
import { evaluateDesignCriterion } from '../src/design-verification/evaluate.js';
const scope={projectId:'p',sourceDigest:'s'};
const actor={kind:'user' as const,principalId:'u'};
const criterion:DesignCriterion={criterionId:'far',requirementId:'density',importance:'required',targets:[{projectId:'p',resourceId:'model',version:'1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'d',source:{path:'openspec/specs/density/spec.md',line:1}};
const now=new Date('2026-01-01T00:00:10Z');
function harness(){
 const dir=mkdtempSync(join(tmpdir(),'design-evidence-'));const path=join(dir,'result.json');
 writeFileSync(path,JSON.stringify({designMeasurements:[{metric:'grossFloorArea',unit:'m2',value:340,resourceId:'model',version:'1'},{metric:'siteArea',unit:'m2',value:100,resourceId:'model',version:'1'}]}));
 const execution:any={sent:true,finishedAt:'2026-01-01T00:00:00Z',submit:{executionId:'e',projectId:'p',runId:'r',target:{kind:'router_local',deviceId:'dev'},operationOrCode:{kind:'operation',name:'measure'},inputBindings:[{artifactRef:{artifactId:'input',version:1}}]},result:{snapshot:{outcome:'succeeded',resultCompleteness:'complete'},sourceEvidence:'router_response',report:{success:true,status:'succeeded',dataArtifactRef:{artifactId:'out',version:1}}}};
 const run:any={projectId:'p',run:{runId:'r',frozenInput:{designBasis:{scope,criteria:[criterion],coverage:'complete',sourceRefs:[]}}}};
 const resource:any={projectId:'p',artifactRef:{artifactId:'input',version:1}};
 const artifact:any={projectId:'p',sourceExecutionId:'e',sourceRunId:'r',availability:'available',size:200};
 const sessions={auth:{authorize(_actor:unknown,p:string){assert.equal(p,'p');}},store:{all(k:string){return k==='execution'?[execution]:[];},get(k:string){return k==='run'?run:k==='design_resource'?resource:undefined;}},artifacts:{authorize(){return artifact;},path(){return path;}}} as unknown as AiMoSessionService;
 return {sessions,execution,run,resource,artifact,path,close:()=>rmSync(dir,{recursive:true,force:true})};
}
test('real adapter admits typed receipt using server frozen definition and exact input artifact',()=>{
 const h=harness();try{const got=collectDesignEvidence(h.sessions,actor,'p',criterion,scope,now);assert.equal(got.evidence.length,1);assert.equal(evaluateDesignCriterion({scope,criterion,evidence:got.evidence,now}).verdict,'satisfied');}finally{h.close();}
});
test('wrong project/source, unbound inputs, unsent and incomplete receipts are not evidence',()=>{
 const mutations=[(h:ReturnType<typeof harness>)=>h.artifact.projectId='other',(h:ReturnType<typeof harness>)=>h.artifact.sourceExecutionId='other',(h:ReturnType<typeof harness>)=>h.execution.sent=false,(h:ReturnType<typeof harness>)=>h.execution.result.sourceEvidence='unresolved',(h:ReturnType<typeof harness>)=>h.execution.result.snapshot.resultCompleteness='partial',(h:ReturnType<typeof harness>)=>h.execution.submit.inputBindings=[],(h:ReturnType<typeof harness>)=>delete h.run.run.frozenInput.designBasis];
 for(const mutate of mutations){const h=harness();try{mutate(h);assert.equal(collectDesignEvidence(h.sessions,actor,'p',criterion,scope,now).evidence.length,0);}finally{h.close();}}
});
test('late source execution retains frozen fingerprint and cannot satisfy revised definition',()=>{
 const h=harness();try{const revised={...criterion,definitionDigest:'new'};const got=collectDesignEvidence(h.sessions,actor,'p',revised,scope,now);assert.equal(got.evidence.length,1);assert.equal(evaluateDesignCriterion({scope,criterion:revised,evidence:got.evidence,now}).verdict,'unknown');}finally{h.close();}
});
test('same run measurement uses trusted read-only receipt generation after correction, never payload version',()=>{
 const h=harness();try{
  const identity={deviceId:'dev',hostInstanceId:'host',targetKind:'Rhino',documentId:'doc'};
  h.resource.liveDocument=identity;h.execution.submit.target={kind:'host_selector',...identity,scope:'Document',targetGeneration:2};h.execution.readOnlySteps=[0];
  h.run.run.frozenInput.designBasis.criteria=[{...criterion,targets:[{...criterion.targets[0]!,version:'generation:1'}]}];
  const current={...criterion,targets:[{...criterion.targets[0]!,version:'generation:2'}]};
  const result=collectDesignEvidence(h.sessions,actor,'p',current,scope,now);
  assert.equal(result.evidence.length,1);assert.equal(result.evidence[0]!.criterion?.targets[0]!.version,'generation:2');
  assert.equal(evaluateDesignCriterion({scope,criterion:current,evidence:result.evidence,now}).verdict,'satisfied');
  h.execution.readOnlySteps=[];assert.equal(collectDesignEvidence(h.sessions,actor,'p',current,scope,now).evidence.length,0);
 }finally{h.close();}
});
function liveHarness(c:DesignCriterion){
 const h=harness(); const identity={deviceId:'dev',hostInstanceId:'host',targetKind:'Grasshopper',documentId:'doc'};
 h.resource.liveDocument=identity;h.execution.submit.target={kind:'host_selector',...identity,scope:'GhDocument',targetGeneration:1};h.execution.readOnlySteps=[0];
 h.run.run.frozenInput.designBasis.criteria=[c];return h;
}
test('one native wire graph receipt covers multiple conditions without repeated capture/read; truncated graph never passes',()=>{
 const c:DesignCriterion={...criterion,targets:[{...criterion.targets[0]!,version:'generation:1',anchorId:'a',bindingRevision:'1'},{...criterion.targets[0]!,version:'generation:1',anchorId:'b',bindingRevision:'1'}],method:{kind:'wire',acceptanceMethod:'wire-connections',connections:[{from:{anchorId:'a',portName:'Out'},to:{anchorId:'b',portName:'In'}}]}};
 for(const truncated of [false,true]){
  const h=liveHarness(c);try{
   h.execution.submit.operationOrCode={kind:'operation',name:'gh_get_wire_graph',version:'1.0.0'};
   const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='design_gh_anchor'?{anchorId:id,projectId:'p',resourceId:'model',revision:1,instanceGuid:id,liveDocument:h.resource.liveDocument}:get(kind,id);
   writeFileSync(h.path,JSON.stringify({Source:'LiveDocument',Truncated:truncated,Objects:[{Id:'a'},{Id:'b'}],Wires:[{From:{ObjectId:'a',PortName:'Out'},To:{ObjectId:'b',PortName:'In'}}],TotalObjectCount:2,TotalWireCount:1,UnavailableFields:[]}));
   let reads=0;const path=h.sessions.artifacts.path.bind(h.sessions.artifacts);h.sessions.artifacts.path=(ref)=>{reads++;return path(ref);};
   const first=collectDesignEvidence(h.sessions,actor,'p',c,scope,now);const second=collectDesignEvidence(h.sessions,actor,'p',c,scope,now);
   assert.equal(reads,1);assert.deepEqual(first,second);assert.equal(evaluateDesignCriterion({scope,criterion:c,evidence:first.evidence,now}).verdict,truncated?'unknown':'satisfied');
  }finally{h.close();}
 }
});
test('visual criterion reuses authorized review/read/capture; reviewer text and missing reads cannot pass',()=>{
 const c:DesignCriterion={...criterion,targets:[{...criterion.targets[0]!,version:'generation:1'}],method:{kind:'review',acceptanceMethod:'visual-review',obligationId:'visual'}};
 const h=liveHarness(c);try{
  h.run.run.conversationId='conversation';h.artifact.mediaType='image/png';h.execution.snapshot={artifactRefs:[{artifactId:'out',version:1}]};
  const review={reviewId:'review',runId:'r',captureExecutionId:'e',readCallId:'read',previewRef:{artifactId:'out',version:1},observedAt:'2026-01-01T00:00:00Z',decision:'pass',visible:true,framed:true,differences:[]};
  const obligation={obligationId:'visual',state:'passed',reviews:[review],referenceRefs:[]};
  let hasRead=true;const get=h.sessions.store.get.bind(h.sessions.store);const all=h.sessions.store.all.bind(h.sessions.store);
  (h.sessions.store as any).get=(kind:string,id:string)=>kind==='visual_obligation'?obligation:kind==='execution'?h.execution:get(kind,id);
  (h.sessions.store as any).all=(kind:string)=>kind==='visual_read'?(hasRead?[{conversationId:'conversation',ref:review.previewRef,callId:'read'}]:[]):all(kind);
  const got=collectDesignEvidence(h.sessions,actor,'p',c,scope,now);assert.equal(evaluateDesignCriterion({scope,criterion:c,evidence:got.evidence,now}).verdict,'satisfied');
  hasRead=false;assert.equal(collectDesignEvidence(h.sessions,actor,'p',c,scope,now).evidence.length,0);
  const manual={...c,method:{kind:'review' as const,acceptanceMethod:'human-reviewed-by-Alice',obligationId:'visual'}};assert.equal(collectDesignEvidence(h.sessions,actor,'p',manual,scope,now).evidence.length,0);
 }finally{h.close();}
});
test('rebind preserves historical anchor evidence and makes its prior evaluation stale; offline is unavailable',()=>{
 const oldId='11111111-1111-4111-8111-111111111111',newId='22222222-2222-4222-8222-222222222222',component='33333333-3333-4333-8333-333333333333';
 const c:DesignCriterion={...criterion,targets:[{...criterion.targets[0]!,version:'generation:1',anchorId:'anchor',bindingRevision:'1'}],method:{kind:'object',acceptanceMethod:'exists'}};
 const h=liveHarness(c);try{
  h.execution.submit.operationOrCode={kind:'operation',name:'gh_anchor_resolve',version:'1.0.0'};
  writeFileSync(h.path,JSON.stringify({Name:'test',DocumentId:'doc',CurrentGeneration:1,Status:'found',Object:{InstanceGuid:oldId}}));
  const historicalPath=h.path+'.old';writeFileSync(historicalPath,JSON.stringify({Accepted:true,Reason:'',Name:'test',DocumentId:'44444444-4444-4444-8444-444444444444',CurrentGeneration:1,Anchor:{InstanceGuid:oldId,ComponentGuid:component,Nickname:'test',WireSignature:'sha256:'+'a'.repeat(64)}}));
  // Host write parser requires a UUID document; resolve and admitted target share it.
  h.resource.liveDocument.documentId='44444444-4444-4444-8444-444444444444';h.execution.submit.target.documentId=h.resource.liveDocument.documentId;
  writeFileSync(h.path,JSON.stringify({Name:'test',DocumentId:h.resource.liveDocument.documentId,CurrentGeneration:1,Status:'found',Object:{InstanceGuid:oldId}}));
  const historical=structuredClone(h.execution);historical.submit.executionId='old';historical.submit.operationOrCode={kind:'operation',name:'gh_anchor_set',version:'1.0.0'};historical.result.report.dataArtifactRef={artifactId:'old',version:1};
  const currentAnchor={anchorId:'anchor',projectId:'p',resourceId:'model',revision:2,instanceGuid:newId,liveDocument:h.resource.liveDocument,name:'test'};
  const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='design_gh_anchor'?currentAnchor:kind==='design_gh_anchor_execution'&&id==='old'?{projectId:'p',anchorId:'anchor',revision:1}:get(kind,id);
  (h.sessions.store as any).all=(kind:string)=>kind==='execution'?[h.execution,historical]:[];
  h.sessions.artifacts.authorize=(_actor,ref)=>({...h.artifact,sourceExecutionId:ref.artifactId==='old'?'old':'e'});
  h.sessions.artifacts.path=(ref)=>ref.artifactId==='old'?historicalPath:h.path;
  const rebound={...c,targets:[{...c.targets[0]!,bindingRevision:'2'}]};
  const got=collectDesignEvidence(h.sessions,actor,'p',rebound,scope,now);assert.equal(got.evidence.length,1);
  const prior=evaluateDesignCriterion({scope,criterion:c,evidence:got.evidence,now});assert.equal(prior.verdict,'satisfied');
  assert.equal(evaluateDesignCriterion({scope,criterion:rebound,evidence:got.evidence,previous:prior,now}).verdict,'stale');
  const offline={...rebound,targets:[{...rebound.targets[0]!,version:'unavailable'}]};assert.equal(collectDesignEvidence(h.sessions,actor,'p',offline,scope,now).anchors[0]?.freshness,'unavailable');
 }finally{h.close();}
});
test('static execution input version must equal pinned criterion version',()=>{
 const h=harness();try{h.run.run.frozenInput.designBasis.criteria=[{...criterion,targets:[{...criterion.targets[0]!,version:'2'}]}];assert.equal(collectDesignEvidence(h.sessions,actor,'p',criterion,scope,now).evidence.length,0);}finally{h.close();}
});
test('canonical immutable execution evidence survives resource deletion/repointing and remains historical',()=>{
 const h=harness();try{
  const pinned={...criterion,targets:[{...criterion.targets[0]!,version:'artifact:input@1'}]};h.run.run.frozenInput.designBasis.criteria=[pinned];
  const current={...pinned,targets:[{...pinned.targets[0]!,version:'artifact:replacement@1'}]};
  h.resource.artifactRef={artifactId:'replacement',version:1};
  let got=collectDesignEvidence(h.sessions,actor,'p',current,scope,now);assert.equal(got.evidence.length,1);
  const old=evaluateDesignCriterion({scope,criterion:pinned,evidence:got.evidence,now});assert.equal(old.verdict,'satisfied');assert.equal(evaluateDesignCriterion({scope,criterion:current,evidence:got.evidence,previous:old,now}).verdict,'stale');
  const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='design_resource'?undefined:get(kind,id);
  got=collectDesignEvidence(h.sessions,actor,'p',current,scope,now);assert.equal(got.evidence.length,1);
 }finally{h.close();}
});
test('frozen live document identity retains old receipt after document rebind or graph removal',()=>{
 const identity={deviceId:'dev',hostInstanceId:'host',targetKind:'Grasshopper' as const,documentId:'doc'};
 const pinned:DesignCriterion={...criterion,targets:[{...criterion.targets[0]!,version:'generation:1',liveDocument:identity}]};
 const h=liveHarness(pinned);try{
  h.resource.liveDocument={...identity,documentId:'other'};
  const got=collectDesignEvidence(h.sessions,actor,'p',pinned,scope,now);assert.equal(got.evidence.length,1);
  const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='design_resource'?undefined:get(kind,id);
  assert.equal(collectDesignEvidence(h.sessions,actor,'p',pinned,scope,now).evidence.length,1);
 }finally{h.close();}
});
test('visual review of pinned immutable inputs does not inherit the live observation TTL',()=>{
 const c:DesignCriterion={...criterion,targets:[{...criterion.targets[0]!,version:'artifact:input@1'}],method:{kind:'review',acceptanceMethod:'visual-review',obligationId:'visual'}};
 const h=harness();try{
  h.run.run.frozenInput.designBasis.criteria=[c];h.run.run.conversationId='conversation';h.artifact.mediaType='image/png';h.execution.snapshot={artifactRefs:[{artifactId:'out',version:1}]};
  const review={reviewId:'review',runId:'r',captureExecutionId:'e',readCallId:'read',previewRef:{artifactId:'out',version:1},observedAt:'2026-01-01T00:00:00Z',decision:'pass',visible:true,framed:true,differences:[]};
  const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='visual_obligation'?{obligationId:'visual',state:'passed',reviews:[review],referenceRefs:[]}:kind==='execution'?h.execution:get(kind,id);
  const all=h.sessions.store.all.bind(h.sessions.store);(h.sessions.store as any).all=(kind:string)=>kind==='visual_read'?[{conversationId:'conversation',ref:review.previewRef,callId:'read'}]:all(kind);
  const later=new Date('2026-01-03');const evidence=collectDesignEvidence(h.sessions,actor,'p',c,scope,later).evidence;assert.equal(evidence.length,1);assert.equal(evidence[0]?.freshUntil,undefined);assert.equal(evaluateDesignCriterion({scope,criterion:c,evidence,now:later}).verdict,'satisfied');
 }finally{h.close();}
});
