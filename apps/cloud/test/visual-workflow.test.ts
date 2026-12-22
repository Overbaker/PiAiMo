// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, OperationOrCode, TargetAddress, VisualReviewRequest } from '@aimo/contracts';
import type { RunRecord, ExecutionRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';
import { VisualWorkflow } from '../src/visual-workflow.js';
import { isTrustedViewPreparation, viewPreparationCapability } from '../src/visual-policy.js';
import { readFileSync } from 'node:fs';

function fixture(t:TestContext) {
  const path=mkdtempSync(join(tmpdir(),'aimo-visual-'));const store=new Store(path,true);t.after(()=>{store.close();rmSync(path,{recursive:true,force:true});});
  const target:TargetAddress={kind:'host_selector',deviceId:id(),hostInstanceId:id(),targetKind:'Grasshopper',scope:'GhDocument',documentId:id()};
  const run={projectId:'project',run:{runId:id(),conversationId:id(),acceptedAt:now(),frozenInput:{intent:'Build this reference model'},frozenInputRefs:[]}} as unknown as RunRecord;
  store.put('run',run.run.runId,run);const visual=new VisualWorkflow(store);
  const artifact=(execution?:ExecutionRecord):ArtifactRef=>{const ref={artifactId:id(),version:1};store.put('artifact',ref.artifactId+':1',{...ref,projectId:run.projectId,kind:'image',mediaType:'image/png',availability:'available',...(execution?{sourceExecutionId:execution.submit.executionId}:{})});if(execution){execution.snapshot.artifactRefs.push(ref);store.put('execution',execution.submit.executionId,execution);}return ref;};
  const execute=(visualChange=false,otherTarget=target,call?:OperationOrCode,repairsExecutionId?:string)=>{
    const e={submit:{executionId:id(),runId:run.run.runId,conversationId:run.run.conversationId,target:otherTarget,...(call?{operationOrCode:call}:{})},snapshot:{outcome:'succeeded',resultCompleteness:'complete',artifactRefs:[]},visualChange,...(repairsExecutionId?{repairsExecutionId}:{})} as unknown as ExecutionRecord;
    store.put('execution',e.submit.executionId,e);visual.changed(run,e);return e;
  };
  const reference=artifact();
  const obligation=visual.declare(run,{action:'declare',title:'Pavilion',criteria:['Full model visible','Two roof openings'],referenceRefs:[reference]},target);
  const review=(previewRef:ArtifactRef,extra:Partial<VisualReviewRequest>={})=>visual.review(run,{action:'review',obligationId:obligation.obligationId,previewRef,observation:'Both openings visible and framed.',differences:[],decision:'pass',visible:true,framed:true,...extra});
  return {store,visual,run,target,reference,obligation,execute,artifact,review};
}
test('successful geometry alone never completes required visual work',t=>{
  const f=fixture(t);f.execute(true);assert.throws(()=>f.visual.assertComplete(f.run),/visual review is incomplete/);
  const preview=f.artifact(f.execute());assert.throws(()=>f.review(preview),/Read the preview/);
  f.visual.read(f.run,preview,'read-preview');assert.throws(()=>f.review(preview),/each reference/);
  f.visual.read(f.run,f.reference,'read-reference');assert.equal(f.review(preview).state,'passed');assert.doesNotThrow(()=>f.visual.assertComplete(f.run));
});
test('empty and cropped screenshots are rejected, correction and a fresh image can pass',t=>{
  const f=fixture(t);f.execute(true);const first=f.artifact(f.execute());f.visual.read(f.run,f.reference,'ref');f.visual.read(f.run,first,'first');
  assert.throws(()=>f.review(first,{visible:false}),/cannot pass/);assert.throws(()=>f.review(first,{framed:false}),/cannot pass/);
  assert.equal(f.review(first,{decision:'revise',framed:false,differences:['Roof cut off'],nextAction:'Fit the full model in the viewport'}).state,'revise');
  f.execute(true);const second=f.artifact(f.execute());f.visual.read(f.run,second,'second');const passed=f.review(second);assert.equal(passed.state,'passed');assert.equal(passed.corrections,1);assert.equal(passed.reviews.length,2);
});
test('wrong target and old pictures cannot satisfy a later model change',t=>{
  const f=fixture(t);f.execute(true);f.visual.read(f.run,f.reference,'ref');
  const wrong=f.artifact(f.execute(false,{...f.target,documentId:id()} as TargetAddress));f.visual.read(f.run,wrong,'wrong');assert.throws(()=>f.review(wrong),/authorized target/);
  const old=f.artifact(f.execute());f.visual.read(f.run,old,'old');f.execute(true);assert.throws(()=>f.review(old),/latest model/);
  const fresh=f.artifact(f.execute());f.visual.read(f.run,fresh,'fresh');f.review(fresh);f.execute(false);assert.doesNotThrow(()=>f.visual.assertComplete(f.run));f.execute(true);assert.throws(()=>f.visual.assertComplete(f.run));
});
test('correction is bounded by observable change, not by a count',t=>{
  // 🔴 原先这里断言的是"第四次修订被拒"。那个计数器在真机 run e9fffc16 上把三次设计修订
  // 全耗在一个截图缺陷上，最终 blocked、无交付。现在改成目标导向：只要每一轮都真的改变了
  // 画面，就继续；任务级的续跑/deadline 上限另行承担。
  const f=fixture(t);f.visual.read(f.run,f.reference,'ref');f.execute(true);
  for(let i=0;i<5;i++){
    const picture=f.artifact(f.execute());f.visual.read(f.run,picture,'image-'+i);
    const result=f.review(picture,{decision:'revise',differences:['Shape mismatch'],nextAction:'Adjust proportions'});
    assert.equal(result.state,'revise','a fifth cycle that still moves the picture is not blocked by a count');
    f.execute(true);
  }
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,f.target));
  assert.equal(f.visual.messages(f.run.run.conversationId)[0]!.visualObligation!.reviews.length,5);
});

