// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROGRAM_MEDIA_TYPE, type ParameterProgram } from '@aimo/contracts';
import { extractGhxInterface, assessGhInterface } from '../src/design-workflows/gh-interface.js';
import { Auth, type Actor } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, Store } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import type { ModuleManifest } from '../src/design-workflows/model.js';
import type { ModuleExecutionContext } from '../src/design-workflows/executors.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const unverified = ['gh_file_format_unverified', 'gh_public_interface_unverified', 'gh_plugin_requirements_unverified', 'gh_data_tree_unverified'];

function setup(t: TestContext) {
  const store = new Store(mkdtempSync(join(tmpdir(), 'aimo-gh-interface-')), true);
  t.after(() => store.close());
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project'], google: { subject: 'test' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, (user, project) => auth.authorize(user, project), artifacts);
  // Intentionally NOT a native definition. Filename and declared ports are not proof.
  const artifactRef = artifacts.createManaged('project', 'origin', 'Unverified.gh', 'not a GH archive', 'file', 'application/octet-stream');
  const manifest: ModuleManifest = {
    kind: 'gh_definition', title: 'Unverified snapshot', entry: 'Unverified.gh', files: [{ path: 'Unverified.gh', artifactRef }],
    ports: [{ portId: 'branches', direction: 'output', schema: { dataType: 'number', collection: 'tree', treeDepth: 3, schemaVersion: 'v1' } }],
    environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [{ name: 'Example.Plugin', version: '1.2.3.4' }] }, effects: 'unknown',
  };
  const save = (value = manifest) => {
    const result = modules.create(actor, 'project', value);
    return { moduleId: result.module.moduleId, version: result.version.version };
  };
  return { store, artifacts, modules, manifest, save };
}

