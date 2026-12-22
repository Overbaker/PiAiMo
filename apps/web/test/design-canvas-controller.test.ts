// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, Board, CanvasTaskArea, Run, TaskAction } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';

const session = (principalId: string) => ({ principal: { principalId }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' }) as AuthSession;

test('failed area saves retain the draft and never become saved merely by switching areas', async () => {
  const api = new ApiClient(); api.session = session('a');
  api.request = async <T>(operation: string) => { if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0 } as T; throw Error('connection lost'); };
  const controller = new DesignCanvasController(api, 'project', 'board');
  const area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  controller.state.areas = [area, { ...structuredClone(area), areaId: 'b' }]; controller.selectArea('a');
  await assert.rejects(controller.edit('a', current => ({ ...current, draft: { ...current.draft, intent: 'Keep this draft' } })), /connection lost/);
  assert.equal(controller.hasUnsavedChanges, true);
  controller.selectArea('b'); assert.equal(controller.hasUnsavedChanges, false);
  controller.selectArea('a'); assert.equal(controller.hasUnsavedChanges, true); assert.equal(controller.active?.draft.intent, 'Keep this draft');
});

test('disposed or account-switched canvas controllers cannot submit actions or create areas', async () => {
  const api = new ApiClient(); api.session = session('a');
  let calls = 0; api.request = async () => { calls++; throw new Error('must not request'); };
  const disposed = new DesignCanvasController(api, 'project', 'board'); disposed.dispose();
  await assert.rejects(disposed.submit('Design'), /已切换/);
  await assert.rejects(disposed.createArea('Area'), /已切换/);
  const stale = new DesignCanvasController(api, 'project', 'board'); api.session = session('b');
  await assert.rejects(stale.submit('Design'), /已切换/);
  await assert.rejects(stale.newWorkflow('Workflow'), /已切换/);
  assert.equal(calls, 0);
});

test('concurrent object actions create one discussion and attach it before returning', async () => {
  const api = new ApiClient(); api.session = session('a');
  const area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  let creates = 0;
  api.request = async <T>(operation: string) => {
    if (operation === 'createConversation') { creates++; return { conversationId: 'discussion', projectId: 'project', title: 'A' } as T; }
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0 } as T;
    if (operation === 'updateCanvasTaskArea') return { ...area, revision: 1, boardRevision: 1, discussionRefs: ['discussion'] } as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [area]; controller.selectArea('a');
  const [first, second] = await Promise.all([controller.ensureDiscussion('a'), controller.ensureDiscussion('a')]);
  assert.equal(first, 'discussion'); assert.equal(second, 'discussion'); assert.equal(creates, 1);
  assert.deepEqual(controller.active?.discussionRefs, ['discussion']);
});

test('card and panel decisions share one request identity while conflicting concurrent choices are rejected', async () => {
  const api = new ApiClient(); api.session = session('a');
  let decisions = 0, release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  api.request = async <T>(operation: string) => {
    if (operation === 'decideTaskAction') { decisions++; await pending; return { runId: 'run', phase: 'running', outcome: null, acceptedAt: '2026-09-21T00:00:00Z' } as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  const action: TaskAction = { actionId: 'action', runId: 'run', revision: 2, kind: 'input', status: 'open', title: 'Choose', reason: 'Choose once', questions: [{ questionId: 'choice', kind: 'choice', prompt: 'Choose', required: true, options: [{ optionId: 'yes', label: 'Yes' }, { optionId: 'no', label: 'No' }] }], artifactRefs: [], targets: [] };
  const yes = [{ questionId: 'choice', kind: 'choice' as const, optionId: 'yes' }] as const;
  const first = controller.decideTaskAction('run', action, [...yes]); const replay = controller.decideTaskAction('run', action, [...yes]);
  await assert.rejects(controller.decideTaskAction('run', action, [{ questionId: 'choice', kind: 'choice', optionId: 'no' }]), /另一项选择/);
  assert.equal(decisions, 1); release(); await Promise.all([first, replay]); assert.equal(decisions, 1);
});

test('repeated recovery clicks query one original execution and never create another run request', async () => {
  const api = new ApiClient(); api.session = session('a');
  let reconciliations = 0, release!: () => void; const pending = new Promise<void>(resolve => { release = resolve; });
  const run = { runId: 'run', conversationId: 'conversation', phase: 'recovery_required', outcome: null, acceptedAt: '2026-09-21T00:00:00Z', revision: 3, eventCursor: 0, frozenInput: { clientRequestId: 'request', intent: 'Recover', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [{ executionId: 'execution', revision: 1, dispatchState: 'observed_running', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] }, skillBundleHash: 'sha256:' + 'a'.repeat(64) } as Run;
  api.request = async <T>(operation: string) => { if (operation !== 'reconcileRun') throw Error('unexpected ' + operation); reconciliations++; await pending; return { ...run, phase: 'interrupted', revision: 4, executionSummaries: [{ ...run.executionSummaries[0]!, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' }] } as T; };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.runs = [run];
  const first = controller.reconcile(run, 'execution'), replay = controller.reconcile(run, 'execution'); assert.equal(reconciliations, 1);
  release(); await Promise.all([first, replay]); assert.equal(reconciliations, 1); assert.equal(controller.state.runs[0]?.phase, 'interrupted');
});

test('a late scope read cannot overwrite a newer accepted object action', () => {
  const api = new ApiClient(); api.session = session('a'); const controller = new DesignCanvasController(api, 'project', 'board');
  const scope = { conversationId: 'conversation', revision: 2, routingMode: 'auto' as const, entries: [], updatedAt: '2026-09-21T00:00:00Z' };
  controller.acceptScope('area', scope); const epoch = controller.state.scopeEpoch;
  controller.acceptScope('area', { ...scope, revision: 1 });
  assert.equal(controller.scopeFor('area')?.revision, 2); assert.equal(controller.state.scopeEpoch, epoch);
});

test('an account switch during the prerequisite board read prevents the subsequent mutation', async () => {
  const api = new ApiClient(); api.session = session('a');
  let calls = 0, resolveBoard!: (board: Board) => void;
  const board = new Promise<Board>(resolve => { resolveBoard = resolve; });
  api.request = async <T>() => { calls++; return await board as T; };
  const controller = new DesignCanvasController(api, 'project', 'board');
  const pending = controller.createArea('Area');
  await Promise.resolve();
  api.session = session('b');
  resolveBoard({ boardId: 'board', projectId: 'project', revision: 1 } as Board);
  await assert.rejects(pending, /已切换/);
  assert.equal(calls, 1);
});


for (const mode of ['declined', 'failed', 'blocked', 'unknown', 'retry-auth'] as const) test(`document recovery handles ${mode} without silently duplicating uncertain work`, async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = session('owner');
  const requests: any[] = [];
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'executeCanvasDocumentAction') {
      requests.push(options.body);
      if (mode === 'retry-auth' && requests.length === 1) throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'lost', retryPolicy: 'retry_same_request', traceId: 'lost' });
      if (mode === 'retry-auth') throw new ApiFailure(403, { code: 'project_forbidden', category: 'auth', message: 'revoked', retryPolicy: 'never', traceId: 'revoked' });
      throw new ApiFailure(409, { code: mode === 'declined' ? 'document_capability_unavailable' : 'host_failure', category: mode === 'declined' ? 'capability' : 'execution', message: 'not completed', retryPolicy: 'never', traceId: 'test', ...(mode === 'declined' ? {} : { details: { executionId: 'execution' } }) });
    }
    if (operation === 'getExecutionResult') return { sourceEvidence: mode === 'unknown' ? 'unresolved' : 'router_response', snapshot: { executionId: 'execution', dispatchState: mode === 'unknown' ? 'observed_running' : 'terminal', outcome: mode === 'unknown' ? 'unknown' : mode === 'blocked' ? 'blocked' : 'failed', resultCompleteness: mode === 'unknown' ? 'pending' : 'complete' } } as T;
    throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [{ areaId: 'a' } as CanvasTaskArea]; controller.state.activeAreaId = 'a';
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId: '22222222-2222-4222-8222-222222222222' };
  await assert.rejects(controller.documentAction(target, 'new'));
  await assert.rejects(controller.documentAction(target, 'new'));
  if (mode === 'unknown' || mode === 'retry-auth') {
    assert.deepEqual(requests[0], requests[1]); assert.equal(controller.pendingDocumentActions('a').length, 1);
  } else {
    assert.notEqual(requests[0].clientRequestId, requests[1].clientRequestId); assert.equal(controller.pendingDocumentActions('a').length, 0);
  }
});

for (const change of ['projection', 'authored', 'board', 'unverified-output', 'second-race'] as const) test(`area CAS handles ${change} without discarding drafts or overwriting remote work`, async () => {
  const api = new ApiClient(); api.session = session('owner');
  const previous: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 2, boardRevision: 5, title: 'A', workflowRefs: [], discussionRefs: ['discussion'], runRefs: ['run'], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  const projected = { placementId: 'output', resourceRef: { kind: 'artifact' as const, resourceId: 'model', version: 1, pageId: 'page-1' }, position: { x: 0, y: 0 }, width: 360, height: 260, collapsed: false, locked: false };
  const remote = { ...structuredClone(previous), revision: 3, placements: [projected], ...(change === 'authored' ? { title: 'Edited elsewhere' } : {}), ...(change === 'board' ? { boardRevision: 6 } : {}) };
  const updates: any[] = [];
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 5 } as T;
    if (operation === 'getCanvasTaskArea') return structuredClone(remote) as T;
    if (operation === 'getArtifact') return { artifactId: 'model', version: 1, projectId: 'project', origin: 'generated', availability: 'available', sourceRunId: 'run' } as T;
    if (operation === 'getRun') return { runId: 'run', frozenInput: { boardId: 'board' }, deliverableRefs: change === 'unverified-output' ? [] : [{ artifactId: 'model', version: 1 }] } as T;
    if (operation === 'updateCanvasTaskArea') {
      updates.push(structuredClone(options.body));
      if (updates.length === 1 || change === 'second-race') throw new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area or board changed', retryPolicy: 'never', traceId: 'test' });
      return { ...remote, ...options.body, revision: 4, boardRevision: 6 } as T;
    }
    throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [previous]; controller.selectArea('a');
  const local = (area: CanvasTaskArea) => ({ ...area, draft: { ...area.draft, intent: 'Keep this local parameter edit' } });
  if (change === 'projection') {
    await controller.edit('a', local);
    assert.equal(updates.length, 2); assert.equal(updates[1].expectedRevision, 3); assert.equal(updates[1].expectedBoardRevision, 5);
    assert.deepEqual(controller.active?.placements, [projected]); assert.equal(controller.hasUnsavedChanges, false);
  } else {
    await assert.rejects(controller.edit('a', local), /Area or board changed/);
    assert.equal(updates.length, change === 'second-race' ? 2 : 1);
    assert.equal(controller.hasUnsavedChanges, true);
  }
  assert.equal(controller.active?.draft.intent, 'Keep this local parameter edit');
});

for (const change of ['brief-start', 'brief-output', 'authored'] as const) test(`viewport CAS preserves remote ${change} without reading private runs`, async () => {
  const api = new ApiClient(); api.session = session('owner');
  const previous: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 2, boardRevision: 5, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: change === 'brief-output' ? ['private-brief'] : [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  const anchor = { placementId: 'anchor', resourceRef: { kind: 'artifact' as const, resourceId: 'constraint', version: 1 }, position: { x: 430, y: 0 }, width: 360, height: 260, collapsed: false, locked: false };
  let remote = { ...structuredClone(previous), revision: 3, runRefs: ['private-brief'], placements: change === 'brief-start' ? [] : [anchor], ...(change === 'authored' ? { title: 'Renamed elsewhere', boardRevision: 6, draft: { intent: 'Remote draft', references: [] } } : {}) };
  const updates: any[] = [];
  let boardReads = 0;
  previous.draft.preference = undefined;
  previous.draft.selectedTarget = undefined;
  const remoteAnnotations = change === 'authored' ? [{ annotationId: 'remote-mark' }] : [];
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getBoard') { boardReads++; return { boardId: 'board', projectId: 'project', revision: boardReads === 1 ? previous.boardRevision : remote.boardRevision, annotations: boardReads === 1 ? [] : remoteAnnotations } as T; }
    if (operation === 'getCanvasTaskArea') return structuredClone(remote) as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [structuredClone(remote)] } as T;
    if (operation === 'updateCanvasTaskArea') {
      updates.push(structuredClone(options.body));
      if (updates.length === 1) throw new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area changed', retryPolicy: 'never', traceId: 'test' });
      const { expectedRevision, expectedBoardRevision, ...fields } = options.body;
      assert.equal(expectedRevision, remote.revision); assert.equal(expectedBoardRevision, remote.boardRevision);
      remote = { ...remote, ...fields, revision: remote.revision + 1, boardRevision: remote.boardRevision + 1 };
      return structuredClone(remote) as T;
    }
    // Private background runs are intentionally unreadable. This save needs only the current area, never getRun.
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [previous]; controller.selectArea('a');
  const viewport = { x: 80, y: 40, zoom: 1.4 };
  await controller.edit('a', area => ({ ...area, viewport }));
  assert.equal(updates.length, 2); assert.equal(controller.hasUnsavedChanges, false);
  assert.deepEqual(controller.active?.viewport, viewport); assert.deepEqual(controller.active?.runRefs, ['private-brief']);
  assert.deepEqual(updates[1].placements, remote.placements); assert.equal(updates[1].title, remote.title);
  assert.deepEqual(updates[1].draft, remote.draft);
  assert.deepEqual(controller.state.board?.annotations, remoteAnnotations);
  // A later projection remains visible to polling, rather than being masked by an unsaved area forever.
  remote = { ...remote, revision: remote.revision + 1, placements: [anchor] };
  await controller.refreshCanvas();
  assert.deepEqual(controller.active?.placements, [anchor]); assert.equal(controller.hasUnsavedChanges, false);
});

test('a viewport edit cannot discard an earlier unsaved content edit when a brief run is appended', async () => {
  const api = new ApiClient(); api.session = session('owner');
  const previous: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 2, boardRevision: 5, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  const remote = { ...structuredClone(previous), revision: 3, runRefs: ['private-brief'] };
  let updates = 0;
  api.request = async <T>(operation: string) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 5 } as T;
    if (operation === 'getCanvasTaskArea') return structuredClone(remote) as T;
    if (operation === 'updateCanvasTaskArea') { updates++; throw new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area changed', retryPolicy: 'never', traceId: 'test' }); }
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [previous]; controller.selectArea('a');
  await assert.rejects(controller.edit('a', area => ({ ...area, draft: { ...area.draft, intent: 'Keep my content' } })), /Area changed/);
  await assert.rejects(controller.edit('a', area => ({ ...area, viewport: { x: 80, y: 40, zoom: 1.4 } })), /Area changed/);
  assert.equal(updates, 2); assert.equal(controller.hasUnsavedChanges, true);
  assert.equal(controller.active?.draft.intent, 'Keep my content');
});

for (const proof of ['placed', 'unproven'] as const) test(`area CAS rebases on a 3D generation card the service placed (${proof})`, async () => {
  // Canvas 11.8: the service appends the finished model card beside its source; a pending local edit is kept on top of it.
  const api = new ApiClient(); api.session = session('owner');
  const previous: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 2, boardRevision: 5, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };
  const placed = { placementId: 'generation-job-1', resourceRef: { kind: 'artifact' as const, resourceId: 'glb', version: 1, pageId: 'page-1' }, position: { x: 480, y: 60 }, width: 340, height: 250, collapsed: false, locked: false };
  const remote = { ...structuredClone(previous), revision: 3, placements: [placed] };
  const updates: any[] = [];
  api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 5 } as T;
    if (operation === 'getCanvasTaskArea') return structuredClone(remote) as T;
    if (operation === 'listCanvasModelGenerations') return { available: true, jobs: [{ jobId: 'job-1', provider: 'tripo', state: 'succeeded', sourceRef: { artifactId: 'img', version: 1 }, options: {}, reconcilable: false, createdAt: '2026-09-21T00:00:00Z', resultRef: { artifactId: 'glb', version: 1 },
      placement: { state: 'placed', areaId: 'a', placementId: proof === 'placed' ? 'generation-job-1' : 'elsewhere', at: '2026-09-21T00:00:00Z' } }] } as T;
    if (operation === 'updateCanvasTaskArea') {
      updates.push(structuredClone(options.body));
      if (updates.length === 1) throw new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area or board changed', retryPolicy: 'never', traceId: 'test' });
      return { ...remote, ...options.body, revision: 4, boardRevision: 6 } as T;
    }
    throw Error(operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); controller.state.areas = [previous]; controller.selectArea('a');
  const local = (area: CanvasTaskArea) => ({ ...area, draft: { ...area.draft, intent: 'Keep this' } });
  if (proof === 'placed') {
    await controller.edit('a', local);
    assert.equal(updates.length, 2); assert.equal(updates[1].expectedRevision, 3);
    assert.deepEqual(controller.active?.placements, [placed]);
  } else {
    await assert.rejects(controller.edit('a', local), /Area or board changed/);
    assert.equal(updates.length, 1); assert.equal(controller.hasUnsavedChanges, true);
  }
  assert.equal(controller.active?.draft.intent, 'Keep this');
});


