// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { HybridModuleRegistry, ModuleJobs, canonical, fromWorld, toWorld, type Json, type ModelingModule } from '../src/core/index.js';
import { createPatchFitter, createProgramFitter, MemoryJobs } from '../src/adapters/index.js';
import { context, frame, hash, id, input } from './helpers.js';

test('switches backends independently; admitted profile and input cannot be changed', async () => {
  const registry = new HybridModuleRegistry(); registry.register(createPatchFitter('coordinate-search')); registry.register(createPatchFitter('analytic-gradient'));
  const profile = {moduleId:'bezier-coordinate-search',version:'1',config:{}};
  registry.select('shape.fit.geometry',profile);
  const source = input(), old = registry.bind('shape.fit.geometry',source);
  source.baselineRevision = 'changed'; profile.moduleId = 'missing';
  registry.select('shape.fit.geometry',{moduleId:'bezier-analytic-gradient',version:'1',config:{}});
  const latest = registry.bind('shape.fit.geometry',input());
  const [a,b] = await Promise.all([old.execute(context()), latest.execute(context())]);
  assert.equal((a.payload as Record<string,Json>).method,'coordinate-search');
  assert.equal((b.payload as Record<string,Json>).method,'analytic-gradient');
  assert.equal(old.profile.moduleId,'bezier-coordinate-search');
  assert.throws(()=>{old.profile.version='2';},TypeError);
  assert.equal(registry.discover().length,2);
});

test('rejects schema, unit, topology, representation, gradients, config and missing implementation', () => {
  const registry = new HybridModuleRegistry(); registry.register(createPatchFitter('coordinate-search'));
  registry.select('shape.fit.geometry',{moduleId:'bezier-coordinate-search',version:'1',config:{}});
  for (const [field,value,code] of [
    ['schema','other','input_schema_mismatch'],['unit','inch','unit_unsupported'],['topology','closed-solid','topology_unsupported'],
    ['representation','latent','representation_unsupported'],['derivative','autodiff','derivative_unsupported'],
  ]) assert.throws(()=>registry.bind('shape.fit.geometry',{...input(),[field]:value}),new RegExp(code));
  assert.throws(()=>registry.select('shape.fit.geometry',{moduleId:'unknown',version:'1',config:{}}),/module_unavailable/);
  assert.throws(()=>registry.select('shape.fit.geometry',{moduleId:'bezier-coordinate-search',version:'1',config:{silent:true}}),/config_unsupported/);
  assert.throws(()=>registry.register(createPatchFitter('coordinate-search')),/module_already_registered/);
  assert.throws(()=>registry.bind('shape.fit.geometry',{...input(),payload:{large:'x'.repeat(262145)}}),/payload_too_large/);
});

test('large assets stay references and unit/axis normalization is reversible', async () => {
  const source = input(); assert.ok(canonical(source).length < 20000); assert.equal(source.assets[0].bytes,100_000_000);
  const f = {...frame,unit:'mm' as const,scale:2,origin:[20,-10,3] as [number,number,number],rotation:[[0,-1,0],[1,0,0],[0,0,1]] as typeof frame.rotation};
  const p:[number,number,number]=[123,-234,456], roundtrip = fromWorld(toWorld(p,f),f);
  roundtrip.forEach((v,i)=>assert.ok(Math.abs(v-p[i])<1e-9));
  assert.throws(()=>toWorld(p,{...f,rotation:[[2,0,0],[0,1,0],[0,0,1]]}),/rotation_not_orthonormal/);
  const ctx = context(), data = new Uint8Array([1,2,3]);
  const ref = await ctx.assets.write(data,{mediaType:'model/gltf-binary',representation:'mesh',frame,sourceRefs:[]},ctx.signal);
  data[0]=9; assert.deepEqual(await ctx.assets.read(ref,ctx.signal),new Uint8Array([1,2,3]));
  await assert.rejects(()=>ctx.assets.read({...ref,hash:hash('wrong')},ctx.signal),/asset_unavailable/);
});

