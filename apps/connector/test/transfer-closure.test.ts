// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {readFileSync,writeFileSync,rmSync} from 'node:fs';
import type {TransferClosure} from '@aimo/contracts/executor';
import {Journal} from '../src/journal.js';
import {ConnectorEngine} from '../src/engine.js';
import {DeviceSession} from '../src/channel.js';
import {CloudArtifacts,contentHash} from '../src/artifacts.js';
import {harness,submit,deferred,FakeAdapter,success} from './helpers.js';

const closure:TransferClosure={closedAt:'2026-09-16T00:00:00.000Z',errorCode:'artifact_upload_failed',attempts:2,missingOutputs:['facade.3dm'],traceId:'closure-test'};
async function incomplete(h:ReturnType<typeof harness>){
 const input=await submit();h.adapter.artifacts.failUpload=true;
 h.adapter.dispatch=async prepared=>{h.adapter.dispatched.push(prepared);return {value:{...success(String(prepared.request.runId)),Payload:{OutputSize:100625327,OutputName:'facade.3dm'}}};};
 await h.engine.submit(input);await h.engine.drain();
 const row=h.journal.get(input.executionId)!;assert.equal(row.snapshot.outcome,'succeeded');assert.equal(row.snapshot.resultCompleteness,'incomplete');return input;
}
function session(h:ReturnType<typeof harness>,messages:string[]=[]){
 return new DeviceSession({credentials:{deviceId:'device-one',deviceCredential:'test',channelUrl:'wss://cloud.test/connector/v1/channel',protocolVersion:'aimo/v1'},connectorInstanceId:randomUUID(),cloudUrl:'https://cloud.test',engine:h.engine},text=>messages.push(text));
}
const welcome=(transferClosures?:unknown[])=>({schemaVersion:'aimo/handshake/v1',kind:'welcome',deviceId:'device-one',protocolVersion:'aimo/v1',connectionEpoch:'closure-epoch',heartbeatIntervalMs:1000,maxMessageBytes:4*1024*1024,serverTime:new Date().toISOString(),...(transferClosures?{transferClosures}:{})});

test('closed transfer persists across restart without uploads, host replay, raw-file deletion or changed result sizes',async t=>{
 const h=harness();let journal=h.journal;t.after(()=>{journal.close();rmSync(h.directory,{recursive:true,force:true});});
 const input=await incomplete(h),before=h.journal.get(input.executionId)!,local=join(h.directory,'retained.3dm');writeFileSync(local,'original local file retained');
 const ticket={uploadId:'original-upload',maxBytes:100625327,uploadUrl:'/upload',uploadToken:'test',expiresAt:new Date(Date.now()+60000).toISOString()};h.journal.saveUpload(input.executionId,'native',{ticket});
 h.engine.acknowledge(input.executionId,before.snapshot.revision,closure);h.engine.acknowledge(input.executionId,before.snapshot.revision,closure);
 assert.deepEqual(h.journal.get(input.executionId)!.snapshot,before.snapshot);assert.deepEqual(h.journal.get(input.executionId)!.raw,before.raw);assert.deepEqual(h.journal.getUpload(input.executionId,'native'),{ticket});assert.equal(h.journal.unsettled().length,0);
 journal.close();journal=new Journal(join(h.directory,'journal.sqlite'),'test-identity');const adapter=new FakeAdapter(),engine=new ConnectorEngine('device-one',journal,adapter);
 await engine.recover();await engine.query(input.executionId);await engine.submit(input);await engine.drain();
 assert.equal(adapter.dispatched.length,0);assert.equal(adapter.queried.length,0);assert.equal(adapter.artifacts.outputs.length,0);
 assert.deepEqual(journal.get(input.executionId)!.transferClosed,closure);assert.deepEqual(journal.get(input.executionId)!.raw,before.raw);assert.deepEqual(journal.get(input.executionId)!.result,before.result);assert.equal(readFileSync(local,'utf8'),'original local file retained');
});

