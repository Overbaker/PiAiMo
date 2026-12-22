// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requestedModelFile} from '../src/continuation-evidence.js';
import {actor,newTask,serviceAt,ManagedPiFactory,executionResult} from './support/round2.js';
import {id,now} from '../src/store.js';
import {Artifacts} from '../src/artifacts.js';
import {publishParameterProgram} from '../src/parameter-programs.js';
import {TaskProgress} from '../src/task-progress.js';

const fullIntent=readFileSync(new URL('./fixtures/optional-gh-benchmark-intent.txt',import.meta.url),'utf8');
test('exact frozen benchmark prompt has no mandatory GH file',()=>assert.equal(requestedModelFile(fullIntent),undefined));
test('GH alternatives, examples and conditional outputs are not mandatory files',()=>{
 for(const intent of ['不需要上传整个3DM模型，只需要提供截图/GH等轻量文件','交付截图/GH文件','交付GH文件或截图','交付截图或GH文件','示例：交付GH文件。实际只交付PNG。','例如交付GH文件。','“交付GH文件”是一个示例。只交付截图。','如果生成GH，则交付GH文件。','只有生成并验证GH时才交付GH文件。','If a GH definition is generated, deliver the GH file.','Deliver screenshots or a GH file.','请不要交付GH文件','本次不要导出GH文件','please do not deliver a GH file','本轮禁止再导出GH定义','Please never deliver a GH file.','可以交付GH文件','You may deliver a GH file.','交付GH文件（如果实际生成）','Deliver a GH file if one was generated.'])assert.equal(requestedModelFile(intent),undefined,intent);
});
test('explicit GH files or definitions remain required despite screenshots or a declined Rhino upload',()=>{
 for(const intent of ['交付GH文件','交付GH定义及截图','请导出可编辑的GH参数化文件','请交付Grasshopper definition and screenshots','不要上传整个3DM模型；交付GH文件和截图。','不需要上传整个3DM模型，只需要提供截图/GH等轻量文件。必须交付GH定义及截图。','不要保存Rhino模型，交付GH定义。','交付 "facade.gh" 和截图','Export models/facade.gh','Deliver a GH file and screenshots.','不要忘记交付GH文件','请不要忘记交付GH文件','Do not forget to deliver a GH file.'])assert.equal(requestedModelFile(intent),'.gh',intent);
 for(const intent of ['交付可下载的Rhino模型','请保存模型到facade.3dm','Save the Rhino model file.'])assert.equal(requestedModelFile(intent),'.3dm',intent);
 assert.equal(requestedModelFile('不要交付GH文件，只交付截图'),undefined);
});

