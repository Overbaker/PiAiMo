// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesignCriterion } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { DesignEvidenceSnapshot } from '../src/design-verification/evidence-snapshot.js';
import { collectDesignEvidence } from '../src/design-verification/evidence-adapters.js';
import { evaluateDesignCriterion } from '../src/design-verification/evaluate.js';
import { DesignVerificationService } from '../src/design-verification/service.js';
const actor:Actor={kind:'user',principalId:'u',sessionId:'s',csrfToken:'c'};
const scope={projectId:'p',sourceDigest:'s'};
const now=new Date('2026-01-01T00:00:10Z');
function fixture(count=12){
 const dir=mkdtempSync(join(tmpdir(),'design-snapshot-'));
 const criteria:DesignCriterion[]=Array.from({length:count},(_,i)=>({criterionId:'c'+i,requirementId:'r',importance:'required',targets:[{projectId:'p',resourceId:'model',version:'artifact:input@1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'d'+i,source:{path:'openspec/specs/test/spec.md',line:1}}));
 const rows=new Map<string,Map<string,any>>();const scans=new Map<string,number>();let authorized=true;
 const put=(table:string,id:string,value:any)=>{const map=rows.get(table)??new Map();map.set(id,value);rows.set(table,map);};
 for(let i=0;i<count;i++){
  put('run','r'+i,{projectId:'p',principalId:'u',run:{runId:'r'+i,frozenInput:{designBasis:{scope,criteria:[criteria[i]],coverage:'complete',sourceRefs:[]}}}});
  put('execution','e'+i,{sent:true,finishedAt:'2026-01-01T00:00:00Z',submit:{executionId:'e'+i,projectId:'p',runId:'r'+i,target:{kind:'router_local',deviceId:'dev'},operationOrCode:{kind:'operation',name:'measure'},inputBindings:[{artifactRef:{artifactId:'input',version:1}}]},result:{snapshot:{outcome:'succeeded',resultCompleteness:'complete'},sourceEvidence:'router_response',report:{success:true,status:'succeeded',dataArtifactRef:{artifactId:'out'+i,version:1}}}});
  writeFileSync(join(dir,'out'+i),JSON.stringify({designMeasurements:[{metric:'grossFloorArea',unit:'m2',value:i%2?360:340,resourceId:'model',version:'artifact:input@1'},{metric:'siteArea',unit:'m2',value:100,resourceId:'model',version:'artifact:input@1'}]}));
 }
 put('design_resource','model',{projectId:'p',artifactRef:{artifactId:'input',version:1}});
 const sessions={project(){if(!authorized)throw new Error('forbidden');},options:{},auth:{authorize(){if(!authorized)throw new Error('forbidden');}},store:{all<T>(table:string):T[]{scans.set(table,(scans.get(table)??0)+1);return structuredClone([...rows.get(table)?.values()??[]]);},get<T>(table:string,id:string):T|undefined{return structuredClone(rows.get(table)?.get(id));}},artifacts:{authorize(_actor:Actor,ref:{artifactId:string}){const n=ref.artifactId.replace('out','');return{projectId:'p',sourceExecutionId:'e'+n,sourceRunId:'r'+n,availability:'available',size:200};},path(ref:{artifactId:string}){return join(dir,ref.artifactId);}}} as unknown as ConstructorParameters<typeof DesignEvidenceSnapshot>[0];
 return{criteria,sessions,scans,put,rows,revoke:()=>{authorized=false;},close:()=>rmSync(dir,{recursive:true,force:true})};
}
test('projection snapshot produces byte-equivalent trusted/violated/missing evidence with one table scan',()=>{
 const h=fixture();try{
  h.rows.get('execution')!.get('e3').sent=false;
  h.rows.get('run')!.get('r4').projectId='foreign';
  h.rows.get('run')!.get('r5').run.frozenInput.designBasis.scope={...scope,directionId:'other'};
  const plain=h.criteria.map(c=>collectDesignEvidence(h.sessions,actor,'p',c,scope,now));
  h.scans.clear();const snapshot=new DesignEvidenceSnapshot(h.sessions,actor,scope);
  const indexed=h.criteria.map(c=>collectDesignEvidence(h.sessions,actor,'p',c,scope,now,snapshot));
  assert.deepEqual(indexed,plain);assert.equal(h.scans.get('execution'),1);
  assert.deepEqual(indexed.map((e,i)=>evaluateDesignCriterion({scope,criterion:h.criteria[i]!,evidence:e.evidence,now})),plain.map((e,i)=>evaluateDesignCriterion({scope,criterion:h.criteria[i]!,evidence:e.evidence,now})));
 }finally{h.close();}
});
test('snapshot retains contradictions and authorization and refuses scope or actor reuse',()=>{
 const h=fixture(2);try{
  const run=h.rows.get('run')!.get('r1');run.run.frozenInput.designBasis.criteria=[h.criteria[0]];
  const snapshot=new DesignEvidenceSnapshot(h.sessions,actor,scope);
  const plain=collectDesignEvidence(h.sessions,actor,'p',h.criteria[0]!,scope,now);
  const indexed=collectDesignEvidence(h.sessions,actor,'p',h.criteria[0]!,scope,now,snapshot);
  assert.deepEqual(indexed,plain);assert.equal(evaluateDesignCriterion({scope,criterion:h.criteria[0]!,evidence:indexed.evidence,now}).reasonCode,'conflicting_evidence');
  assert.throws(()=>collectDesignEvidence(h.sessions,{...actor},'p',h.criteria[0]!,scope,now,snapshot),/scope/);
  assert.throws(()=>collectDesignEvidence(h.sessions,actor,'p',h.criteria[0]!,{...scope,directionId:'other'},now,snapshot),/scope/);
  h.revoke();assert.throws(()=>collectDesignEvidence(h.sessions,actor,'p',h.criteria[0]!,scope,now,snapshot),/forbidden/);
 }finally{h.close();}
});
test('separate projections see receipt removal and resource invalidation; custom evidence ports are unchanged',()=>{
 const h=fixture(3);try{
  const basis={scope,criteria:h.criteria,coverage:'complete' as const,sourceRefs:[]};
  const plain=new DesignVerificationService(h.sessions,async()=>[],(s,a,p,c,b,t)=>collectDesignEvidence(s,a,p,c,b,t));
  const optimized=new DesignVerificationService(h.sessions);
  assert.deepEqual(optimized.project(actor,basis,now),plain.project(actor,basis,now));
  h.rows.get('execution')!.delete('e0');h.rows.get('design_resource')!.delete('model');
  h.scans.clear();const current=optimized.project(actor,basis,now);assert.equal(h.scans.get('execution'),1);
  assert.deepEqual(current,plain.project(actor,basis,now));assert.equal(current.readiness,'unresolved');
 }finally{h.close();}
});
test('indexed live receipts retain generation and TTL fences, including expired prior evaluations',()=>{
 const h=fixture(1);try{
  const identity={deviceId:'dev',hostInstanceId:'host',targetKind:'Rhino',documentId:'document'};
  h.rows.get('design_resource')!.get('model').liveDocument=identity;
  h.criteria[0]!.targets[0]!.version='generation:1';
  h.rows.get('run')!.get('r0').run.frozenInput.designBasis.criteria=h.criteria;
  const execution=h.rows.get('execution')!.get('e0');execution.submit.target={kind:'host_selector',...identity,scope:'Document',targetGeneration:2};execution.readOnlySteps=[0];
  const current={...h.criteria[0]!,targets:[{...h.criteria[0]!.targets[0]!,version:'generation:2'}]};
  const plain=collectDesignEvidence(h.sessions,actor,'p',current,scope,now);
  const indexed=collectDesignEvidence(h.sessions,actor,'p',current,scope,now,new DesignEvidenceSnapshot(h.sessions,actor,scope));
  assert.deepEqual(indexed,plain);assert.equal(indexed.evidence[0]?.freshUntil,'2026-01-01T00:00:30.000Z');
  const prior=evaluateDesignCriterion({scope,criterion:current,evidence:indexed.evidence,now});assert.equal(prior.verdict,'satisfied');
  const later=new Date('2026-01-01T00:00:40Z');
  const expired=collectDesignEvidence(h.sessions,actor,'p',current,scope,later,new DesignEvidenceSnapshot(h.sessions,actor,scope));
  assert.equal(evaluateDesignCriterion({scope,criterion:current,evidence:expired.evidence,previous:prior,now:later}).verdict,'stale');
 }finally{h.close();}
});
