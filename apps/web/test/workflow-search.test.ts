// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasFlowView } from '../src/design-canvas/controller.js';
import { findOlderModulePins, projectWorkflowRoots, searchWorkflowHierarchy, workflowMatchUrl } from '../src/design-canvas/workflow-search.js';

const view = (nodes: unknown[]) => ({ draft: { nodes } }) as CanvasFlowView;
const roots = [{ workflowId: 'scheme', version: 1, title: '方案' }];

test('cross-level search retains repeated instance paths while reading exact definitions once', async () => {
  const calls: unknown[] = [];
  const result = await searchWorkflowHierarchy(roots, '面板', async (id, version) => {
    calls.push([id, version]);
    return id === 'scheme' ? view(['east', 'west'].map(instanceId => ({ instanceId, title: instanceId, workflowRef: { workflowId: 'facade', version: 3 } }))) : view([{ instanceId: 'panel', title: '面板分析' }]);
  });
  assert.deepEqual(calls, [['scheme', 1], ['facade', 3]]);
  assert.deepEqual(result.matches.map(match => match.instancePath), [['east', 'panel'], ['west', 'panel']]);
  assert.equal(result.incomplete, false);
});

test('bounded or unavailable search is explicitly incomplete rather than a complete empty result', async () => {
  const read = async (id: string) => id === 'scheme' ? view([{ instanceId: 'child', title: '子流程', workflowRef: { workflowId: 'child', version: 2 } }]) : view([{ instanceId: 'panel', title: '面板' }]);
  assert.deepEqual(await searchWorkflowHierarchy(roots, '面板', read, { maxDefinitions: 1 }), { matches: [], incomplete: true });
  assert.deepEqual(await searchWorkflowHierarchy(roots, '面板', async () => { throw Error('forbidden'); }), { matches: [], incomplete: true });
});

test('cancelled search cannot return stale results after a definition finishes loading', async () => {
  const abort = new AbortController();
  await assert.rejects(searchWorkflowHierarchy(roots, '面板', async () => { abort.abort(); return view([{ instanceId: 'panel', title: '面板' }]); }, { signal: abort.signal }), { name: 'AbortError' });
});

test('new-version impact lists every instance path that pins an older module version', async () => {
  const read = async (id: string) => id === 'scheme'
    ? view([{ instanceId: 'east', title: '东立面', workflowRef: { workflowId: 'facade', version: 3 } }, { instanceId: 'west', title: '西立面', workflowRef: { workflowId: 'facade', version: 3 } }, { instanceId: 'direct', title: '直接步骤', moduleRef: { moduleId: 'm', version: 1 } }, { instanceId: 'current', title: '已更新', moduleRef: { moduleId: 'm', version: 3 } }])
    : view([{ instanceId: 'panel', title: '面板', moduleRef: { moduleId: 'm', version: 2 } }, { instanceId: 'other', title: '其他模块', moduleRef: { moduleId: 'n', version: 1 } }]);
  const result = await findOlderModulePins(roots, 'm', 3, read);
  assert.deepEqual(result.pins.map(pin => [pin.instancePath, pin.pinnedVersion, pin.breadcrumbs]), [[['direct'], 1, ['方案']], [['east', 'panel'], 2, ['方案', '东立面']], [['west', 'panel'], 2, ['方案', '西立面']]]);
  assert.equal(result.incomplete, false);
  assert.deepEqual(await findOlderModulePins(roots, 'm', 3, async () => { throw Error('forbidden'); }), { pins: [], incomplete: true });
});

test('project roots and instance links reuse the canonical workflow deep link', () => {
  const state = { areas: [{ areaId: 'a', title: '区域', placements: [{ placementId: 'p', resourceRef: { kind: 'workflow', resourceId: 'scheme', version: 1 } }] }], workflows: [{ workflowId: 'scheme', title: '方案' }, { workflowId: 'loose', title: '未放置' }] } as never;
  const found = projectWorkflowRoots(state);
  assert.deepEqual(found.map(root => [root.workflowId, root.version, root.placementId, root.title]), [['scheme', 1, 'p', '区域 › 方案'], ['loose', undefined, undefined, '未放置']]);
  const url = new URL(workflowMatchUrl('https://aimo.test/#/projects/project/boards/board', { projectId: 'project', boardId: 'board' }, { root: found[0]!, instancePath: ['east', 'panel'], title: '面板', breadcrumbs: [] }));
  assert.equal(url.searchParams.get('canvasRoot'), 'p');
  assert.deepEqual(JSON.parse(url.searchParams.get('canvasResource')!), { projectId: 'project', boardId: 'board', resourceKind: 'workflow', resourceId: 'scheme', version: 1, instancePath: ['east', 'panel'] });
});
