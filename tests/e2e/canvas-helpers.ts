// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import { openScenarioProject, uploadThroughBrowser, currentProjectId } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

/** D16 folds references into a count chip; opening twice must leave the list open. */
export async function openDockReferences(page: Page) {
  const dock = page.getByRole('region', { name: '设计对话', exact: true });
  const count = dock.getByRole('button', { name: /^引用 \d+$/ });
  await expect(count).toBeVisible();
  if (await count.getAttribute('aria-expanded') !== 'true') await count.click();
  await expect(count).toHaveAttribute('aria-expanded', 'true');
  const list = dock.getByRole('list', { name: '本轮引用', exact: true });
  await expect(list).toBeVisible();
  return list;
}

export async function dockReferenceNames(page: Page) {
  return (await openDockReferences(page)).locator('.aimo-dock-ref-name');
}

export function twoPagePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 320] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Length 39 >>\nstream\nBT /F1 20 Tf 40 160 Td (Page One) Tj ET\nendstream',
    '<< /Length 39 >>\nstream\nBT /F1 20 Tf 40 220 Td (Page Two) Tj ET\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n', offsets = [0]; for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`; return Buffer.from(pdf);
}

export async function connectDocumentDevice(page: Page, documentCount = 1, unknownExecution = false, deviceName = '设计电脑', documentNames: string[] = [], operationMutability: 'read_only' | 'mutating' = 'read_only') {
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  const ticketResponse = await page.request.post('/api/v1/device-pairings', { headers: { 'X-CSRF-Token': session.csrfToken }, data: { displayName: deviceName } });
  expect(ticketResponse.status()).toBe(201); const ticket = await ticketResponse.json();
  const pairResponse = await page.request.post('/connector/v1/pair', { data: { pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } });
  expect(pairResponse.status()).toBe(201); const credentials = await pairResponse.json();
  const hostInstanceId = randomUUID();
  const targets = Array.from({ length: documentCount }, () => ({ kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: randomUUID(), targetGeneration: 1 }));
  const target = targets[0]!;
  const instance = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId, targetKind: 'Rhino' as const, scope: 'Host' as const, targetGeneration: 1 };
  const scopeTargets = operationMutability === 'mutating' || unknownExecution ? [...targets, instance] : targets;
  const origin = new URL(page.url()), socket = new WebSocket(origin.origin.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  let epoch = '', executionSubmissions = 0, reconciliationQueries = 0; const routerIds = new Map<string, string>();
  const result = (executionId: string, resolved: boolean) => {
    const routerRunId = routerIds.get(executionId) ?? randomUUID(); routerIds.set(executionId, routerRunId);
    return resolved ? { sourceEvidence: 'router_response', snapshot: { executionId, routerRunId, revision: 5, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [] }, report: { success: true, status: 'succeeded', code: '', summary: 'Original execution recovered.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } } : { sourceEvidence: 'unresolved', snapshot: { executionId, routerRunId, revision: 3, dispatchState: 'observed_running', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, report: null };
  };
  const send = (kind: string, payload: unknown, commandId: string) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: new Date().toISOString(), payload })));
  const ready = new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.on('message', bytes => {
    const envelope = JSON.parse(bytes.toString());
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; resolve(); return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: scopeTargets.map((target, index) => ({ target, observation: { state: 'available', observedAt: new Date().toISOString() }, availability: 'Ready', displayName: documentNames[index] ?? 'Massing' })) }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [{ name: 'program_test', version: '1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { height: { type: 'number' } }, required: ['height'], additionalProperties: false }, fileParameterPointers: [], description: 'Fixture operation', mutability: operationMutability }], codeLanes: ['CSharpCode'], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') { executionSubmissions++; send('execution.result', result(envelope.payload.executionId, !unknownExecution), envelope.commandId); }
    if (envelope.kind === 'execution.query') {
      if (!routerIds.has(envelope.payload.executionId)) throw Error('Fixture refuses to invent a result for an execution it never received.');
      reconciliationQueries++; send('execution.result', result(envelope.payload.executionId, true), envelope.commandId);
    }
  }); });
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  await ready;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/devices/${credentials.deviceId}/targets`)).json()).targets.length).toBe(scopeTargets.length);
  return { socket, target, targets, scopeTargets, deviceId: credentials.deviceId, executionSubmissions: () => executionSubmissions, reconciliationQueries: () => reconciliationQueries };
}

