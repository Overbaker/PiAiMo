// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DesignCriterion } from '@aimo/contracts';
import { readDesignBasis } from '../src/design-verification/basis-reader.js';
import { evaluateDesignCriterion } from '../src/design-verification/evaluate.js';
import { designEvaluationFingerprint, designVerificationCounts, type AuthorizedDesignEvidence } from '../src/design-verification/model.js';
import { DesignDependencyIndex } from '../src/design-verification/dependencies.js';
const scope={projectId:'p',sourceDigest:'source'};
const criterion:DesignCriterion={criterionId:'far',requirementId:'density',importance:'required',targets:[{projectId:'p',resourceId:'model',version:'1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'d1',source:{path:'openspec/specs/density/spec.md',line:1}};
const now=new Date('2026-01-01T00:00:10Z');
function evidence(value:number):AuthorizedDesignEvidence{return {admitted:true,evidenceRef:'execution:1',dependencyFingerprint:designEvaluationFingerprint(scope,criterion),observedAt:'2026-01-01T00:00:00Z',measurements:[{metric:'grossFloorArea',unit:'m2',value,resourceId:'model',version:'1'},{metric:'siteArea',unit:'m2',value:100,resourceId:'model',version:'1'}]};}
function evaluate(es:AuthorizedDesignEvidence[],c=criterion){return evaluateDesignCriterion({scope,criterion:c,evidence:es,now});}
test('FAR boundary, failed values, missing and untrusted evidence never manufacture a pass',()=>{
 for(const [value,verdict] of [[340,'satisfied'],[350,'satisfied'],[360,'violated']] as const)assert.equal(evaluate([evidence(value)]).verdict,verdict);
 assert.equal(evaluate([]).verdict,'unknown');
 assert.equal(evaluate([{...evidence(340),admitted:false} as unknown as AuthorizedDesignEvidence]).verdict,'unknown');
});
test('zero denominator, unit mismatch, NaN and incomplete targets remain unknown',()=>{
 for(const change of [(e:AuthorizedDesignEvidence)=>{e.measurements![1]!.value=0;},(e:AuthorizedDesignEvidence)=>{e.measurements![0]!.unit='ft2';},(e:AuthorizedDesignEvidence)=>{e.measurements![0]!.value=NaN;},(e:AuthorizedDesignEvidence)=>{e.measurements!.pop();}]) {const e=evidence(340);change(e);assert.equal(evaluate([e]).verdict,'unknown');}
});
test('replay is idempotent; conflicting measurements never select last arrival',()=>{
 const a=evidence(340),b={...evidence(360),evidenceRef:'execution:2'};
 assert.deepEqual(evaluate([a,a]),evaluate([a]));
 assert.equal(evaluate([a,b]).reasonCode,'conflicting_evidence');
 assert.deepEqual(evaluate([a,b]),evaluate([b,a]));
});
test('stale prior evaluations cannot be replaced by late old generation or expired live evidence',()=>{
 const old=evidence(340),previous=evaluate([old]);
 const changed={...criterion,targets:[{...criterion.targets[0]!,version:'2'}]};
 assert.equal(evaluateDesignCriterion({scope,criterion:changed,evidence:[old],previous,now}).verdict,'stale');
 assert.equal(evaluateDesignCriterion({scope,criterion,evidence:[{...old,freshUntil:'2026-01-01T00:00:05Z'}],previous,now}).verdict,'stale');
 assert.equal(evaluate([old]).verdict,'satisfied');
});
test('cross project evidence scope stays unknown; advisory and placements are distinct',()=>{
 assert.equal(evaluate([evidence(340)],{...criterion,targets:[{...criterion.targets[0]!,projectId:'other'}]}).verdict,'unknown');
 const counts=designVerificationCounts([criterion,criterion],[evaluate([evidence(340)])]);assert.equal(counts.required.satisfied,1);
});
function file(prose='FAR shall not exceed 3.5.',title='Density',raw:unknown={criterionId:'far',importance:'required',targets:criterion.targets,method:criterion.method}){return {path:'openspec/specs/density/spec.md',content:'### Requirement: '+title+'\n'+prose+'\n```aimo-criteria\n'+JSON.stringify({schemaVersion:1,requirementId:'density',criteria:[raw]})+'\n```\n'};}
test('reader retains explicit identity across heading/format/archive changes, invalidates substantive prose',()=>{
 const a=readDesignBasis({projectId:'p',files:[file()]});assert.equal(a.coverage,'complete');
 const b=readDesignBasis({projectId:'p',files:[file('FAR  shall not exceed 3.5.','New title')]});assert.equal(a.criteria[0]!.definitionDigest,b.criteria[0]!.definitionDigest);
 const moved={...file(),path:'openspec/specs/new/spec.md'};assert.equal(readDesignBasis({projectId:'p',files:[moved]}).criteria[0]!.definitionDigest,a.criteria[0]!.definitionDigest);
 assert.notEqual(readDesignBasis({projectId:'p',files:[file('FAR shall not exceed 3.0.')]}).criteria[0]!.definitionDigest,a.criteria[0]!.definitionDigest);
});
test('reader rejects malformed definitions and duplicates without a complete looking basis',()=>{
 assert.equal(readDesignBasis({projectId:'p',files:[file('', '', {criterionId:'x'})]}).coverage,'undefined');
 const second={...file(),path:'openspec/specs/second/spec.md'};assert.equal(readDesignBasis({projectId:'p',files:[file(),second]}).coverage,'undefined');
 assert.equal(readDesignBasis({projectId:'p',files:[{path:file().path,content:'### Requirement: Legacy\nGood daylight'}]}).coverage,'undefined');
 const conflict=file();conflict.content=conflict.content.replace('"schemaVersion":1','"schemaVersion":1,"definitionStatus":"conflict"');assert.equal(readDesignBasis({projectId:'p',files:[conflict]}).issues[0]?.code,'definition_conflict');
});
test('one chosen overlay replaces a stable definition, other active changes do not leak',()=>{
 const overlay={...file('FAR <= 3.0.'),path:'openspec/changes/option/specs/density/spec.md'};overlay.content='## MODIFIED Requirements\n'+overlay.content;
 const baseline=readDesignBasis({projectId:'p',files:[file(),overlay]});
 const applied=readDesignBasis({projectId:'p',files:[file(),overlay],directionId:'option'});assert.equal(applied.criteria.length,1);assert.notEqual(applied.criteria[0]!.definitionDigest,baseline.criteria[0]!.definitionDigest);
 const removed={...overlay,content:overlay.content.replace('MODIFIED','REMOVED')};assert.equal(readDesignBasis({projectId:'p',files:[file(),removed],directionId:'option'}).criteria.length,0);
});
test('dependencies terminate cycles, preserve unrelated targets and name target changes',()=>{
 const index=new DesignDependencyIndex();index.register('a',[{identity:'model',version:'1',kind:'target'},{identity:'criterion:b',version:'1',kind:'input'}]);index.register('b',[{identity:'criterion:a',version:'1',kind:'input'}]);index.register('other',[{identity:'static',version:'1',kind:'target'}]);
 assert.deepEqual(index.affected({identity:'model',version:'1'}),[]);
 const affected=index.affected({identity:'model',version:'2'});assert.equal(affected.length,2);assert.equal(affected.find(x=>x.criterionId==='a')?.reasonCode,'target_changed');
 assert.deepEqual(index.affected({identity:'placement'}),[]);
});
test('FAR aggregation refuses mixed area units across targets',()=>{
 const c={...criterion,targets:[...criterion.targets,{projectId:'p',resourceId:'second',version:'1'}]};
 const e=evidence(340);e.dependencyFingerprint=designEvaluationFingerprint(scope,c);
 e.measurements!.push({metric:'grossFloorArea',unit:'ft2',value:100,resourceId:'second',version:'1'},{metric:'siteArea',unit:'ft2',value:100,resourceId:'second',version:'1'});
 assert.equal(evaluate([e],c).reasonCode,'unit_mismatch');
});
test('standard removed delta heading removes only its unambiguous baseline',()=>{
 const removed={path:'openspec/changes/option/specs/density/spec.md',content:'## REMOVED Requirements\n### Requirement: Density\nReason: superseded'};
 const result=readDesignBasis({projectId:'p',files:[file(),removed],directionId:'option'});assert.equal(result.criteria.length,0);assert.equal(result.issues.length,0);
});
test('readable requirement inventory preserves qualitative and malformed intent without manufactured criteria',()=>{
 const legacy={path:'openspec/specs/design/lighting/spec.md',content:'### Requirement: Daylight\nThe courtyard should feel bright.\n### Requirement: Material\nPrefer a lighter-looking facade.\n```aimo-criteria\n{broken}\n```'};
 const result=readDesignBasis({projectId:'p',files:[legacy]});assert.equal(result.criteria.length,0);assert.equal(result.requirements.length,2);assert.ok(result.requirements[0]!.text.includes('courtyard'));assert.equal(result.requirements[1]!.coverage,'undefined');assert.deepEqual(result.requirements[1]!.criterionIds,[]);
 const again=readDesignBasis({projectId:'p',files:[legacy]});assert.deepEqual(result.requirements,again.requirements);
});
test('defined inventory links criterion and malformed overlay cannot leave earlier valid criteria green',()=>{
 const baseline=readDesignBasis({projectId:'p',files:[file()]});assert.equal(baseline.requirements[0]!.requirementId,'density');assert.equal(baseline.requirements[0]!.coverage,'defined');assert.deepEqual(baseline.requirements[0]!.criterionIds,['far']);
 const broken={path:'openspec/changes/option/specs/density/spec.md',content:'## MODIFIED Requirements\n### Requirement: Density\nNew unresolved density intention\n```aimo-criteria\n{broken}\n```'};
 const current=readDesignBasis({projectId:'p',files:[file(),broken],directionId:'option'});assert.equal(current.criteria.length,0);assert.equal(current.requirements.length,1);assert.equal(current.requirements[0]!.requirementId,'density');assert.equal(current.requirements[0]!.coverage,'undefined');assert.ok(current.requirements[0]!.text.includes('unresolved'));
});
test('removed qualitative requirement leaves the effective readable inventory',()=>{
 const base={path:'openspec/specs/daylight/spec.md',content:'### Requirement: Daylight\nPrefer daylight.'};
 const removed={path:'openspec/changes/option/specs/daylight/spec.md',content:'## REMOVED Requirements\n### Requirement: Daylight\nReason: not applicable'};
 const result=readDesignBasis({projectId:'p',files:[base,removed],directionId:'option'});assert.equal(result.requirements.length,0);assert.equal(result.coverage,'undefined');
});
test('requesting absent direction never presents the complete baseline as that direction',()=>{
 const result=readDesignBasis({projectId:'p',files:[file()],directionId:'missing'});assert.equal(result.coverage,'undefined');assert.ok(result.issues.some(issue=>issue.code==='direction_unavailable'));
});
