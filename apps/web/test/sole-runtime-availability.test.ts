// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, Conversation, ConversationWorkingSet, Device, TargetAddress, TargetList, WorkingSetUpdate } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { ConversationControls } from '../src/design-canvas/conversation-controls.js';
import { FrozenWorkspace } from '../src/design-canvas/frozen-workspace.js';
import { TaskScope } from '../src/design-canvas/task-scope.js';
import { DialogueDock } from '../src/design-canvas/dialogue-dock.js';
import { TooltipProvider } from '../src/ui/tooltip.js';

const timestamp = new Date(0).toISOString();
const conversation: Conversation = { conversationId: 'conversation', projectId: 'project', title: 'Design', createdAt: timestamp, updatedAt: timestamp, messages: [], currentRun: null, eventCursor: 0, runtime: 'durable-1', frozen: false, extensions: ['aimo-core'] };
const area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['conversation'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: timestamp, updatedAt: timestamp };
function fixture() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [structuredClone(area)]; controller.state.activeAreaId = 'area';
  return { api, controller };
}
const failure = (status: number, code: string) => new ApiFailure(status, { code, category: 'capability', message: 'Unavailable', retryPolicy: 'never', traceId: 'fixture' });

for (const [status, code] of [[410, 'runtime_unsupported'], [404, 'conversation_not_found']] as const) for (const source of ['snapshot', 'events'] as const) test(`watcher stops on ${status} ${code} from ${source} and displays an unavailable conversation`, { timeout: 2000 }, async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  let snapshots = 0, streams = 0; const live: boolean[] = [];
  if (source === 'events') {
    f.controller.acceptConversation(conversation);
    t.mock.method(globalThis, 'fetch', async () => { streams++; return new Response(JSON.stringify(failure(status, code).detail), { status }); });
  }
  f.api.request = async <T>() => { snapshots++; if (source === 'snapshot') throw failure(status, code); return conversation as T; };
  await f.controller.watchConversation('conversation', new AbortController().signal, value => live.push(value));
  assert.equal(snapshots, 1); assert.equal(streams, source === 'events' ? 1 : 0); assert.deepEqual(live, [false]);
  const view = f.controller.conversationFor(); assert.match(view!.unavailable!, /此会话不可用/);
  assert.throws(() => f.controller.assertMutable(), /此会话不可用/);
  const controls = renderToStaticMarkup(createElement(ConversationControls, { controller: f.controller, conversationId: 'conversation' }));
  assert.match(controls, /role="alert"/); assert.match(controls, /此会话不可用/); assert.doesNotMatch(controls, /<button/);
  const workspace = renderToStaticMarkup(createElement(FrozenWorkspace, { controller: f.controller, frozen: !!view?.unavailable, children: createElement('button', {}, 'Send') }));
  assert.match(workspace, /fieldset disabled/); assert.match(workspace, /此会话不可用/);
});

test('transient watcher failures still retry and a successful snapshot restores availability', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); const abort = new AbortController(); t.after(() => { abort.abort(); f.controller.dispose(); });
  let calls = 0;
  f.api.request = async () => { calls++; throw failure(503, 'durable_unavailable'); };
  f.controller.requestRunRefresh = () => {};
  const watching = f.controller.watchConversation('conversation', abort.signal, () => {});
  await Promise.resolve(); t.mock.timers.tick(3000); await Promise.resolve(); await Promise.resolve();
  assert.equal(calls, 2); assert.equal(f.controller.conversationFor()?.unavailable, undefined);
  abort.abort(); await watching;
  f.controller.state.conversationViews = { conversation: { conversationId: 'conversation', cursor: 0, metadataCursor: 0, executions: {}, unavailable: 'Unavailable' } };
  f.controller.acceptConversation(conversation); assert.equal(f.controller.conversationFor()?.unavailable, undefined); f.controller.assertMutable();
});

