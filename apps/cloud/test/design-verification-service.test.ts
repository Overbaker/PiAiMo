// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesignBasisSnapshot, DesignCriterion, RunIntent } from '@aimo/contracts';
import type { AiMoSessionService } from '../src/sessions.js';
import type { Actor } from '../src/auth.js';
import { DesignVerificationService } from '../src/design-verification/service.js';
import { DESIGN_SOURCE_SCRIPT } from '../src/design-verification/source-reader.js';
import { designEvaluationFingerprint, type AuthorizedDesignEvidence } from '../src/design-verification/model.js';

const actor: Actor = { kind:'user',principalId:'u',sessionId:'s',csrfToken:'c' };
const criterion:DesignCriterion={criterionId:'far',requirementId:'density',importance:'required',targets:[{projectId:'p',resourceId:'model',version:'artifact:a@1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'d1',source:{path:'openspec/specs/density/spec.md',line:1}};
const basis:DesignBasisSnapshot={scope:{projectId:'p',sourceDigest:'s'},criteria:[criterion],coverage:'complete',sourceRefs:[]};
const time=new Date('2026-01-01T00:00:10Z');
const fact:AuthorizedDesignEvidence={admitted:true,evidenceRef:'execution:e',dependencyFingerprint:designEvaluationFingerprint(basis.scope,criterion),observedAt:'2026-01-01T00:00:00Z',measurements:[{metric:'grossFloorArea',unit:'m2',value:340,resourceId:'model',version:'artifact:a@1'},{metric:'siteArea',unit:'m2',value:100,resourceId:'model',version:'artifact:a@1'}]};
function fixture(evidence:AuthorizedDesignEvidence[]=[]) {
  const rows=new Map<string,unknown>([['design_resource:model',{projectId:'p',resourceId:'model',kind:'file',title:'Model',artifactRef:{artifactId:'a',version:1}}]]);
  const sessions={project:(_actor:Actor,id:string)=>{assert.equal(id,'p');},options:{},artifacts:{authorize:()=>({projectId:'p',availability:'available'})},store:{get:(table:string,id:string)=>rows.get(table+':'+id),all:(table:string)=>[...rows.entries()].filter(([key])=>key.startsWith(table+':')).map(([,value])=>value)}} as unknown as AiMoSessionService;
  const service=new DesignVerificationService(sessions,async()=>[],()=>({evidence,anchors:[]}));
  return {service,rows,sessions};
}
test('static receipt projection is rebuildable; missing coverage never produces readiness',()=>{
  const a=fixture([fact]),b=fixture([fact]);
  assert.deepEqual(a.service.project(actor,basis,time),b.service.project(actor,basis,time));
  assert.equal(a.service.project(actor,basis,time).readiness,'ready');
  assert.equal(a.service.project(actor,{...basis,coverage:'undefined'},time).readiness,'unresolved');
  assert.equal(a.service.project(actor,{...basis,criteria:[],coverage:'unavailable'},time).readiness,'unresolved');
});
test('deleted resource cannot retain a current passing claim and history is reconstructable',()=>{
  const f=fixture([fact]);f.rows.delete('design_resource:model');
  const projected=f.service.project(actor,basis,time);
  assert.equal(projected.evaluations[0]?.verdict,'stale');
  assert.equal(projected.readiness,'unresolved');
});
test('definition drift keeps old receipt historical instead of passing new criterion',()=>{
  const f=fixture([fact]);
  f.rows.set('run:old',{projectId:'p',principalId:'u',run:{frozenInput:{designBasis:basis}}});
  const projected=f.service.project(actor,{...basis,criteria:[{...criterion,definitionDigest:'new'}]},time);
  assert.equal(projected.evaluations[0]?.verdict,'stale');
});
test('artifact identity, not a bare version number, fences a previous approval',()=>{
  const f=fixture([fact]);
  f.rows.set('design_resource:model',{projectId:'p',resourceId:'model',kind:'file',artifactRef:{artifactId:'b',version:1}});
  const result=f.service.project(actor,basis,time);
  assert.equal(result.evaluations[0]?.verdict,'stale');
  assert.deepEqual(result.evaluations[0]?.evidenceRefs,['execution:e']);
});
test('conflicting expired facts never manufacture a prior valid evaluation',()=>{
  const first={...structuredClone(fact),freshUntil:'2026-01-01T00:00:05Z'};
  const second={...structuredClone(first),evidenceRef:'execution:other'};
  second.measurements![0]!.value=360;
  const result=fixture([first,second]).service.project(actor,basis,time);
  assert.equal(result.evaluations[0]?.verdict,'unknown');
  assert.equal(result.readiness,'unresolved');
});
test('cross-project targets are refused and clients cannot provide frozen acceptance',async()=>{
  const f=fixture();
  assert.throws(()=>f.service.project(actor,{...basis,criteria:[{...criterion,targets:[{...criterion.targets[0],projectId:'other'}]}]},time),/outside/);
  await assert.rejects(f.service.freezeInput(actor,'p',{designBasis:basis} as RunIntent),/created by the service/);
  const ordinary={intent:'inspect'} as RunIntent;
  assert.equal(await f.service.freezeInput(actor,'p',ordinary),ordinary);
});
test('bounded source read selects only main and requested overlay and rejects escaping links',()=>{
  const root=mkdtempSync(join(tmpdir(),'design-basis-'));
  try {
    for(const path of ['openspec/specs/density','openspec/changes/a/specs/density','openspec/changes/b/specs/density']){mkdirSync(join(root,path),{recursive:true});writeFileSync(join(root,path,'spec.md'),path);}
    const run=(direction:string)=>JSON.parse(execFileSync(process.execPath,['-e',DESIGN_SOURCE_SCRIPT,'--',root,direction],{encoding:'utf8'})) as {files:{path:string}[]};
    assert.equal(run('').files.length,1);assert.equal(run('a').files.length,2);
    assert.throws(()=>run('missing'));
    symlinkSync('/etc',join(root,'openspec/specs/escape'));
    assert.throws(()=>run('a'));
  } finally {rmSync(root,{recursive:true,force:true});}
});