function context(manifest: ModuleManifest): ModuleExecutionContext {
  const hostInstanceId = '11111111-1111-4111-8111-111111111111', observedAt = new Date().toISOString();
  return {
    hostInstanceId, observedAt, environment: structuredClone(manifest.environment),
    target: { kind: 'host_selector', deviceId: 'device', hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222' },
    catalog: { deviceId: 'device', catalogHash: 'sha256:' + 'a'.repeat(64), observedAt, completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['GhCode'], supportsHostContinuation: false },
  };
}

const sampleUrl = (name: string) => new URL('../../../TestData/gh-samples/' + name, import.meta.url);
// Private project samples are not published; the tests that need them report a skip.
const privateSample = { skip: existsSync(sampleUrl('private-xml-archive.ghx')) ? false : 'private sample not published' };

test('source-only GH exposes unverified format/interface/plugins/tree and never becomes runnable', t => {
  const f = setup(t), ref = f.save(), before = f.modules.read(actor, ref);
  for (const observed of [undefined, context(f.manifest)]) {
    const state = f.modules.availability(actor, ref, observed);
    assert.equal(state.archived, true);
    assert.equal(state.viewable, true);
    assert.equal(state.runnable, false);
    for (const reason of [...unverified, 'executor_not_registered']) assert.ok(state.reasons.includes(reason), reason);
    assert.equal(state.reasons.includes('execution_context_required'), !observed);
  }
  assert.deepEqual(f.modules.read(actor, ref), before);
  assert.equal(f.store.all('execution').length, 0);
  assert.equal(f.store.all('run').length, 0);
});

test('GH-looking filenames and empty or declared ports cannot certify real file contents', t => {
  const f = setup(t);
  for (const entry of ['Unverified.gh', 'Unverified.ghx']) {
    for (const ports of [[], f.manifest.ports]) {
      const ref = f.save({ ...f.manifest, entry, files: [{ ...f.manifest.files[0]!, path: entry }], ports });
      const state = f.modules.availability(actor, ref, context(f.manifest));
      assert.equal(state.runnable, false);
      for (const reason of unverified) assert.ok(state.reasons.includes(reason));
    }
  }
});

test('declared plugin absence and wrong exact versions are visible while matches do not certify dependencies', t => {
  const f = setup(t), ref = f.save();
  for (const plugins of [[], [{ name: 'Example.Plugin', version: '1.2.3.5' }], [{ name: 'example.plugin', version: '1.2.3.4' }]]) {
    const observed = context(f.manifest); observed.environment.plugins = plugins;
    const state = f.modules.availability(actor, ref, observed);
    assert.ok(state.reasons.includes('required_plugin_unavailable'));
    assert.equal(state.runnable, false);
  }
  const matched = f.modules.availability(actor, ref, context(f.manifest));
  assert.equal(matched.reasons.includes('required_plugin_unavailable'), false);
  assert.ok(matched.reasons.includes('gh_plugin_requirements_unverified'));
  const undeclared = f.save({ ...f.manifest, environment: { ...f.manifest.environment, plugins: [] } });
  assert.ok(f.modules.availability(actor, undeclared, context(f.manifest)).reasons.includes('gh_plugin_requirements_unverified'));
});

test('stale, wrong-target and unavailable observations cannot masquerade as current plugin evidence', t => {
  const f = setup(t), ref = f.save();
  const cases: Array<[ModuleExecutionContext, string]> = [];
  let observed = context(f.manifest); observed.observedAt = '2000-01-01T00:00:00Z'; cases.push([observed, 'environment_observation_stale']);
  observed = context(f.manifest); observed.catalog.observedAt = null; cases.push([observed, 'environment_observation_stale']);
  observed = context(f.manifest); observed.hostInstanceId = '33333333-3333-4333-8333-333333333333'; cases.push([observed, 'execution_target_mismatch']);
  observed = context(f.manifest); observed.catalog.deviceId = 'other'; cases.push([observed, 'execution_target_mismatch']);
  observed = context(f.manifest); observed.target = { kind: 'router_local', deviceId: 'device' }; cases.push([observed, 'execution_target_mismatch']);
  observed = context(f.manifest); observed.catalog.hostStatus = 'Unknown'; cases.push([observed, 'executor_unavailable']);
  observed = context(f.manifest); observed.environment.runtimeVersion = '9'; cases.push([observed, 'runtime_version_mismatch']);
  for (const [value, reason] of cases) {
    const state = f.modules.availability(actor, ref, value);
    assert.equal(state.runnable, false);
    assert.ok(state.reasons.includes(reason), reason);
  }
});

test('declared tree depth and immutable source bytes survive save/read/assessment; list with tree depth is rejected', t => {
  const f = setup(t), ref = f.save(), source = f.manifest.files[0]!.artifactRef;
  const before = readFileSync(f.artifacts.path(source));
  f.modules.availability(actor, ref, context(f.manifest));
  assert.deepEqual(f.modules.read(actor, ref).manifest.ports, f.manifest.ports);
  assert.deepEqual(readFileSync(f.artifacts.path(source)), before);
  const list = structuredClone(f.manifest); list.ports[0]!.schema.collection = 'list';
  assert.throws(() => f.save(list), (error: unknown) => error instanceof CloudError && error.error.code === 'workflow_port_invalid');
  // A declared list could still hide a real tree: without native evidence it stays unverified.
  delete list.ports[0]!.schema.treeDepth;
  assert.ok(f.modules.availability(actor, f.save(list)).reasons.includes('gh_data_tree_unverified'));
});

test('existing parameter-program reader preserves compatible parameters and rejects invalid values', t => {
  const f = setup(t);
  const program: ParameterProgram = {
    schemaVersion: 'aimo/parameter-program/v1', title: 'Height',
    execution: { kind: 'operation', name: 'read_metric', version: '1', baseParameters: {} },
    parameters: [{ name: 'height', label: 'Height', type: 'number', default: 10, minimum: 1, maximum: 20 }],
    values: { height: 10 }, inputBindings: [],
  };
  const programRef = f.artifacts.createManaged('project', 'origin', 'Height.json', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
  const manifest: ModuleManifest = { ...f.manifest, kind: 'parameter_program', entry: 'Height.json', files: [{ path: 'Height.json', artifactRef: programRef }], programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] } };
  const ref = f.save(manifest);
  const read = f.modules.parameterProgram(actor, 'project', programRef);
  assert.deepEqual(read, program);
  read.values.height = 15;
  assert.equal(f.modules.parameterProgram(actor, 'project', programRef).values.height, 10);
  assert.equal(f.modules.availability(actor, ref).reasons.some(value => value.startsWith('gh_')), false);
  const invalidRef = f.artifacts.createManaged('project', 'origin', 'Invalid.json', JSON.stringify({ ...program, values: { height: 21 } }), 'json', PROGRAM_MEDIA_TYPE);
  assert.throws(() => f.modules.parameterProgram(actor, 'project', invalidRef));
});

// This is the checked-in definition, read only. Mutations below are explicitly negative test inputs.
const ghxBytes = () => readFileSync(new URL('../../../TestData/gh-samples/private-xml-archive.ghx', import.meta.url));
function realModule(t: TestContext) {
  const f = setup(t), bytes = ghxBytes(), facts = extractGhxInterface(bytes);
  const artifactRef = f.artifacts.createManaged('project', 'origin', 'definition.ghx', bytes.toString('utf8'), 'file', 'application/xml');
  const manifest: ModuleManifest = {
    ...f.manifest, entry: 'definition.ghx', files: [{ path: 'definition.ghx', artifactRef }],
    ports: facts.parameters.map(parameter => ({ portId: parameter.id, direction: 'input', schema: { dataType: 'number', collection: 'single', schemaVersion: 'v1' } })),
    environment: { ...f.manifest.environment, plugins: [] },
  };
  return { ...f, facts, bytes, manifest, artifactRef };
}