test('Durable working sets show manual write controls and save through updateWorkingSet', async t => {
  const f = fixture(); t.after(() => f.controller.dispose()); f.controller.acceptConversation(conversation);
  const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002' };
  let scope: ConversationWorkingSet = { conversationId: 'conversation', revision: 4, routingMode: 'auto', deliveryMode: 'rhino_geometry', updatedAt: timestamp, entries: [{ entryId: 'entry', target, label: 'Document', role: 'read', provenance: 'user' }] };
  f.controller.state.devices = [{ deviceId: 'device', displayName: 'Lab', connectionState: 'online', connectorVersion: '1', ownerPrincipalId: 'owner', observedAt: timestamp } satisfies Device];
  f.controller.state.targetLists = [{ deviceId: 'device', observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, displayName: 'Document', availability: 'Ready', observation: { state: 'available', observedAt: timestamp } }] } satisfies TargetList];
  f.controller.acceptScope('area', scope);
  const writes: WorkingSetUpdate[] = [];
  f.api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    assert.equal(operation, 'updateWorkingSet'); assert.equal(options?.params?.id, 'conversation');
    const body = assertContract<WorkingSetUpdate>('WorkingSetUpdate', options?.body);
    assert.equal(body.expectedRevision, scope.revision); writes.push(structuredClone(body));
    scope = { ...scope, entries: body.entries, revision: scope.revision + 1 }; return scope as T;
  };
  const files = renderToStaticMarkup(createElement(TaskScope, { controller: f.controller, areaId: 'area', activeRun: true, openRequest: 1 }));
  assert.match(files, /Document/); assert.match(files, /文件操作/); assert.match(files, /只读/); assert.match(files, /添加文件/);
  assert.doesNotMatch(files, /<select aria-label="Document · 用途"/);
  for (const role of ['edit', 'output', 'read'] as const) {
    const saved = await f.controller.setDocumentRole('area', target, 'Document', role);
    assert.equal(saved.entries[0]!.role, role); assert.equal(saved.entries[0]!.entryId, 'entry');
    assert.deepEqual(saved.entries[0]!.target, target);
  }
  const dock = renderToStaticMarkup(createElement(TooltipProvider, {}, createElement(DialogueDock, { controller: f.controller, area: f.controller.active! })));
  assert.match(dock, /Document/); assert.doesNotMatch(dock, /移出对话文档/);
  await f.controller.removeDocumentFromTask('area', target);
  assert.equal(f.controller.scopeFor('area')!.entries.length, 0);
  await f.controller.setDocumentRole('area', target, 'Document', 'read');
  assert.equal(f.controller.scopeFor('area')!.entries[0]!.role, 'read');
  assert.deepEqual(writes.map(write => write.expectedRevision), [4, 5, 6, 7, 8]);
  assert.ok(writes.every(write => write.deliveryMode === 'rhino_geometry'));
});

test('Durable scope writes preserve ApiFailure and accepted scope on conflict, and frozen threads refuse writes', async t => {
  const f = fixture(); t.after(() => f.controller.dispose()); f.controller.acceptConversation(conversation);
  const target: TargetAddress = { kind: 'router_local', deviceId: 'device' };
  const scope: ConversationWorkingSet = { conversationId: 'conversation', revision: 2, routingMode: 'auto', entries: [] };
  f.controller.acceptScope('area', scope);
  const stale = failure(409, 'working_set_stale');
  let writes = 0;
  f.api.request = async () => { writes++; throw stale; };
  await assert.rejects(f.controller.setDocumentRole('area', target, 'Document', 'read'), error => error === stale);
  assert.deepEqual(f.controller.scopeFor('area'), scope);
  f.controller.acceptConversation({ ...conversation, frozen: true });
  await assert.rejects(f.controller.setDocumentRole('area', target, 'Document', 'edit'), /已冻结/);
  await assert.rejects(f.controller.removeDocumentFromTask('area', target), /已冻结/);
  assert.equal(writes, 1);
});

test('Durable document scope edits bind to the selected discussion and never overwrite a newly selected thread', async t => {
  const f = fixture(); t.after(() => f.controller.dispose());
  f.controller.state.areas[0]!.discussionRefs.push('parallel');
  f.controller.acceptConversation(conversation); f.controller.acceptConversation({ ...conversation, conversationId: 'parallel' });
  const target: TargetAddress = { kind: 'router_local', deviceId: 'device' };
  const original: ConversationWorkingSet = { conversationId: 'conversation', revision: 1, routingMode: 'auto', entries: [] };
  const parallel: ConversationWorkingSet = { ...original, conversationId: 'parallel', revision: 3 };
  f.controller.acceptScope('area', original); f.controller.selectThread('area', 'parallel');
  const calls: string[] = [];
  f.api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    assert.equal(options?.params?.id, 'parallel'); calls.push(operation);
    if (operation === 'getWorkingSet') return parallel as T;
    assert.equal(operation, 'updateWorkingSet');
    const body = assertContract<WorkingSetUpdate>('WorkingSetUpdate', options?.body); assert.equal(body.expectedRevision, 3);
    f.controller.selectThread('area', 'conversation'); f.controller.acceptScope('area', original);
    return { ...parallel, revision: 4, entries: body.entries } as T;
  };
  const saved = await f.controller.setDocumentRole('area', target, 'Document', 'read');
  assert.equal(saved.conversationId, 'parallel'); assert.deepEqual(calls, ['getWorkingSet', 'updateWorkingSet']);
  assert.deepEqual(f.controller.scopeFor('area'), original);
});

test('parallel Durable admission never copies scope through legacy working-set writes', async t => {
  const f = fixture(); t.after(() => f.controller.dispose()); f.controller.acceptConversation(conversation);
  const operations: string[] = [];
  f.api.request = async <T>(operation: string) => {
    operations.push(operation); assert.equal(operation, 'createConversation'); return { ...conversation, conversationId: 'parallel' } as T;
  };
  f.controller.flushLocalMutations = async () => {};
  let submitted: string | undefined;
  f.controller.submitDraft = async (_intent: string, thread?: string) => { submitted = thread; };
  await f.controller.submitParallel('Design'); assert.deepEqual(operations, ['createConversation']); assert.equal(submitted, 'parallel');
});