/**
 * A real binary GH definition (GH_IO archive) from the repository samples. `tests/e2e/gh-archive-reader-replay.mjs`
 * replays the offline C# reader's recorded facts for exactly these bytes, so module interfaces and the
 * binding content comparison run against genuine archive facts.
 */
export const GH_ARCHIVE_SAMPLE = 'TestData/gh-samples/sample-渐变_区间映射.gh';

/**
 * `exactOpen` adds the Grasshopper Host target and a fixture of the exact, hash-pinned module open. In that
 * mode snapshots carry the real GH archive sample; a document opened exactly stays unmodified (its snapshot
 * is the pinned bytes, as GH round-trips them) until the test calls `edit(documentId)`.
 */
/** `devicePaths`: hosts report saved paths (DiscoveredTarget.filePath) and the Connector advertises supportsDevicePathInput. */
/** `mergedSave`: advertise the merged `gh_save_document@1.1.0` (host-integration 9.4) instead of the pre-9.4 `gh_save_document_as@1.0.0` an older plugin reports. */
export async function connectRelatedDocumentDevice(page: Page, snapshots = false, onlySnapshots = false, exactOpen = false, devicePaths = false, mergedSave = false) {
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  const ticket = await (await page.request.post('/api/v1/device-pairings', { headers: { 'X-CSRF-Token': session.csrfToken }, data: { displayName: 'GH Workstation' } })).json();
  const credentials = await (await page.request.post('/connector/v1/pair', { data: { pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } })).json();
  const hostInstanceId = randomUUID(), rhinoDocumentId = randomUUID(), ghDocumentId = randomUUID();
  const rhino = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: rhinoDocumentId, targetGeneration: 1 };
  const grasshopper = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: ghDocumentId, rhinoDocumentId, targetGeneration: 1 };
  const origin = new URL(page.url()), projectId = await currentProjectId(page), socket = new WebSocket(origin.origin.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } }); let epoch = '', executionSubmissions = 0;
  const ghHost = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId, targetKind: 'Grasshopper' as const, scope: 'Host' as const };
  const saves: { name: string; version: string; parameters: unknown }[] = [], created: typeof grasshopper[] = [], closed = new Set<string>(), pathOpens: any[] = [], pathRead: { version?: { size: number; mtime: string; sha256: string } } = {}, exactOpens: any[] = [], exactOpened = new Set<string>(), edited = new Set<string>();
  const archive = exactOpen ? readFileSync(resolve(GH_ARCHIVE_SAMPLE)) : undefined;
  const descriptor = (name: string, version: string, scope: 'Host' | 'GhDocument', properties: Record<string, unknown>, required: string[] = [], fileParameterPointers: string[] = []) => ({ name, version, source: 'host', targetKind: 'Grasshopper', scope, parameterSchema: { type: 'object', properties, required, additionalProperties: false }, resultSchema: { type: 'object' }, fileParameterPointers, description: `Fixture ${name}`, mutability: 'mutating' });
  const operations = [descriptor('gh_create_document', '1.1.0', 'Host', {}), descriptor('gh_open_document', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path'], ['/Path']), mergedSave ? descriptor('gh_save_document', '1.1.0', 'GhDocument', { Path: { type: 'string' } }, [], ['/Path']) : descriptor('gh_save_document_as', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path'], ['/Path']), descriptor('gh_close_document', '1.0.0', 'GhDocument', { DocumentId: { type: 'string' } }, ['DocumentId'])];
  if (snapshots) operations.push({ ...descriptor('gh_export_snapshot', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), mutability: 'read_only' });
  if (exactOpen) operations.push(descriptor('gh_open_exact_definition', '1.0.0', 'Host', { Path: { type: 'string' }, ExpectedContentHash: { type: 'string' }, ExpectedByteLength: { type: 'integer' } }, ['Path', 'ExpectedContentHash', 'ExpectedByteLength'], ['/Path']));
  if (onlySnapshots) operations.splice(0, operations.length, { ...descriptor('gh_export_snapshot', '1.0.0', 'GhDocument', { Path: { type: 'string' } }, ['Path']), targetKind: 'Any', mutability: 'read_only' });
  const deviceApi = async (path: string, body: unknown) => { const response = await fetch(origin.origin + path, { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!response.ok) throw new Error(`Lifecycle fixture ${path}: ${response.status} ${await response.text()}`); return response.json() as Promise<any>; };
  const upload = async (submit: any, name: string, mediaType: string, kind: string, bytes: Buffer) => {
    const ticket = await deviceApi(`/api/v1/projects/${projectId}/uploads`, { name, mediaType, kind, size: bytes.length, purpose: 'execution_output', sourceRunId: submit.runId, sourceExecutionId: submit.executionId, parentRefs: [] });
    const put = await fetch(new URL(ticket.uploadUrl, origin), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes }); if (!put.ok) throw new Error('Lifecycle fixture upload failed');
    return (await deviceApi(`/api/v1/uploads/${ticket.uploadId}/complete`, { size: bytes.length, contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).artifactRef;
  };
  const uploadResult = (submit: any, payload: unknown) => upload(submit, 'result.json', 'application/json', 'json', Buffer.from(JSON.stringify(payload)));
  const send = (kind: string, payload: unknown, commandId: string) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: new Date().toISOString(), payload })));
  const ready = new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.on('message', bytes => { void (async () => { const envelope = JSON.parse(bytes.toString()); if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; resolve(); return; } if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target: rhino, availability: 'Ready', displayName: 'Massing.3dm', observation: { state: 'available', observedAt: new Date().toISOString() }, ...(devicePaths ? { filePath: 'C:\\Projects\\Massing.3dm' } : {}) }, ...(exactOpen ? [{ target: ghHost, availability: 'Ready', displayName: 'Grasshopper', observation: { state: 'available', observedAt: new Date().toISOString() } }] : []), ...(!closed.has(ghDocumentId) ? [{ target: grasshopper, availability: 'Ready', displayName: 'Facade.gh', observation: { state: 'available', observedAt: new Date().toISOString() }, ...(devicePaths ? { filePath: 'C:\\Projects\\Facade.gh' } : {}) }] : []), ...created.filter(target => !closed.has(target.documentId)).map((target, index) => ({ target, availability: 'Ready', displayName: `新建方案 ${index + 1}.gh`, observation: { state: 'available', observedAt: new Date().toISOString() } }))], relationships: [{ hostInstanceId, rhinoDocumentId, ghDocumentId, source: 'native', observedAt: new Date().toISOString() }, ...created.map(target => ({ hostInstanceId, rhinoDocumentId, ghDocumentId: target.documentId, source: 'creation', observedAt: new Date().toISOString() }))] }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'b'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode', 'GhCode'], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') {
      executionSubmissions++; const submit = envelope.payload, call = submit.operationOrCode; let operated = submit.target.documentId as string | undefined, output: any = undefined, snapshotBytes: Buffer | undefined;
      if (call.name === 'gh_create_document' || call.name === 'gh_open_document' || call.name === 'gh_open_exact_definition') { const next = { ...grasshopper, documentId: randomUUID(), targetGeneration: 1 }; created.push(next); operated = next.documentId; }
      else if (call.name === 'gh_close_document') { operated = call.parameters.DocumentId; closed.add(operated); }
      else if (call.name === 'gh_save_document_as' || call.name === 'gh_save_document') { saves.push({ name: call.name, version: call.version, parameters: call.parameters }); output = await upload(submit, submit.managedOutput.name, 'application/octet-stream', 'file', Buffer.from('fixture-gh')); }
      else if (call.name === 'gh_export_snapshot') { expect(call.expectedGeneration).toBe(1); operated = submit.target.documentId; snapshotBytes = archive && !edited.has(operated!) ? archive : Buffer.from('fixture-native-snapshot'); output = await upload(submit, submit.managedOutput.name, 'application/octet-stream', 'file', snapshotBytes); }
      else throw new Error(`Unsupported lifecycle fixture operation ${call.name}`);
      if (call.name === 'gh_open_document' && submit.deviceFileInputs) pathOpens.push({ executionId: submit.executionId, deviceFileInputs: submit.deviceFileInputs, inputBindings: submit.inputBindings, documentId: operated });
      if (call.name === 'gh_open_exact_definition') exactOpened.add(operated!);
      if (call.name === 'gh_open_exact_definition') exactOpens.push({ executionId: submit.executionId, target: submit.target, parameters: call.parameters, inputBindings: submit.inputBindings, documentId: operated });
      const ref = await uploadResult(submit, call.name === 'gh_open_exact_definition' ? { DocumentId: operated, ContentHash: call.parameters.ExpectedContentHash, ByteLength: call.parameters.ExpectedByteLength, Format: 'gh', ObjectCount: 2, Enabled: false, Modified: false, CanvasFocus: 'unavailable' } : call.name === 'gh_export_snapshot' ? { DocumentId: operated, SourceModified: !exactOpened.has(operated!) || edited.has(operated!), SourceEnabled: false, ObjectCount: 2, Format: 'gh', ByteLength: snapshotBytes!.length, ContentHash: 'sha256:' + createHash('sha256').update(snapshotBytes!).digest('hex') } : { DocumentId: operated, DisplayName: operated === ghDocumentId ? 'Facade.gh' : `新建方案 ${created.length}.gh`, FilePath: '', Modified: false, OpenDocumentCount: 1 + created.length - closed.size });
      const refs = [...(output ? [output] : []), ref];
      // 8.6: like the Connector, report the bytes of the bound device file the host was given (when the test sets them).
      const reads = call.name === 'gh_open_document' && submit.deviceFileInputs && pathRead.version ? { deviceFileReads: submit.deviceFileInputs.map((input: { slot: unknown; path: string }) => ({ slot: input.slot, path: input.path, version: pathRead.version })) } : {};
      send('execution.result', { ...reads, sourceEvidence: 'router_response', snapshot: { executionId: submit.executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: refs }, report: { success: true, status: 'succeeded', code: '', summary: `Fixture host confirmed ${call.name}.`, compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: ['Browser fixture, not a real GH host.'], dataArtifactRef: ref } }, envelope.commandId);
    }
  })().catch(reject); }); });
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, ...(devicePaths ? { supportsDevicePathInput: true } : {}) }, unsettledExecutions: [] })));
  await ready; await expect.poll(async () => (await (await page.request.get(`/api/v1/devices/${credentials.deviceId}/targets`)).json()).targets.length).toBe(exactOpen ? 3 : 2);
  return { socket, deviceId: credentials.deviceId, rhino, grasshopper, ghHost, rhinoDocumentId, created, saves, pathOpens, exactOpens, pathRead, edit: (documentId: string) => { edited.add(documentId); }, executionSubmissions: () => executionSubmissions };
}

