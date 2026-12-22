// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridModuleRegistry, ModuleJobs, object, requireThat } from '../src/core/index.js';
import { MemoryJobs, createComputeModule, createPatchFitter } from '../src/adapters/index.js';
import { context, hash, id, input } from './helpers.js';

test('standalone and host-shaped injected ports share the same compute and asset contract',async()=>{
  const registry=new HybridModuleRegistry();const manifest={...createPatchFitter('analytic-gradient').manifest,id:'isolated-fit',implementation:'test-compute/1'};
  registry.register(createComputeModule(manifest,'fit-roof',()=>{},p=>requireThat(object(p).ok===true,'bad_result')));
  registry.select('shape.fit.geometry',{moduleId:manifest.id,version:'1',config:{}});
  for(const scope of ['standalone','host-project-1']){
    const jobs=new ModuleJobs(registry,new MemoryJobs(),id,hash);let calls=0;
    const result=await jobs.prepare(scope,'run','shape.fit.geometry',input()).run({...context(),compute:{execute:async(operation,payload,signal)=>{
      assert.equal(operation,'fit-roof');signal.throwIfAborted();assert.equal(object(payload).maxIterations,1000);calls++;return {ok:true};
    }}});
    assert.equal(result.state,'succeeded');assert.equal(calls,1);
  }
});

test('retry of an admitted submission retains its original module after profile switch',async()=>{
  const registry=new HybridModuleRegistry();registry.register(createPatchFitter('coordinate-search'));registry.register(createPatchFitter('analytic-gradient'));
  registry.select('shape.fit.geometry',{moduleId:'bezier-coordinate-search',version:'1',config:{}});
  const jobs=new ModuleJobs(registry,new MemoryJobs(),id,hash),a=jobs.prepare('p','stable','shape.fit.geometry',input());
  registry.select('shape.fit.geometry',{moduleId:'bezier-analytic-gradient',version:'1',config:{}});
  const retry=jobs.prepare('p','stable','shape.fit.geometry',input());
  assert.equal(retry.record.id,a.record.id);assert.equal(retry.record.profile.moduleId,'bezier-coordinate-search');
  assert.equal(object((await retry.run(context())).output!.payload).method,'coordinate-search');
});

test('independent module calls can overlap without adding another scheduler',async()=>{
  const registry=new HybridModuleRegistry();const base=createPatchFitter('analytic-gradient');
  let starts=0,release!:()=>void;const barrier=new Promise<void>(r=>release=r);
  registry.register({...base,execute:async(...args)=>{starts++;if(starts===2)release();await barrier;return base.execute(...args);}});
  registry.select('shape.fit.geometry',{moduleId:base.manifest.id,version:'1',config:{}});
  const jobs=new ModuleJobs(registry,new MemoryJobs(),id,hash);
  const [a,b]=await Promise.all([jobs.prepare('p','roof-a','shape.fit.geometry',input()).run(context()),jobs.prepare('p','roof-b','shape.fit.geometry',input()).run(context())]);
  assert.equal(starts,2);assert.equal(a.state,'succeeded');assert.equal(b.state,'succeeded');
});
