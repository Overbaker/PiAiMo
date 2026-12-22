// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {CloudArtifacts,contentHash} from '../src/artifacts.js';import {harness,submit} from './helpers.js';
test('large native model transfers receive a bounded budget longer than small control calls',async t=>{
 const h=harness();t.after(()=>h.close());const input=await submit(),size=100*1024*1024,hash=contentHash('fixture'),budgets:number[]=[];
 t.mock.method(AbortSignal,'timeout',(milliseconds:number)=>{budgets.push(milliseconds);return new AbortController().signal;});
 const json=(value:unknown)=>new Response(JSON.stringify(value));
 const port=new CloudArtifacts('https://cloud.test','test',join(h.directory,'workspace'),h.journal,128*1024*1024,async url=>{
  if(String(url).includes('download-ticket'))return json({artifactRef:{artifactId:'large',version:1},downloadUrl:'/api/v1/artifact-content/large',expiresAt:new Date(Date.now()+600000).toISOString(),size,contentHash:hash});
  if(String(url).includes('artifact-content'))return new Response('short fixture');
  return json({artifactId:'large',version:1,projectId:input.projectId,name:'large.3dm',origin:'uploaded',mediaType:'application/octet-stream',kind:'model',size,contentHash:hash,availability:'available',previewRefs:[],parentRefs:[],uploadedBy:'user',createdAt:new Date().toISOString()});
 });
 await assert.rejects(port.download({artifactId:'large',version:1},input,randomUUID()),/byte count/);
 assert.deepEqual(budgets.slice(0,2),[60000,60000]);assert.ok(budgets[2]!>=150000 && budgets[2]!<=600000,'100 MiB must be allowed to transfer on a slower link without becoming unbounded');
});
