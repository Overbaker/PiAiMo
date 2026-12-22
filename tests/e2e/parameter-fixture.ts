// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { WebSocket } from 'ws';
import { createHash, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import type { Artifact, ArtifactRef, ExecutionSubmit } from '@aimo/contracts';
import { authenticatedMutation, currentProjectId } from './workflow-helpers.js';

export function boxGlb(height = 3, embeddedMetrics?: unknown): Buffer {
  const positions = new Float32Array([-1,0,-1, 1,0,-1, 1,height,-1, -1,height,-1, -1,0,1, 1,0,1, 1,height,1, -1,height,1]);
  const indices = new Uint16Array([0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,3,7,6,3,6,2,1,2,6,1,6,5,0,4,7,0,7,3]);
  const binary = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0', generator: 'AiMo explicit browser test fixture', ...(embeddedMetrics ? { extras: { aimoMetrics: embeddedMetrics } } : {}) }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [.45,.23,.12,1], metallicFactor: 0, roughnessFactor: .8 }, doubleSided: true }], buffers: [{ byteLength: binary.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 }, { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength, target: 34963 }], accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-1,0,-1], max: [1,height,1] }, { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' }] }));
  const padded = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]); const header = Buffer.alloc(20); header.writeUInt32LE(0x46546c67); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + padded.length + binary.length, 8); header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8); binHeader.writeUInt32LE(binary.length); binHeader.writeUInt32LE(0x004e4942, 4); return Buffer.concat([header, padded, binHeader, binary]);
}

export async function compressedBoxGlb(): Promise<Buffer> {
  const { MeshoptEncoder } = await import('meshoptimizer/encoder'); await MeshoptEncoder.ready;
  const original = boxGlb(); const jsonLength = original.readUInt32LE(12); const json = JSON.parse(original.subarray(20, 20 + jsonLength).toString()); const binary = original.subarray(28 + jsonLength);
  const vertices = MeshoptEncoder.encodeGltfBuffer(binary.subarray(0, 96), 8, 12, 'ATTRIBUTES');
  const indices = MeshoptEncoder.encodeGltfBuffer(binary.subarray(96), 36, 2, 'TRIANGLES');
  json.extensionsRequired = ['EXT_meshopt_compression']; json.extensionsUsed = ['EXT_meshopt_compression'];
  json.buffers = [{ byteLength: vertices.length + indices.length }, { byteLength: binary.length, extensions: { EXT_meshopt_compression: { fallback: true } } }];
  json.bufferViews[0].buffer = 1; json.bufferViews[0].extensions = { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: vertices.length, count: 8, byteStride: 12, mode: 'ATTRIBUTES' } };
  json.bufferViews[1].buffer = 1; json.bufferViews[1].extensions = { EXT_meshopt_compression: { buffer: 0, byteOffset: vertices.length, byteLength: indices.length, count: 36, byteStride: 2, mode: 'TRIANGLES' } };
  const rawJson = Buffer.from(JSON.stringify(json)); const paddedJson = Buffer.concat([rawJson, Buffer.alloc((4 - rawJson.length % 4) % 4, 32)]);
  const rawBinary = Buffer.concat([vertices, indices]); const paddedBinary = Buffer.concat([rawBinary, Buffer.alloc((4 - rawBinary.length % 4) % 4)]);
  const header = Buffer.alloc(20); header.writeUInt32LE(0x46546c67); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + paddedJson.length + paddedBinary.length, 8); header.writeUInt32LE(paddedJson.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8); binHeader.writeUInt32LE(paddedBinary.length); binHeader.writeUInt32LE(0x004e4942, 4); return Buffer.concat([header, paddedJson, binHeader, paddedBinary]);
}

export async function dracoBoxGlb(): Promise<Buffer> {
  const draco = await import('draco3d'); const module = await draco.createEncoderModule({});
  const original = boxGlb(); const jsonLength = original.readUInt32LE(12); const json = JSON.parse(original.subarray(20, 20 + jsonLength).toString()); const binary = original.subarray(28 + jsonLength);
  const positions = new Float32Array(binary.buffer.slice(binary.byteOffset, binary.byteOffset + 96)); const indices = Uint32Array.from(new Uint16Array(binary.buffer.slice(binary.byteOffset + 96, binary.byteOffset + binary.byteLength)));
  const mesh = new module.Mesh(); const builder = new module.MeshBuilder(); builder.AddFacesToMesh(mesh, 12, indices); const attributeId = builder.AddFloatAttributeToMesh(mesh, module.POSITION, 8, 3, positions);
  const encoder = new module.Encoder(); const encoded = new module.DracoInt8Array(); encoder.SetSpeedOptions(5, 5); encoder.SetAttributeQuantization(module.POSITION, 14); const length = encoder.EncodeMeshToDracoBuffer(mesh, encoded);
  if (length <= 0) throw Error('Draco fixture encoding failed'); const bytes = Buffer.alloc(length); for (let i = 0; i < length; i++) bytes[i] = encoded.GetValue(i);
  for (const item of [mesh, builder, encoder, encoded]) module.destroy(item);
  json.extensionsRequired = ['KHR_draco_mesh_compression']; json.extensionsUsed = ['KHR_draco_mesh_compression']; json.buffers = [{ byteLength: length }]; json.bufferViews = [{ buffer: 0, byteOffset: 0, byteLength: length }];
  for (const accessor of json.accessors) delete accessor.bufferView;
  json.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: attributeId } } };
  const raw = Buffer.from(JSON.stringify(json)); const paddedJson = Buffer.concat([raw, Buffer.alloc((4 - raw.length % 4) % 4, 32)]); const paddedBytes = Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
  const header = Buffer.alloc(20); header.writeUInt32LE(0x46546c67); header.writeUInt32LE(2, 4); header.writeUInt32LE(28 + paddedJson.length + paddedBytes.length, 8); header.writeUInt32LE(paddedJson.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8); binHeader.writeUInt32LE(paddedBytes.length); binHeader.writeUInt32LE(0x004e4942, 4); return Buffer.concat([header, paddedJson, binHeader, paddedBytes]);
}

