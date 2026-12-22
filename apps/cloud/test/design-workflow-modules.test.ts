// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, Store } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import type { ModuleManifest } from '../src/design-workflows/model.js';
import { PROGRAM_MEDIA_TYPE } from '@aimo/contracts';
import type { ParameterProgram } from '@aimo/contracts';
import { ModuleExecutorRegistry, moduleExecutionContext, type ModuleExecutionContext } from '../src/design-workflows/executors.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

test('module executor prepares exact instance code once and rejects stale environments, missing plugins and false read-only claims', t => {
  const f = setup(t), registry = new ModuleExecutorRegistry(f.modules, f.artifacts);
  const templateRef = f.code('Template.cs', 'var height = {{aimo:height}};');
  const program: ParameterProgram = { schemaVersion: 'aimo/parameter-program/v1', title: 'Height', execution: { kind: 'code', lane: 'CSharpCode', templateRef }, parameters: [{ name: 'height', label: 'Height', type: 'number', default: 10 }], values: { height: 10 }, inputBindings: [] };
  const programRef = f.artifacts.createManaged('project', 'origin', 'Height.json', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
  const module = f.modules.create(actor, 'project', { kind: 'parameter_program', title: 'Height', files: [{ path: 'Height.json', artifactRef: programRef }], entry: 'Height.json', programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [{ name: 'test-plugin', version: '1' }] }, effects: 'writes_host' });
  const context: ModuleExecutionContext = { hostInstanceId: '11111111-1111-4111-8111-111111111111', target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 3 }, environment: module.version.manifest.environment, observedAt: new Date().toISOString(), catalog: { deviceId: 'device', catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false } };
  f.store.put('run', 'run', { projectId: 'project', principalId: 'owner', run: { runId: 'run', selectedTarget: context.target } });
  const ref = { moduleId: module.module.moduleId, version: 1 };
  assert.deepEqual(registry.assess(module.version, program).reasons, ['execution_context_required']);
  assert.deepEqual(registry.assess(module.version, program, context).reasons, []);
  const discovery = { targets: { deviceId: 'device', observedAt: context.observedAt, completeness: 'complete' as const, targets: [] }, capabilities: { ...context.catalog, runtimeEnvironments: [{ hostInstanceId: context.hostInstanceId, observedAt: context.observedAt, runtime: 'rhino', runtimeVersion: '8', complete: true, assemblies: [{ name: 'test-plugin', version: '1' }] }] } };
  const projected = moduleExecutionContext(module.version, discovery, context.target)!;
  assert.deepEqual(projected.environment, context.environment);
  discovery.capabilities.runtimeEnvironments[0]!.runtimeVersion = '9';
  assert.equal(moduleExecutionContext(module.version, discovery, context.target)!.environment.runtimeVersion, '9');
  assert.ok(registry.assess(module.version, program, moduleExecutionContext(module.version, discovery, context.target)).reasons.includes('runtime_version_mismatch'));
  discovery.capabilities.runtimeEnvironments[0]!.assemblies = [];
  assert.deepEqual(moduleExecutionContext(module.version, discovery, context.target)!.environment.plugins, []);
  discovery.capabilities.runtimeEnvironments.push(discovery.capabilities.runtimeEnvironments[0]!);
  assert.equal(moduleExecutionContext(module.version, discovery, context.target), undefined);
  assert.equal(moduleExecutionContext(module.version, { ...discovery, capabilities: context.catalog }, context.target), undefined);
  assert.ok(registry.assess(module.version, program, { ...context, hostInstanceId: 'other-host' }).reasons.includes('execution_target_mismatch'));
  assert.deepEqual(f.modules.availability(actor, ref).reasons, ['execution_context_required']);
  assert.equal(f.modules.availability(actor, ref, context).runnable, true);
  assert.ok(registry.assess(module.version, program, { ...context, observedAt: '2000-01-01T00:00:00Z' }).reasons.includes('environment_observation_stale'));
  assert.ok(registry.assess(module.version, program, { ...context, environment: { ...context.environment, plugins: [] } }).reasons.includes('required_plugin_unavailable'));
  assert.ok(registry.assess({ ...module.version, manifest: { ...module.version.manifest, effects: 'read_only' } }, program, context).reasons.includes('effects_not_verified'));
  for (const runtime of ['revit', 'compute', 'python']) assert.deepEqual(registry.assess({ ...module.version, manifest: { ...module.version.manifest, environment: { ...context.environment, runtime } } }, program, context).reasons, ['executor_not_registered']);
  assert.throws(() => registry.prepare(actor, 'run', ['a'], ref, { height: 20 }, { ...context, catalog: { ...context.catalog, codeLanes: [] } }), denied('module_executor_unavailable'));
  const prepared = registry.prepare(actor, 'run', ['a'], ref, { height: 20 }, context);
  assert.deepEqual(registry.prepare(actor, 'run', ['a'], ref, { height: 20 }, context), prepared);
  assert.equal(prepared.call.kind, 'code'); if (prepared.call.kind !== 'code') throw Error('code expected');
  assert.equal(readFileSync(f.artifacts.path(prepared.call.codeArtifactRef), 'utf8'), 'var height = 20d;');
  assert.equal(prepared.call.expectedGeneration, 3);
  assert.throws(() => registry.prepare(actor, 'run', ['a'], ref, { height: 30 }, context), denied('module_preparation_conflict'));
  const other = registry.prepare(actor, 'run', ['b'], ref, { height: 30 }, context);
  assert.notDeepEqual(other.artifactRefs, prepared.artifactRefs);
  assert.throws(() => registry.prepare({ ...actor, principalId: 'other' }, 'run', ['c'], ref, {}, context), denied('module_run_forbidden'));
  assert.throws(() => registry.prepare(actor, 'run', ['c'], ref, { height: 10 }, { ...context, target: { ...context.target, deviceId: 'other' } }), denied('module_target_changed'));
  assert.equal(f.store.all('execution').length, 0);
});