test('load marks each rejected conversation unavailable, preserves its last view and clears refusal after a successful reload', async () => {
  const api = new ApiClient(); api.session = session('a');
  const controller = new DesignCanvasController(api, 'project', 'board');
  let reject = true;
  const area = { areaId: 'area', boardId: 'board', projectId: 'project', discussionRefs: ['bad', 'good'], runRefs: [], draft: { intent: '', references: [] } } as unknown as CanvasTaskArea;
  api.request = async <T>(operation: string, options) => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project' } as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'listDesignWorkflows') return { workflows: [] } as T;
    if (operation === 'getProject') return { projectId: 'project' } as T;
    if (operation === 'getWorkerModels') return { models: [] } as T;
    if (operation === 'getConversation') {
      if (reject && options?.params?.id === 'bad') throw new Error('connection lost');
      return { conversationId: options?.params?.id, projectId: 'project', runtime: 'durable-1', eventCursor: 8, frozen: false, extensions: ['aimo-core'] } as T;
    }
    throw new Error('unexpected ' + operation);
  };
  controller.state.conversationViews = {};
  controller.state.conversationViews.bad = { conversationId: 'bad', cursor: 7, metadataCursor: 7, executions: {}, runtime: 'durable-1', frozen: true };
  try {
    await controller.load();
    assert.ok(controller.state.conversationViews.bad?.unavailable);
    assert.equal(controller.state.conversationViews.bad?.cursor, 7);
    assert.equal(controller.state.conversationViews.bad?.frozen, true);
    assert.equal(controller.state.conversationViews.good?.unavailable, undefined);
    assert.throws(() => controller.assertMutable('area'), /不可用/);
    delete controller.state.conversationViews.bad;
    await controller.load();
    assert.equal(controller.state.conversationViews.bad?.cursor, 0, 'a newly encountered rejected view also fails closed');
    reject = false; await controller.load();
    assert.equal(controller.state.conversationViews.bad?.unavailable, undefined);
    assert.doesNotThrow(() => controller.assertMutable('area'));
  } finally { controller.dispose(); }
});