test('two consecutive cycles that change nothing observable stop the loop',t=>{
  const f=fixture(t);f.visual.read(f.run,f.reference,'ref');f.execute(true);
  // 同一份内容哈希 = 上一次改动没有产生任何可观察的效果。
  const still=(tag:string)=>{
    const ref={artifactId:id(),version:1};
    f.store.put('artifact',ref.artifactId+':1',{...ref,projectId:f.run.projectId,kind:'image',mediaType:'image/png',availability:'available',contentHash:'sha256:identical',sourceExecutionId:f.execute().submit.executionId});
    const e=f.store.all<ExecutionRecord>('execution').at(-1)!;e.snapshot.artifactRefs.push(ref);f.store.put('execution',e.submit.executionId,e);
    f.visual.read(f.run,ref,tag);return ref;
  };
  const a=still('a');f.review(a,{decision:'revise',differences:['Shape mismatch'],nextAction:'Adjust'});f.execute(true);
  const b=still('b');f.review(b,{decision:'revise',differences:['Shape mismatch'],nextAction:'Adjust'});f.execute(true);
  const c=still('c');
  assert.throws(()=>f.review(c,{decision:'revise',differences:['Shape mismatch'],nextAction:'Adjust'}),
    (error:any)=>error.error.code==='visual_no_observable_change');
  // 报告阻塞仍然可以，用的是 blocked 而不是被计数器强制。
  assert.doesNotThrow(()=>f.review(c,{decision:'blocked',differences:['Nothing moves'],nextAction:'Report the blocker'}));
});

