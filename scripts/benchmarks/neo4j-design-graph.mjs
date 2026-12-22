// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Isolated synthetic benchmark: node --import tsx scripts/benchmarks/neo4j-design-graph.mjs. Requires Docker; never reads production data. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DesignDependencyIndex } from '../../apps/cloud/src/design-verification/dependencies.ts';
const container='aimo-neo4j-bench-'+randomUUID();
const image='neo4j:5.26-community@sha256:eaee4488d580749ce332bd028f5be3917edf91f562d76c5443a51c08ec347b1f';
try {
execFileSync('docker',['run','-d','--rm','--name',container,'--cpus','2','--memory','1536m','-p','127.0.0.1::7474','--tmpfs','/data:rw,size=1g','--tmpfs','/logs:rw,size=64m','-e','NEO4J_AUTH=none','-e','NEO4J_server_memory_heap_initial__size=256m','-e','NEO4J_server_memory_heap_max__size=512m','-e','NEO4J_server_memory_pagecache_size=128m','-e','NEO4J_db_tx__log_preallocate=false','-e','NEO4J_db_tx__log_rotation_size=64m','-e','NEO4J_dbms_usage__report_enabled=false',image],{stdio:['ignore','ignore','inherit']});
const port=execFileSync('docker',['port',container,'7474'],{encoding:'utf8'}).trim().split(':').at(-1);
const url='http://127.0.0.1:'+port+'/db/neo4j/tx/commit';
const checks=[];
async function request(statements){const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({statements}),signal:AbortSignal.timeout(5000)});return r.json();}
async function q(statement,parameters={}) {const r=await request([{statement,parameters}]);assert.deepEqual(r.errors,[]);return r.results[0].data.map(x=>x.row);}
let ready=false;for(let attempt=0;attempt<30;attempt++){try{await q('RETURN 1');ready=true;break;}catch{await new Promise(resolve=>setTimeout(resolve,1000));}}assert.ok(ready,'fixture database did not become ready within 30 seconds');
await q('CREATE CONSTRAINT entity_key IF NOT EXISTS FOR (n:Entity) REQUIRE (n.account,n.project,n.id) IS UNIQUE');
const rows=[];
for(const account of ['a','b'])for(const project of ['p','q'])for(let i=0;i<1000;i++)rows.push({account,project,i,id:'criterion:'+i,target:'target:'+Math.floor(i/10),anchor:'anchor:'+Math.floor(i/10),spec:'spec:'+Math.floor(i/20)});
await q(`UNWIND $rows AS r MERGE (s:Entity:Spec {account:r.account,project:r.project,id:r.spec}) MERGE (c:Entity:Criterion {account:r.account,project:r.project,id:r.id}) SET c.version='1',c.verdict='satisfied' MERGE (a:Entity:Anchor {account:r.account,project:r.project,id:r.anchor}) MERGE (t:Entity:Resource {account:r.account,project:r.project,id:r.target}) SET t.version='1' MERGE (s)-[:HAS_CRITERION]->(c) MERGE (c)-[:TARGETS]->(a) MERGE (a)-[:RESOLVES_TO]->(t) MERGE (c)-[d:DEPENDS_ON]->(t) SET d.version='1'`,{rows});
const affected=`MATCH (t:Entity {account:$account,project:$project,id:$id}) MATCH (c:Criterion)-[d:DEPENDS_ON]->(t) WHERE c.account=$account AND c.project=$project AND d.version<>$version RETURN c.id ORDER BY c.id`;
const args={account:'a',project:'p',id:'target:0',version:'2'};
const expected=Array.from({length:10},(_,i)=>'criterion:'+i).sort();
assert.deepEqual((await q(affected,args)).flat(),expected);checks.push('changed-resource selects exact 10 dependent criteria');
assert.deepEqual(await q(affected,{...args,version:'1'}),[]);checks.push('same-version replay does not invalidate');
assert.deepEqual(await q(affected,{...args,account:'unknown'}),[]);checks.push('unauthorized scope query returns no nodes (application filtering, not Neo4j RBAC)');
assert.equal((await q('MATCH (s:Spec {account:$account,project:$project,id:$id})-[:HAS_CRITERION]->(c)-[:TARGETS]->(a)-[:RESOLVES_TO]->(r) RETURN DISTINCT c.id',{account:'a',project:'p',id:'spec:0'})).length,20);checks.push('spec -> criterion -> anchor -> resource traversal');
const invalidation=await q(`MATCH (t:Entity {account:$account,project:$project,id:$id}) WHERE t.version=$expected SET t.version=$next WITH t MATCH (c:Criterion)-[:DEPENDS_ON]->(t) WHERE c.account=$account AND c.project=$project SET c.verdict='stale' RETURN c.id`,{...args,expected:'1',next:'2'});assert.equal(invalidation.length,10);
assert.deepEqual(await q(`MATCH (t:Entity {account:$account,project:$project,id:$id}) WHERE t.version=$expected SET t.version=$next RETURN t.id`,{...args,expected:'1',next:'0'}),[]);checks.push('compare-and-set rejects late old update; changed target invalidates evaluations atomically');
assert.equal((await q("MATCH (c:Criterion {account:'a',project:'q',verdict:'stale'}) RETURN count(c)"))[0][0],0);assert.equal((await q("MATCH (c:Criterion {account:'b',project:'p',verdict:'stale'}) RETURN count(c)"))[0][0],0);checks.push('invalidation cannot leak across account or project');
const rollback=await request([{statement:"CREATE (:Entity {account:'a',project:'p',id:'rollback'})"},{statement:"CREATE (:Entity {account:'a',project:'p',id:'criterion:0'})"}]);assert.ok(rollback.errors.length);assert.equal((await q("MATCH (n:Entity {id:'rollback'}) RETURN count(n)"))[0][0],0);checks.push('uniqueness violation rolls back whole transaction');
const index=new DesignDependencyIndex();for(let i=0;i<1000;i++)index.register('criterion:'+i,[{identity:'target:'+Math.floor(i/10),version:'1',kind:'target'}]);assert.deepEqual(index.affected({identity:'target:0',version:'2'}).map(x=>x.criterionId).sort(),expected);checks.push('affected-set agrees with production DesignDependencyIndex on same fixture');
const dbTimes=[],mapTimes=[];for(let i=0;i<60;i++){let t=performance.now();await q(affected,args);if(i>=10)dbTimes.push(performance.now()-t);t=performance.now();index.affected({identity:'target:0',version:'2'});if(i>=10)mapTimes.push(performance.now()-t);}
const summary=x=>{x.sort((a,b)=>a-b);return{samples:x.length,p50Ms:x[Math.floor(x.length*.5)],p95Ms:x[Math.floor(x.length*.95)]}};
const counts=await q('MATCH (n) RETURN count(n)');const edges=await q('MATCH ()-[r]->() RETURN count(r)');
execFileSync('docker',['stop',container],{stdio:'ignore'});
let fallback=false;try{await q(affected,args)}catch{fallback=true;assert.deepEqual(index.affected({identity:'target:0',version:'2'}).map(x=>x.criterionId).sort(),expected)}assert.ok(fallback);checks.push('prototype fallback after stopping DB gives identical affected-set; no production adapter exists');
const report={timestamp:new Date().toISOString(),kind:'isolated prototype; not production integration',image,version:'5.26.32',nodes:counts[0][0],relationships:edges[0][0],criteria:4000,scopes:4,checks,neo4jHttp:summary(dbTimes),productionInMemoryIndex:summary(mapTimes),limitations:['synthetic fixture, no production data','HTTP transport included; not a Bolt benchmark','scope filtering is application-enforced; auth disabled on isolated loopback fixture only','not generation latency or quality evidence','fallback demonstrated in harness, not an installed application adapter'],cleanup:'ephemeral container stopped and removed; data/logs tmpfs'};if(process.env.AIMO_BENCH_OUTPUT)writeFileSync(process.env.AIMO_BENCH_OUTPUT,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));

} finally {try{execFileSync('docker',['stop',container],{stdio:'ignore'});}catch{}}