test('operation executor requires exact observed version, scope and verified effects', t => {
  const f = setup(t), registry = new ModuleExecutorRegistry(f.modules, f.artifacts);
  const program: ParameterProgram = { schemaVersion: 'aimo/parameter-program/v1', title: 'Query', execution: { kind: 'operation', name: 'read_metric', version: '2', baseParameters: {} }, parameters: [], values: {}, inputBindings: [] };
  const programRef = f.artifacts.createManaged('project', 'origin', 'Query.json', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
  const module = f.modules.create(actor, 'project', { kind: 'parameter_program', title: 'Query', files: [{ path: 'Query.json', artifactRef: programRef }], entry: 'Query.json', programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'read_only' });
  const context: ModuleExecutionContext = { hostInstanceId: '11111111-1111-4111-8111-111111111111', environment: module.version.manifest.environment, observedAt: new Date().toISOString(), target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'Host' }, catalog: { deviceId: 'device', catalogHash: 'sha256:' + 'b'.repeat(64), observedAt: new Date().toISOString(), completeness: 'partial', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: [], supportsHostContinuation: false, operations: [{ name: 'read_metric', version: '2', source: 'host', targetKind: 'Rhino', scope: 'Host', parameterSchema: {}, fileParameterPointers: [], description: 'Read metric', mutability: 'read_only' }] } };
  assert.deepEqual(registry.assess(module.version, program, context).reasons, []);
  assert.ok(registry.assess(module.version, { ...program, execution: { ...program.execution, version: '3' } }, context).reasons.includes('operation_version_unavailable'));
  const operation = context.catalog.operations[0]!;
  assert.ok(registry.assess(module.version, program, { ...context, catalog: { ...context.catalog, operations: [{ ...operation, parameterSchema: { type: 'object', required: ['missing'] } }] } }).reasons.includes('operation_parameters_incompatible'));
  assert.ok(registry.assess(module.version, program, { ...context, catalog: { ...context.catalog, operations: [{ ...operation, mutability: 'mutating' }] } }).reasons.includes('effects_not_verified'));
  f.store.put('run', 'query', { projectId: 'project', principalId: 'owner', run: { runId: 'query', selectedTarget: context.target } });
  assert.deepEqual(registry.prepare(actor, 'query', ['query'], { moduleId: module.module.moduleId, version: 1 }, {}, context).call, { kind: 'operation', name: 'read_metric', version: '2', parameters: {} });
});