test('continued runs retain obligations; unrelated requests cannot claim the old review',t=>{
  const f=fixture(t);f.execute(true);const picture=f.artifact(f.execute());f.visual.read(f.run,picture,'image');f.visual.read(f.run,f.reference,'ref');
  const next=structuredClone(f.run);next.run.runId=id();next.run.acceptedAt=new Date(Date.now()+1000).toISOString();next.run.frozenInput.intent='继续';f.store.put('run',next.run.runId,next);
  assert.equal(f.visual.list(next).length,1);assert.throws(()=>f.visual.assertComplete(next));
  assert.equal(f.visual.review(next,{action:'review',obligationId:f.obligation.obligationId,previewRef:picture,observation:'Checked both openings.',decision:'pass',differences:[],visible:true,framed:true}).state,'passed');
  const unrelated=structuredClone(next);unrelated.run.runId=id();unrelated.run.acceptedAt=new Date(Date.now()+2000).toISOString();unrelated.run.frozenInput.intent='Build another building';f.store.put('run',unrelated.run.runId,unrelated);assert.equal(f.visual.list(unrelated).length,0);
});

test('a newly observed external generation invalidates an accepted picture',t=>{
  const f=fixture(t);f.execute(true);
  const capture=f.execute(false,{...f.target,targetGeneration:1} as TargetAddress);const picture=f.artifact(capture);
  f.visual.read(f.run,f.reference,'ref');f.visual.read(f.run,picture,'preview');f.review(picture);
  f.visual.observeTarget(f.run,{...f.target,targetGeneration:2} as TargetAddress);
  assert.equal(f.visual.list(f.run)[0]!.state,'pending');assert.throws(()=>f.visual.assertComplete(f.run));
});

test('adding site geometry requires fresh combined evidence for the building and site',t=>{
  const f=fixture(t);f.execute(true);const first=f.artifact(f.execute());f.visual.read(f.run,f.reference,'ref');f.visual.read(f.run,first,'first');f.review(first);
  const site=f.visual.declare(f.run,{action:'declare',title:'Island and bridges',criteria:['Island and bridges visible'],referenceRefs:[]},f.target,'site');
  const changed=f.execute(false);changed.visualChange=true;f.store.put('execution',changed.submit.executionId,changed);f.visual.changed(f.run,changed,'site');
  assert.equal(f.visual.list(f.run)[0]!.state,'pending');assert.throws(()=>f.review(first),/latest model/);
  const combined=f.artifact(f.execute());f.visual.read(f.run,combined,'combined');f.review(combined);assert.throws(()=>f.visual.assertComplete(f.run));
  f.visual.review(f.run,{action:'review',obligationId:site.obligationId,previewRef:combined,observation:'Combined building, island and bridges are visible.',differences:[],decision:'pass',visible:true,framed:true});assert.doesNotThrow(()=>f.visual.assertComplete(f.run));
});

test('criteria declared before modeling bind on the first write and remain usable by a later adjustment step',t=>{
  const f=fixture(t);assert.equal(f.obligation.stepId,undefined);
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,f.target,'model-step'));
  const e=f.execute(false);e.visualChange=true;f.store.put('execution',e.submit.executionId,e);f.visual.changed(f.run,e,'model-step');
  assert.equal(f.visual.list(f.run)[0]!.stepId,'model-step');
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,f.target,'adjustment-step'));
  assert.equal(f.visual.declare(f.run,{action:'declare',title:'same target',criteria:['visible']},f.target).obligationId,f.obligation.obligationId);
});

test('another model change requires recording the newly captured preview first',t=>{
  const f=fixture(t);f.execute(true);const preview=f.artifact(f.execute());f.visual.read(f.run,f.reference,'ref');f.visual.read(f.run,preview,'preview');
  assert.throws(()=>f.visual.requireDeclared(f.run,f.target),/Before another model/);
  f.review(preview,{decision:'revise',visible:false,differences:['Empty view'],nextAction:'Fix visibility'});
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,f.target));
});

