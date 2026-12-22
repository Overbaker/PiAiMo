// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {actor,newTask,serviceAt,ManagedPiFactory,executionResult} from './support/round2.js';
import {id} from '../src/store.js';
import type {ExecutionResult} from '@aimo/contracts';

for(const variant of ['same','conversation','project','principal','revoked'] as const)test('reconcile prior run: '+variant,async t=>{
 const directory=mkdtempSync(join(tmpdir(),'aimo-reconcile-scope-')),service=serviceAt(directory,new ManagedPiFactory(),true);
 t.after(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
 const {project,conversation}=newTask(service),deviceId=id(),sourceId=id(),runId=id(),executionId=id();
 const source={projectId:project.projectId,principalId:actor.principalId,modelState:'stopped',run:{runId:sourceId,conversationId:conversation.conversationId,phase:'terminal',outcome:'failed',cancelSummary:{requested:false}}};
 const current={...source,modelState:'running',run:{...source.run,runId,phase:'running'}};
 service.store.put('run',sourceId,{...source,...(variant==='project'?{projectId:'foreign'}:{}),...(variant==='principal'?{principalId:'other'}:{})});service.store.put('run',runId,current);
 service.store.put('device',deviceId,{device:{deviceId,ownerPrincipalId:actor.principalId,connectionState:variant==='revoked'?'revoked':'online'}});
 const execution={submit:{runId:sourceId,executionId,projectId:project.projectId,conversationId:variant==='conversation'?'foreign':conversation.conversationId,target:{deviceId}},snapshot:executionResult(executionId).snapshot};
 service.store.put('execution',executionId,execution);
 let queries=0; t.mock.method(service.devices,'reconcile',async queried=>{assert.equal(queried,executionId);queries++;return executionResult(executionId);});
 const reconcile=(service as unknown as {reconcileExecution(runId:string,id:string):Promise<ExecutionResult>}).reconcileExecution.bind(service);
 if(variant==='same'){assert.equal((await reconcile(runId,executionId)).snapshot.executionId,executionId);assert.equal(queries,1);}
 else {await assert.rejects(reconcile(runId,executionId));assert.equal(queries,0);}
 assert.equal(service.store.all('execution').length,1);assert.deepEqual(service.store.get('execution',executionId),execution);
});
