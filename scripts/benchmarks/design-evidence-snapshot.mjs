// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Synthetic SQLite component benchmark. Run: node --import tsx scripts/benchmarks/design-evidence-snapshot.mjs */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesignEvidenceSnapshot } from '../../apps/cloud/src/design-verification/evidence-snapshot.ts';
import { collectDesignEvidence } from '../../apps/cloud/src/design-verification/evidence-adapters.ts';
import { evaluateDesignCriterion } from '../../apps/cloud/src/design-verification/evaluate.ts';
const dir=mkdtempSync(join(tmpdir(),'aimo-evidence-bench-'));
const db=new DatabaseSync(':memory:');
try {
 db.exec('CREATE TABLE records (kind TEXT, id TEXT, json TEXT, PRIMARY KEY(kind,id))');
 const put=db.prepare('INSERT INTO records VALUES (?,?,?)');const all=db.prepare('SELECT json FROM records WHERE kind=?');const get=db.prepare('SELECT json FROM records WHERE kind=? AND id=?');
 const actor={kind:'user',principalId:'fixture',sessionId:'fixture',csrfToken:'fixture'};const scope={projectId:'fixture',sourceDigest:'fixture'};const now=new Date('2026-01-01T00:00:10Z');
 const criteria=Array.from({length:80},(_,i)=>({criterionId:'c'+i,requirementId:'density',importance:'required',targets:[{projectId:scope.projectId,resourceId:'model',version:'artifact:input@1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'d'+i,source:{path:'openspec/specs/fixture/spec.md',line:1}}));
 for(let i=0;i<800;i++){
  const projectId=i<400?scope.projectId:'another';
  put.run('run','r'+i,JSON.stringify({projectId,run:{frozenInput:{designBasis:{scope:{...scope,projectId},criteria:[criteria[i%criteria.length]]}}}}));
  put.run('execution','e'+i,JSON.stringify({sent:true,finishedAt:'2026-01-01T00:00:00Z',submit:{executionId:'e'+i,projectId,runId:'r'+i,target:{kind:'router_local',deviceId:'fixture'},operationOrCode:{kind:'operation',name:'measure'},inputBindings:[{artifactRef:{artifactId:'input',version:1}}]},result:{snapshot:{outcome:'succeeded',resultCompleteness:'complete'},sourceEvidence:'router_response',report:{success:true,status:'succeeded',dataArtifactRef:{artifactId:'out'+i,version:1}}}}));
 }
 const payload=join(dir,'receipt.json');writeFileSync(payload,JSON.stringify({designMeasurements:[{metric:'grossFloorArea',unit:'m2',value:340,resourceId:'model',version:'artifact:input@1'},{metric:'siteArea',unit:'m2',value:100,resourceId:'model',version:'artifact:input@1'}]}));
 let scans=0;
 const sessions={auth:{authorize(){}},store:{all(kind){scans++;return all.all(kind).map(row=>JSON.parse(row.json));},get(kind,id){const row=get.get(kind,id);return row?JSON.parse(row.json):undefined;}},artifacts:{authorize(_actor,ref){const n=ref.artifactId.replace('out','');return{projectId:scope.projectId,sourceExecutionId:'e'+n,sourceRunId:'r'+n,availability:'available',size:200};},path(){return payload;}}};
 function run(indexed){const snapshot=indexed?new DesignEvidenceSnapshot(sessions,actor,scope):undefined;return criteria.map(criterion=>{const result=collectDesignEvidence(sessions,actor,scope.projectId,criterion,scope,now,snapshot);return{...result,evaluation:evaluateDesignCriterion({scope,criterion,evidence:result.evidence,now})};});}
 assert.deepEqual(run(true),run(false));
 const before=[],after=[];let beforeScans,afterScans;
 for(let i=0;i<7;i++){
  scans=0;let start=performance.now();run(false);if(i>=2)before.push(performance.now()-start);beforeScans=scans;
  scans=0;start=performance.now();run(true);if(i>=2)after.push(performance.now()-start);afterScans=scans;
 }
 const summary=values=>{values.sort((a,b)=>a-b);return{samples:values.length,p50Ms:values[Math.floor(values.length*.5)],p95Ms:values[Math.floor(values.length*.95)]}};
 const result={timestamp:new Date().toISOString(),component:'collectDesignEvidence plus evaluateDesignCriterion',fixture:{criteria:80,executionRows:800,authorizedProjectExecutions:400,sqlite:':memory:'},before:summary(before),after:summary(after),tableScans:{before:beforeScans,after:afterScans},outputParity:true,limitations:['synthetic trusted receipts, not Rhino acceptance or end-to-end generation','SQLite in-memory; production workload distribution and disk latency differ','five measured samples, two warmups; latency is descriptive, not a CI threshold','authorization/invalidation/contradiction behavior covered separately by tests']};
 result.componentSpeedup=result.before.p50Ms/result.after.p50Ms;
 if(process.env.AIMO_BENCH_OUTPUT)writeFileSync(process.env.AIMO_BENCH_OUTPUT,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
} finally { db.close();rmSync(dir,{recursive:true,force:true}); }
