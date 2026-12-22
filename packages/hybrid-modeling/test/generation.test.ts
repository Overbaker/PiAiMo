// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridModuleRegistry, ModuleJobs, object, type Json } from '../src/core/index.js';
import { createGenerationAdapter, collectGenerationResult, MemoryJobs, type GenerationProvider, type GenerationTransport, type GenerationReceipt } from '../src/adapters/index.js';
import { asset, context, frame, hash, id, input } from './helpers.js';
const generationInput=()=>({...input(),assets:[],schema:'text-generation/v1',representation:'mesh',topology:'independent-parts' as const,payload:{prompt:'A curved pavilion roof',frame} as unknown as Json});
function transport(provider:GenerationProvider){
  const requests:{method:string;path:string;body:Json|undefined}[]=[];
  const port:GenerationTransport={request:async(method,path,body)=>{
    requests.push({method,path,body});
    if(method==='POST')return provider==='tripo'?{code:0,data:{task_id:'task-1'}}:{result:'task-1'};
    return provider==='tripo'?{code:0,data:{task_id:'task-1',status:'success',output:{model_url:'https://cdn.example/model.glb'}}}:{id:'task-1',status:'SUCCEEDED',model_urls:{glb:'https://cdn.example/model.glb'}};
  },importModel:async(_url,frame,source)=>({...asset(provider),frame,sourceRefs:[source]}),wait:async()=>{}};
  return {port,requests};
}
test('two provider wire adapters switch on one input/output contract with frozen model versions',async()=>{
  const registry=new HybridModuleRegistry();const tripo=transport('tripo'),meshy=transport('meshy');
  registry.register(createGenerationAdapter('tripo',tripo.port));registry.register(createGenerationAdapter('meshy',meshy.port));
  for(const [provider,model] of [['tripo','v3.1-20260211'],['meshy','meshy-7']] as const){
    registry.select('shape.generate',{moduleId:provider+'-text-generation',version:'1',config:{model,maxPolls:1,pollIntervalMs:0}});
    const output=await registry.bind('shape.generate',generationInput()).execute(context());
    assert.equal(output.schema,'generated-mesh/v1');assert.equal(output.assets[0].representation,'mesh');
    assert.equal(object(output.payload).requestedModel,model);
  }
  assert.equal(tripo.requests[0].path,'/v3/generation/text-to-model');assert.equal(object(tripo.requests[0].body!).model,'v3.1-20260211');
  assert.equal(meshy.requests[0].path,'/openapi/v2/text-to-3d');assert.equal(object(meshy.requests[0].body!).mode,'preview');
});
test('download failure can be reconciled with query only and original paid identity',async()=>{
  const fake=transport('tripo');let fail=true;
  const transportPort={...fake.port,importModel:async(...args:Parameters<GenerationTransport['importModel']>)=>{if(fail)throw Error('download failed');return fake.port.importModel(...args);}};
  const registry=new HybridModuleRegistry();registry.register(createGenerationAdapter('tripo',transportPort));
  const config={model:'v3.1-20260211',maxPolls:1,pollIntervalMs:0};registry.select('shape.generate',{moduleId:'tripo-text-generation',version:'1',config});
  const store=new MemoryJobs(),jobs=new ModuleJobs(registry,store,id,hash),prepared=jobs.prepare('p','one','shape.generate',generationInput());
  const result=await prepared.run(context());assert.equal(result.state,'unknown');assert.equal(object(result.receipt!).taskId,'task-1');
  fail=false;const output=await collectGenerationResult(transportPort,result.receipt as unknown as GenerationReceipt,frame,config,context());
  assert.equal(output.assets.length,1);assert.equal(fake.requests.filter(r=>r.method==='POST').length,1);
});
test('pending, unsupported derivatives and missing receipt do not fabricate a model',async()=>{
  const registry=new HybridModuleRegistry(),fake=transport('meshy');
  registry.register(createGenerationAdapter('meshy',{...fake.port,request:async(method)=>method==='POST'?{result:'task-1'}:{id:'task-1',status:'IN_PROGRESS'}}));
  registry.select('shape.generate',{moduleId:'meshy-text-generation',version:'1',config:{model:'meshy-7',maxPolls:1,pollIntervalMs:0}});
  await assert.rejects(()=>registry.bind('shape.generate',generationInput()).execute(context()),/generation_pending/);
  assert.throws(()=>registry.bind('shape.generate',{...generationInput(),derivative:'analytic'}),/derivative_unsupported/);
  assert.throws(()=>registry.select('shape.generate',{moduleId:'meshy-text-generation',version:'1',config:{model:'latest',maxPolls:1,pollIntervalMs:0}}),/generation_model_must_be_pinned/);
});
