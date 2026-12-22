// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ConversationWorkingSet, DesignDocumentRole, Device, DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import { WorkflowBindings } from '../src/design-workflows/bindings.js';
import { CloudError } from '../src/store.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
function fixture(t: TestContext, use: DesignDocumentRole['use'] = 'edit', requiredOperations: DesignDocumentRole['requiredOperations'] = []) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-role-bindings-'));
  const service = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://localhost', initialize: true, accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: { history: () => [], open: async () => { throw Error('Binding must not open a model'); } } });
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Binding'), conversation = service.createConversation(actor, project.projectId, { title: 'Scope' });
  const workflows = new DesignWorkflows(service.store, (actor, projectId) => { service.project(actor, projectId); });
  const role: DesignDocumentRole = { roleId: 'model', title: '设计模型', use, targetKind: 'Rhino', scope: 'RhinoDocument', requiredOperations };
  const workflow = workflows.create(actor, project.projectId, 'Design');
  workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Design', documentRoles: [role], nodes: [{ instanceId: 'edit', title: 'Edit', kind: 'action', ports: [], documentRoleId: role.roleId }], relations: [], publicPorts: [] });
  const snapshot = workflows.freeze(actor, workflow.workflow.workflowId, 1, 'snapshot');
  const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 1 };
  const scope: ConversationWorkingSet = { conversationId: conversation.conversationId, revision: 0, routingMode: 'auto', updatedAt: new Date().toISOString(), entries: [{ entryId: 'entry', label: 'Untitled', provenance: 'user', role: use, target }] };
  const putScope = () => service.store.put('working_set', conversation.conversationId, scope); putScope();
  const device: Device = { deviceId: 'device', displayName: 'Device', ownerPrincipalId: 'owner', connectorVersion: 'test', connectionState: 'online', connectionEpoch: 'epoch-1', observedAt: new Date().toISOString() };
  service.devices.list = () => [structuredClone(device)];
  let discoveries = 0;
  let duringDiscovery: (() => void) | undefined;
  const observation: DiscoveryResult = { targets: { deviceId: 'device', observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Untitled', observation: { state: 'available', observedAt: new Date().toISOString() } }] }, capabilities: { deviceId: 'device', observedAt: new Date().toISOString(), completeness: 'complete', catalogHash: 'sha256:' + 'a'.repeat(64), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false } };
  service.devices.discover = async () => { discoveries++; duringDiscovery?.(); return structuredClone(observation); };
  const bindings = new WorkflowBindings(service);
  const freeze = (selections: Parameters<WorkflowBindings['freeze']>[4] = [], request = 'request') => bindings.freeze(actor, snapshot.snapshotId, conversation.conversationId, 0, selections, request);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  return { service, actor, project, workflows, workflow, snapshot, role, scope, putScope, device, observation, bindings, freeze, during: (fn: () => void) => { duringDiscovery = fn; }, discoveries: () => discoveries };
}

test('same-name targets require an exact authorized entry and frozen receipts never become current permission', async t => {
  const f = fixture(t), target = f.scope.entries[0]!.target!;
  f.scope.entries.push({ ...f.scope.entries[0]!, entryId: 'other', target: { ...target, documentId: '33333333-3333-4333-8333-333333333333' } as TargetAddress }); f.putScope();
  await assert.rejects(f.freeze(), denied('workflow_binding_ambiguous')); assert.equal(f.discoveries(), 0);
  const choices = [{ instancePath: [], roleId: 'model', entryId: 'entry' }];
  const value = await f.freeze(choices);
  assert.equal(value.bindings[0]!.entryId, 'entry'); assert.equal(value.bindings[0]!.connectionEpoch, 'epoch-1');
  assert.deepEqual(await f.freeze(choices), value); assert.equal(f.discoveries(), 1);
  f.scope.revision++; f.putScope();
  assert.throws(() => f.bindings.assertCurrent(f.actor, value), denied('working_set_stale'));
  assert.deepEqual(await f.freeze(choices), value);
  assert.equal(f.service.store.all('run').length, 0);
});

test('scope or connection changes during discovery roll back binding admission', async t => {
  const f = fixture(t);
  f.during(() => { f.scope.revision++; f.putScope(); });
  await assert.rejects(f.freeze(), denied('working_set_stale'));
  assert.equal(f.service.store.all('design_binding_snapshot').length, 0);
  f.scope.revision = 0; f.putScope(); f.during(() => { f.device.connectionEpoch = 'epoch-2'; });
  await assert.rejects(f.freeze(), denied('workflow_connection_changed'));
  assert.equal(f.service.store.all('design_binding_receipt').length, 0);
});

test('read-only grants, stale generations, legacy handles and other projects cannot silently bind', async t => {
  const f = fixture(t);
  f.scope.entries[0]!.role = 'read'; f.putScope();
  await assert.rejects(f.freeze(), denied('workflow_binding_required'));
  f.scope.entries[0]!.role = 'edit'; f.putScope();
  f.observation.targets.targets[0]!.target = { ...f.scope.entries[0]!.target!, targetGeneration: 2 } as TargetAddress;
  await assert.rejects(f.freeze(), denied('workflow_target_stale'));
  f.device.connectionState = 'revoked';
  await assert.rejects(f.freeze(), denied('workflow_device_unavailable'));
  f.device.connectionState = 'online';
  const selected = f.scope.entries[0]!.target!;
  if (selected.kind !== 'host_selector') throw Error('Fixture requires a selector');
  const { kind: _kind, deviceId, ...metadata } = selected;
  f.scope.entries[0]!.target = { kind: 'host_handle', deviceId, opaqueHandle: 'old-native-handle', metadata }; f.putScope();
  await assert.rejects(f.freeze(), denied('workflow_handle_refresh_required'));
  const other = f.service.createProject(f.actor, 'Other'), conversation = f.service.createConversation(f.actor, other.projectId, { title: 'Other' });
  await assert.rejects(f.bindings.freeze(f.actor, f.snapshot.snapshotId, conversation.conversationId, 0, [], 'other'), denied('workflow_binding_forbidden'));
  assert.equal(f.service.store.all('design_binding_snapshot').length, 0);
});

test('document roles survive legacy draft updates, publication and copies without copying device scope', t => {
  const f = fixture(t);
  const current = f.workflows.read(f.actor, f.workflow.workflow.workflowId).draft;
  const updated = f.workflows.update(f.actor, current.workflowId, { expectedRevision: current.revision, title: 'Updated', nodes: current.nodes, relations: [], publicPorts: [] });
  assert.deepEqual(updated.documentRoles, [f.role]);
  const version = f.workflows.publish(f.actor, current.workflowId, updated.revision);
  assert.deepEqual(version.documentRoles, [f.role]);
  assert.equal(DesignWorkflows.equivalent(version, { ...version, documentRoles: [] }), false);
  const copy = f.workflows.copy(f.actor, current.workflowId, { sourceVersion: version.version, targetProjectId: f.project.projectId, title: 'Copy', moduleMappings: [], resourceMappings: [], workflowMappings: [] });
  assert.deepEqual(copy.draft.documentRoles, [f.role]);
  assert.equal(f.service.store.all('design_binding_snapshot').length, 0);
});

test('two instances of one subworkflow freeze separate exact role assignments', async t => {
  const f = fixture(t), child = f.workflows.publish(f.actor, f.workflow.workflow.workflowId, 1);
  const parent = f.workflows.create(f.actor, f.project.projectId, 'Parent');
  f.workflows.update(f.actor, parent.workflow.workflowId, { expectedRevision: 0, title: 'Parent', nodes: ['left', 'right'].map(instanceId => ({ instanceId, title: instanceId, kind: 'subworkflow', ports: [], workflowRef: { workflowId: child.workflowId, version: child.version } })), relations: [], publicPorts: [] });
  const snapshot = f.workflows.freeze(f.actor, parent.workflow.workflowId, 1, 'parent');
  const other = { ...f.scope.entries[0]!, entryId: 'second', target: { ...f.scope.entries[0]!.target!, documentId: '33333333-3333-4333-8333-333333333333' } as TargetAddress };
  f.scope.entries.push(other); f.putScope();
  f.service.devices.discover = async (_device, target) => ({ ...structuredClone(f.observation), targets: { ...f.observation.targets, targets: [{ ...f.observation.targets.targets[0]!, target: target! }] } });
  const value = await f.bindings.freeze(f.actor, snapshot.snapshotId, f.scope.conversationId, 0, [{ instancePath: ['left'], roleId: 'model', entryId: 'entry' }, { instancePath: ['right'], roleId: 'model', entryId: 'second' }], 'two-instances');
  assert.deepEqual(value.bindings.map(binding => [binding.instancePath, binding.entryId]), [[['left'], 'entry'], [['right'], 'second']]);
  assert.notDeepEqual(value.bindings[0]!.target, value.bindings[1]!.target);
  f.device.connectionEpoch = 'reconnected';
  assert.throws(() => f.bindings.assertCurrent(f.actor, value), denied('workflow_connection_changed'));
});

test('binding receipt write failure cannot leave a partially accepted binding snapshot', async t => {
  const f = fixture(t), put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'design_binding_receipt') throw Error('receipt storage failure'); put(bucket, key, value); };
  try { await assert.rejects(f.freeze(), /receipt storage failure/); }
  finally { f.service.store.put = put; }
  assert.equal(f.service.store.all('design_binding_snapshot').length, 0);
  const accepted = await f.freeze();
  assert.equal(f.service.store.all('design_binding_snapshot').length, 1);
  assert.deepEqual(await f.freeze(), accepted);
});

test('a read role requires a fresh exact read-only capability rather than a plausible operation name', async t => {
  const f = fixture(t, 'read', [{ name: 'read_model', version: '1' }]);
  await assert.rejects(f.freeze(), denied('workflow_capability_unavailable'));
  f.observation.capabilities.operations = [{ name: 'read_model', version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: {}, fileParameterPointers: [], description: '', mutability: 'mutating' }];
  await assert.rejects(f.freeze(), denied('workflow_capability_unavailable'));
  f.observation.capabilities.operations[0]!.mutability = 'read_only';
  const accepted = await f.freeze(); assert.equal(accepted.bindings.length, 1);
  f.observation.capabilities.observedAt = '2000-01-01T00:00:00Z';
  await assert.rejects(f.freeze([], 'stale-capability'), denied('workflow_capability_unavailable'));
});