test('a blocked review can retain the last image after a later failed change without passing it',t=>{
  const f=fixture(t);f.execute(true);const preview=f.artifact(f.execute());f.visual.read(f.run,f.reference,'ref');f.visual.read(f.run,preview,'preview');
  f.review(preview,{decision:'revise',differences:['Wrong proportions'],nextAction:'Adjust proportions'});f.execute(true);
  const result=f.review(preview,{decision:'blocked',differences:['Later change failed; current appearance is unverified'],nextAction:'Inspect the failed execution before further writes'});
  assert.equal(result.state,'blocked');assert.throws(()=>f.visual.assertComplete(f.run));
});

/** 受控的 view-preparation：白名单里唯一的合格出口，Rhino 侧今天还没有对等算子（任务 6.2）。 */
const prepare:OperationOrCode={kind:'operation',name:'gh_prepare_preview',version:'1.1.0',parameters:{}};

test('a capture fault is reported as an acquisition problem, not charged to a correction budget',t=>{
  const f=fixture(t);f.visual.read(f.run,f.reference,'ref');f.execute(true);
  const first=f.artifact(f.execute());f.visual.read(f.run,first,'first');
  f.review(first,{decision:'revise',visible:false,differences:['Wireframe instead of the requested shaded mode'],nextAction:'Repair the display mode and capture again'});
  // e9fffc16 的形状：反复"修图"。既不该扣任何预算，也不该因为次数被拦。
  for(let i=0;i<4;i++)f.execute(true,f.target,prepare);
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,f.target,undefined,true));
  f.review(first,{decision:'blocked',differences:['Display mode cannot be repaired from here'],nextAction:'Report the capture fault with the partial results'});
  // blocked 时给出的是「怎么修图」的具体出口，不是「预算用完了」。
  assert.throws(()=>f.visual.requireDeclared(f.run,f.target),/gh_prepare_preview/);
  assert.throws(()=>f.visual.assertComplete(f.run));
});

test('both host lanes now name their own controlled exit, and a lane without one still says so',t=>{
  const f=fixture(t);
  // 6.2 之前 Rhino 没有受控出口，这里断言的是"照实说缺能力"。现在它有了 `prepare_viewport`，
  // 所以断言改成"指名自己的出口，不指向别的 lane"。缺能力那条路径由下面的 router_local 覆盖。
  const rhino={...f.target,targetKind:'Rhino',scope:'RhinoDocument'} as TargetAddress;
  const item=f.visual.declare(f.run,{action:'declare',title:'Rhino facade',criteria:['Shaded facade visible']},rhino,'rhino-step');
  f.execute(true,rhino);const wireframe=f.artifact(f.execute(false,rhino));f.visual.read(f.run,wireframe,'wireframe');
  f.visual.review(f.run,{action:'review',obligationId:item.obligationId,previewRef:wireframe,observation:'Wireframe only.',differences:['Wireframe instead of shaded'],decision:'blocked',visible:true,framed:true,nextAction:'Repair the display mode'});
  assert.throws(()=>f.visual.requireDeclared(f.run,rhino),/prepare_viewport/);
  assert.doesNotThrow(()=>{const m=f.visual.requireDeclared;void m;});
  // 没有宿主 lane 的目标今天仍然没有受控出口，必须照实说，而不是指向某条 lane 的算子。
  const local={kind:'router_local',deviceId:id()} as TargetAddress;
  assert.equal(viewPreparationCapability(local),undefined);
});

test('trusted read-only work never invalidates an accepted picture',t=>{
  const f=fixture(t);
  f.execute(false);f.execute(false,f.target,prepare);
  assert.equal(f.visual.list(f.run)[0]!.state,'pending');
  assert.equal(f.visual.list(f.run)[0]!.corrections,0,'a read-only query is not a correction');
});