test('host capture events merge only their server references into a typed local draft and replay does not resurrect undo', async () => {
  const api = new ApiClient(); api.session = session('a');
  const controller = new DesignCanvasController(api, 'project', 'board');
  const ref = (id: string) => ({ cardId: id, artifactRef: { artifactId: id, version: 1 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 360, height: 260, rotation: 0 as const });
  const local = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 1, boardRevision: 1, title: 'Area', placements: [], discussionRefs: [], runRefs: [], createdAt: '2026-10-16T00:00:00Z', draft: { intent: 'Keep my typed text', references: [ref('local')] } } as unknown as CanvasTaskArea;
  controller.state.areas = [local];
  const remote = { ...local, revision: 2, draft: { intent: 'Server text', references: [ref('record'), ref('unrelated')] } };
  api.request = async <T>(operation: string) => {
    if (operation === 'listCanvasTaskAreas') return { areas: [remote] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'getBoard') return { boardId: 'board', revision: 2 } as T;
    throw Error('Unexpected ' + operation);
  };
  const event = { type: 'canvas.capture_received', payload: { projectId: 'project', areaId: 'area', captureId: 'capture', deviceId: 'device', recordRef: ref('record').artifactRef } } as never;
  controller.acceptConversationEvent(event);
  const incoming = remote.draft.references; remote.draft.references = [];
  await controller.refreshCanvas();
  remote.draft.references = incoming;
  await controller.refreshCanvas();
  assert.equal(controller.state.areas[0]!.draft.intent, 'Keep my typed text');
  assert.deepEqual(controller.state.areas[0]!.draft.references.map(ref => ref.cardId), ['local', 'record']);
  controller.state.areas[0]!.draft.references = [ref('local')];
  controller.acceptConversationEvent(event); await controller.refreshCanvas();
  assert.deepEqual(controller.state.areas[0]!.draft.references.map(ref => ref.cardId), ['local']);
  controller.dispose();
});