test('welcome closure is durable before recovery and live stored ACK closes without changing revision',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),before=h.journal.get(input.executionId)!,s=session(h);
 assert.equal(s.hello().capabilities.supportsTransferClosure,true);
 s.welcome(welcome([{executionId:input.executionId,revision:before.snapshot.revision,storedAt:new Date().toISOString(),transferClosed:closure}]));
 h.adapter.artifacts.failUpload=false;await h.engine.recover();assert.equal(h.adapter.artifacts.outputs.length,0);assert.equal(s.hello().unsettledExecutions.length,0);
 await s.receive(JSON.stringify({schemaVersion:'aimo/v1',commandId:randomUUID(),connectionEpoch:'closure-epoch',sentAt:new Date().toISOString(),kind:'result.stored',payload:{executionId:input.executionId,revision:before.snapshot.revision,storedAt:new Date().toISOString(),transferClosed:closure}}));
 assert.equal(h.journal.get(input.executionId)!.snapshot.revision,before.snapshot.revision);assert.deepEqual(h.journal.get(input.executionId)!.transferClosed,closure);
});

test('unknown identity, unresolved outcomes, complete results and conflicting closure are refused',async t=>{
 const h=harness();t.after(()=>h.close());assert.throws(()=>h.engine.acknowledge(randomUUID(),1,closure),/confirmation/);
 const pending=await submit();h.journal.reserve(pending);h.journal.update(pending.executionId,row=>{row.result={snapshot:structuredClone(row.snapshot),report:null,sourceEvidence:'unresolved'};});
 assert.throws(()=>h.engine.acknowledge(pending.executionId,h.journal.get(pending.executionId)!.snapshot.revision,closure),/known terminal/);
 const input=await incomplete(h),row=h.journal.get(input.executionId)!;h.engine.acknowledge(input.executionId,row.snapshot.revision,closure);
 assert.throws(()=>h.engine.acknowledge(input.executionId,row.snapshot.revision,{...closure,missingOutputs:['other']}),/immutable/);
 assert.equal(h.journal.get(pending.executionId)!.transferClosed,undefined);assert.deepEqual(h.journal.get(input.executionId)!.transferClosed,closure);
 h.adapter.artifacts.failUpload=false;const complete=await submit();await h.engine.submit(complete);await h.engine.drain();assert.throws(()=>h.engine.acknowledge(complete.executionId,h.journal.get(complete.executionId)!.snapshot.revision,closure),/known terminal/);
});

test('old stored ACK preserves incomplete recovery and does not imply closure',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),row=h.journal.get(input.executionId)!;
 h.engine.acknowledge(input.executionId,row.snapshot.revision);assert.equal(h.journal.unsettled().length,1);assert.equal(h.journal.get(input.executionId)!.transferClosed,undefined);
 h.adapter.artifacts.failUpload=false;await h.engine.recover();assert.ok(h.adapter.artifacts.outputs.length>0);assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness,'complete');assert.equal(h.adapter.dispatched.length,1);
});

test('late publisher and direct stale journal mutation cannot overwrite a closed incomplete result',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),before=h.journal.get(input.executionId)!,gate=deferred<void>(),entered=deferred<void>();let uploads=0;
 h.adapter.artifacts.upload=async()=>{uploads++;entered.resolve();await gate.promise;return {artifactId:'late-artifact',version:1};};
 const query=h.engine.query(input.executionId);await entered.promise;h.engine.acknowledge(input.executionId,before.snapshot.revision,closure);gate.resolve();await query;
 let called=false;h.journal.update(input.executionId,row=>{called=true;row.snapshot.resultCompleteness='complete';row.raw={changed:true};});h.journal.saveUpload(input.executionId,'late',{artifactRef:{artifactId:'late',version:1}});
 assert.equal(called,false);assert.equal(uploads,1);assert.deepEqual(h.journal.get(input.executionId)!.snapshot,before.snapshot);assert.deepEqual(h.journal.get(input.executionId)!.raw,before.raw);assert.deepEqual(h.journal.get(input.executionId)!.result,before.result);assert.deepEqual(h.journal.getUpload(input.executionId,'late'),{});
 await h.engine.recover();assert.equal(uploads,1);
});