test('the trusted view-preparation whitelist, the capability lookup and the dispatch guard stay synonymous',t=>{
  // 🔴 三处曾经各写一份判断。任落下一处，受控算子就会一边被当成准备、一边被派发前的守卫当成
  // 普通设计改动挡掉（失败方向保守，但模型会收到自相矛盾的指引）。
  for(const [kind,name] of [['Grasshopper','gh_prepare_preview'],['Rhino','prepare_viewport']] as const){
    const target={kind:'host_selector',deviceId:id(),hostInstanceId:id(),targetKind:kind,scope:kind==='Rhino'?'RhinoDocument':'GhDocument',documentId:id()} as TargetAddress;
    const exit=viewPreparationCapability(target);
    assert.equal(exit,name,`${kind} must name its own controlled exit`);
    assert.ok(isTrustedViewPreparation({kind:'operation',name:exit!,version:name==='gh_prepare_preview'?'1.1.0':'1.0.0',parameters:{}} as OperationOrCode),
      `${exit} is offered as the exit, so it must also be trusted`);
  }
  // sessions 必须调用同一个判定，而不是再写一份字面量。
  const dispatch=readFileSync(new URL('../src/sessions.ts',import.meta.url),'utf8');
  assert.match(dispatch,/const viewPreparation = isTrustedViewPreparation\(call, target, catalog\)/);
  assert.match(dispatch,/requireDeclared\(record, target, visualStep, viewPreparation\)/);
  assert.ok(!/call\.name === 'gh_prepare_preview'/.test(dispatch),'no second copy of the judgement in sessions.ts');
  // 任意代码自称只改相机仍然不是受控准备。
  assert.equal(isTrustedViewPreparation({kind:'code',language:'csharp',codeArtifactRef:{artifactId:id(),version:1}} as unknown as OperationOrCode),false);
});

test('a prepare+capture sequence is trusted with the legacy capture version only while the catalog offers no 1.1.0',()=>{
  // run a16daa18：宿主插件只上报 capture_viewport@1.0.0，序列被当成设计改动，自己截的图立即过期，每个视角多一次往返。
  const target={kind:'host_selector',deviceId:id(),hostInstanceId:id(),targetKind:'Rhino',scope:'RhinoDocument',documentId:id()} as TargetAddress;
  const op=(name:string,version:string,mutability:'read_only'|'mutating'='read_only')=>({name,version,source:'host',targetKind:'Rhino',scope:'RhinoDocument',mutability,parameterSchema:{type:'object',properties:{},additionalProperties:false}});
  const catalog=(ops:ReturnType<typeof op>[])=>({deviceId:target.deviceId,catalogHash:'sha256:test',observedAt:new Date().toISOString(),completeness:'complete',routerStatus:'Ready',hostStatus:'Ready',operations:ops,codeLanes:[],supportsHostContinuation:false}) as unknown as Parameters<typeof isTrustedViewPreparation>[2];
  const sequence=(captureVersion:string,extra:OperationOrCode[]=[])=>({kind:'sequence',steps:[{kind:'operation',name:'prepare_viewport',version:'1.0.0',parameters:{}},...extra,{kind:'operation',name:'capture_viewport',version:captureVersion,parameters:{}}],onFailure:'Abort'}) as unknown as OperationOrCode;
  const legacy=catalog([op('prepare_viewport','1.0.0'),op('capture_viewport','1.0.0'),op('delete_object','1.0.0','mutating')]);
  const current=catalog([op('prepare_viewport','1.0.0'),op('capture_viewport','1.1.0')]);
  assert.equal(isTrustedViewPreparation(sequence('1.0.0'),target,legacy),true,'legacy plugin: its only capture version ends a trusted inspection');
  assert.equal(isTrustedViewPreparation(sequence('1.0.0'),target,current),false,'a catalog with 1.1.0 keeps the exact pin');
  assert.equal(isTrustedViewPreparation(sequence('1.1.0'),target,current),true);
  assert.equal(isTrustedViewPreparation(sequence('1.1.0'),target,legacy),false,'an unlisted version is never trusted');
  assert.equal(isTrustedViewPreparation(sequence('1.0.0',[{kind:'operation',name:'delete_object',version:'1.0.0',parameters:{}} as OperationOrCode]),target,legacy),false,'a mutating step still makes it a design change');
});

