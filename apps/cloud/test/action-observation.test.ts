// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * One task action shares one routing observation (harness-orchestration 6.5; task-alignment 7.1 / 7.2).
 *
 * The unit half pins the reuse basis (identity, epoch, working set, catalog, content, freshness) and the concrete
 * reason of every post-tool refresh. The service half drives the real session callbacks over an authenticated
 * Connector channel against a stable read-only fixture and counts the device observations each action costs. A
 * content (generation/availability) change is pinned by the unit half: on a host_selector target it also retires
 * the selected target itself, so the service half cannot keep it focused.
 * Set AIMO_ROUTE_COUNTS_OUT to write the measured table (ROUTE-COUNTS.json).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, DiscoveryResult, ExecutionResult, ExecutionSubmit, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import { ACTION_OBSERVATION_MS, actionObservation, reuseActionObservation, surfaceRefreshAfter } from '../src/action-observation.js';
import type { ExecutionToolSurface } from '../src/execution-tools.js';
import type { PiCallbacks } from '../src/pi.js';
import type { RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const device = 'device-1';
const documentTarget = (documentId: string, targetGeneration = 1): TargetAddress => ({ kind: 'host_selector', deviceId: device, hostInstanceId: 'host-1', targetKind: 'Rhino', scope: 'RhinoDocument', documentId, targetGeneration } as TargetAddress);
const observed = (target: TargetAddress, options: { catalog?: number; generation?: number; availability?: 'Ready' | 'Unknown' } = {}): DiscoveryResult => ({
  targets: { deviceId: device, observedAt: now(), completeness: 'complete', targets: [{ target: { ...target, targetGeneration: options.generation ?? 1 } as TargetAddress, availability: options.availability ?? 'Ready', displayName: 'Doc', observation: { state: 'available', observedAt: now() } }] },
  capabilities: { deviceId: device, catalogHash: digest(options.catalog ?? 1), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false },
} as DiscoveryResult);

test('7.1: an action observation is reused only while target, epoch, working set, catalog, content and freshness all hold', () => {
  const target = documentTarget('doc-a'), at = 1_000_000, base = observed(target);
  const action = actionObservation(target, 'epoch-1', 3, base, 'execution', at);
  const current = { target, epoch: 'epoch-1', workingSetRevision: 3, latest: base };
  const reuse = { reason: 'after:todo', reusable: true };
  const stable = reuseActionObservation(action, reuse, current, at + 1000);
  assert.ok(stable.reusable && stable.reason === 'after:todo:execution-observation' && stable.ageMs === 1000, JSON.stringify(stable));
  // Every mutation of one basis part refuses reuse with its own reason.
  const cases: [string, Parameters<typeof reuseActionObservation>[2], string][] = [
    ['replaced document (new identity)', { ...current, target: documentTarget('doc-b') }, 'target_changed'],
    ['reconnect (new epoch)', { ...current, epoch: 'epoch-2' }, 'epoch_changed'],
    ['revoked or changed grant', { ...current, workingSetRevision: 4 }, 'working_set_changed'],
    ['catalog changed', { ...current, latest: observed(target, { catalog: 2 }) }, 'catalog_changed'],
    ['document edited elsewhere (generation)', { ...current, latest: observed(target, { generation: 2 }) }, 'content_changed'],
    ['document closed (availability)', { ...current, latest: observed(target, { availability: 'Unknown' }) }, 'content_changed'],
    ['document gone from the target list', { ...current, latest: { ...base, targets: { ...base.targets, targets: [] } } }, 'content_changed'],
  ];
  for (const [label, changed, invalidation] of cases) assert.deepEqual(reuseActionObservation(action, reuse, changed, at + 1000), { reusable: false, invalidation }, label);
  assert.deepEqual(reuseActionObservation(action, reuse, current, at + ACTION_OBSERVATION_MS), { reusable: false, invalidation: 'expired' });
  assert.equal(reuseActionObservation(action, { ...reuse, hostIndependent: true }, current, at + 10 * ACTION_OBSERVATION_MS).reusable, true, 'a host-independent call needs no fresh host view');
  assert.deepEqual(reuseActionObservation(action, { reason: 'after:aimo_working_set:scope', reusable: false }, current, at), { reusable: false, invalidation: 'not_reusable' });
  assert.deepEqual(reuseActionObservation(undefined, reuse, current, at), { reusable: false, invalidation: 'none' });
  // A targets-only (catalog unknown) latest view neither proves nor disproves a catalog change.
  const targetsOnly = { ...base, capabilities: { ...base.capabilities, completeness: 'unknown', observedAt: null, catalogHash: digest([]) } } as DiscoveryResult;
  assert.equal(reuseActionObservation(action, reuse, { ...current, latest: targetsOnly }, at + 1000).reusable, true);
  // The router lane's content is its router status.
  const router: TargetAddress = { kind: 'router_local', deviceId: device };
  const routerAction = actionObservation(router, 'epoch-1', 0, base, 'surface', at);
  assert.deepEqual(reuseActionObservation(routerAction, reuse, { target: router, epoch: 'epoch-1', workingSetRevision: 0, latest: { ...base, capabilities: { ...base.capabilities, routerStatus: 'Unknown' } } as DiscoveryResult }, at), { reusable: false, invalidation: 'content_changed' });
});

test('7.2: every post-tool refresh has a concrete reason; only known-effect executions and host-independent calls reuse', () => {
  const terminal = (outcome: string, resultCompleteness = 'complete') => ({ snapshot: { dispatchState: 'terminal', outcome, resultCompleteness } });
  const read = { operationOrCode: { kind: 'operation', name: 'get_document_summary' } };
  assert.deepEqual(surfaceRefreshAfter('aimo_execute', read, false, terminal('succeeded')), { reason: 'after:aimo_execute', reusable: true });
  assert.deepEqual(surfaceRefreshAfter('aimo_execute', read, false, terminal('failed')), { reason: 'after:aimo_execute', reusable: true });
  for (const output of [terminal('timed_out'), terminal('unknown'), terminal('cancelled'), terminal('succeeded', 'incomplete'), { snapshot: { dispatchState: 'observed_running', outcome: 'unknown', resultCompleteness: 'pending' } }, undefined])
    assert.deepEqual(surfaceRefreshAfter('aimo_execute', read, false, output), { reason: 'after:aimo_execute:unknown-effect', reusable: false }, JSON.stringify(output));
  assert.deepEqual(surfaceRefreshAfter('aimo_run_code', { lane: 'CSharpCode' }, false, terminal('succeeded')), { reason: 'after:aimo_run_code', reusable: true });
  assert.deepEqual(surfaceRefreshAfter('aimo_execute', { operationOrCode: { kind: 'operation', name: 'save_document_as' } }, false, terminal('succeeded')), { reason: 'after:aimo_execute:document-lifecycle', reusable: false });
  assert.deepEqual(surfaceRefreshAfter('aimo_execute', { operationOrCode: { kind: 'sequence', steps: [{ kind: 'operation', name: 'get_document_summary' }, { kind: 'operation', name: 'gh_open_exact' }] } }, false, terminal('succeeded')), { reason: 'after:aimo_execute:document-lifecycle', reusable: false });
  assert.deepEqual(surfaceRefreshAfter('aimo_run_code', { managedOutput: { name: 'a.3dm' } }, false, terminal('succeeded')), { reason: 'after:aimo_run_code:document-lifecycle', reusable: false });
  assert.deepEqual(surfaceRefreshAfter('aimo_execute', read, true), { reason: 'after:aimo_execute:error', reusable: false });
  assert.deepEqual(surfaceRefreshAfter('aimo_working_set', {}, false), { reason: 'after:aimo_working_set:scope', reusable: false });
  assert.deepEqual(surfaceRefreshAfter('aimo_request_input', {}, false), { reason: 'after:aimo_request_input:user-turn', reusable: false });
  for (const name of ['todo', 'aimo_read_skill', 'aimo_read_artifact', 'aimo_delegate', 'aimo_subagent_results', 'aimo_complete'])
    assert.deepEqual(surfaceRefreshAfter(name, {}, false), { reason: 'after:' + name, reusable: true, hostIndependent: true }, name);
  assert.deepEqual(surfaceRefreshAfter('aimo_visual_review', {}, false), { reason: 'after:aimo_visual_review', reusable: true });
});

const operations: OperationCapability[] = [{ name: 'get_document_summary', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', description: 'Read-only summary.', mutability: 'read_only', parameterSchema: { type: 'object', additionalProperties: false }, fileParameterPointers: [] }];
interface ActionCount { action: string; liveDeviceObservations: number; surface: string }

test('7.2 ROUTE-COUNTS: on a stable read-only fixture each action costs at most one live device observation; every extra one names its reason', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-route-counts-'));
  const state = { catalog: 1, outcome: 'succeeded' as 'succeeded' | 'timed_out', offset: 0 };
  const realNow = Date.now; t.mock.method(Date, 'now', () => realNow() + state.offset);
  const requests: unknown[] = [], errors: unknown[] = [], counts: ActionCount[] = [];
  let service!: ReturnType<typeof serviceAt>, target!: TargetAddress, workError: unknown;
  const summarize = (surface: ExecutionToolSurface) => surface.reusedObservation ? 'reused:' + surface.reusedObservation.reason : surface.refreshedObservation ? 'observed:' + surface.refreshedObservation.reason : 'observed';
  const factory = new ManagedPiFactory(async (_manager, callbacks: PiCallbacks) => { try {
    const action = async (label: string, body: () => Promise<ExecutionToolSurface>) => { const before = requests.length; const surface = await body(); counts.push({ action: label, liveDeviceObservations: requests.length - before, surface: summarize(surface) }); };
    const read: OperationOrCode = { kind: 'operation', name: 'get_document_summary', version: '1.0.0', parameters: {} };
    // What the Pi tool wrapper does after each tool: refresh with surfaceRefreshAfter(name, args, failed, output).
    const after = (name: string, args: Record<string, unknown> = {}, output?: unknown) => callbacks.toolSurface!(surfaceRefreshAfter(name, args, false, output));
    const execute = async (label: string) => { const result = await callbacks.execute(id(), read, [], undefined, undefined, undefined, undefined, true); return after('aimo_execute', { operationOrCode: read }, result); };
    await action('initial surface', () => callbacks.toolSurface!());
    await action('aimo_execute read-only', () => execute('read'));
    await action('todo', () => after('todo'));
    await action('aimo_visual_review (host-dependent, fresh)', () => after('aimo_visual_review'));
    state.offset += ACTION_OBSERVATION_MS + 1000;
    await action('aimo_read_skill after the reuse window', () => after('aimo_read_skill'));
    await action('aimo_execute read-only after the reuse window', () => execute('read-late'));
    // Invalidations: each costs one live observation, with its reason on the surface.
    state.offset += ACTION_OBSERVATION_MS + 1000;
    await action('aimo_visual_review after the reuse window', () => after('aimo_visual_review'));
    const run = service.store.all<RunRecord>('run')[0]!, set = service.getWorkingSet(actor, run.run.conversationId);
    service.updateWorkingSet(actor, run.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: set.entries });
    await action('todo after the working set changed', () => after('todo'));
    state.catalog = 2; await service.devices.discover(target.deviceId, target, true);
    await action('todo after the catalog changed', () => after('todo'));
    state.outcome = 'timed_out';
    await action('aimo_execute with an unknown effect', () => execute('unknown'));
    await action('aimo_working_set (scope)', () => callbacks.toolSurface!(surfaceRefreshAfter('aimo_working_set', {}, false)));
  } catch (error) { workError = error; throw error; } });
  service = serviceAt(directory, factory, true); const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); let socket: WebSocket | undefined;
  t.after(async () => { socket?.terminate(); await http.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); });
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const task = newTask(service), pair = service.devices.pairing(actor.principalId, 'Route counts fixture');
  const credentials = service.devices.pair({ pairingId: pair.pairingId, pairingCode: pair.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'route-counts' });
  target = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() } as TargetAddress;
  let epoch = '';
  const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
  socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('error', error => errors.push(error));
  socket.on('message', bytes => { try {
    const envelope = JSON.parse(bytes.toString());
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') {
      requests.push(envelope.payload);
      send('discovery.result', {
        targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Stable document' }] },
        capabilities: { deviceId: credentials.deviceId, catalogHash: digest([operations, state.catalog]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: operations.map(operation => ({ ...operation, description: operation.description + ' v' + state.catalog })), codeLanes: [], supportsHostContinuation: false },
      }, envelope.commandId);
    }
    if (envelope.kind === 'execution.submit') {
      const submit = envelope.payload as ExecutionSubmit, result: ExecutionResult = executionResult(submit.executionId);
      if (state.outcome !== 'succeeded') { result.snapshot.outcome = state.outcome; result.snapshot.resultCompleteness = 'incomplete'; result.report = { ...result.report!, success: false, status: state.outcome, code: 'host_timeout', summary: 'Host did not confirm the effect.' }; }
      send('execution.result', result, envelope.commandId);
    }
    if (envelope.kind === 'error') errors.push(envelope.payload);
  } catch (error) { errors.push(error); } });
  await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'initial discovery');
  service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: 'document', target, role: 'read', label: 'Stable document', provenance: 'user' }] });
  const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: 'Summarize this document.', selectedTarget: target });
  // Date.now is shifted during the run, so wait on the monotonic clock rather than eventually().
  for (const end = performance.now() + 20_000; !(service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0 || workError);) {
    if (performance.now() > end) assert.fail('session stop: ' + JSON.stringify(counts));
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(errors, []); if (workError) throw workError;
  const expected: ActionCount[] = [
    { action: 'initial surface', liveDeviceObservations: 1, surface: 'observed' },
    { action: 'aimo_execute read-only', liveDeviceObservations: 1, surface: 'reused:after:aimo_execute:execution-observation' },
    { action: 'todo', liveDeviceObservations: 0, surface: 'reused:after:todo:execution-observation' },
    { action: 'aimo_visual_review (host-dependent, fresh)', liveDeviceObservations: 0, surface: 'reused:after:aimo_visual_review:execution-observation' },
    { action: 'aimo_read_skill after the reuse window', liveDeviceObservations: 0, surface: 'reused:after:aimo_read_skill:execution-observation' },
    { action: 'aimo_execute read-only after the reuse window', liveDeviceObservations: 1, surface: 'reused:after:aimo_execute:execution-observation' },
    { action: 'aimo_visual_review after the reuse window', liveDeviceObservations: 1, surface: 'observed:expired' },
    { action: 'todo after the working set changed', liveDeviceObservations: 1, surface: 'observed:working_set_changed' },
    { action: 'todo after the catalog changed', liveDeviceObservations: 1, surface: 'observed:catalog_changed' },
    { action: 'aimo_execute with an unknown effect', liveDeviceObservations: 2, surface: 'observed' },
    { action: 'aimo_working_set (scope)', liveDeviceObservations: 1, surface: 'observed' },
  ];
  if (process.env.AIMO_ROUTE_COUNTS_OUT) writeFileSync(process.env.AIMO_ROUTE_COUNTS_OUT, JSON.stringify({ fixture: 'apps/cloud/test/action-observation.test.ts "7.2 ROUTE-COUNTS"', measuredAt: new Date(realNow()).toISOString(), actions: counts }, null, 2) + '\n');
  assert.deepEqual(counts, expected);
  // Stable read-only actions (the first six) never exceed one live observation each; every refresh beyond the
  // execution's own pre-dispatch observation carries a named reason.
  assert.ok(counts.slice(0, 6).every(count => count.liveDeviceObservations <= 1));
  assert.ok(counts.slice(6).every(count => count.surface !== 'observed' || /unknown effect|working_set/.test(count.action)));
});

test('4.3 seeded independent mutations and freshness boundary never reuse an invalid basis', () => {
  let seed = 997; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 120; i++) {
    const target = documentTarget('a'), base = observed(target), at = 1000;
    const action = actionObservation(target, 'epoch', 1, base, 'execution', at);
    const axis = Math.floor(random() * 7);
    const current = { target: axis === 0 ? documentTarget('b') : target, epoch: axis === 1 ? 'reconnected' : 'epoch', workingSetRevision: axis === 2 ? 2 : 1, latest: axis === 3 ? observed(target, { catalog: 2 }) : base };
    const result = reuseActionObservation(action, { reason: axis === 4 ? '' : 'after:aimo_execute', reusable: true }, current, at + (axis === 5 ? 30000 : 29999));
    assert.equal(result.reusable, axis === 6, 'axis ' + axis);
  }
});