async function readyFixture(t:any,intentText=fullIntent){
 const directory=mkdtempSync(join(tmpdir(),'optional-gh-complete-')),service=serviceAt(directory,new ManagedPiFactory(),true);t.after(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
 const {project,conversation,intent}=newTask(service),runId=id(),target={kind:'host_selector' as const,deviceId:id(),hostInstanceId:id(),targetKind:'Rhino' as const,scope:'RhinoDocument' as const,documentId:id(),targetGeneration:1};
 const record:any={projectId:project.projectId,principalId:actor.principalId,bundle:service.bundle,modelState:'running',metrics:{modelTurns:0,invalidToolCalls:0},run:{runId,conversationId:conversation.conversationId,acceptedAt:now(),revision:0,eventCursor:0,phase:'running',outcome:null,frozenInput:{...intent,intent:intentText},frozenInputRefs:[],executionSummaries:[],artifactRefs:[],selectedTarget:target,cancelSummary:{requested:false,modelStopped:false,executions:[]}}};service.store.put('run',runId,record);
 const artifacts=new Artifacts(service.store,service.auth,'http://localhost',()=>{}),progress=new TaskProgress(service.store,true);
 await progress.mutate(record,id(),{action:'create',subject:'核验并交付轻量成果',delivery:'response',checks:['整体和转角已核验'],deliveries:['截图和成功参数程序']});await progress.mutate(record,id(),{action:'update',id:1,status:'in_progress'});
 const program=publishParameterProgram(artifacts,project.projectId,runId,{title:'Verified facade fixture',lane:'CSharpCode',parameters:[{name:'height',label:'height',type:'number',default:1,minimum:0,maximum:10}],template:'public class Script_Instance : AiMoCore.CSharpScriptInstance { public override AiMoCore.ScriptReturnValue Main() { return {{aimo:height}}; } }'});
 const code=artifacts.createManaged(project.projectId,runId,'facade.default.cs','public class Script_Instance : AiMoCore.CSharpScriptInstance { public override AiMoCore.ScriptReturnValue Main() { return 1; } }','code','text/plain');
 const modelId=id(),modelResult=executionResult(modelId),modelExecution:any={submit:{executionId:modelId,runId,conversationId:conversation.conversationId,projectId:project.projectId,target,operationOrCode:{kind:'code',lane:'CSharpCode',codeArtifactRef:code},inputBindings:[]},toolCallId:id(),snapshot:modelResult.snapshot,result:modelResult,visualChange:true};service.store.put('execution',modelId,modelExecution);
 const obligation=service.visual.declare(record,{action:'declare',title:'Facade',criteria:['整体完整','转角清晰'],referenceRefs:[]},target);service.visual.changed(record,modelExecution);
 const images=[];
 for(const name of ['overall.png','corner.png']){
  const executionId=id(),ref=artifacts.createManaged(project.projectId,runId,name,'fixture image evidence','image','image/png'),artifact=artifacts.get(ref);service.store.put('artifact',ref.artifactId+':1',{...artifact,sourceExecutionId:executionId});
  const result=executionResult(executionId);result.snapshot.artifactRefs=[ref];service.store.put('execution',executionId,{submit:{executionId,runId,conversationId:conversation.conversationId,projectId:project.projectId,target,operationOrCode:{kind:'operation',name:'capture_viewport',version:'1.0.0',parameters:{}},inputBindings:[]},toolCallId:id(),snapshot:result.snapshot,result});images.push(ref);
 }
 const refs=[...images,program.programRef];record.run.artifactRefs=[...refs,code];service.store.put('run',runId,record);
 return {service,record,runId,refs,images,progress,obligation,async finish(){
  for(const [index,ref] of images.entries()){service.visual.read(record,ref,id());service.visual.review(record,{action:'review',obligationId:obligation.obligationId,previewRef:ref,observation:index?'转角检查：完整且清晰':'整体检查：完整且清晰',differences:[],decision:'pass',visible:true,framed:true});}
  const messageId=id();progress.associate(runId,'message:'+messageId);progress.delivered({messageId,runId,role:'assistant',text:'整体和转角已检查，截图和参数程序已交付。',artifactRefs:refs,createdAt:now()});
  await progress.mutate(record,id(),{action:'update',id:1,status:'completed',review:{checks:['两张预览通过整体和转角检查'],deliveries:['成功参数程序及截图可用']}});
 }};
}

test('actual complete accepts the exact intent only after visual and plan gates pass',async t=>{
 const f=await readyFixture(t);const complete=()=> (f.service as any).complete(f.runId,'轻量成果已完成',f.refs);
 assert.throws(complete,(error:any)=>error.error?.code==='visual_review_required');
 await f.finish();assert.equal(f.service.visual.list(f.record)[0]!.reviews.filter(review=>review.decision==='pass').length,2);assert.doesNotThrow(()=>f.progress.assertComplete(f.record));
 assert.doesNotThrow(complete);const saved=f.service.store.require<any>('run',f.runId);assert.ok(saved.completion?.verifiedAt);assert.deepEqual(saved.run.deliverableRefs,f.refs);assert.equal(saved.completionFailure,undefined);
});

test('continuation completes from prior passed previews/program without redoing host work or rewriting failed history',async t=>{
 const f=await readyFixture(t);await f.finish();const original=f.service.store.require<any>('run',f.runId);original.run.phase='terminal';original.run.outcome='failed';original.modelState='stopped';original.completionFailure='model_file_delivery_required';f.service.store.put('run',f.runId,original);
 const runId=id(),continued={...structuredClone(original),modelState:'running',run:{...structuredClone(original.run),runId,acceptedAt:new Date(Date.parse(original.run.acceptedAt)+1000).toISOString(),phase:'running',outcome:null,frozenInput:{...original.run.frozenInput,intent:'继续'},artifactRefs:[]}};delete continued.completionFailure;f.service.store.put('run',runId,continued);
 const executionCount=f.service.store.all('execution').length;(f.service as any).complete(runId,'交付已有两张通过截图及成功程序',f.refs);
 assert.ok(f.service.store.require<any>('run',runId).completion?.verifiedAt);assert.equal(f.service.store.all('execution').length,executionCount);assert.deepEqual(f.service.store.require<any>('run',f.runId),original);
});

for(const originalIntent of ['交付GH定义及截图','交付可下载的Rhino模型'])test(`continuation retains mandatory native file obligation: ${originalIntent}`,async t=>{
 const f=await readyFixture(t,originalIntent);await f.finish();const original=f.service.store.require<any>('run',f.runId);original.run.phase='terminal';original.run.outcome='failed';f.service.store.put('run',f.runId,original);
 const runId=id(),continued={...structuredClone(original),run:{...structuredClone(original.run),runId,acceptedAt:new Date(Date.parse(original.run.acceptedAt)+1000).toISOString(),phase:'running',outcome:null,frozenInput:{...original.run.frozenInput,intent:'继续'},artifactRefs:[]}};f.service.store.put('run',runId,continued);
 assert.throws(()=>(f.service as any).complete(runId,'PNG不能代替明确要求的原生文件',f.refs),(error:any)=>error.error?.code==='model_file_delivery_required');assert.equal(f.service.store.require<any>('run',runId).completion,undefined);
});
