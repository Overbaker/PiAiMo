// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { LocalDraftRecord } from '../src/local-drafts/store.js';
import { transferDraftToDevice, verifiedLocalEndpoint } from '../src/local-drafts/device-transfer.js';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import type { AuthSession, CanvasTaskArea, Artifact, ParameterProgram, TargetAddress } from '@aimo/contracts/web';

const descriptor = { deviceId: 'device', connectorInstanceId: '11111111-1111-4111-8111-111111111111', endpointUrl: 'http://127.0.0.1:45678', maxBytes: 128 * 1024 * 1024 };
const record = { principalId: 'owner', projectId: 'project', draftId: 'draft', name: 'model.3dm', mediaType: 'application/octet-stream', size: 3, contentHash: 'sha256:' + 'a'.repeat(64) } as LocalDraftRecord;
const fileRef = { deviceId: 'device', fileId: 'transfer', version: 1, contentHash: record.contentHash!, size: 3 };
const ticket = { transferId: 'transfer', descriptor, uploadToken: 'local-test-only-capability', challengeNonce: 'test-only-nonce', expiresAt: '2099-01-01T00:00:00Z' };
const proof = { transferId: 'transfer', connectorInstanceId: descriptor.connectorInstanceId, proof: 'a'.repeat(64) };

test('local endpoint validation rejects remote hosts, URL credentials and unsupported paths before probing', () => {
  assert.equal(verifiedLocalEndpoint(descriptor).origin, 'http://127.0.0.1:45678');
  for (const endpointUrl of ['http://localhost:45678', 'https://127.0.0.1:45678', 'http://127.0.0.1', 'http://user:pass@127.0.0.1:45678', 'http://127.0.0.1:45678/other', 'http://127.0.0.1:45678/?token=secret', 'http://10.0.0.5:45678']) assert.throws(() => verifiedLocalEndpoint({ ...descriptor, endpointUrl }), /地址无效/);
});

test('a proof rejection and account change prevent all original-byte requests', async t => {
  const originalFetch = globalThis.fetch; t.after(() => { globalThis.fetch = originalFetch; });
  for (const failure of ['proof rejected', 'account changed']) {
    let originalBytes = 0, switched = false;
    globalThis.fetch = async (_url, options) => { if (options?.method === 'PUT') originalBytes++; return new Response(JSON.stringify(proof), { status: 200 }); };
    const api = new ApiClient();
    api.request = async <T>(operation: string) => { if (operation === 'createLocalTransfer') return ticket as T; if (operation === 'getLocalTransfer') return { transferId: 'transfer', state: 'pending', ticket } as T; if (operation === 'verifyLocalTransferProof') { if (failure === 'proof rejected') throw new Error(failure); switched = true; return { transferId: 'transfer', state: 'authorized', ticket } as T; } throw Error(operation); };
    await assert.rejects(transferDraftToDevice(api, record, new Blob(['abc']), descriptor, 'intent', new AbortController().signal, () => { if (switched) throw Error('account changed'); }, async () => {}), new RegExp(failure));
    assert.equal(originalBytes, 0);
  }
});

test('lost local content response reconciles Cloud identity without repeating original bytes', async t => {
  const originalFetch = globalThis.fetch; t.after(() => { globalThis.fetch = originalFetch; });
  let complete = false, puts = 0, cloudProof = false; const identities: string[] = [];
  globalThis.fetch = async (url, options) => {
    assert.equal(options?.credentials, 'omit'); assert.equal(options?.redirect, 'error'); assert.ok(!(String(url).includes(ticket.uploadToken)));
    if (options?.method === 'PUT') { assert.equal(cloudProof, true); puts++; complete = true; throw new Error('lost local response'); }
    return new Response(JSON.stringify(proof), { status: 200 });
  };
  const api = new ApiClient();
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'createLocalTransfer') { identities.push(options.body.clientRequestId); return ticket as T; }
    if (operation === 'getLocalTransfer') return { transferId: 'transfer', state: complete ? 'completed' : 'pending', ticket, ...(complete ? { fileRef } : {}) } as T;
    if (operation === 'verifyLocalTransferProof') { cloudProof = true; return { transferId: 'transfer', state: 'authorized', ticket } as T; }
    throw Error(operation);
  };
  await assert.rejects(transferDraftToDevice(api, record, new Blob(['abc']), descriptor, 'same-intent', new AbortController().signal, () => {}, async () => {}), /lost local response/);
  assert.deepEqual(await transferDraftToDevice(api, record, new Blob(['abc']), descriptor, 'same-intent', new AbortController().signal, () => {}, async () => {}), fileRef);
  assert.equal(puts, 1); assert.deepEqual(identities, ['same-intent', 'same-intent']);
});

