// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, Conversation, ExecutionProgress, ProductEvent, Run } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { applyConversationEvent, conversationView, featureSelected, type OptionalFeature } from '../src/design-canvas/conversation-view.js';
import { ConversationControls, HostSnapshotControls, RunExecutionControls } from '../src/design-canvas/conversation-controls.js';

const timestamp = '2026-10-07T12:00:00.000Z';
const conversation = (runtime: Conversation['runtime'] = 'durable-1'): Conversation => ({ conversationId: 'conversation', projectId: 'project', title: 'Design', createdAt: timestamp, updatedAt: timestamp, messages: [], currentRun: null, eventCursor: 0, runtime, frozen: false, extensions: ['aimo-core'] });
const features: OptionalFeature[] = ['design-workflows', 'workers', 'experience-memory', 'hybrid-modeling', 'advisory-sidecar'];
const event = (sequence: number, progress: ExecutionProgress): ProductEvent => ({ schemaVersion: 'aimo/events/v1', eventId: 'event.' + sequence, conversationId: 'conversation', executionId: progress.executionId, sequence, type: 'execution.progress', occurredAt: timestamp, payload: progress });
const progress: ExecutionProgress = { executionId: 'execution', stage: 'running', elapsedMs: 12000, lastObservedAt: timestamp, uiThread: 'busy' };

function fixture() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'designer' }, csrfToken: 'test-token' } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [{ areaId: 'area', discussionRefs: ['conversation'] } as CanvasTaskArea]; controller.state.activeAreaId = 'area';
  controller.acceptConversation(conversation());
  return { api, controller };
}

test('P19 Durable feature selection is exact; legacy screens and project profiles retain their scope', () => {
  fc.assert(fc.property(fc.subarray(features), selection => {
    const durable = { ...conversation(), extensions: ['aimo-core', ...selection.map(feature => feature === 'experience-memory' ? 'aimo-experience' : feature)] };
    for (const feature of features) {
      assert.equal(featureSelected(durable, feature), selection.includes(feature));
      assert.equal(featureSelected({ ...durable, runtime: 'legacy-0.85' }, feature), true);
      assert.equal(featureSelected({ ...durable, runtime: undefined }, feature), true);
      assert.equal(featureSelected(undefined, feature, { revision: 1, extensions: selection.map(feature => feature === 'experience-memory' ? 'aimo-experience' : feature) }), selection.includes(feature));
    }
  }), { seed: 19083, numRuns: 120 });
});

test('progress rejects duplicates and regressing stages or elapsed times, independently per execution', () => {
  let view = applyConversationEvent(conversationView(conversation()), event(1, progress));
  assert.equal(applyConversationEvent(view, event(1, { ...progress, uiThread: 'idle' })), view);
  view = applyConversationEvent(view, event(2, { ...progress, elapsedMs: 1000 }));
  view = applyConversationEvent(view, event(3, { ...progress, stage: 'dispatched', elapsedMs: 20000 }));
  assert.deepEqual(view.executions.execution?.progress, progress);
  view = applyConversationEvent(view, event(4, { ...progress, executionId: 'second', stage: 'admitted', elapsedMs: 0, uiThread: 'unknown' }));
  assert.equal(view.executions.second?.progress?.stage, 'admitted');
  view = applyConversationEvent(view, event(5, { ...progress, stage: 'succeeded', elapsedMs: 20000 }));
  view = applyConversationEvent(view, event(6, { ...progress, elapsedMs: 30000 }));
  assert.equal(view.executions.execution?.progress?.stage, 'succeeded');
});

test('refresh is single-flight, failure retains the snapshot, and event time confirms success', async () => {
  const { api, controller } = fixture();
  const result = { snapshotId: 'snapshot', contentHash: 'sha256:' + 'a'.repeat(64), changes: { added: [], removed: [], replaced: [] } };
  controller.acceptConversationEvent({ schemaVersion: 'aimo/events/v1', eventId: 'snapshot.event', conversationId: 'conversation', sequence: 1, type: 'snapshot.refreshed', occurredAt: timestamp, payload: result });
  const previous = controller.conversationFor()?.snapshot;
  let calls = 0, release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    assert.equal(operation, 'refreshConversationSnapshot'); assert.deepEqual(options?.params, { conversationId: 'conversation' });
    calls++; await waiting; throw Error('Host unavailable; previous snapshot retained');
  };
  const first = controller.refreshHost('conversation'); await controller.refreshHost('conversation');
  assert.equal(calls, 1); release(); await first;
  assert.equal(controller.conversationFor()?.snapshot, previous);
  assert.match(controller.conversationFor()?.refreshError ?? '', /Host unavailable/);
  api.request = async <T>() => ({ ...result, snapshotId: 'new-snapshot' }) as T;
  await controller.refreshHost('conversation');
  assert.equal(controller.conversationFor()?.snapshot?.observedAt, undefined);
  controller.acceptConversationEvent({ schemaVersion: 'aimo/events/v1', eventId: 'new.snapshot.event', conversationId: 'conversation', sequence: 2, type: 'snapshot.refreshed', occurredAt: timestamp, payload: { ...result, snapshotId: 'new-snapshot' } });
  assert.equal(controller.conversationFor()?.snapshot?.observedAt, timestamp);
  assert.equal(controller.conversationFor()?.refreshError, undefined);
  controller.dispose();
});