test('program model port supports explicit profile switching without executing returned code', async () => {
  const registry = new HybridModuleRegistry(); registry.register(createProgramFitter()); const seen:string[]=[];
  const p = {...input(),schema:'program-fit/v1',representation:'parameter-program',payload:{program:'old',diagnostics:['increase roof rise']} };
  for (const name of ['model-a','model-b']) {
    registry.select('shape.fit.program',{moduleId:'llm-program-fitter',version:'1',config:{provider:'test',model:name,instruction:'Repair using measurements'}});
    const output = await registry.bind('shape.fit.program',p).execute({...context(),model:{complete:async req=>{seen.push(req.id);return {output:{program:'candidate'},observedModel:{provider:req.provider,id:req.id}};}}});
    assert.equal(output.observedModel?.id,name); assert.deepEqual(output.diagnostics,['candidate_not_executed']);
  }
  assert.deepEqual(seen,['model-a','model-b']);
  await assert.rejects(()=>registry.bind('shape.fit.program',p).execute({...context(),model:{complete:async()=>({output:{program:'x'},observedModel:{provider:'test',id:'wrong'}})}}),/model_identity_mismatch/);
});

test('job idempotency and profile identities prevent duplicate execution', async () => {
  const registry = new HybridModuleRegistry(), store = new MemoryJobs(); registry.register(createPatchFitter('analytic-gradient'));
  registry.select('shape.fit.geometry',{moduleId:'bezier-analytic-gradient',version:'1',config:{}});
  const jobs = new ModuleJobs(registry,store,id,hash), a=jobs.prepare('project-a','same','shape.fit.geometry',input()), b=jobs.prepare('project-a','same','shape.fit.geometry',input());
  assert.equal(a.record.id,b.record.id);
  assert.equal((await a.run(context())).state,'succeeded'); assert.equal((await b.run(context())).state,'succeeded');
  assert.equal(store.get('project-b',a.record.id),undefined);
  assert.throws(()=>jobs.prepare('project-a','same','shape.fit.geometry',{...input(),intentRevision:'other'}),/submission_conflict/);
});

test('lost provider response stays unknown and cancelled late output cannot publish', async () => {
  const registry = new HybridModuleRegistry(), store = new MemoryJobs(); let release!:()=>void, entered!:()=>void;
  const barrier=new Promise<void>(r=>release=r), started=new Promise<void>(r=>entered=r);
  const base = createPatchFitter('analytic-gradient');
  const module:ModelingModule = {...base,execute:async (_input,_config,ctx)=>{await ctx.checkpoint({providerJobId:'external-1'});entered();await barrier;throw Error('response lost');}};
  registry.register(module); registry.select('shape.fit.geometry',{moduleId:base.manifest.id,version:'1',config:{}});
  const jobs=new ModuleJobs(registry,store,id,hash), job=jobs.prepare('p','lost','shape.fit.geometry',input());
  const run=job.run(context()); await started; release(); const result=await run;
  assert.equal(result.state,'unknown');assert.deepEqual(result.receipt,{providerJobId:'external-1'});
  await assert.rejects(()=>jobs.prepare('p','lost','shape.fit.geometry',input()).run(context()),/job_not_queued/);
  const cancelled=jobs.prepare('p','cancel','shape.fit.geometry',input()); jobs.cancel('p',cancelled.record.id);
  await assert.rejects(()=>cancelled.run(context()),/job_not_queued/);
});

test('cancellation during execution rejects a late successful result', async () => {
  const registry=new HybridModuleRegistry(), store=new MemoryJobs();const base=createPatchFitter('analytic-gradient');
  let release!:()=>void, start!:()=>void;const barrier=new Promise<void>(r=>release=r), started=new Promise<void>(r=>start=r);
  registry.register({...base,execute:async(...args)=>{start();await barrier;return base.execute(...args);}});
  registry.select('shape.fit.geometry',{moduleId:base.manifest.id,version:'1',config:{}});
  const jobs=new ModuleJobs(registry,store,id,hash), job=jobs.prepare('p','late','shape.fit.geometry',input());
  const running=job.run(context());await started;jobs.cancel('p',job.record.id);release();
  assert.equal((await running).state,'cancelled');assert.equal(store.get('p',job.record.id)?.output,undefined);
});