test('parameter-card admission prepares selected local inputs and blocks when required bytes are missing', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  let admissions = 0, preparation = 0; api.request = async () => { admissions++; throw Error('must not admit'); };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [{ areaId: 'area', placements: [], draft: { references: [] }, runRefs: [] } as unknown as CanvasTaskArea]; controller.state.activeAreaId = 'area'; controller.state.localDrafts = [{ ...record, areaId: 'area', revision: 1, selected: true, promoted: false }];
  const target = { kind: 'router_local', deviceId: 'device' } as TargetAddress;
  controller.programTargets = async () => [{ target } as any]; controller.synchronizeLocalDrafts = async ids => { preparation++; assert.deepEqual(ids, ['draft']); throw new Error('original missing'); };
  await assert.rejects(controller.submitParameterProgram('area', { artifactId: 'program', version: 1 } as Artifact, { title: 'Program', execution: { kind: 'operation' } } as ParameterProgram, target, 'request'), /original missing/);
  assert.equal(preparation, 1); assert.equal(admissions, 0);
});

test('parameter-card device inputs without explicit stored slots refuse before transfer and model admission', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  let admissions = 0, prepared = 0;
  const target = { kind: 'router_local', deviceId: 'device' } as TargetAddress;
  const area = { areaId: 'area', revision: 1, boardId: 'board', discussionRefs: ['conversation'], placements: [], draft: { intent: '', references: [], deviceFiles: [{ fileRef, name: 'model.3dm', mediaType: 'application/octet-stream' }], selectedTarget: target }, runRefs: [] } as unknown as CanvasTaskArea;
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getBoard') return { boardId: 'board', revision: 1, cards: [], annotations: [] } as T;
    if (operation === 'getWorkingSet') return { revision: 1 } as T;
    if (operation === 'prepareDeviceInputs') { prepared++; assert.deepEqual(options.body.fileRefs, [fileRef]); return { leaseId: 'bad-lease', projectId: 'project', deviceId: 'other-device', fileRefs: [fileRef], expiresAt: '2099-01-01T00:00:00Z' } as T; }
    admissions++; throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [area]; controller.state.activeAreaId = 'area';
  controller.programTargets = async () => [{ target } as any]; controller.edit = async (_areaId, mutate) => { controller.state.areas = [mutate(controller.state.areas[0]!)]; };
  await assert.rejects(controller.submitParameterProgram('area', { artifactId: 'program', version: 1 } as Artifact, { title: 'Program', execution: { kind: 'operation' } } as ParameterProgram, target, 'request'), /尚未绑定设备原件槽位/);
  assert.equal(prepared, 0); assert.equal(admissions, 0);
});