test('parameter module instances validate values and freeze independently of defaults and later edits', t => {
  const { artifacts, modules, workflows, code, store } = setup(t);
  const templateRef = code('Main.cs', 'var height = {{aimo:height}};');
  const program = { schemaVersion: 'aimo/parameter-program/v1', title: 'Height', execution: { kind: 'code', lane: 'CSharpCode', templateRef }, parameters: [{ name: 'height', label: '高度', type: 'number', default: 10, minimum: 1, maximum: 100, step: 1, unit: 'm' }], values: { height: 10 }, inputBindings: [] };
  const programRef = artifacts.createManaged('project', 'run', 'Height.json', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
  const module = modules.create(actor, 'project', { kind: 'parameter_program', title: 'Height', entry: 'Height.json', files: [{ path: 'Height.json', artifactRef: programRef }], programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' });
  const flow = workflows.create(actor, 'project', 'Variants');
  const node = { instanceId: 'a', title: 'A', kind: 'module' as const, moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [] };
  const input = { expectedRevision: 0, title: 'Variants', nodes: [node, { ...node, instanceId: 'b', parameters: { height: 20 } }], relations: [], publicPorts: [] };
  const saved = workflows.update(actor, flow.workflow.workflowId, input);
  assert.deepEqual(saved.nodes.map(value => value.parameters), [{ height: 10 }, { height: 20 }]);
  const published = workflows.publish(actor, flow.workflow.workflowId, 1);
  for (const parameters of [{ height: 101 }, { height: '20' }, { height: 20, hidden: true }, { height: 1.5 }, {}]) {
    assert.throws(() => workflows.update(actor, flow.workflow.workflowId, { ...input, expectedRevision: 1, nodes: [{ ...node, parameters }] }), denied('workflow_parameters_invalid'));
    assert.equal(workflows.read(actor, flow.workflow.workflowId).draft.revision, 1);
  }
  workflows.update(actor, flow.workflow.workflowId, { ...input, expectedRevision: 1, nodes: [{ ...node, parameters: { height: 30 } }, saved.nodes[1]!] });
  assert.deepEqual(workflows.version(actor, { workflowId: flow.workflow.workflowId, version: published.version }).nodes.map(value => value.parameters), [{ height: 10 }, { height: 20 }]);
  assert.deepEqual(workflows.freeze(actor, flow.workflow.workflowId, 2, 'freeze-values').nodes.map(value => value.parameters), [{ height: 30 }, { height: 20 }]);
  assert.deepEqual(modules.parameterProgram(actor, 'project', programRef).values, { height: 10 });
  assert.equal(store.all('run').length, 0);
  const invalid = workflows.read(actor, flow.workflow.workflowId).draft;
  invalid.nodes[0]!.parameters = { height: 999 };
  store.put('design_workflow_draft', flow.workflow.workflowId, invalid);
  assert.throws(() => workflows.validate(actor, flow.workflow.workflowId), denied('workflow_parameters_invalid'));
  assert.throws(() => workflows.publish(actor, flow.workflow.workflowId, 2), denied('workflow_parameters_invalid'));
  assert.throws(() => workflows.freeze(actor, flow.workflow.workflowId, 2, 'invalid-freeze'), denied('workflow_parameters_invalid'));
  assert.equal(workflows.read(actor, flow.workflow.workflowId).workflow.publishedVersions.length, 1);
});

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-workflow-modules-'));
  const store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project', 'other'], google: { subject: 'test' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, (user, project) => auth.authorize(user, project), artifacts);
  const workflows = new DesignWorkflows(store, (user, project) => auth.authorize(user, project), modules);
  const code = (name: string, text: string, project = 'project') => artifacts.createCode(project, 'run', name, text);
  const manifest: ModuleManifest = { kind: 'code_package', title: 'Facade', entry: 'Main.cs', files: [{ path: 'Main.cs', artifactRef: code('Main.cs', 'public class Main {}') }, { path: 'Helpers/Panel.cs', artifactRef: code('Panel.cs', 'public class Panel {}') }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' };
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, auth, artifacts, modules, workflows, code, manifest };
}

test('code package saves exact immutable file versions, detects competing edits and never dispatches', t => {
  const { modules, workflows, manifest, code, store } = setup(t);
  const first = modules.create(actor, 'project', manifest);
  const workflow = workflows.create(actor, 'project', 'Facade workflow');
  workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Facade workflow', nodes: [{ instanceId: 'generate', kind: 'module', title: 'Facade', moduleRef: { moduleId: first.module.moduleId, version: 1 }, ports: [] }], relations: [], publicPorts: [] });
  const frozen = workflows.freeze(actor, workflow.workflow.workflowId, 1, 'submit');
  const nextManifest = structuredClone(manifest);
  nextManifest.files[1]!.artifactRef = code('Panel2.cs', 'public class Panel { public double Width = 2; }');
  const second = modules.update(actor, first.module.moduleId, 0, nextManifest);
  assert.equal(second.version.version, 2);
  assert.equal(second.module.revision, 1);
  assert.deepEqual(modules.read(actor, { moduleId: first.module.moduleId, version: 1 }), first.version);
  assert.deepEqual(workflows.freeze(actor, workflow.workflow.workflowId, 1, 'submit'), frozen);
  assert.equal(frozen.nodes[0]!.moduleRef?.version, 1);
  assert.throws(() => modules.update(actor, first.module.moduleId, 0, manifest), denied('module_stale'));
  assert.equal(store.all('run').length, 0); assert.equal(store.all('execution').length, 0);
  assert.deepEqual(modules.availability(actor, { moduleId: first.module.moduleId, version: 1 }), { archived: true, viewable: true, runnable: false, reasons: ['code_package_build_required', 'execution_context_required'] });
});

test('portable package paths reject traversal, aliases and unsupported source references', t => {
  const { modules, manifest, code } = setup(t);
  for (const path of ['../Main.cs', '/Main.cs', 'C:/Main.cs', 'src\\Main.cs', 'src//Main.cs', '%2e%2e/Main.cs', 'CON.cs', 'folder/Main.cs.']) {
    const candidate = structuredClone(manifest); candidate.entry = path; candidate.files[0]!.path = path;
    assert.throws(() => modules.create(actor, 'project', candidate), denied('module_path_invalid'), path);
  }
  const duplicate = structuredClone(manifest); duplicate.files[1]!.path = 'main.cs';
  assert.throws(() => modules.create(actor, 'project', duplicate), denied('module_path_duplicate'));
  assert.throws(() => modules.create(actor, 'project', { ...manifest, entry: 'Absent.cs' }), denied('module_entry_missing'));
  const foreign = structuredClone(manifest); foreign.files[0]!.artifactRef = code('Foreign.cs', 'class Foreign {}', 'other');
  assert.throws(() => modules.create(actor, 'project', foreign), denied('module_source_forbidden'));
  assert.throws(() => modules.create({ kind: 'device', deviceId: 'device' }, 'project', manifest), denied('workflow_user_required'));
});

test('content tampering and module interface forgery cannot be published into a workflow', t => {
  const { modules, manifest, artifacts, workflows } = setup(t);
  const module = modules.create(actor, 'project', manifest);
  const workflow = workflows.create(actor, 'project', 'Test');
  const node = { instanceId: 'module', kind: 'module' as const, title: 'Module', moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [] };
  const forged = { ...node, ports: [{ portId: 'forged', direction: 'input' as const, schema: { dataType: 'number', collection: 'single' as const, schemaVersion: 'v1' } }] };
  assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Test', nodes: [forged], relations: [], publicPorts: [] }), denied('workflow_module_ports_stale'));
  workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Test', nodes: [node], relations: [], publicPorts: [] });
  writeFileSync(artifacts.path(manifest.files[0]!.artifactRef), 'modified outside artifact service');
  assert.throws(() => workflows.publish(actor, workflow.workflow.workflowId, 1), denied('module_source_changed'));
  assert.equal(workflows.read(actor, workflow.workflow.workflowId).workflow.publishedVersions.length, 0);
});

test('cross-project nested module access and revoked project grants remain denied', t => {
  const { modules, workflows, auth, code, manifest } = setup(t);
  const foreignManifest = { ...manifest, files: [{ path: 'Main.cs', artifactRef: code('Foreign.cs', 'class Foreign {}', 'other') }] };
  const foreign = modules.create(actor, 'other', foreignManifest);
  const workflow = workflows.create(actor, 'project', 'Test');
  assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Test', nodes: [{ instanceId: 'other', kind: 'module', title: 'Other', moduleRef: { moduleId: foreign.module.moduleId, version: 1 }, ports: [] }], relations: [], publicPorts: [] }), denied('workflow_module_forbidden'));
  auth.accounts[0]!.projectIds = ['project'];
  assert.throws(() => modules.read(actor, { moduleId: foreign.module.moduleId, version: 1 }), denied('project_forbidden'));
});
