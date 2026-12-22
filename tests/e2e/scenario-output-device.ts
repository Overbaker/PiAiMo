// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID, createHash } from 'node:crypto';
import { WebSocket } from 'ws';
import type { ExecutionSubmit, TargetAddress, TargetList } from '@aimo/contracts';
import { scenarioPng } from './scenario-assets.js';

/** Offline Connector protocol replay, like parameterExecutor. No native application is launched. */
export async function scenarioOutputDevice(base: string, authenticated: (path: string, body?: unknown) => Promise<any>, parentRefs: (runId: string) => import('@aimo/contracts').ArtifactRef[]) {
  const pairing = await authenticated('/api/v1/device-pairings', { displayName: '二维成果回放（E2E，无真实宿主）' });
  const response = await fetch(base + '/connector/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' }) });
  if (!response.ok) throw Error('Scenario pairing failed');
  const credentials = await response.json() as { deviceId: string; deviceCredential: string };
  const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: randomUUID(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: randomUUID(), targetGeneration: 1 };
  const api = async (path: string, body: unknown) => { const response = await fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!response.ok) throw Error(path + ': ' + response.status + ' ' + await response.text()); return response.json() as Promise<any>; };
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  let epoch = '';
  const errors: unknown[] = [];
  const send = (kind: string, payload: unknown, commandId = randomUUID()) => socket.send(JSON.stringify({ schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: new Date().toISOString(), payload }));
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('message', data => { void (async () => {
    const envelope = JSON.parse(data.toString());
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, observation: { state: 'available', observedAt: new Date().toISOString() }, availability: 'Ready', displayName: 'E2E 二维回放文档' }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'e'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [{ name: 'e2e_render', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { Variant: { type: 'string', enum: ['drawing2d', 'revision-b', 'revision-a'] } }, required: ['Variant'], additionalProperties: false }, resultSchema: { type: 'object' }, fileParameterPointers: [], description: 'Replay a fixed PNG without modifying the test document.', mutability: 'read_only' }], codeLanes: [], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') {
      const submit = envelope.payload as ExecutionSubmit;
      if (submit.operationOrCode.kind !== 'operation' || submit.operationOrCode.name !== 'e2e_render') throw Error('Scenario executor accepts the explicit replay operation only');
      const variant = String(submit.operationOrCode.parameters?.Variant ?? 'revision-a');
      const bytes = scenarioPng(variant as 'drawing2d' | 'revision-b' | 'revision-a');
      const name = `test-pi-${variant}.png`;
      // The fixture owner stages the local PNG with its authorized input parents.
      // Connector credentials retain their narrower assigned-input boundary.
      const ticket = await authenticated(`/api/v1/projects/${submit.projectId}/uploads`, { name, mediaType: 'image/png', kind: variant === 'drawing2d' ? 'drawing2d' : 'image', size: bytes.length, purpose: 'execution_output', sourceRunId: submit.runId, sourceExecutionId: submit.executionId, parentRefs: parentRefs(submit.runId) });
      const uploaded = await fetch(new URL(ticket.uploadUrl, base), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
      if (!uploaded.ok) throw Error('Scenario output upload failed');
      const result = await authenticated(`/api/v1/uploads/${ticket.uploadId}/complete`, { size: bytes.length, contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex') });
      send('execution.result', { sourceEvidence: 'router_response', snapshot: { executionId: submit.executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [result.artifactRef] }, report: { success: true, status: 'succeeded', code: '', summary: 'Offline E2E PNG replay.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: ['E2E replay; no Rhino execution.'] } }, envelope.commandId);
    }
    if (envelope.kind === 'error') throw Error(JSON.stringify(envelope.payload));
  })().catch(error => { errors.push(error); console.error('Scenario executor:', error); }); });
  try {
    await new Promise<void>((resolve, reject) => { const deadline = Date.now() + 5000; const poll = setInterval(() => { if (epoch) { clearInterval(poll); resolve(); } else if (errors.length || Date.now() > deadline) { clearInterval(poll); reject(errors[0] ?? Error('Scenario handshake timeout')); } }, 10); });
    // Welcome precedes discovery persistence. Scope validation must see the exact
    // authenticated target, as in the other Cloud device replay fixtures.
    const deadline = Date.now() + 5000;
    while (true) {
      const discovered = await authenticated(`/api/v1/devices/${credentials.deviceId}/targets`) as TargetList;
      if (discovered.targets.some(value => value.target.kind === 'host_selector' && value.target.documentId === target.documentId && value.observation.state === 'available')) break;
      if (errors.length || Date.now() > deadline) throw errors[0] ?? Error('Scenario target discovery timeout');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  } catch (error) { socket.terminate(); throw error; }
  return { target, close: () => socket.terminate() };
}
