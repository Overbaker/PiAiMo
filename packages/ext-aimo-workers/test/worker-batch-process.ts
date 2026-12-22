// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
// Actual subprocess/SQLite recovery fixture, never remote or paid inference.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Harness, createRegistry, defineExtension, configure, type ConversationId, type JsonObject } from '@earendil-works/pi-durable';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createWorkerBatchTasks, workerBatchContractContent, IdentityDoc, StatusDoc, Reservations, defaultLimits, type WorkerBatchJobInput, type WorkerBatchPorts } from '../src/index.js';
const [directory,mode]=process.argv.slice(2);if(!directory||!mode)throw Error('local fixture directory/mode required');
const trace=(line:string)=>appendFileSync(join(directory,'trace.txt'),line+'\n');
const hashContract=(content:string)=>'sha256:'+createHash('sha256').update(content).digest('hex');
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as JsonObject;
const database=new DatabaseSync(join(directory,'durable.sqlite'));database.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL');
const storage=await SqliteStorage.open(new NodeSqliteDatabase(database));
const models=createModels(),faux=fauxProvider();faux.setResponses([fauxAssistantMessage('draft')]);models.setProvider(faux.provider);
const model={role:'workerFast' as const,provider:faux.provider.id,id:faux.getModel().id,configRevision:'fixed-test',model:{provider:faux.provider.id,modelId:faux.getModel().id}};
let harness:Harness;
const outputPath=join(directory,'published.json'),deliveryPath=join(directory,'delivered.json');
const ports:WorkerBatchPorts={hashContract,limits:defaultLimits,journalCommit:work=>harness.commit(work,context),active:async()=>mode!=='recover-delivery',completed:async()=>existsSync(deliveryPath),
 async generate(input,signal){trace('generate-entered');if(mode==='started')process.exit(71);const answer=await models.completeSimple(faux.getModel(),{messages:[{role:'user',content:JSON.stringify(input.payload),timestamp:Date.now()}]},{signal});trace('model-result');return{raw:json(answer),text:'draft',usage:json(answer.usage),physicallySettled:true};},
 validate(){if(mode==='response')process.exit(72);return{checked:true};},
 async publish(_input,_value,receipt){if(existsSync(outputPath))return JSON.parse(readFileSync(outputPath,'utf8'));const value={artifactRefs:[{artifactId:'draft',version:1}],receipt};writeFileSync(outputPath,JSON.stringify(value),{flag:'wx'});trace('published');if(mode==='publish')process.exit(73);return value;},
 async complete(){if(!existsSync(deliveryPath)){writeFileSync(deliveryPath,'{}',{flag:'wx'});trace('delivered');}if(mode==='delivery')process.exit(74);},
};
const tasks=createWorkerBatchTasks(ports),registry=createRegistry();registry.install(defineExtension({name:'batch-crash-fixture',tasks:[tasks.job,tasks.batch]}));
harness=await Harness.open(storage,{models,registry,settings:{model:model.model}},context);
let parentId:number;
if(existsSync(join(directory,'parent.json')))parentId=JSON.parse(readFileSync(join(directory,'parent.json'),'utf8')).id;
else{
 const parent=await harness.createConversation({ownership:{kind:'ownerless'},init:async(tx,id)=>{Object.assign(await tx.doc(IdentityDoc,id),{tenant:'t',principalId:'u',projectId:'p',conversationId:'parent'});await tx.doc(StatusDoc,id);await configure(tx,id,{extensions:registry.snapshot().installed()});}},context);parentId=Number(parent.id);writeFileSync(join(directory,'parent.json'),JSON.stringify({id:parentId}),{flag:'wx'});
 const spec={id:'batch',purpose:'Frozen draft',stageIds:['anchor'],payload:{requirements:['real typed fixture input']}};
 const input:WorkerBatchJobInput={identity:{tenant:'t',principalId:'u',projectId:'p',conversationId:'parent'},run:'run',requestId:'request',stopRevision:0,deadline:Date.now()+120000,model,batches:[{...spec,contractHash:hashContract(workerBatchContractContent(spec))}]};
 const parentHandle=await harness.conversation(parent.id,context);await parentHandle!.commit(tx=>tx.createTask(tasks.job,input,{ownership:{kind:'conversation'}}),context);
}
harness.resume();const parent=await harness.conversation(parentId as ConversationId,context);await parent!.waitForIdle(context);
const jobs=(await storage.scanTasks({kind:'aimo.worker_batch_job'},10,undefined,context)).items,children=(await storage.scanConversations({},100,undefined,context)).items;
let entries=0;for(const child of children)entries+=(await storage.scanEntries({conversationId:child.id},100,undefined,context)).items.filter(entry=>entry.kind==='aimo.worker_batch_model').length;
const reservations=await harness.snapshot(Reservations,context);
writeFileSync(join(directory,'recovered.json'),JSON.stringify({outcome:jobs[0]?.state.status==='terminal'?jobs[0].state.outcome.status:'pending',entries,reservations:reservations?.entries,calledInRecovery:faux.state.callCount}),{flag:'wx'});
await harness.close(context);await storage.close();