test('an unusable GH preview with a bound Rhino output can be verified through Rhino instead',t=>{
  // 真机 run 1580d00f：GH 预览空白 → 条目采集受阻 → 烘焙进 Rhino 的写入也被挡 → 只能失败。
  const f=fixture(t);f.store.delete('visual_obligation',f.obligation.obligationId);
  const rhinoDocumentId=id();
  const gh={...f.target,documentId:id(),rhinoDocumentId} as TargetAddress;
  const rhino={kind:'host_selector',deviceId:f.target.deviceId,hostInstanceId:(f.target as {hostInstanceId:string}).hostInstanceId,targetKind:'Rhino',scope:'RhinoDocument',documentId:rhinoDocumentId} as TargetAddress;
  const ghItem=f.visual.declare(f.run,{action:'declare',title:'GH map',criteria:['Map visible']},gh,'gh-step');
  const rhinoItem=f.visual.declare(f.run,{action:'declare',title:'Rhino map',criteria:['Map visible']},rhino,'rhino-step');
  f.visual.read(f.run,f.reference,'ref');
  f.execute(true,gh);const blank=f.artifact(f.execute(false,gh));f.visual.read(f.run,blank,'blank');
  f.visual.review(f.run,{action:'review',obligationId:ghItem.obligationId,previewRef:blank,observation:'Empty viewport.',differences:['Nothing drawn'],decision:'blocked',visible:false,framed:false,nextAction:'Verify through Rhino'});
  // 采集受阻不再封死这条目标上的写入：烘焙进绑定的 Rhino 文档是换 lane 取证。
  assert.doesNotThrow(()=>f.visual.requireDeclared(f.run,gh));
  assert.throws(()=>f.visual.assertComplete(f.run),(error:any)=>error.error.code==='visual_evidence_blocked' && /capture_viewport/.test(error.error.message));
  // 烘焙：GH 写入同时作废绑定 Rhino 文档上的画面。
  const bake=f.execute(true,gh);
  assert.ok(f.visual.list(f.run).find(v=>v.obligationId===rhinoItem.obligationId)!.modelExecutionIds.includes(bake.submit.executionId));
  const shot=f.artifact(f.execute(false,rhino));f.visual.read(f.run,shot,'shot');
  f.visual.review(f.run,{action:'review',obligationId:rhinoItem.obligationId,previewRef:shot,observation:'Map visible and framed.',differences:[],decision:'pass',visible:true,framed:true});
  assert.doesNotThrow(()=>f.visual.assertComplete(f.run));
  // 之后再改 GH，旧的 Rhino 通过不再算数。
  f.execute(true,gh);
  assert.throws(()=>f.visual.assertComplete(f.run));
});

test('a usable GH preview with design differences is not replaced by Rhino evidence',t=>{
  const f=fixture(t);
  const rhinoDocumentId=id();
  const gh={...f.target,documentId:id(),rhinoDocumentId} as TargetAddress;
  const ghItem=f.visual.declare(f.run,{action:'declare',title:'GH map',criteria:['Map visible']},gh,'gh-step');
  f.visual.read(f.run,f.reference,'ref');
  f.execute(true,gh);const picture=f.artifact(f.execute(false,gh));f.visual.read(f.run,picture,'picture');
  f.visual.review(f.run,{action:'review',obligationId:ghItem.obligationId,previewRef:picture,observation:'Coast is wrong.',differences:['Coastline shifted'],decision:'blocked',visible:true,framed:true,nextAction:'Report'});
  assert.throws(()=>f.visual.requireDeclared(f.run,gh),(error:any)=>error.error.code==='visual_review_blocked');
});