test('real GHX extracts exact controls and serialized input/output sockets from bytes', privateSample, () => {
  const facts = extractGhxInterface(ghxBytes());
  assert.equal(facts.contentHash, 'sha256:99953636a69429fc3e973314cfc049d42d1e5caf0bfebe889ebcce1ccee6a501');
  assert.equal(facts.objectCount, 38);
  assert.deepEqual(facts.parameters.map(p => [p.nickname, p.minimum, p.maximum, p.value]), [
    ['Number Slider', 0, 0.1, 0.03], ['Number Slider', 0, 1, 0.2], ['Number Slider', 0, 1, 0.5],
    ['向玻璃内偏移厚度', 0, 1000, 0], ['间距', 0, 10000, 2500], ['进深长度', 0, 100, 70],
    ['高度', 0, 10000, 9000], ['宽度/2', 0, 100, 10],
  ]);
  assert.equal(facts.parameters[4]!.id, 'b7ab6c62-eb44-41b4-96a2-96a084bc2ca2');
  assert.equal(facts.ports.filter(p => p.direction === 'input').length, 39);
  assert.equal(facts.ports.filter(p => p.direction === 'output').length, 32);
  assert.deepEqual(facts.ports[0], {
    id: '8bfa9479-0348-4ddc-b28a-82ed86cb1895', objectId: 'caa2071a-1a10-4458-a750-aaaac453fc71',
    direction: 'input', name: 'Curve', nickname: 'Curve', sources: ['6d0b7d11-e162-46bc-a55e-8d2f2f006286'],
  });
  assert.equal(facts.ports[1]!.name, 'Length');
  assert.equal(facts.ports[1]!.direction, 'output');
});

test('real persisted trees retain each owner, actual branch path and typed item payload', privateSample, () => {
  const facts = extractGhxInterface(ghxBytes());
  assert.equal(facts.trees.length, 15);
  assert.equal(new Set(facts.trees.map(tree => tree.ownerId)).size, 15);
  assert.deepEqual(facts.trees.map(tree => tree.branches.map(branch => [branch.path, branch.items.length])), Array.from({ length: 15 }, () => [[[0], 1]]));
  const curve = facts.trees.find(tree => tree.ownerId === 'e326f233-45ec-4c2e-9aa7-334fc20aaa64')!;
  assert.deepEqual(curve.branches[0]!.items[0]!.children[0]!.children.map(item => [item.attributes.name, item.attributes.type_name, item.text]), [
    ['EdgeIndex', 'gh_int32', '-1'], ['RefID', 'gh_guid', '1ca226ad-20a3-4d6c-b194-48fbe4b4c790'],
  ]);
  assert.equal(facts.trees[1]!.branches[0]!.items[0]!.children[0]!.children[0]!.text, '10');
  assert.equal(facts.trees[2]!.branches[0]!.items[0]!.children[0]!.children[0]!.text, 'false');
});

test('real byte-bound slider bindings clear verified reasons while source-only remains non-runnable', privateSample, t => {
  const f = realModule(t), ref = f.save(f.manifest);
  assert.deepEqual(readFileSync(f.artifacts.path(f.artifactRef)), f.bytes);
  for (const observed of [undefined, context(f.manifest)]) {
    const state = f.modules.availability(actor, ref, observed);
    assert.equal(state.runnable, false);
    assert.equal(state.archived, true);
    for (const reason of ['gh_file_format_unverified', 'gh_public_interface_unverified', 'gh_data_tree_unverified']) assert.equal(state.reasons.includes(reason), false, reason);
    assert.ok(state.reasons.includes('executor_not_registered'));
    assert.ok(state.reasons.includes('gh_plugin_requirements_unverified'));
  }
  assert.deepEqual(f.modules.read(actor, ref).manifest, f.manifest);
  assert.equal(f.store.all('run').length, 0);
  assert.equal(f.store.all('execution').length, 0);
  assert.deepEqual(ghxBytes(), f.bytes);
  writeFileSync(f.artifacts.path(f.artifactRef), 'changed stored copy');
  const changed = f.modules.availability(actor, ref);
  assert.equal(changed.archived, false);
  assert.ok(changed.reasons.includes('source_changed'));
  assert.ok(changed.reasons.includes('gh_file_format_unverified'));
});

