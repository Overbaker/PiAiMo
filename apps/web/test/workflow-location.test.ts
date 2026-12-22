// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasFlowView } from '../src/design-canvas/controller.js';
import { resolveCanvasWorkflowLink } from '../src/design-canvas/workflow-location.js';

const root = { workflow: { title: 'Scheme' }, draft: { revision: 2, nodes: [{ instanceId: 'east', workflowRef: { workflowId: 'facade', version: 4 } }] } } as CanvasFlowView;
const child = { workflow: { title: 'Facade v4' }, draft: { nodes: [{ instanceId: 'panel' }] }, publishedVersion: 4 } as CanvasFlowView;
const link = { projectId: 'p', resourceId: 'scheme', resourceKind: 'workflow' as const, instancePath: ['east', 'panel'] };
const resolved = { projectId: 'p', resourceId: 'scheme', kind: 'workflow' as const, title: 'Panel', draftRevision: 2, instancePath: ['east', 'panel'], ancestors: [{ instanceId: 'east', title: 'East', workflowRef: { workflowId: 'facade', version: 4 } }] };

test('workflow links load exact nested versions and preserve instance identity', async () => {
  const calls: Array<[string, number | undefined]> = [];
  const value = await resolveCanvasWorkflowLink({ resolve: async () => resolved, workflow: async (id, version) => { calls.push([id, version]); return id === 'scheme' ? root : child; } }, link, 'root-card');
  assert.deepEqual(calls, [['scheme', undefined], ['facade', 4]]);
  assert.deepEqual(value.path.map(entry => entry.instanceId), ['root-card', 'east']);
  assert.equal(value.selected, 'panel');
});

test('workflow link resolution rejects authorization failure and draft races', async () => {
  let reads = 0;
  await assert.rejects(resolveCanvasWorkflowLink({ resolve: async () => { throw Error('forbidden'); }, workflow: async () => { reads++; return root; } }, link, 'root-card'), /forbidden/);
  assert.equal(reads, 0);
  await assert.rejects(resolveCanvasWorkflowLink({ resolve: async () => ({ ...resolved, draftRevision: 1 }), workflow: async () => root }, link, 'root-card'), /草稿已改变/);
});

test('a link to a subworkflow canvas enters its fixed version without selecting its parent card', async () => {
  const calls: Array<[string, number | undefined]> = [];
  const destination = { ...resolved, instancePath: ['east'], ancestors: [] };
  const reader = { resolve: async () => destination, workflow: async (id: string, version?: number) => { calls.push([id, version]); return id === 'scheme' ? root : child; } };
  const value = await resolveCanvasWorkflowLink(reader, { ...link, instancePath: ['east'] }, 'root-card', true);
  assert.deepEqual(calls, [['scheme', undefined], ['facade', 4]]);
  assert.deepEqual(value.path.map(entry => entry.instanceId), ['root-card', 'east']);
  assert.equal(value.selected, undefined);
  await assert.rejects(resolveCanvasWorkflowLink({ ...reader, resolve: async () => resolved }, link, 'root-card', true), /不是可进入的子流程/);
});