// aimo-run-latency-economy D22 (run 2b65b942): a target with no capture operation cannot yield a preview, so a
// blocked review must be recordable without one, and completion must stop truthfully instead of asking for repairs.
function observeCatalog(f:ReturnType<typeof fixture>,operations:string[]):void {
  const deviceId=f.target.deviceId;
  f.store.put('discovery',deviceId,{targets:{deviceId,observedAt:now(),completeness:'complete',targets:[{target:f.target,availability:'Ready'}]},capabilities:{deviceId,catalogHash:'sha256:catalog',observedAt:now(),completeness:'complete',routerStatus:'Ready',hostStatus:'Ready',
    operations:operations.map(name=>({name,version:'1.1.0',source:'host',scope:'GhDocument',targetKind:'Grasshopper',mutability:'read_only'})),codeLanes:[],supportsHostContinuation:false}});
}
const blockedWithoutPreview=(f:ReturnType<typeof fixture>)=>f.visual.review(f.run,{action:'review',obligationId:f.obligation.obligationId,observation:'This target offers no capture operation.',differences:[],decision:'blocked',visible:false,framed:false,nextAction:'Report the missing capture capability with the partial results.'});
test('a blocked review without a preview is accepted when the catalog observes no capture operation',t=>{
  const f=fixture(t);f.execute(true);observeCatalog(f,['gh_get_canvas_state','gh_save_document']);
  const value=blockedWithoutPreview(f);
  assert.equal(value.state,'blocked');
  const review=value.reviews.at(-1)!;
  assert.equal(review.acquisition,'no_capture_operation');assert.equal(review.previewRef,undefined);assert.equal(review.visible,false);
  assert.throws(()=>f.visual.assertComplete(f.run),(error:any)=>error.error.code==='visual_evidence_blocked');
  assert.throws(()=>f.visual.requireDeclared(f.run,f.target),(error:any)=>error.error.code==='visual_review_blocked' && /No capture operation is observed/.test(error.error.message));
  assert.equal(f.visual.messages(f.run.run.conversationId)[0]!.artifactRefs.length,1,'only the reference image; no preview ref');
});
test('a blocked review without a preview is refused while a capture operation is observed or the catalog is unknown',t=>{
  const f=fixture(t);f.execute(true);
  assert.throws(()=>blockedWithoutPreview(f),(error:any)=>error.error.code==='visual_review_incomplete' && /No complete current catalog/.test(error.error.message));
  observeCatalog(f,['gh_capture_preview']);
  assert.throws(()=>blockedWithoutPreview(f),(error:any)=>error.error.code==='visual_review_incomplete' && /gh_capture_preview/.test(error.error.message));
  assert.throws(()=>f.visual.review(f.run,{action:'review',obligationId:f.obligation.obligationId,observation:'x',differences:[],decision:'blocked',visible:false,framed:false}),(error:any)=>error.error.code==='visual_review_incomplete');
  assert.throws(()=>f.visual.assertComplete(f.run),(error:any)=>error.error.code==='visual_review_required');
});


test('previewless blocked review refuses stale, unavailable, and wrong-target observations', t => {
  for (const invalid of ['staleCatalog', 'staleTarget', 'hostNotReady', 'targetNotReady', 'wrongTarget', 'incomplete'] as const) {
    const f = fixture(t); f.execute(true); observeCatalog(f, []);
    const discovery = f.store.get<any>('discovery', f.target.deviceId)!;
    if (invalid === 'staleCatalog') discovery.capabilities.observedAt = new Date(Date.now() - 30_001).toISOString();
    if (invalid === 'staleTarget') discovery.targets.observedAt = new Date(Date.now() - 30_001).toISOString();
    if (invalid === 'hostNotReady') discovery.capabilities.hostStatus = 'NotAdvertised';
    if (invalid === 'targetNotReady') discovery.targets.targets[0].availability = 'Busy';
    if (invalid === 'wrongTarget') discovery.targets.targets[0].target = { ...f.target, documentId: id() };
    if (invalid === 'incomplete') discovery.capabilities.completeness = 'partial';
    f.store.put('discovery', f.target.deviceId, discovery);
    assert.throws(() => blockedWithoutPreview(f), (error: any) => error.error.code === 'visual_review_incomplete', invalid);
  }
});