test('real file rejects invented bindings and a list declaration over an actual persisted tree', privateSample, t => {
  const f = realModule(t);
  const invented = structuredClone(f.manifest); invented.ports[0]!.portId = 'invented';
  assert.ok(f.modules.availability(actor, f.save(invented)).reasons.includes('gh_public_interface_mismatch'));
  const list = structuredClone(f.manifest);
  list.ports = [{ portId: f.facts.trees[0]!.ownerId, direction: 'input', schema: { dataType: 'curve', collection: 'list', schemaVersion: 'v1' } }];
  assert.ok(f.modules.availability(actor, f.save(list)).reasons.includes('gh_data_tree_mismatch'));
  assert.ok(f.modules.availability(actor, f.save({ ...f.manifest, ports: [] })).reasons.includes('gh_public_interface_unverified'));
});

test('real legacy GHX dependency evidence is unknown rather than an invented empty complete set', privateSample, () => {
  const facts = extractGhxInterface(ghxBytes());
  assert.deepEqual(facts.dependencies.libraries, []);
  assert.equal(facts.dependencies.complete, false);
  assert.equal(facts.dependencies.objectTypes.length, 20);
  assert.ok(facts.dependencies.objectTypes.every(type => type.libraryId === null));
  assert.ok(facts.dependencies.objectTypes.some(type => type.componentId === '57da07bd-ecab-415d-9d86-af36d7073abc'));
});

test('malformed or unsupported XML never certifies a GH archive', privateSample, () => {
  const xml = ghxBytes().toString('utf8');
  for (const altered of [
    xml.replace('</Archive>', ''), xml + '<Archive name="Root"/>',
    xml.replace('<Archive name="Root">', '<!DOCTYPE Archive [<!ENTITY a "b">]><Archive name="Root">'),
    xml.replace('name="ObjectCount" type_name="gh_int32" type_code="3">38', 'name="ObjectCount" type_name="gh_int32" type_code="3">37'),
    xml.replace('>{0}</item>', '>{0;bad}</item>'),
    xml.replace('name="Count" type_name="gh_int32" type_code="3">1', 'name="Count" type_name="gh_int32" type_code="3">2'),
    xml.replace('name="ObjectCount" type_name="gh_int32"', 'name="ObjectCount" type_name="gh_string"'),
    xml.replace('name="InstanceGuid" type_name="gh_guid" type_code="9"', 'name="InstanceGuid" type_name="gh_guid" type_code="10"'),
    xml.replace('name="Source" index="0" type_name="gh_guid"', 'name="Source" index="0" type_name="gh_string"'),
    xml.replace('name="Min" type_name="gh_double" type_code="6"', 'name="Min" type_name="gh_double" type_code="10"'),
    xml.replace('name="Value" type_name="gh_double" type_code="6">0.03', 'name="Value" type_name="gh_double" type_code="6">0x10'),
  ]) assert.throws(() => extractGhxInterface(Buffer.from(altered)));
});

test('the published binary GH files remain explicitly unverified without the C# bridge', t => {
  const f = setup(t);
  for (const name of ['sample-渐变_区间映射.gh', 'sample-渐变_区间映射-v2.gh']) {
    const bytes = readFileSync(new URL('../../../TestData/gh-samples/' + name, import.meta.url));
    assert.throws(() => extractGhxInterface(bytes));
    const reasons = assessGhInterface(f.manifest, undefined, bytes);
    for (const reason of unverified) assert.ok(reasons.includes(reason));
  }
});

// Synthetic metadata mutation tests the library-table reader; it is NOT real plugin evidence.
test('synthetic library-table mutation checks every recorded library even when the manifest omits it', privateSample, t => {
  const f = realModule(t);
  const library = (index: number, id: string, name: string, version: string) => `<chunk name="Library" index="${index}"><items count="4"><item name="Id" type_name="gh_guid" type_code="9">${id}</item><item name="Name" type_name="gh_string" type_code="10">${name}</item><item name="Version" type_name="gh_string" type_code="10">${version}</item><item name="AssemblyFullName" type_name="gh_string" type_code="10">${name}, Version=${version}</item></items></chunk>`;
  const table = `<chunk name="GHALibraries"><chunks count="2">${library(0, '11111111-1111-4111-8111-111111111111', 'Recorded.One', '1.2.3.4')}${library(1, '22222222-2222-4222-8222-222222222222', 'Recorded.Two', '2.0.0.0')}</chunks></chunk>`;
  const bytes = Buffer.from(f.bytes.toString('utf8').replace('<chunks count="4">', '<chunks count="5">' + table));
  const facts = extractGhxInterface(bytes);
  assert.deepEqual(facts.dependencies.libraries.map(v => [v.name, v.version]), [['Recorded.One', '1.2.3.4'], ['Recorded.Two', '2.0.0.0']]);
  const observed = context(f.manifest);
  observed.environment.plugins = [{ name: 'Recorded.One', version: '1.2.3.4' }];
  assert.ok(assessGhInterface(f.manifest, observed, bytes).includes('required_plugin_unavailable'));
  observed.environment.plugins.push({ name: 'Recorded.Two', version: '2.0.0.0' });
  const reasons = assessGhInterface(f.manifest, observed, bytes);
  assert.equal(reasons.includes('required_plugin_unavailable'), false);
  assert.equal(reasons.includes('gh_plugin_requirements_unverified'), true);
  assert.equal(facts.dependencies.complete, false);
});


