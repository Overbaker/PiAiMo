// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Shared fixture for design-workflow runtime tests: a real Cloud (SQLite store, HTTP, WebSocket gateway, task plan)
// with a paired fake Connector. Host receipts are fixtures, never Windows/Rhino acceptance.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { assertContract, PROGRAM_MEDIA_TYPE } from '@aimo/contracts';
import type { ExecutionSubmit, ExecutionResult, JsonValue, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService, type ServiceOptions } from '../../src/sessions.js';
import { CloudHttp } from '../../src/http.js';
import { projectTranscript, type PiFactory } from '../../src/pi.js';
import { DesignWorkflows } from '../../src/design-workflows/service.js';
import { WorkflowRuns } from '../../src/design-workflows/runs.js';
import type { WorkflowDraftUpdate } from '../../src/design-workflows/model.js';
import { workflowDurable } from './workflow-durable.js';
import { actor, account, eventually, executionResult } from './round2.js';
import { digest, id, now, bytesHash } from '../../src/store.js';

export const numberPort = (portId: string, direction: 'input' | 'output', required = direction === 'input') => ({ portId, direction, schema: { dataType: 'number', collection: 'single' as const, schemaVersion: 'number.v1' }, ...(direction === 'input' ? { required } : {}) });

export interface WorkflowFixtureOptions {
  /** Catalog mutability of the fixture operation; `mutating` makes every module a host writer. */
  mutating?: boolean;
  /** Number of distinct Rhino documents observed and placed in the working set. */
  documents?: number;
  separateHostInstances?: boolean;
  /** Grasshopper documents (GhDocument scope) instead of Rhino documents. */
  grasshopper?: boolean;
  /** Code lanes the fixture device advertises (default CSharpCode only). */
  codeLanes?: string[];
  /** Outputs to return from one execution as its own `{ "outputs": {...} }` data artifact. */
  respond?: (submit: ExecutionSubmit) => Record<string, JsonValue> | undefined;
  open?: PiFactory['open'];
  dataDirectory?: string;
  keepDirectory?: boolean;
}