/** Authenticated HTTP/WS executor fixture. It never claims Rhino compilation or geometry execution. */
export async function parameterExecutor(page: Page) {
  const base = new URL(page.url()).origin; const projectId = await currentProjectId(page);
  const pairingResponse = await authenticatedMutation(page, '/api/v1/device-pairings', 'POST', { displayName: '参数验收执行端（测试）' }); expect(pairingResponse.status()).toBe(201); const pairing = await pairingResponse.json();
  const credentialsResponse = await page.request.post(base + '/connector/v1/pair', { data: { pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', deviceIdentity: 'parameter-browser-test' } }); expect(credentialsResponse.status()).toBe(201); const credentials = await credentialsResponse.json();
  const deviceApi = async (path: string, body: unknown) => { const response = await fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!response.ok) throw new Error('Fixture API ' + path + ': ' + response.status + ' ' + await response.text()); return response.json() as Promise<any>; };
  const ref = (artifact: Artifact): ArtifactRef => ({ artifactId: artifact.artifactId, version: artifact.version });
  const target = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: randomUUID(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: randomUUID(), targetGeneration: 1 };
  const instance = { kind: 'host_selector' as const, deviceId: target.deviceId, hostInstanceId: target.hostInstanceId, targetKind: 'Rhino' as const, scope: 'Host' as const, targetGeneration: 1 };
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  const submissions: { submit: ExecutionSubmit; code: string }[] = []; const errors: unknown[] = []; let epoch = '';
  const send = (kind: string, payload: unknown, commandId = randomUUID()) => socket.send(JSON.stringify({ schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: new Date().toISOString(), payload }));
  const upload = async (submit: ExecutionSubmit, name: string, mediaType: string, kind: string, bytes: Buffer, parentRefs: ArtifactRef[] = []) => {
    const ticket = await deviceApi('/api/v1/projects/' + projectId + '/uploads', { name, mediaType, kind, size: bytes.length, purpose: 'execution_output', sourceRunId: submit.runId, sourceExecutionId: submit.executionId, parentRefs });
    const response = await fetch(new URL(ticket.uploadUrl, base), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes }); if (!response.ok) throw Error('Fixture upload failed');
    return (await deviceApi('/api/v1/uploads/' + ticket.uploadId + '/complete', { size: bytes.length, contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).artifact as Artifact;
  };
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('message', data => { void (async () => {
    const envelope = JSON.parse(data.toString()); if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target: instance, observation: { state: 'available', observedAt: new Date().toISOString() }, availability: 'Ready', displayName: '参数测试宿主' }, { target, observation: { state: 'available', observedAt: new Date().toISOString() }, availability: 'Ready', displayName: '参数测试文档' }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + '1'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') {
      const submit = envelope.payload as ExecutionSubmit; if (submit.operationOrCode.kind !== 'code') throw Error('Code expected');
      const observed = { submit, code: '' }; submissions.push(observed);
      const ticket = await deviceApi('/api/v1/artifacts/' + submit.operationOrCode.codeArtifactRef.artifactId + '/download-ticket', { version: submit.operationOrCode.codeArtifactRef.version, purpose: 'execution_input' });
      const codeResponse = await fetch(new URL(ticket.downloadUrl, base), { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } }); if (!codeResponse.ok) throw Error('Fixture code read: ' + codeResponse.status); const code = await codeResponse.text(); observed.code = code;
      const height = Number(/height\s*=\s*([\d.]+)/.exec(code)?.[1] ?? 3); const model = await upload(submit, '参数模型.glb', 'model/gltf-binary', 'model', boxGlb(height));
      const metrics = await upload(submit, '模型指标.json', 'application/vnd.aimo.model-metrics+json', 'json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/model-metrics/v1', modelRef: ref(model), metrics: [{ key: 'height', label: '测试模型高度', value: height, unit: 'm' }, { key: 'gfa', label: '测试建筑面积', value: 120, unit: 'm²' }] })), [ref(model)]);
      send('execution.result', { sourceEvidence: 'router_response', snapshot: { executionId: submit.executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [ref(model), ref(metrics)] }, report: { success: true, status: 'succeeded', code: '', summary: 'Explicit test executor supplied a model fixture.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: ['Browser fixture, not a real Rhino run.'], dataArtifactRef: ref(metrics) } }, envelope.commandId);
    }
    if (envelope.kind === 'error') errors.push(envelope.payload);
  })().catch(error => errors.push(error)); }); socket.on('error', error => errors.push(error));
  await expect.poll(() => epoch).not.toBe('');
  return { targets: [target, instance], deviceId: credentials.deviceId as string, submissions, errors, close: () => socket.terminate() };
}
