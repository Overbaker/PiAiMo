// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TargetAddress } from '@aimo/contracts';
import { inferRequirements } from '../src/task-intent.js';
import { executionToolSelection, type ExecutionToolSurface } from '../src/execution-tools.js';
import { id, now } from '../src/store.js';

for (const intent of [
  '使用独立新GH文件重建立面，不修改已有两个项目。',
  '请在独立的新 GH 文件中建模，不修改已有两个项目。',
  '新建 GH 文档，命名为 Facade_Reconstruction，然后重建立面。',
  '另建空白GH文件来建模',
  '用gh复刻这个建筑的立面，请新建一个独立的GH文件，不修改已有文件',
  'Use a new GH file to reconstruct the facade, do not modify the existing projects.',
  'Create a new Grasshopper document named Facade_Reconstruction.',
  '确认使用独立新GH文件，不修改已有项目。',
]) test(`compound creation intent: ${intent}`, () => {
  assert.deepEqual(inferRequirements(intent)?.newDocuments, ['Grasshopper']);
});

for (const intent of [
  '不要新建GH文件', '不使用独立新GH文件建模',
  '只讨论如何新建GH文件', '检查为什么不能新建GH文件',
  '“新建GH文件”是什么意思', '如果新建GH文件会怎样',
  '新建GH文件之前先解释风险，不要执行',
  '新建GH文件了吗？', '新建GH文件失败了',
  '新建GH文件的限制是什么', '新建GH文件，不要真的操作',
  '新建GH文件，但先别创建',
  'Do not create a new GH file.', 'Explain "create a new GH file".',
  'Create a new GH file? What does that mean?',
  'Create a new GH file only if I confirm.',
  '新建 GH 文件 失败了', '使用新GH文件，但不要创建它',
  '新建GH文件，不新建了', '示例：\n新建GH文件',
  'Create a new GH file, but do not actually create it.',
]) test(`no creation permission: ${intent}`, () => {
  assert.equal(inferRequirements(intent)?.newDocuments.length ?? 0, 0);
});

test('compound modeling retains both new document and GH delivery requirements', () => {
  assert.deepEqual(inferRequirements('使用独立新GH文件重建立面，不修改已有两个项目。'), { newDocuments: ['Grasshopper'], ghParametric: true });
});

function creationSurface() {
  const host: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'Host' };
  const first: TargetAddress = { ...host, scope: 'GhDocument', documentId: id() };
  const second: TargetAddress = { ...first, documentId: id() };
  const observed = (target: TargetAddress) => ({ target, availability: 'Ready' as const, displayName: 'GH', observation: { state: 'available' as const, observedAt: now() } });
  const surface: ExecutionToolSurface = { target: first, preference: 'auto', discovery: {
    targets: { deviceId: host.deviceId, observedAt: now(), completeness: 'complete', targets: [first, second, host, { ...host, hostInstanceId: id() }, { ...host, deviceId: id() }, { ...host, targetKind: 'Rhino' as const }].map(observed) },
    capabilities: { deviceId: host.deviceId, catalogHash: 'creation', observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['GhCode'], supportsHostContinuation: false,
      operations: [{ name: 'gh_create_document', version: '1.1.0', source: 'host', targetKind: 'Grasshopper', scope: 'Host', mutability: 'mutating', parameterSchema: { type: 'object', properties: {}, additionalProperties: false }, fileParameterPointers: [], description: '' }] },
  } };
  return { surface, host };
}

test('document focus offers only its observed GH Host for creation, without granting a wrong-target schema', () => {
  const { surface, host } = creationSurface();
  const selection = executionToolSelection(surface, ['gh_create_document', 'missing']);
  assert.equal(selection.reason, 'host_required');
  assert.equal(selection.requiredScope, 'Host');
  assert.deepEqual(selection.candidateTargets, [host]);
  assert.deepEqual(selection.unobservedNames, ['missing']);
  assert.equal(selection.parameters, undefined);
  assert.match(selection.nextStep!, /targetRef/);
  surface.target = host;
  const ready = executionToolSelection(surface, ['gh_create_document']);
  assert.equal(ready.reason, 'ready');
  assert.equal(ready.operations[0]?.version, '1.1.0');
});

test('missing or unknown Host asks for refresh; a genuinely unobserved operation remains unobserved', () => {
  const { surface, host } = creationSurface();
  surface.discovery!.targets.targets.find(entry => entry.target === host)!.availability = 'Unknown';
  const selection = executionToolSelection(surface, ['gh_create_document']);
  assert.equal(selection.reason, 'host_required');
  assert.deepEqual(selection.candidateTargets, []);
  assert.match(selection.nextStep!, /[Rr]efresh/);
  surface.discovery!.capabilities.operations = [];
  assert.deepEqual(executionToolSelection(surface, ['gh_create_document']).unobservedNames, ['gh_create_document']);
});

test('explicit language preferences do not expose a lifecycle operation as another language', () => {
  const { surface, host } = creationSurface(); surface.target = host;
  for (const preference of ['csharp', 'python'] as const) {
    surface.preference = preference;
    assert.deepEqual(executionToolSelection(surface, ['gh_create_document']).operations, []);
  }
});