test('cancel intent never fabricates host cancellation; frozen and unselected actions issue no requests', async () => {
  const { api, controller } = fixture(); let calls = 0;
  controller.acceptConversationEvent(event(1, progress));
  api.request = async <T>(operation: string, options?: { params?: Record<string, string> }) => {
    assert.equal(operation, 'cancelExecution'); assert.deepEqual(options?.params, { executionId: 'execution' }); calls++;
    return { executionId: 'execution', cancelState: 'requested' } as T;
  };
  await controller.cancelHostExecution('conversation', 'execution'); await controller.cancelHostExecution('conversation', 'execution');
  assert.equal(calls, 1); assert.equal(controller.conversationFor()?.executions.execution?.progress?.stage, 'running');
  await assert.rejects(controller.newWorkflow('Hidden'), /design-workflows/);
  controller.acceptConversation({ ...conversation(), eventCursor: 1, frozen: true });
  await assert.rejects(controller.refreshHost('conversation'), /冻结/);
  await assert.rejects(controller.cancelHostExecution('conversation', 'execution'), /冻结/);
  await assert.rejects(controller.submit('Mutate'), /冻结/);
  assert.throws(() => controller.edit('area', area => area), /冻结/);
  assert.equal(calls, 1);
  controller.dispose();
});

test('Durable telemetry lives on the intent card; host controls live in device content', () => {
  const { controller } = fixture(); controller.acceptConversationEvent(event(1, progress));
  const run = { runId: 'run', conversationId: 'conversation', acceptedAt: timestamp, phase: 'running', executionSummaries: [{ executionId: 'execution' }] } as unknown as import('@aimo/contracts/web').Run;
  controller.state.runs = [run];
  const execution = () => renderToStaticMarkup(createElement(RunExecutionControls, { controller, run }));
  const host = () => renderToStaticMarkup(createElement(HostSnapshotControls, { controller, conversationId: 'conversation' }));
  assert.match(execution(), /12 s/); assert.match(execution(), /取消执行|Cancel execution/); assert.match(host(), /刷新宿主|Refresh host/);
  assert.equal(renderToStaticMarkup(createElement(ConversationControls, { controller, conversationId: 'conversation' })), '');
  controller.acceptConversation({ ...conversation('legacy-0.85'), eventCursor: 1 }); assert.equal(execution(), ''); assert.equal(host(), '');
  controller.dispose();
});

test('a stale conversation read cannot undo a live freeze or extension removal', () => {
  const initial = conversationView({ ...conversation(), extensions: ['aimo-core', 'design-workflows'] });
  const frozen = applyConversationEvent(initial, { schemaVersion: 'aimo/events/v1', eventId: 'freeze.event', conversationId: 'conversation', sequence: 3, type: 'conversation.runtime', occurredAt: timestamp, payload: { conversationId: 'conversation', runtime: 'durable-1', frozen: true, extensions: ['aimo-core'] } });
  assert.equal(conversationView({ ...conversation(), eventCursor: 2 }, frozen), frozen);
});

test('replaying telemetry never replaces current frozen metadata with a historical runtime event', () => {
  const current = conversationView({ ...conversation(), eventCursor: 3, frozen: true });
  const replay = applyConversationEvent(current, { schemaVersion: 'aimo/events/v1', eventId: 'historical.runtime', conversationId: 'conversation', sequence: 1, type: 'conversation.runtime', occurredAt: timestamp, payload: { conversationId: 'conversation', runtime: 'durable-1', frozen: false, extensions: ['aimo-core', 'design-workflows'] } });
  assert.equal(replay.frozen, true);
  assert.deepEqual(replay.extensions, ['aimo-core']);
  assert.equal(applyConversationEvent(replay, event(2, progress)).executions.execution?.progress?.stage, 'running');
});

test('Durable Stop aborts generation without cancelling an admitted execution', async () => {
  const { api, controller } = fixture();
  controller.state.runs = [{ runId: 'run', conversationId: 'conversation' } as Run];
  controller.acceptConversationEvent(event(1, progress));
  const operations: string[] = [];
  api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    operations.push(operation);
    if (operation === 'abortDurableConversation') { assert.deepEqual(options, { params: { conversationId: 'conversation' }, body: {} }); return undefined as T; }
    throw Error('Unexpected operation: ' + operation);
  };
  controller.refreshRuns = async () => {};
  await controller.cancel('run');
  assert.deepEqual(operations, ['abortDurableConversation']);
  assert.equal(controller.conversationFor()?.executions.execution?.progress?.stage, 'running');
  controller.dispose();
});

test('review controls are visible only in conversations that selected advisory-sidecar', () => {
  const { controller } = fixture();
  const render = () => renderToStaticMarkup(createElement(ConversationControls, { controller, conversationId: 'conversation' }));
  assert.doesNotMatch(render(), /Review obligations|复核义务/);
  controller.acceptConversation({ ...conversation(), eventCursor: 1, extensions: ['aimo-core', 'advisory-sidecar'] });
  assert.match(render(), /Review obligations|复核义务/);
  controller.acceptConversation({ ...conversation(), eventCursor: 2, extensions: ['aimo-core'] });
  assert.doesNotMatch(render(), /Review obligations|复核义务/);
  controller.dispose();
});
