// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthSession, CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, Run } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

test('canvas follows a Durable native fork receipt and refreshes its projected run progress without legacy lineage', async () => {
  const values = new Map<string, string>(), previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key),
  } });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  const timestamp = new Date(0).toISOString();
  let area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'Canvas',
    workflowRefs: [], discussionRefs: ['source'], runRefs: ['source-run'], adoptedRefs: [],
    placements: [{ placementId: 'source-card', resourceRef: { kind: 'task', resourceId: 'source-run' },
      position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }],
    viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: timestamp, updatedAt: timestamp };
  const input = { clientRequestId: 'original', intent: 'Original task', boardId: 'board', expectedBoardRevision: 0,
    inputArtifactRefs: [], selectionRefs: [], annotations: [] };
  const source: Run = { runId: 'source-run', conversationId: 'source', phase: 'terminal', outcome: 'succeeded', acceptedAt: timestamp, revision: 1,
    eventCursor: 1, frozenInput: input, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] } };
  let projected: Run = { ...source, runId: 'durable-run', conversationId: 'native-fork', phase: 'running', outcome: null };
  const submissions: CanvasVisualAction[] = [], progressReads: string[] = [];
  api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [] } as T;
    if (operation === 'getWorkingSet') return { revision: 0, entries: [], routingMode: 'auto' } as T;
    if (operation === 'updateCanvasTaskArea') {
      const { expectedRevision: _area, expectedBoardRevision: _board, ...fields } = options!.body as CanvasTaskAreaUpdate;
      area = { ...area, ...fields, revision: area.revision + 1 }; return structuredClone(area) as T;
    }
    if (operation === 'submitCanvasVisualAction') {
      submissions.push(options!.body as CanvasVisualAction);
      const { taskInput: _consumed, ...draft } = area.draft;
      area = { ...area, draft, revision: area.revision + 1, discussionRefs: ['source', 'native-fork'], runRefs: ['source-run', 'durable-run'],
        placements: [...area.placements, { ...area.placements[0]!, placementId: 'durable-card', resourceRef: { kind: 'task', resourceId: 'durable-run' } }] };
      return { area: structuredClone(area), receipt: { runId: projected.runId, conversationId: projected.conversationId,
        phase: 'running', outcome: null, acceptedAt: timestamp, revision: 1, eventCursor: 1 } } as T;
    }
    if (operation === 'getRun') {
      progressReads.push(options!.params!.id!);
      return structuredClone(options!.params!.id === 'durable-run' ? projected : source) as T;
    }
    if (operation === 'getProject') return { projectId: 'project', defaultRuntime: 'durable-1' } as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [structuredClone(area)] } as T;
    if (operation === 'listDesignResources') return { resources: [], relations: [] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'listDesignWorkflows') return { workflows: [] } as T;
    throw new Error('Unexpected operation: ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  try {
    controller.state.areas = [structuredClone(area)]; controller.state.runs = [source];
    controller.state.conversations = [{ conversationId: 'source', projectId: 'project', title: 'Source', createdAt: timestamp, updatedAt: timestamp, runtime: 'durable-1', frozen: false }];
    controller.selectArea('area');
    await controller.referenceTask('source-card');
    await controller.submit('Continue this task');
    assert.equal(submissions.length, 1); assert.equal(submissions[0]!.conversationId, 'source');
    assert.equal(submissions[0]!.intent.previousRunId, 'source-run');
    assert.equal(controller.threadOf('area'), 'native-fork');
    assert.equal(controller.state.runs.find(run => run.runId === 'durable-run')?.phase, 'running');
    assert.ok(progressReads.includes('durable-run'));
    projected = { ...projected, phase: 'terminal', outcome: 'succeeded', revision: 2 };
    await controller.refreshRuns();
    assert.equal(controller.state.runs.find(run => run.runId === 'durable-run')?.outcome, 'succeeded');
    assert.equal(controller.state.runs.find(run => run.runId === 'durable-run')?.revision, 2);
  } finally {
    controller.dispose(); Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previousStorage });
  }
});