test('R1: an unrelated library cannot certify legacy objects with no Lib mapping', privateSample, t => {
  const f = realModule(t);
  const table = `<chunk name="GHALibraries"><chunks count="1"><chunk name="Library" index="0"><items count="4"><item name="Id" type_name="gh_guid" type_code="9">11111111-1111-4111-8111-111111111111</item><item name="Name" type_name="gh_string" type_code="10">Unrelated</item><item name="Version" type_name="gh_string" type_code="10">1.0</item><item name="AssemblyFullName" type_name="gh_string" type_code="10">Unrelated, Version=1.0</item></items></chunk></chunks></chunk>`;
  const bytes = Buffer.from(f.bytes.toString('utf8').replace('<chunks count="4">', '<chunks count="5">' + table));
  const facts = extractGhxInterface(bytes);
  assert.equal(facts.objectCount, 38);
  assert.equal(facts.dependencies.objectTypes.length, 20);
  assert.ok(facts.dependencies.objectTypes.every(type => type.libraryId === null));
  assert.equal(facts.dependencies.libraries[0]!.name, 'Unrelated');
  assert.equal(facts.dependencies.complete, false);
  assert.ok(assessGhInterface(f.manifest, undefined, bytes).includes('gh_plugin_requirements_unverified'));
  const observed = context(f.manifest);
  assert.ok(assessGhInterface(f.manifest, observed, bytes).includes('required_plugin_unavailable'));
  observed.environment.plugins = [{ name: 'Unrelated', version: '1.0' }];
  const reasons = assessGhInterface(f.manifest, observed, bytes);
  assert.ok(reasons.includes('gh_plugin_requirements_unverified'));
  assert.equal(reasons.includes('required_plugin_unavailable'), false);
});

test('R2 A: numeric text serialized as gh_string cannot certify slider fields', privateSample, t => {
  const f = realModule(t);
  let replacements = 0;
  const altered = f.bytes.toString('utf8').replace(/(name="(?:Min|Max|Value)" )type_name="gh_double" type_code="6"/g, (_, name: string) => {
    replacements++;
    return name + 'type_name="gh_string" type_code="10"';
  });
  assert.equal(replacements, 24);
  const bytes = Buffer.from(altered);
  assert.throws(() => extractGhxInterface(bytes));
  for (const observed of [undefined, context(f.manifest)]) {
    const reasons = assessGhInterface(f.manifest, observed, bytes);
    for (const reason of unverified) assert.ok(reasons.includes(reason), reason);
  }
});

test('R2 B: ArchiveVersion must have the GH version type and structured integer value', privateSample, t => {
  const f = realModule(t), xml = f.bytes.toString('utf8');
  const version = /<item name="ArchiveVersion"[^>]*>[\s\S]*?<\/item>/;
  for (const replacement of [
    '<item name="ArchiveVersion" type_name="gh_string" type_code="10">not-a-version</item>',
    '<item name="ArchiveVersion" type_name="gh_version" type_code="10"><Major>0</Major><Minor>2</Minor><Revision>2</Revision></item>',
    '<item name="ArchiveVersion" type_name="gh_version" type_code="80">not-a-version</item>',
    '<item name="ArchiveVersion" type_name="gh_version" type_code="80"><Major>bad</Major><Minor>2</Minor><Revision>2</Revision></item>',
  ]) {
    const altered = xml.replace(version, replacement);
    assert.notEqual(altered, xml);
    const bytes = Buffer.from(altered);
    assert.throws(() => extractGhxInterface(bytes));
    for (const observed of [undefined, context(f.manifest)]) {
      const reasons = assessGhInterface(f.manifest, observed, bytes);
      for (const reason of unverified) assert.ok(reasons.includes(reason), reason);
    }
  }
});