test('canvas polling receives a first host capture without a discussion, preserves preparation and never replays undo', async () => {
  const api = new ApiClient(); api.session = session('a');
  const controller = new DesignCanvasController(api, 'project', 'board');
  const ref = { cardId: 'record', artifactRef: { artifactId: 'record', version: 1 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 360, height: 260, rotation: 0 as const };
  const local = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 1, boardRevision: 1, title: 'Area', placements: [], discussionRefs: [], runRefs: [], createdAt: '2026-10-16T00:00:00Z', draft: { intent: 'Keep my typed text', references: [] } } as unknown as CanvasTaskArea;
  controller.state.areas = [local]; controller.selectArea('area');
  const preparing = new AbortController(); (controller as any).preparationAbort = preparing;
  const remote = { ...local, revision: 2, draft: { intent: '', references: [ref] } };
  let visible = false, reads = 0;
  api.request = async <T>(operation: string) => {
    if (operation === 'listCanvasTaskAreas') return { areas: [{ ...remote, draft: { ...remote.draft, references: visible ? [ref] : [] } }] } as T;
    if (operation === 'listArtifacts') return { artifacts: [{ ...ref.artifactRef, source: 'host_capture', mediaType: 'application/vnd.aimo.view-capture+json', availability: 'available', parentRefs: [] }] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'getBoard') return { boardId: 'board', revision: 2 } as T;
    throw Error('Unexpected mutation or request: ' + operation);
  };
  controller.loadCaptureRecord = async () => { reads++; return { schemaVersion: 'aimo/view-capture/v2', captureId: 'capture', document: { deviceId: 'device' } } as never; };
  try {
    await controller.refreshCanvas(); assert.equal(reads, 0);
    visible = true; await controller.refreshCanvas();
    assert.equal(controller.active?.draft.intent, 'Keep my typed text');
    assert.deepEqual(controller.active?.draft.references, [ref]);
    assert.deepEqual(controller.active?.discussionRefs, []);
    assert.equal(controller.state.hostCapture?.captureId, 'capture');
    assert.equal(preparing.signal.aborted, false);
    controller.active!.draft.references = [];
    await controller.refreshCanvas();
    assert.deepEqual(controller.active?.draft.references, []); assert.equal(reads, 1);
    assert.equal(controller.currentProjectArea()?.areaId, 'area');
    controller.active!.projectId = 'other-project'; assert.equal(controller.currentProjectArea(), undefined);
    controller.active!.projectId = 'project'; api.session = session('other-account'); assert.equal(controller.currentProjectArea(), undefined);
  } finally { controller.dispose(); }
});