test('explicit stored operation slots freeze their exact deduplicated device refs and retention lease', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const target = { kind: 'router_local', deviceId: 'device' } as TargetAddress;
  const area = { areaId: 'area', revision: 1, boardId: 'board', discussionRefs: ['conversation'], placements: [], draft: { intent: '', references: [], deviceFiles: [{ fileRef, name: 'model.3dm', mediaType: 'application/octet-stream' }] }, runRefs: [] } as unknown as CanvasTaskArea;
  let action: any, prepares = 0;
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getBoard') return { boardId: 'board', revision: 1, cards: [], annotations: [] } as T;
    if (operation === 'getWorkingSet') return { revision: 1 } as T;
    if (operation === 'prepareDeviceInputs') { prepares++; assert.equal(options.body.clientRequestId, 'request'); assert.deepEqual(options.body.fileRefs, [fileRef]); return { leaseId: 'lease', projectId: 'project', deviceId: 'device', fileRefs: [fileRef], expiresAt: '2099-01-01T00:00:00Z' } as T; }
    if (operation === 'submitCanvasVisualAction') { action = options.body; return { area, receipt: { runId: 'run' } } as T; }
    throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [area]; controller.state.activeAreaId = 'area'; controller.programTargets = async () => [{ target } as any]; controller.edit = async (_id, mutate) => { controller.state.areas = [mutate(controller.state.areas[0]!)]; }; controller.refreshRuns = async () => {};
  const program = { title: 'Bound operation', execution: { kind: 'operation' }, deviceFileBindings: [{ slot: { kind: 'operation_parameter', pointer: '/FirstPath' }, fileRef }, { slot: { kind: 'operation_parameter', pointer: '/SecondPath' }, fileRef }] } as ParameterProgram;
  await controller.submitParameterProgram('area', { artifactId: 'program', version: 1 } as Artifact, program, target, 'request');
  assert.equal(prepares, 1); assert.deepEqual(action.intent.inputDeviceFileRefs, [fileRef]); assert.equal(action.intent.deviceInputLeaseId, 'lease'); assert.deepEqual(action.intent.selectedTarget, target);
});

test('registered device identity remains usable after browser original bytes are evicted', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  api.request = async <T>(operation: string) => { assert.equal(operation, 'getLocalTransfer'); return { transferId: 'transfer', state: 'completed', ticket, fileRef } as T; };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.localDrafts = [{ ...record, revision: 1, deviceFileRef: fileRef, state: 'missing' }];
  (controller as any).localBlob = async () => { throw Error('browser bytes must not be required'); }; (controller as any).persistLocal = async (record: LocalDraftRecord) => { controller.state.localDrafts = [record]; return record; };
  assert.deepEqual(await controller.sendLocalDraftToDevice('draft', descriptor), fileRef); assert.equal(controller.state.localDrafts[0]?.state, 'missing');
});

test('sending while selection persistence is pending freezes the committed selection and never admits empty input', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.localDrafts = [{ ...record, revision: 1, selected: false }];
  let release!: () => void, admissions = 0; const pendingWrite = new Promise<void>(resolve => { release = resolve; });
  (controller as any).persistLocal = async (record: LocalDraftRecord) => { await pendingWrite; controller.state.localDrafts = [record]; return record; };
  (controller as any).submitDraft = async () => { assert.equal(controller.localDraft('draft')?.selected, true); admissions++; };
  const selection = controller.updateLocalDraft('draft', { selected: true }), submission = controller.submit('Use the selected original');
  await Promise.resolve(); assert.equal(admissions, 0); release(); await Promise.all([selection, submission]); assert.equal(admissions, 1);
});

test('first device-document selection does not serialize an absent prior target as JSON', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board'), target = { kind: 'router_local', deviceId: 'device' } as TargetAddress;
  controller.state.areas = [{ areaId: 'area', draft: { references: [] } } as unknown as CanvasTaskArea]; controller.state.localDrafts = [{ ...record, areaId: 'area', revision: 1, deviceFileRef: fileRef }]; controller.deviceFileTargets = () => [{ target, label: 'Device' }];
  (controller as any).persistLocal = async (value: LocalDraftRecord) => { controller.state.localDrafts = [value]; return value; };
  await controller.selectDeviceDraftInput('draft', target); assert.equal(controller.localDraft('draft')?.selected, true); assert.equal(controller.localDraft('draft')?.inputSource, 'device');
});
