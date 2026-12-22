// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Isolated real Cloud + published Web, with an explicit offline tutorial provider.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { courtyardSvg } from './scene.mjs';
const source=resolve(process.env.AIMO_TUTORIAL_SOURCE ?? '.aimo-build/tutorial-replay/source');
const { dep }=await import(pathToFileURL(join(source,'tutorial-dependencies.mjs')).href);
const src=async name=>import(pathToFileURL(join(source,name)).href);
const { AiMoSessionService }=await src('apps/cloud/src/sessions.ts');
const { CloudHttp }=await src('apps/cloud/src/http.ts');
const { credentialHash }=await src('apps/cloud/src/auth.ts');
const { startCloudDurable }=await src('apps/cloud/src/durable/startup.ts');
const { loadDurableExtension }=await src('apps/cloud/src/durable/extensions.ts');
const { buildModels, modelRoles, createRuntimeSummarizer }=await dep('@aimo/durable-host');
const { fauxProvider, fauxAssistantMessage, fauxToolCall }=await dep('@earendil-works/pi-ai/providers/faux');
const { NodeExecutionEnv }=await dep('@earendil-works/pi-durable/env/node');
const directory=mkdtempSync(join(tmpdir(),'aimo-tutorial-'));
const publicUrl='http://127.0.0.1:38942';
const sessions=new AiMoSessionService({dataDirectory:directory,initialize:true,publicUrl,taskProgress:true,experience:{enabled:false},compositionGate:async()=>undefined,
 piFactory:{history:()=>[],async open(){throw Error('Tutorial uses Durable');}},
 accounts:[{principalId:'tutorial-designer',accountName:'designer',displayName:'AiMo 演示',credentialHash:credentialHash('local-tutorial-only')}]});
const textOf=m=>typeof m?.content==='string'?m.content:(m?.content??[]).filter(b=>b.type==='text').map(b=>b.text).join('\n');
const call=(name,args)=>fauxAssistantMessage([fauxToolCall(name,args)],{stopReason:'toolUse'});
const faux=fauxProvider({provider:'tutorial-demo',models:modelRoles.map(id=>({id,input:['text','image'],contextWindow:800000,maxTokens:32000}))});
const respond=async(transcript,_options,_state,model)=>{
 faux.appendResponses([respond]);
 await new Promise(r=>setTimeout(r,400));
 if(model.id!=='parent') return fauxAssistantMessage('{}');
 const msgs=transcript.messages;
 const start=msgs.findLastIndex(m=>m.role==='user');
 if(start<0)return fauxAssistantMessage('');
 const intent=textOf(msgs[start]);
 const results=msgs.slice(start+1).filter(m=>m.role==='toolResult');
 for(const result of results)if(result.isError)throw Error(textOf(result));
 const visual=results.find(m=>m.toolName==='aimo_create_visual');
 if(!visual)return call('aimo_create_visual',{name:intent.includes('降低')?'庭院方案 · 优化结果':'庭院方案 · 初步结果',format:'svg',content:courtyardSvg(intent.includes('降低'))});
 const output=JSON.parse(textOf(visual));
 if(!results.some(m=>m.toolName==='aimo_complete'))return call('aimo_complete',{summary:intent.includes('降低')?'已降低临街侧高度，保留庭院布局，并加入竖向遮阳。':'四层围合体量已生成，中央保留庭院。',deliverables:[{kind:'file',artifactRef:output.artifactRef,evidence:output.evidence}]});
 return fauxAssistantMessage('');
};
 faux.setResponses([respond]);
const models=buildModels({providers:{},models:Object.fromEntries(modelRoles.map(role=>[role,{provider:faux.provider.id,id:role}]))},{provider:faux.provider});
const settings=JSON.parse(readFileSync(join(source,'deploy/workbench/extensions.example.json'),'utf8'));settings.defaultProfile=['aimo-core'];
const settingsPath=join(directory,'extensions.json');writeFileSync(settingsPath,JSON.stringify(settings));
const durable=await startCloudDurable({sessions,dataDirectory:directory,models,settingsPath,gatesDirectory:join(directory,'gates'),gateInputs:{coreVersion:'0.1.0',runtimePins:{},fixtureSet:'tutorial-demo',configuration:{}},
 load:(entry,host)=>loadDurableExtension(entry,host,createRuntimeSummarizer(models),models.roles),
 fixture:{async environment(context){const cwd=join(directory,context.conversationId);mkdirSync(cwd,{recursive:true});return new Proxy(new NodeExecutionEnv({cwd}),{get(env,key){if(key==='id')return context.conversationId;const v=Reflect.get(env,key);return typeof v==='function'?v.bind(env):v;}});}},onError:error=>console.error('Tutorial:',error)});
const server=new CloudHttp(sessions,{durable,publicUrl,designWorkflows:true,webRoot:join(source,'apps/web/dist')});await server.listen(38942);
console.log('Tutorial ready on '+publicUrl);
process.on('SIGTERM',async()=>{await durable.close();await server.close();process.exit(0);});