export async function workflowFixture(t: TestContext, options: WorkflowFixtureOptions = {}) {
  const directory = options.dataDirectory ?? mkdtempSync(join(tmpdir(), 'aimo-workflow-fixture-'));
  let modelCalls = 0;
  const open: PiFactory['open'] = options.open ?? (async () => { modelCalls++; throw Error('A deterministic workflow must not open a model'); });
  const serviceOptions = (initialize: boolean): ServiceOptions => ({ dataDirectory: directory, initialize, publicUrl: 'http://127.0.0.1:3000', accounts: [account, { ...account, principalId: 'outsider', accountName: 'outsider' }], taskProgress: true, piFactory: { history: projectTranscript, open: async (value) => { modelCalls++; return open(value); } } });
  let service = new AiMoSessionService(serviceOptions(true));
  let durable = await workflowDurable(service, directory);
  let http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true, durable }); await http.listen(0);
  const portOf = () => { const address = http.server.address(); assert.ok(address && typeof address !== 'string'); return address.port; };
  let base = `http://127.0.0.1:${portOf()}`;
  const project = service.createProject(actor, 'Workflow'), conversation = await http.durable.create(actor, project.projectId, { title: 'Execution scope' });
  const pairing = service.devices.pairing(actor.principalId, 'Workflow fixture');
  const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: id() });
  const hostInstanceId = id();
  const targets: TargetAddress[] = Array.from({ length: options.documents ?? 1 }, () => ({ kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: options.separateHostInstances ? id() : hostInstanceId, targetKind: options.grasshopper ? 'Grasshopper' : 'Rhino', scope: options.grasshopper ? 'GhDocument' : 'RhinoDocument', documentId: id(), targetGeneration: 4 }));
  const submissions: ExecutionSubmit[] = [], errors: unknown[] = []; let epoch = '', held = false, socket: WebSocket | undefined;
  const send = (kind: string, payload: unknown, commandId = id()) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
  const routerIds = new Map<string, string>();
  /** Completes one execution; declared outputs become the execution's own data artifact. */
  const finish = (submit: ExecutionSubmit, change?: (result: ExecutionResult) => void, outputs = options.respond?.(submit)) => {
    const result = executionResult(submit.executionId);
    if (!routerIds.has(submit.executionId)) routerIds.set(submit.executionId, result.snapshot.routerRunId!);
    result.snapshot.routerRunId = routerIds.get(submit.executionId)!;
    result.report!.target = { ...submit.target, ...(submit.target.kind === 'host_selector' ? { targetGeneration: options.mutating || submit.operationOrCode.kind === 'code' ? 5 + submissions.indexOf(submit) : submit.target.targetGeneration } : {}) };
    if (outputs) {
      const ref = service.artifacts.createManaged(submit.projectId, submit.runId, 'outputs.json', JSON.stringify({ outputs }), 'json', 'application/json');
      const artifact = service.artifacts.get(ref);
      service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...artifact, sourceExecutionId: submit.executionId });
      result.report!.dataArtifactRef = ref;
    }
    change?.(result); send('execution.result', result);
  };
  const catalog = () => ({ deviceId: credentials.deviceId, catalogHash: digest([options.mutating ?? false]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: options.codeLanes ?? ['CSharpCode'], supportsHostContinuation: false, runtimeEnvironments: [...new Set(targets.map(target => target.kind === 'host_selector' ? target.hostInstanceId : hostInstanceId))].map(hostInstanceId => ({ hostInstanceId, observedAt: now(), runtime: 'rhino', runtimeVersion: '8', complete: true, assemblies: [] })), operations: [{ name: 'program_test', version: '1.0', source: 'host', targetKind: options.grasshopper ? 'Grasshopper' : 'Rhino', scope: options.grasshopper ? 'GhDocument' : 'RhinoDocument', parameterSchema: { type: 'object', properties: { height: { type: 'number' }, width: { type: 'number' } }, required: ['height'], additionalProperties: false }, fileParameterPointers: [], description: 'Fixture', mutability: options.mutating ? 'mutating' : 'read_only' }] });
  const connect = async () => {
    socket = new WebSocket('ws://127.0.0.1:' + portOf() + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    const current = socket;
    current.on('open', () => current.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: options.mutating ? 1 : 16, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
    current.on('message', bytes => { try {
      const envelope = JSON.parse(bytes.toString());
      if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
      if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: targets.map((target, index) => ({ target, availability: 'Ready', displayName: 'Document ' + index, observation: { state: 'available', observedAt: now() } })) }, capabilities: catalog() }, envelope.commandId);
      if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); if (!held) finish(envelope.payload); }
      if (envelope.kind === 'error') errors.push(envelope.payload);
    } catch (error) { errors.push(error); } });
    await eventually(() => service.devices.list(actor.principalId, project.projectId).some(device => device.deviceId === credentials.deviceId && device.connectionState === 'online'), 'fixture connection');
  };
  await connect();
  t.after(async () => { socket?.terminate(); await http.close(); await service.close(); if (!options.keepDirectory) rmSync(directory, { recursive: true, force: true }); });
  await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0, 'fixture discovery');
  const scope = service.updateWorkingSet(actor, conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: targets.map((target, index) => ({ entryId: 'document' + index, target, role: options.mutating ? 'edit' : 'read', label: 'Document ' + index, provenance: 'user' })) });
  await durable.snapshotRefresh(http.durable.authorize(actor, conversation.conversationId), { reason: 'workflow fixture scope' });
  let runtime = new WorkflowRuns(service, undefined, durable.workflows);
  let workflows = new DesignWorkflows(service.store, (who, projectId) => { service.project(who, projectId); }, runtime.modules);
  const upload = async (name: string, content: string, kind: 'code' | 'json', mediaType: string) => {
    const bytes = Buffer.from(content);
    const ticket = service.artifacts.create(actor, project.projectId, { name, mediaType, kind, purpose: 'reference', size: bytes.length, parentRefs: [] });
    const response = await fetch(base + new URL(ticket.uploadUrl, 'http://localhost').pathname, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.equal(response.status, 200);
    return service.artifacts.complete(actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
  };
  /** A parameter-program module over the fixture operation; its ports map to same-named scalar parameters. */
  const module = async (title: string, ports: ReturnType<typeof numberPort>[] = []) => {
    const programRef = await upload(title + '.json', JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title, execution: { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: {} }, parameters: [{ name: 'height', label: 'Height', type: 'number', default: 10 }, { name: 'width', label: 'Width', type: 'number', default: 1 }], values: { height: 10, width: 1 }, inputBindings: [] }), 'json', PROGRAM_MEDIA_TYPE);
    return runtime.modules.create(actor, project.projectId, { kind: 'parameter_program', title, entry: title + '.json', files: [{ path: title + '.json', artifactRef: programRef }], programRef, ports, environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: options.mutating ? 'writes_host' : 'read_only' });
  };
  const role = (roleId = 'model') => ({ roleId, title: 'Model', targetKind: options.grasshopper ? 'Grasshopper' as const : 'Rhino' as const, scope: options.grasshopper ? 'GhDocument' as const : 'RhinoDocument' as const, use: options.mutating ? 'edit' as const : 'read' as const, requiredOperations: [{ name: 'program_test', version: '1.0' }] });
  /** Creates, edits and freezes one workflow, then binds its roles (explicit selections for several documents). */
  const freeze = async (title: string, draft: Omit<WorkflowDraftUpdate, 'expectedRevision' | 'title'>, selections: Array<{ roleId: string; instancePath: string[]; entryId: string }> = []) => {
    const flow = workflows.create(actor, project.projectId, title);
    workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title, ...draft });
    const snapshot = workflows.freeze(actor, flow.workflow.workflowId, 1, 'freeze-' + flow.workflow.workflowId);
    const current = service.getWorkingSet(actor, conversation.conversationId);
    const binding = await runtime.bindings.freeze(actor, snapshot.snapshotId, conversation.conversationId, current.revision, selections, 'bindings-' + snapshot.snapshotId);
    return { flow, snapshot, binding, input: { snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, boardId: project.defaultBoardId, expectedBoardRevision: service.board(actor, project.defaultBoardId).revision, clientRequestId: 'run-' + snapshot.snapshotId } };
  };
  const settled = async (runId: string) => { try { await eventually(() => service.getRun(actor, runId).run.phase === 'terminal', 'workflow run settles'); } catch (error) { console.error(JSON.stringify({ projection: service.store.get('design_workflow_task_projection', runId), executions: service.store.all('execution'), errors }, null, 2)); throw error; } };
  const login = () => {
    const session = service.auth.login('round2', 'round2-test-only');
    return { Cookie: 'aimo_session=' + session.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': session.session.csrfToken, 'Content-Type': 'application/json' };
  };
  /** Stops the service like a process restart (same data directory), then starts it and reconnects the device. */
  const restart = async () => {
    socket?.terminate(); await http.close(); await service.close();
    service = new AiMoSessionService(serviceOptions(false));
    durable = await workflowDurable(service, directory);
    http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true, durable }); await http.listen(0);
    base = `http://127.0.0.1:${portOf()}`;
    runtime = new WorkflowRuns(service, undefined, durable.workflows);
    workflows = new DesignWorkflows(service.store, (who, projectId) => { service.project(who, projectId); }, runtime.modules);
    await connect();
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0, 'discovery after restart');
  };
  return {
    get service() { return service; }, get http() { return http; }, get runtime() { return runtime; }, get workflows() { return workflows; }, get base() { return base; }, get durable() { return durable; },
    project, conversation, scope, targets, target: targets[0]!, credentials, directory, restart,
    submissions, errors, finish, send, upload, module, role, freeze, settled, login, connect,
    disconnect: () => socket?.terminate(),
    modelCalls: () => modelCalls, hold: () => { held = true; }, release: () => { held = false; },
  };
}
export type WorkflowFixture = Awaited<ReturnType<typeof workflowFixture>>;