export async function workspace(page: Page, name: string, withImage = false) {
  await openScenarioProject(page, name);
  if (withImage) {
    await uploadThroughBrowser(page, '场地参考.png', 'image/png', scenarioPng('reference'));
    await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  }
  await page.reload();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
}

/**
 * A scripted Rhino 8 host for view capture and restore (canvas-annotation-and-view-capture 5.4). It answers the
 * cloud's `view_capture` read (Sequence get_display_state + get_selected_objects_info), the capture (Sequence
 * capture_viewport + the same reads, with a small real PNG and Width/Height/AnnotatedCount), and `view_restore`
 * (query_objects, which no longer finds the second selected object, then Sequence prepare_viewport + select_objects).
 * Result payloads use the host's PascalCase `result.json` shapes that `apps/cloud/src/canvas/view-capture.ts` parses.
 * Every call is recorded so a test can check what the host was asked to do. Not a real Rhino host.
 */
export async function connectViewCaptureDevice(page: Page) {
  const session = await (await page.request.get('/api/v1/auth/session')).json();
  const ticket = await (await page.request.post('/api/v1/device-pairings', { headers: { 'X-CSRF-Token': session.csrfToken }, data: { displayName: 'Rhino Workstation' } })).json();
  const credentials = await (await page.request.post('/connector/v1/pair', { data: { pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } })).json();
  const rhino = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId: randomUUID(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: randomUUID(), targetGeneration: 1 };
  const viewportId = randomUUID(), displayModeId = randomUUID();
  const camera = { CameraLocation: { X: 40, Y: -60, Z: 25 }, CameraTarget: { X: 0, Y: 0, Z: 6 }, CameraUp: { X: 0, Y: 0, Z: 1 } };
  const selected = [{ Id: randomUUID(), ObjectType: 'Brep', Layer: 'Structure::Columns', Name: 'Column A1' }, { Id: randomUUID(), ObjectType: 'Brep', Layer: 'Structure::Columns', Name: 'Column B2' }];
  const tags = new Map<string, Record<string, string>>();
  const projected = selected.map((object, i) => ({ ...object, ScreenBox: { X: i ? 312 : 72, Y: 80, Width: 48, Height: 128 }, BoundingBoxMin: { X: i * 2, Y: 0, Z: 0 }, BoundingBoxMax: { X: i * 2 + .6, Y: .6, Z: 4.2 } }));
  /** The second captured object has since been deleted in Rhino. */
  const deleted = new Set([selected[1]!.Id]);
  const image = scenarioPng('drawing2d'), size = { Width: 480, Height: 320 };
  const calls: any[] = [], errors: string[] = [], captureMessages: any[] = [];
  const origin = new URL(page.url()), socket = new WebSocket(origin.origin.replace(/^http/, 'ws') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } }); let epoch = '';
  const descriptor = (name: string, version: string, properties: Record<string, unknown>, mutability: 'read_only' | 'mutating' = 'read_only') => ({ name, version, source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties, additionalProperties: false }, resultSchema: { type: 'object' }, fileParameterPointers: [], description: `Fixture ${name}`, mutability });
  const point = { type: 'object', properties: { X: { type: 'number' }, Y: { type: 'number' }, Z: { type: 'number' } }, required: ['X', 'Y', 'Z'] };
  const operations = [
    descriptor('get_display_state', '1.0.0', {}),
    descriptor('get_selected_objects_info', '1.2.0', { IncludeScreenBoxes: { type: 'boolean' }, ViewName: { type: 'string' }, IncludeLights: { type: 'boolean' }, Page: { type: 'object' } }),
    descriptor('capture_viewport', '1.1.0', { ViewName: { type: 'string' }, AnnotateIds: { type: 'array', maxItems: 50, items: { type: 'string' } }, FitSelection: { type: 'boolean' }, ZoomExtents: { type: 'boolean' } }),
    descriptor('get_objects_info', '1.1.0', { Limit: { type: 'integer' }, Ids: { type: 'array', items: { type: 'string' } }, IncludeUserStrings: { type: 'boolean' } }),
    descriptor('set_object_user_strings', '1.0.0', { Items: { type: 'array', items: { type: 'object' } } }, 'mutating'),
    descriptor('update_object_attributes', '1.0.0', { Id: { type: 'string' }, Patch: { type: 'object' } }, 'mutating'),
    descriptor('query_objects', '1.1.0', { Ids: { type: 'array', items: { type: 'string' } }, Page: { type: 'object' } }),
    descriptor('prepare_viewport', '1.0.0', { ViewportId: { type: 'string' }, ViewName: { type: 'string' }, DisplayModeId: { type: 'string' }, DisplayMode: { type: 'string' }, Projection: { type: 'string' }, LensLengthMillimeters: { type: 'number' }, CameraLocation: point, CameraTarget: point, CameraUp: point }, 'mutating'),
    descriptor('select_objects', '1.1.0', { Ids: { type: 'array', items: { type: 'string' } }, Replace: { type: 'boolean' } }),
  ];
  const displayState = { ActiveViewKnown: true, ActiveViewName: 'Perspective', ActiveViewportId: viewportId, Viewports: [{ Id: viewportId, Name: 'Perspective', ...size, IsActiveView: true, IsPageView: false, CameraValid: true, ...camera, LensLengthMillimeters: 50, Projection: 'Perspective', DisplayMode: 'Shaded', DisplayModeId: displayModeId }] };
  const selection = { Objects: projected, TotalCount: selected.length, Truncated: false };
  const ok = (Payload: unknown) => ({ Success: true, Payload });
  const deviceApi = async (path: string, body: unknown) => { const response = await fetch(origin.origin + path, { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!response.ok) throw new Error(`View fixture ${path}: ${response.status} ${await response.text()}`); return response.json() as Promise<any>; };
  const upload = async (submit: any, name: string, mediaType: string, kind: string, bytes: Buffer) => {
    const upload = await deviceApi(`/api/v1/projects/${submit.projectId}/uploads`, { name, mediaType, kind, size: bytes.length, purpose: 'execution_output', sourceRunId: submit.runId, sourceExecutionId: submit.executionId, parentRefs: [] });
    const put = await fetch(new URL(upload.uploadUrl, origin), { method: 'PUT', headers: { Authorization: 'Bearer ' + upload.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes }); if (!put.ok) throw new Error('View fixture upload failed');
    return (await deviceApi(`/api/v1/uploads/${upload.uploadId}/complete`, { size: bytes.length, contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex') })).artifactRef;
  };
  const send = (kind: string, payload: unknown, commandId: string) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: new Date().toISOString(), payload })));
  const respond = async (submit: any): Promise<{ refs: any[]; data: any }> => {
    const call = submit.operationOrCode, steps = call.kind === 'sequence' ? call.steps : [call], first = steps[0]?.name;
    calls.push(structuredClone(call));
    const result = (payload: unknown) => upload(submit, 'result.json', 'application/json', 'json', Buffer.from(JSON.stringify(payload)));
    if (first === 'get_display_state') { const data = await result({ Ok: true, CompletedSteps: 2, FailedStepIndex: -1, Reports: [ok(displayState), ok(selection)] }); return { refs: [data], data }; }
    if (first === 'capture_viewport') {
      const png = await upload(submit, 'Perspective.png', 'image/png', 'image', image);
      const data = await result({ Ok: true, CompletedSteps: 3, FailedStepIndex: -1, Reports: [ok({ ...size, AnnotatedCount: steps[0].parameters.AnnotateIds.length, ViewName: 'Perspective' }), ok(displayState), ok(selection)] });
      return { refs: [png, data], data };
    }
    if (first === 'query_objects') { const found = (steps[0].parameters.Ids as string[]).filter(value => !deleted.has(value)).map(Id => ({ Id })); const data = await result({ Objects: found, TotalCount: found.length, Truncated: false }); return { refs: [data], data }; }
    if (first === 'get_objects_info') { const Objects = projected.filter(object => steps[0].parameters.Ids.includes(object.Id) && !deleted.has(object.Id)).map(object => ({ ...object, UserStrings: tags.get(object.Id) ?? {} })); const data = await result({ Objects, TotalCount: Objects.length, Truncated: false }); return { refs: [data], data }; }
    if (first === 'set_object_user_strings') {
      const items = steps[0].parameters.Items as Array<{ Id: string; Set: Record<string, string>; Delete: string[] }>;
      if (items.some(item => deleted.has(item.Id) || !projected.some(object => object.Id === item.Id))) throw new Error('missing object');
      const Previous = items.map(item => ({ ObjectId: item.Id, Values: Object.fromEntries([...Object.keys(item.Set), ...item.Delete].map(key => [key, tags.get(item.Id)?.[key] ?? null])) }));
      for (const item of items) { const values = { ...tags.get(item.Id), ...item.Set }; for (const key of item.Delete) delete values[key]; tags.set(item.Id, values); }
      const data = await result({ Written: items.length, Previous }); return { refs: [data], data };
    }
    if (first === 'update_object_attributes') { for (const step of steps) { const { Id, Patch } = step.parameters, values = { ...tags.get(Id), ...Patch.SetUserStrings }; for (const key of Patch.DeleteUserStrings ?? []) delete values[key]; tags.set(Id, values); } const data = await result({ Ok: true, CompletedSteps: steps.length, FailedStepIndex: -1, Reports: steps.map(() => ok({ Updated: true })) }); return { refs: [data], data }; }
    if (first === 'select_objects') { const data = await result({ Ok: true, CompletedSteps: 1, FailedStepIndex: -1, Reports: [ok({ SelectedCount: steps[0].parameters.Ids.length })] }); return { refs: [data], data }; }
    if (first === 'prepare_viewport') { const data = await result({ Ok: true, CompletedSteps: 2, FailedStepIndex: -1, Reports: [ok({}), ok({ SelectedCount: steps[1].parameters.Ids.length })] }); return { refs: [data], data }; }
    throw new Error(`Unsupported view fixture call ${first}`);
  };
  const ready = new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.on('message', bytes => { void (async () => {
    const envelope = JSON.parse(bytes.toString());
    if (envelope.kind.startsWith('capture.')) { captureMessages.push(envelope); return; }
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; resolve(); return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target: rhino, availability: 'Ready', displayName: 'Tower.3dm', observation: { state: 'available', observedAt: new Date().toISOString() } }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'c'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') {
      const submit = envelope.payload, { refs, data } = await respond(submit);
      send('execution.result', { sourceEvidence: 'router_response', snapshot: { executionId: submit.executionId, routerRunId: randomUUID(), revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: refs }, report: { success: true, status: 'succeeded', code: '', summary: 'Fixture Rhino host confirmed the view action.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: ['Browser fixture, not a real Rhino host.'], dataArtifactRef: data } }, envelope.commandId);
    }
  })().catch(error => { errors.push(String(error)); reject(error); }); }); });
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: randomUUID(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { supportsHostCapture: true, maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  await ready; await expect.poll(async () => (await (await page.request.get(`/api/v1/devices/${credentials.deviceId}/targets`)).json()).targets.length).toBe(1);
  const pushCapture = (withImage = true, captureId = randomUUID()) => {
    const record = JSON.parse(readFileSync(resolve('packages/contracts/fixtures/view-capture/v2-rhino-full.json'), 'utf8'));
    delete record.imageRef;
    Object.assign(record, { captureId, capturedAt: new Date().toISOString(), document: { deviceId: credentials.deviceId, hostInstanceId: rhino.hostInstanceId, targetKind: 'Rhino', documentId: rhino.documentId }, viewportId, viewportName: 'Perspective', displayMode: { id: displayModeId, name: 'Shaded' }, size: { width: size.Width, height: size.Height }, labelled: withImage ? 2 : 0 });
    record.selection = { objects: projected.map(object => ({ id: object.Id, type: object.ObjectType, layer: object.Layer, name: object.Name, screenBox: { x: object.ScreenBox.X / size.Width, y: object.ScreenBox.Y / size.Height, w: object.ScreenBox.Width / size.Width, h: object.ScreenBox.Height / size.Height }, bbox: { min: { x: object.BoundingBoxMin.X, y: 0, z: 0 }, max: { x: object.BoundingBoxMax.X, y: .6, z: 4.2 } }, tags: tags.get(object.Id) ?? {} })), total: 2, truncated: false };
    send('capture.push', { captureId, record, ...(withImage ? { image: { sha256: 'sha256:' + createHash('sha256').update(image).digest('hex'), size: image.length, pngBase64: image.toString('base64') } } : {}) }, randomUUID());
    return { captureId, record };
  };
  return { pushCapture, captureMessages, tags, socket, deviceId: credentials.deviceId, rhino, viewportId, displayModeId, camera, selected, deleted, calls, errors };
}

/** D14: discovery is shown only after the panel's one primary action. */
export async function openCandidatePool(page: Page) {
  const { openTaskDrawer } = await import('./workflow-helpers.js');
  const drawer = await openTaskDrawer(page), files = drawer.locator('.design-task-scope');
  if (await files.getAttribute('open') === null) await files.locator('summary').click();
  const add = files.getByRole('button', { name: '添加文件', exact: true });
  if (await add.getAttribute('aria-expanded') !== 'true') await add.click();
  await expect(files.getByRole('searchbox', { name: '搜索实时文档', exact: true })).toBeVisible();
  return files;
}

/** Candidates grant read-only access; explicit purpose changes use the same row menu as people. */
export async function addCandidateDocument(page: Page, name: string, role: 'read' | 'edit' | 'output' = 'read') {
  const files = await openCandidatePool(page);
  const candidate = files.locator('.design-scope-candidate').filter({ has: page.locator('strong', { hasText: name }) }).first();
  await candidate.click();
  const row = files.locator('.design-scope-entry').filter({ has: page.locator('strong', { hasText: name }) }).first();
  await expect(row.locator('.design-scope-role')).toHaveText('只读');
  if (role !== 'read') {
    await row.hover(); await row.getByRole('button', { name: '文件操作', exact: true }).click();
    await page.getByRole('menuitemradio', { name: role === 'edit' ? '允许修改' : '结果输出', exact: true }).click();
    await expect(row.locator('.design-scope-role')).toHaveText(role === 'edit' ? '允许修改' : '结果输出');
  }
  return row;
}

/** Places a candidate document's card on the canvas without adding it to the working set (its ⋯ menu → 放到画布). */
export async function placeCandidateDocument(page: Page, name: string) {
  const files = await openCandidatePool(page);
  const row = files.locator('.design-scope-candidate-row').filter({ has: page.getByTitle(name, { exact: true }).or(page.locator('strong', { hasText: name })) }).first();
  await row.getByRole('button', { name: '文件操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '放到画布（不加入）', exact: true }).click();
}