test('active HTTP upload aborts on closure and cannot complete, renew, or start another output',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),before=h.journal.get(input.executionId)!,entered=deferred<void>();let creates=0,puts=0,completes=0,aborted=false;
 const port=new CloudArtifacts('https://cloud.test','test',join(h.directory,'workspace'),h.journal,1024*1024,async(url,options)=>{
  const address=String(url);
  if(address.endsWith('/uploads')){creates++;return new Response(JSON.stringify({uploadId:'upload-current',maxBytes:1024*1024,expiresAt:new Date(Date.now()+60000).toISOString(),uploadUrl:'/api/v1/uploads/upload-current/content',uploadToken:'test'}));}
  if(address.endsWith('/content')){puts++;entered.resolve();return new Promise((_resolve,reject)=>{options!.signal!.addEventListener('abort',()=>{aborted=true;reject(new Error('aborted'));},{once:true});});}
  completes++;throw new Error('No complete request is authorized after closure');
 });
 h.adapter.artifacts=port as never;const query=h.engine.query(input.executionId);await entered.promise;h.engine.acknowledge(input.executionId,before.snapshot.revision,closure);await query;
 assert.equal(aborted,true);assert.deepEqual([creates,puts,completes],[1,1,0]);assert.deepEqual(h.journal.get(input.executionId)!.snapshot,before.snapshot);
 await assert.rejects(port.upload({key:'extra',name:'extra.3dm',kind:'model',mediaType:'application/octet-stream',bytes:Buffer.from('retain')},input),/explicitly closed/);assert.deepEqual([creates,puts,completes],[1,1,0]);
 assert.ok(h.journal.getUpload(input.executionId,'structured-result').ticket);
});


test('closure ACK from the last Cloud revision closes a newer local incomplete revision',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),cloudRevision=h.journal.get(input.executionId)!.snapshot.revision;
 h.journal.update(input.executionId,row=>{row.lastQuery={diagnostic:'local catchup'};});const latest=h.journal.get(input.executionId)!;
 h.engine.acknowledge(input.executionId,cloudRevision,closure);const closed=h.journal.get(input.executionId)!;
 assert.equal(closed.acknowledgedRevision,cloudRevision);assert.ok(closed.snapshot.revision>closed.acknowledgedRevision);assert.equal(h.journal.unsettled().length,0);assert.deepEqual(closed.snapshot,latest.snapshot);assert.deepEqual(closed.result,latest.result);
});


test('older Cloud closure receipt never blocks welcome or demotes a genuinely completed local publication',async t=>{
 const h=harness();t.after(()=>h.close());const input=await incomplete(h),cloudRevision=h.journal.get(input.executionId)!.snapshot.revision;
 h.adapter.artifacts.failUpload=false;await h.engine.query(input.executionId);const completed=h.journal.get(input.executionId)!;assert.equal(completed.snapshot.resultCompleteness,'complete');assert.ok(completed.snapshot.revision>cloudRevision);
 const s=session(h);s.welcome(welcome([{executionId:input.executionId,revision:cloudRevision,storedAt:new Date().toISOString(),transferClosed:closure}]));
 const saved=h.journal.get(input.executionId)!;assert.deepEqual(saved.snapshot,completed.snapshot);assert.deepEqual(saved.result,completed.result);assert.deepEqual(saved.transferClosed,closure);assert.equal(h.journal.unsettled().length,0);
 const uploads=h.adapter.artifacts.outputs.length;await h.engine.recover();assert.equal(h.adapter.artifacts.outputs.length,uploads);
});
