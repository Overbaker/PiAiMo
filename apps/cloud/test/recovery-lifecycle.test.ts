// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { WebSocket } from 'ws';
import { assertContract, PROGRAM_MEDIA_TYPE, type ExecutionSubmit, type TargetAddress } from '@aimo/contracts';
import { CloudHttp } from '../src/http.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { PiFactory } from '../src/pi.js';
import { AiMoSessionService } from '../src/sessions.js';
import { id, CloudError, now } from '../src/store.js';
import { actor, account, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

for(const action of ['cancel','restart','other-error'] as const)test(`recovery lifecycle preserves ${action}`,async t=>{
  const directory=mkdtempSync(join(tmpdir(),'aimo-recovery-life-'));let calls=0;let service:AiMoSessionService;
  const factory:PiFactory={history:()=>[],open:async options=>{
    writeFileSync(options.transcriptPath,JSON.stringify({type:'session',version:3,id:'fixture'})+'\n');
    const invoke=async()=>{calls++;options.callbacks.diagnostic?.({kind:'model',stopReason:'error',failureKind:'transport',durationMs:1,inputTokens:1,outputTokens:0});
      if(action==='other-error'){const r=service.store.all<any>('run')[0];r.run.error=new CloudError(403,'fixture_auth','auth','Authorization must remain blocked.').error;service.store.put('run',r.run.runId,r);}
    };
    return {prompt:invoke,continue:invoke,abort:async()=>{},dispose:()=>{}};
  }};
  const make=(initialize:boolean)=>new AiMoSessionService({dataDirectory:directory,initialize,publicUrl:'http://localhost',accounts:[account],piFactory:factory});
  service=make(true);t.after(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
  const project=service.createProject(actor,'Recovery');const c=service.createConversation(actor,project.projectId,{title:'Recovery'});const receipt=service.submit(actor,c.conversationId,{clientRequestId:id(),intent:'Test work',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
  if(action==='other-error'){
    await eventually(()=>service.getRun(actor,receipt.runId).modelState==='stopped','not stopped');assert.equal(calls,1);assert.equal(service.getRun(actor,receipt.runId).run.error?.code,'fixture_auth');return;
  }
  await eventually(()=>service.getRun(actor,receipt.runId).run.recovery?.state==='waiting','not waiting');
  assert.equal(service.getRun(actor,receipt.runId).transportRecoveries,1);
  if(action==='cancel'){
    service.cancel(actor,receipt.runId,id());await eventually(()=>service.getRun(actor,receipt.runId).modelState==='stopped','not cancelled');assert.equal(calls,1);assert.equal(service.getRun(actor,receipt.runId).run.outcome,'cancelled');
  }else{
    await service.close();service=make(false);assert.equal(calls,1);const prior=service.getRun(actor,receipt.runId);assert.equal(prior.run.phase,'interrupted');assert.equal(prior.transportRecoveries,1);
    service.resume(actor,receipt.runId,{resumeRequestId:id(),expectedRunRevision:prior.run.revision});
    await eventually(()=>service.getRun(actor,receipt.runId).transportRecoveries===2,'budget was reset');assert.equal(service.getRun(actor,receipt.runId).completionContinuations,2);
    service.cancel(actor,receipt.runId,id());await eventually(()=>service.getRun(actor,receipt.runId).modelState==='stopped','not cancelled after restart');assert.equal(calls,2);
  }
});


for (const mutability of ['mutating', 'read_only'] as const) test('saved-program unknown result is reconciled and resumed once: ' + mutability, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-program-recovery-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true, { taskProgress: true });
  const http = new CloudHttp(service, { publicUrl: 'http://localhost' });
  let socket: WebSocket | undefined;
  t.after(async () => { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); });
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const task = newTask(service);
  const origin = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.getRun(actor, origin.runId).run.phase === 'terminal', 'origin run');
  const program = service.artifacts.createManaged(task.project.projectId, origin.runId, 'Recover.json', JSON.stringify({
    schemaVersion: 'aimo/parameter-program/v1', title: 'Recover', execution: { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: {} },
    parameters: [{ name: 'height', label: 'Height', type: 'number', default: 12 }], values: { height: 12 }, inputBindings: [],
  }), 'file', PROGRAM_MEDIA_TYPE);
  const ticket = service.devices.pairing(actor.principalId, 'Recovery device');
  const credentials = service.devices.pair({ pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: 'test' });
  const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 1 };
  const submissions: ExecutionSubmit[] = [], queries: string[] = [], errors: unknown[] = [];
  const routerRunId = id(); let epoch = '';
  socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  const send = (kind: string, payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind, payload, commandId, connectionEpoch: epoch, sentAt: now() })));
  const result = (executionId: string, resolved: boolean) => ({ sourceEvidence: resolved ? 'router_response' : 'unresolved', snapshot: {
    executionId, routerRunId, revision: resolved ? 5 : 3, dispatchState: resolved ? 'terminal' : 'observed_running', cancelState: 'none', outcome: resolved ? 'succeeded' : 'unknown',
    resultCompleteness: resolved ? 'complete' : 'pending', targetObservation: { state: resolved ? 'available' : 'unknown', observedAt: resolved ? now() : null }, artifactRefs: [],
  }, report: resolved ? { success: true, status: 'succeeded', code: '', summary: 'Original execution recovered.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } : null });
  socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: 'test', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('error', error => errors.push(error));
  socket.on('message', bytes => { try {
    const envelope = JSON.parse(bytes.toString());
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', {
      targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Massing', observation: { state: 'available', observedAt: now() } }] },
      capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready',
        operations: [{ name: 'program_test', version: '1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability, parameterSchema: { type: 'object', properties: { height: { type: 'number' } }, required: ['height'], additionalProperties: false }, fileParameterPointers: [], description: 'Recovery operation' }], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
    }, envelope.commandId);
    if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', result(envelope.payload.executionId, false), envelope.commandId); }
    if (envelope.kind === 'execution.query') { queries.push(envelope.payload.executionId); send('execution.result', result(envelope.payload.executionId, true), envelope.commandId); }
    if (envelope.kind === 'error') errors.push(envelope.payload);
  } catch (error) { errors.push(error); } });
  await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length === 1, 'device discovery');
  service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: id(), target, role: 'edit', label: 'Massing', provenance: 'explicit' }] });
  const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, clientRequestId: id(), intent: 'Run saved recovery program', inputArtifactRefs: [program], selectedTarget: target, programArtifactRef: program });
  await eventually(() => { const r = service.getRun(actor, receipt.runId); return r.run.phase === 'recovery_required' && r.modelState === 'stopped'; }, 'original unknown result');
  assert.equal(submissions.length, 1); const executionId = submissions[0]!.executionId;
  const uncertain = service.store.require<ExecutionRecord>('execution', executionId);
  assert.equal(uncertain.snapshot.outcome, 'unknown');
  assert.deepEqual(uncertain.readOnlySteps, mutability === 'read_only' ? [0] : []);
  const waiting = service.getRun(actor, receipt.runId).run;
  const reconciled = await service.reconcileRun(actor, receipt.runId, { clientRequestId: id(), expectedRunRevision: waiting.revision, executionId });
  assert.equal(reconciled.phase, 'interrupted');
  assert.deepEqual(queries, [executionId]);
  const known = service.store.require<ExecutionRecord>('execution', executionId);
  assert.equal(known.snapshot.outcome, 'succeeded'); assert.equal(known.snapshot.resultCompleteness, 'complete');
  assert.equal(known.snapshot.routerRunId, routerRunId);
  assert.deepEqual(known.readOnlySteps, uncertain.readOnlySteps);
  service.resume(actor, receipt.runId, { resumeRequestId: id(), expectedRunRevision: reconciled.revision });
  await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'resumed completion');
  const finished = service.store.require<RunRecord>('run', receipt.runId);
  // E7: reconciliation can prove a write completed, but cannot turn an observed read-only operation into a write.
  assert.equal(finished.run.outcome, mutability === 'mutating' ? 'succeeded' : 'failed', JSON.stringify(finished.run.error));
  if (mutability === 'read_only') assert.equal(finished.completionFailure, 'host_delivery_required');
  assert.equal(submissions.length, 1); assert.deepEqual(queries, [executionId]); assert.deepEqual(errors, []);
});
