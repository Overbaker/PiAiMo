// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AnchorCardBody } from '../src/design-canvas/anchor-card.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, readAnchorArtifact } from '../src/design-canvas/anchor-model.js';
import { historyFor } from '../src/design-canvas/canvas-history.js';
import { canvasEditMessage } from '../src/design-canvas/canvas-edit-messages.js';
import { deriveArrangementAuthor } from '../src/design-canvas/arrangement-author.js';
import { ANNOTATION_COLOR } from '../src/annotation-color.js';
import { CanvasDecisionView, TaskActionView } from '../src/design-canvas/task-actions.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, isValidElement, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, AuthSession, BoardCard, CanvasPlacement, CanvasTaskArea, CanvasVisualAction, Conversation, Message, Run, RunIntent } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { assertContract } from '@aimo/contracts/web';
import { StatusBar } from '../src/design-canvas/status-bar.js';
import { Storyboard } from '../src/design-canvas/storyboard.js';
import { Workspace, TaskPanel, syncVisibleDockSelection, annotatedBody, textBody } from '../src/design-canvas/root.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { assetLinkage } from '../src/design-canvas/asset-linkage.js';
import { dockAddress, followSelectedTurn, referenceDocumentTitle, humanArtifactTitle, opaqueArtifactName, referenceTitle, selectedTurn } from '../src/design-canvas/conversation-inputs.js';
import { areaDraftKey, dockReferences, referenceChips, shortReferenceName, TurnReferenceDrafts, TurnSelectionChanges } from '../src/design-canvas/reference-selection.js';
import { intentCardHeight, sharedOutputHeights } from '../src/design-canvas/card-size.js';
import { dockClearancePan, nextRowColumn } from '../src/design-canvas/row-layout.js';
import { TaskScope } from '../src/design-canvas/task-scope.js';
import { projectRowPlacements, projectRows, absoluteBoxes } from '../src/design-canvas/layout.js';
import { assertNoOverlap } from '../src/design-canvas/row-layout.js';
import { UploadQueue } from '../src/design-canvas/upload-queue.js';
import { latestCompositionMessage, canvasDecisions, composedOutputs, conclusionFirstLine, inputPurposeOf, recommendedLabel, rowComposition, suggestedRepresentation, rowDelivery, rowSlots, isRequestedTextDeliverable, RowNotes, TextResult, TextResultCard } from '../src/design-canvas/task-outputs.js';
import { runStatus, turnSendKind, turnStatusLabel, type RunState } from '../src/design-canvas/run-status.js';
import { DialogueDock, prefillMarkInterjection, setDockAnchorSelection } from '../src/design-canvas/dialogue-dock.js';
import { CanvasAuthorChip, HostSnapshotControls, RunExecutionControls } from '../src/design-canvas/conversation-controls.js';
import { DurableWorkerTasks } from '../src/design-canvas/durable-workers.js';
import { TaskCardLog, TaskCardBody, TaskCardStatus } from '../src/design-canvas/task-card.js';
import { CompareDrawer, ResultPreview } from '../src/design-canvas/compare-results.js';

const now = '2026-10-14T16:42:00Z';
const run = (runId: string, patch: Partial<Run> = {}): Run => ({ runId, conversationId: 'one', phase: 'running', outcome: null, acceptedAt: now, revision: 0, eventCursor: 0,
  frozenInput: { clientRequestId: 'initial', intent: 'Make a facade', boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
  frozenInputRefs: [], artifactRefs: [], executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, ...patch });
const placement = (id: string, resourceId = id, kind: CanvasPlacement['resourceRef']['kind'] = 'task', x = 0, y = 0): CanvasPlacement => ({ placementId: id, resourceRef: { kind, resourceId, ...(kind === 'artifact' ? { version: 1 } : {}) }, position: { x, y }, width: 340, height: 250, collapsed: false, locked: false });
const artifact = (artifactId: string, name = `${artifactId}.png`, sourceRunId = 'r'): Artifact => ({ artifactId, version: 1, name, sourceRunId, mediaType: 'image/png', availability: 'available', size: 1, createdAt: now, projectId: 'p', origin: 'generated' } as Artifact);
const reference = (artifactId = 'a'): BoardCard => ({ cardId: `card-${artifactId}`, artifactRef: { artifactId, version: 1 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 340, height: 250, rotation: 0 });
const area = (placements: CanvasPlacement[] = []): CanvasTaskArea => ({ areaId: 'a', projectId: 'p', boardId: 'b', title: 'A', revision: 0, boardRevision: 0, runRefs: ['r', 'r2'], workflowRefs: [], discussionRefs: ['one', 'two'], adoptedRefs: [], placements, viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: now, updatedAt: now });
const message = (text: string, patch: Partial<Message> = {}): Message => ({ messageId: 'one:delivery:entry', runId: 'r', role: 'assistant', text, artifactRefs: [], createdAt: now, ...patch });

const deliveryMessage = (text: string, patch: Partial<Message> = {}) => message(text, { role: 'tool', tool: { name: 'aimo_delivery', status: 'succeeded', toolCallId: 'delivery' }, ...patch });
const compositionMessage = (value: unknown, patch: Partial<Message> = {}): Message => message(JSON.stringify(value), { messageId: 'composition-1', role: 'tool', tool: { name: 'aimo_composition', status: 'succeeded', toolCallId: 'composition-1' }, ...patch });
const composition = (primary: string[] = []): object => ({ primary: primary.map(artifactId => ({ artifactId, version: 1 })), supporting: [], notes: [], compare: [] });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

function canvasEditToolMessage(before: CanvasPlacement, status: 'suggested' | 'applied' = 'suggested', overrides: Record<string, unknown> = {}): Message {
  return message(JSON.stringify({ status, author: { kind: 'agent', runId: 'r', toolCallId: 'edit-call', at: now }, reason: 'Move this card', areaId: 'a', areaRevision: status === 'applied' ? 1 : 0,
    operations: [{ op: 'move', targets: [before.placementId], position: { x: 920, y: 580 } }],
    patch: { changes: [{ placementId: before.placementId, index: 2, before, after: { ...before, position: { x: 920, y: 580 } } }] }, protected: [], ...overrides }),
  { messageId: 'canvas-edit:r:digest', role: 'tool', tool: { name: 'aimo_canvas_edit', status: 'succeeded', toolCallId: 'edit-call' } });
}

test('AI applied edits wait for the saved snapshot, add one undo step without saving, and preserve moved positions', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!), applied = canvasEditToolMessage(before, 'applied');
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 1, payload: applied } as any);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined, 'the area has not arrived yet');
  f.changeStored(current => ({ ...current, revision: 1, placements: current.placements.map(value => value.placementId === before.placementId ? { ...value, position: { x: 920, y: 580 } } : value) }));
  await f.c.refreshCanvas();
  const entry = historyFor(f.c).peek('a', 'undo')!; assert.equal(entry.label, 'AI 编辑：Move this card');
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false, 'Cloud already saved it');
  assert.ok(f.c.rowUserPlaced(f.c.active!).has(before.placementId));
  const projected = projectRowPlacements(f.c.active!, f.c.state.runs, [], f.c.rowUserPlaced(f.c.active!), new Map(), run => f.c.messagesFor(run), f.c.state.artifacts);
  assert.deepEqual(projected.find(value => value.placementId === before.placementId)!.position, { x: 920, y: 580 });
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 2, payload: applied } as any);
  assert.equal(historyFor(f.c).peek('a', 'undo'), entry);
  const { stepCanvasHistory } = await import('../src/design-canvas/canvas-history.js');
  await stepCanvasHistory(f.c, 'a', 'undo');
  assert.deepEqual(f.c.active!.placements.find(value => value.placementId === before.placementId), before);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined, 'deduplicated to one step');
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1, 'undo saves as an ordinary human edit');
  await stepCanvasHistory(f.c, 'a', 'redo');
  assert.deepEqual(f.c.active!.placements.find(value => value.placementId === before.placementId)!.position, { x: 920, y: 580 });
});

test('AI applied messages require matching after state and area/run/conversation ownership', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!);
  f.c.state.areas = [{ ...f.c.active!, revision: 1 }];
  const emit = (payload: Message, sequence: number, conversationId = 'one') => f.c.acceptConversationEvent({ type: 'message.completed', conversationId, runId: 'r', sequence, payload } as any);
  emit(canvasEditToolMessage(before, 'applied'), 1);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined, 'after does not match');
  const matching = { ...f.c.active!, placements: f.c.active!.placements.map(value => value.placementId === before.placementId ? { ...value, position: { x: 920, y: 580 } } : value) };
  f.c.state.areas = [matching];
  emit({ ...canvasEditToolMessage(before, 'applied'), messageId: 'canvas-edit:r:wrong-thread' }, 1, 'two');
  emit({ ...canvasEditToolMessage(before, 'applied', { areaId: 'other' }), messageId: 'canvas-edit:r:other-area' }, 2);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined);
  emit({ ...canvasEditToolMessage(before, 'applied'), messageId: 'canvas-edit:r:matching' }, 3);
  assert.equal(historyFor(f.c).peek('a', 'undo')?.label, 'AI 编辑：Move this card');
});

test('AI suggested edits apply through human saves, deduplicate clicks, and undo as one step', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!), suggestion = canvasEditToolMessage(before);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [suggestion] } as Conversation);
  const proposal = f.c.canvasEditProposals('a')[0]!; assert.ok(proposal);
  assert.deepEqual(f.c.active!.placements[2], before); assert.equal(historyFor(f.c).peek('a', 'undo'), undefined);
  await Promise.all([f.c.applyCanvasEditProposal('a', proposal), f.c.applyCanvasEditProposal('a', proposal)]);
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1);
  assert.equal(f.c.canvasEditProposals('a').length, 0);
  const save = f.requests.find(value => value.operation === 'updateCanvasTaskArea')!;
  assert.equal(save.body.author, undefined, 'normal API request supplies human provenance, not the tool author');
  assert.equal(save.body.expectedRevision, 0);
  assert.equal(historyFor(f.c).peek('a', 'undo')?.label, 'AI 建议：Move this card');
  const { stepCanvasHistory } = await import('../src/design-canvas/canvas-history.js'); await stepCanvasHistory(f.c, 'a', 'undo');
  assert.deepEqual(f.c.active!.placements[2], before);
});

test('one applied group message undoes its frame and every member together', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements), group = { ...placement('group:ai', 'group:ai', 'group'), resourceRef: { kind: 'group' as const, resourceId: 'group:ai', label: 'Comparison' } };
  const members = before.slice(1), changes = [...members.map((value, index) => ({ placementId: value.placementId, index: index + 1, before: value, after: { ...value, parentPlacementId: group.placementId } })),
    { placementId: group.placementId, index: before.length, after: group }];
  const applied = canvasEditToolMessage(before[2]!, 'applied', { operations: [{ op: 'group', targets: members.map(value => value.placementId), title: 'Comparison' }], patch: { changes } });
  assert.ok(canvasEditMessage(applied), 'the group wire fixture must pass placement validation');
  f.changeStored(current => ({ ...current, revision: 1, placements: [before[0]!, ...members.map(value => ({ ...value, parentPlacementId: group.placementId })), group] }));
  await f.c.refreshCanvas();
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 1, payload: applied } as any);
  assert.equal(historyFor(f.c).peek('a', 'undo')?.edit.kind, 'patch');
  assert.equal(f.c.arrangementAuthor('a', group.placementId), 'agent', 'the canvas edit message supplies group authorship without a composition');
  const { stepCanvasHistory } = await import('../src/design-canvas/canvas-history.js'); await stepCanvasHistory(f.c, 'a', 'undo');
  assert.deepEqual(f.c.active!.placements, before); assert.equal(historyFor(f.c).peek('a', 'undo'), undefined);
  assert.equal(f.c.arrangementAuthor('a', group.placementId), 'human', 'undo removes the AI group');
});

test('a suggested group applied by a person keeps human authorship', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements), group = { ...placement('group:proposal', 'group:proposal', 'group'), resourceRef: { kind: 'group' as const, resourceId: 'group:proposal', label: 'Comparison' } };
  const changes = [...before.slice(1).map((value, index) => ({ placementId: value.placementId, index: index + 1, before: value, after: { ...value, parentPlacementId: group.placementId } })), { placementId: group.placementId, index: before.length, after: group }];
  const suggested = canvasEditToolMessage(before[2]!, 'suggested', { operations: [{ op: 'group', targets: before.slice(1).map(p => p.placementId), title: 'Comparison' }], patch: { changes } });
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [suggested] } as Conversation);
  await f.c.applyCanvasEditProposal('a', f.c.canvasEditProposals('a')[0]!);
  assert.equal(f.c.arrangementAuthor('a', group.placementId), 'human');
});

test('stale and queued AI proposals cannot overwrite later human changes; ignore stays local', async t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!), suggestion = canvasEditToolMessage(before);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [suggestion] } as Conversation);
  const proposal = f.c.canvasEditProposals('a')[0]!;
  const human = f.c.edit('a', current => ({ ...current, placements: current.placements.map(value => value.placementId === before.placementId ? { ...value, resourceRef: { ...value.resourceRef, label: 'Human title' } } : value) }));
  const pending = f.c.applyCanvasEditProposal('a', proposal);
  await human; await assert.rejects(pending, /内容已改变/);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined);
  await assert.rejects(f.c.applyCanvasEditProposal('a', proposal), /内容已改变/);
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1);
  const count = f.requests.length; f.c.dismissCanvasEditProposal(proposal.messageId);
  assert.equal(f.c.canvasEditProposals('a').length, 0); assert.equal(f.requests.length, count);
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose());
  restored.state.areas = [f.c.active!]; restored.state.runs = f.c.state.runs;
  restored.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [suggestion] } as Conversation);
  assert.equal(restored.canvasEditProposals('a').length, 0, 'ignore survives browser-controller recreation');
});

test('AI proposal slot renders apply/ignore, stale state and read-only controls', t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!), suggestion = canvasEditToolMessage(before);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [suggestion] } as Conversation);
  const view = workspace(t, f.c);
  let rendered = view.render();
  assert.equal(rendered.find(node => node.type === CanvasAuthorChip && node.props.label === 'AI 建议编辑 · 待确认').length, 1);
  assert.equal(rendered.find(node => node.type === 'button' && node.props.children === '应用')[0]!.props.disabled, false);
  const conversation = f.c.state.conversationViews!.one!;
  f.c.state.conversationViews = { one: { ...conversation, frozen: true } };
  assert.equal(view.render().find(node => node.type === 'button' && node.props.children === '应用')[0]!.props.disabled, true);
  f.c.state.conversationViews = { one: conversation };
  f.c.active!.placements[2] = { ...before, resourceRef: { ...before.resourceRef, label: 'Changed' } };
  rendered = view.render();
  assert.equal(rendered.find(node => node.type === 'button' && node.props.children === '应用')[0]!.props.disabled, true);
  assert.equal(rendered.find(node => node.props.role === 'status' && node.props.children === '内容已改变，请重新查看。').length, 1);
  rendered.find(node => node.type === 'button' && node.props.children === '忽略')[0]!.props.onClick();
  assert.equal(view.render().find(node => node.props.className === 'row-canvas-edit-proposal').length, 0);
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
});

test('historical applied messages do not reconstruct undo history after a refresh', t => {
  const f = fixture(t), before = structuredClone(f.c.active!.placements[2]!), applied = canvasEditToolMessage(before, 'applied');
  assert.ok(canvasEditMessage(applied));
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [applied] } as Conversation);
  assert.equal(historyFor(f.c).peek('a', 'undo'), undefined);
  assert.equal(f.c.canvasEditProposals('a').length, 0);
});

function fixture(t: TestContext) {
  const values = new Map<string, string>(), old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  t.after(() => old ? Object.defineProperty(globalThis, 'localStorage', old) : Reflect.deleteProperty(globalThis, 'localStorage'));
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, expiresAt: '2099-01-01T00:00:00Z', csrfToken: 'token' } as AuthSession;
  const c = new DesignCanvasController(api, 'p', 'b'); t.after(() => c.dispose());
  let stored = area([placement('intent', 'r'), placement('intent2', 'r2'), placement('card-a', 'a', 'artifact')]);
  const runs = new Map([['r', run('r')], ['r2', run('r2', { conversationId: 'two', phase: 'terminal', outcome: 'succeeded' })]]);
  const conversations = new Map<string, Message[]>();
  const requests: Array<{ operation: string; body: any; params: any }> = [];
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    requests.push({ operation, body: structuredClone(options?.body), params: options?.params });
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'getProject') return { projectId: 'p', name: 'P', settings: { approvalMode: 'ask', revision: 0 } } as T;
    if (operation === 'listDesignWorkflows') return { workflows: [] } as T;
    if (operation === 'getWorkerModels') return { models: [] } as T;
    if (operation === 'getCanvasTaskArea') return structuredClone(stored) as T;
    if (operation === 'getWorkingSet') return { conversationId: options.params.id, revision: 0, entries: [] } as T;
    if (operation === 'updateCanvasTaskArea') { const { expectedRevision, expectedBoardRevision, ...fields } = options.body; stored = { ...stored, ...fields, revision: stored.revision + 1 }; return structuredClone(stored) as T; }
    if (operation === 'decideTaskAction') return { runId: options.params.id, conversationId: 'one' } as T;
    if (operation === 'publishAnchor') return { artifactId: 'confirmed-anchor', version: 1 } as T;
    if (operation === 'submitRun') return { runId: 'r', conversationId: options.params.id } as T;
    if (operation === 'getConversation') return { conversationId: options.params.id, projectId: 'p', eventCursor: conversations.get(options.params.id)?.length ?? 0, messages: structuredClone(conversations.get(options.params.id) ?? []), runtime: 'durable-1' } as T;
    if (operation === 'submitCanvasVisualAction') {
      const action = options.body as CanvasVisualAction;
      if (action.intent.intent === '/aimo/rearrange-row') return { area: structuredClone(stored), receipt: { runId: action.intent.previousRunId, conversationId: action.conversationId } } as T;
      const next = run('next', { conversationId: action.conversationId, frozenInput: action.intent }); runs.set('next', next);
      stored = { ...stored, discussionRefs: [...new Set([...stored.discussionRefs, next.conversationId])], runRefs: [...stored.runRefs, 'next'], placements: [...stored.placements, placement('next', 'next')] };
      return { area: structuredClone(stored), receipt: { runId: next.runId, conversationId: next.conversationId } } as T;
    }
    if (operation === 'createConversation') return { conversationId: 'new-direction', projectId: 'p', messages: [] } as T;
    if (operation === 'getRun') return structuredClone(runs.get(options.params.id)) as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [structuredClone(stored)] } as T;
    if (operation === 'listArtifacts') return { artifacts: [artifact('a')] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error(operation);
  };
  c.state.areas = [stored]; c.state.activeAreaId = 'a'; c.state.runs = [...runs.values()]; c.state.artifacts = [artifact('a')];
  return { c, requests, runs, conversations, stored: () => structuredClone(stored), changeStored: (mutate: (area: CanvasTaskArea) => CanvasTaskArea) => { stored = mutate(structuredClone(stored)); } };
}

test('addresses use intent code points, object titles, delivered anchor heads and the current-turn fallback', () => {
  const r = run('r', { frozenInput: { ...run('r').frozenInput, intent: '😀'.repeat(25) } }), a = area([placement('intent', 'r'), placement('card-a', 'a', 'artifact')]);
  assert.equal(dockAddress(a, ['intent'], [r], [], []), '😀'.repeat(24));
  assert.equal(dockAddress(a, ['card-a'], [r], [artifact('a', 'Facade')], []), 'Facade');
  assert.equal(dockAddress(a, [], [r], [], []), '当前轮');
  assert.equal(selectedTurn(a, ['card-a'], [r], [artifact('a')], [])?.runId, 'r');
  assert.equal(referenceTitle(reference(), [artifact('a', 'a')]), '图片 · 上传于 16:42');
  assert.equal(referenceTitle(reference(), []), '引用');
});

test('opaque filenames never appear in card titles or reference chips', () => {
  for (const name of ['a'.repeat(24) + '.jpg', 'a'.repeat(24) + '.anchor.json', 'A'.repeat(32), '01234567-89ab-cdef-0123-456789abcdef.png', 'artifact-id']) assert.ok(opaqueArtifactName(name, 'artifact-id'));
  for (const name of ['Facade.jpg', 'a'.repeat(23) + '.png', 'a'.repeat(24) + '-drawing.png']) assert.equal(opaqueArtifactName(name, 'artifact-id'), false);
  assert.equal(humanArtifactTitle(artifact('id', 'f'.repeat(32) + '.jpg')), '图片 · 上传于 16:42');
  assert.equal(humanArtifactTitle({ ...artifact('id', 'id'), mediaType: 'application/pdf' }), '文件 · 上传于 16:42');
});

test('reference drafts round-trip by conversation, including groups and order; new turns are empty', t => {
  const f = fixture(t), refs = [reference()]; f.c.active!.draft.references = refs;
  f.c.selectThread('a', 'two'); assert.deepEqual(f.c.active!.draft.references, []);
  f.c.active!.draft.references = [reference('other')]; f.c.selectThread('a', 'one'); assert.deepEqual(f.c.active!.draft.references, refs);
  f.c.selectThread('a', 'two'); assert.equal(f.c.active!.draft.references[0]?.artifactRef.artifactId, 'other');
  const drafts = new TurnReferenceDrafts(); drafts.save('one', refs, [{ groupId: 'g', memberIds: ['card-a'], referenceKeys: ['a'] }], ['card-a']);
  const restored = drafts.restore('one'); restored.references.length = 0;
  assert.equal(drafts.restore('one').references.length, 1); assert.equal(drafts.restore('one').groups[0]?.groupId, 'g');
  assert.deepEqual(drafts.restore('new'), { references: [], groups: [], order: [] }); drafts.clear('one'); assert.deepEqual(drafts.restore('one').references, []);
});

test('all nonterminal phases interject in the same channel; terminal phases continue with previousRunId', async t => {
  for (const phase of ['accepted', 'running', 'waiting_input', 'cancelling', 'interrupted', 'recovery_required'] as const) assert.equal(turnSendKind(run('r', { phase })), 'interjection');
  assert.equal(turnSendKind(run('r', { phase: 'terminal' })), 'continuation'); assert.equal(turnSendKind(undefined), 'new');
  const f = fixture(t); await f.c.reference('card-a'); await f.c.submit('East facade too');
  const input = f.requests.find(value => value.operation === 'submitRun')!;
  assert.equal(input.params.id, 'one'); assert.deepEqual((input.body as RunIntent).inputArtifactRefs, [{ artifactId: 'a', version: 1 }]);
  assert.equal(f.requests.some(value => value.operation === 'createConversation' || value.operation === 'submitCanvasVisualAction'), false);
  assert.equal(f.c.active!.placements.filter(value => value.resourceRef.kind === 'task').length, 2);
  assert.equal(f.c.interjectionsFor(run('r'))[0]?.text, 'East facade too'); assert.deepEqual(f.c.active!.draft.references, []);
  f.runs.set('r', run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: [{ artifactId: 'a', version: 1 }] })); f.c.state.runs = [...f.runs.values()];
  await f.c.submit('Now the roof'); const continuation = f.requests.find(value => value.operation === 'submitCanvasVisualAction')!.body as CanvasVisualAction;
  assert.equal(continuation.intent.previousRunId, 'r'); assert.equal(continuation.conversationId, 'one'); assert.deepEqual(continuation.intent.inputArtifactRefs, [{ artifactId: 'a', version: 1 }]);
});

test('an explicit new direction starts with an empty draft and never carries previousRunId', async t => {
  const f = fixture(t); await f.c.reference('card-a'); await f.c.submitParallel('A new direction');
  const action = f.requests.find(value => value.operation === 'submitCanvasVisualAction')!.body as CanvasVisualAction;
  assert.equal(action.conversationId, 'new-direction'); assert.equal(action.intent.previousRunId, undefined); assert.deepEqual(action.intent.inputArtifactRefs, []);
  f.c.selectThread('a', 'one'); assert.equal(f.c.active!.draft.references.length, 1);
});

test('eight internal states map to exactly five human states, including accepted queueing', () => {
  const states: RunState[] = ['idle', 'running', 'waiting', 'completed', 'blocked', 'failed', 'cancelled', 'attention'];
  assert.deepEqual(states.map(turnStatusLabel), ['排队', '进行中', '等待你', '已结束', '待核验', '已结束', '已结束', '待核验']);
  assert.equal(new Set(states.map(turnStatusLabel)).size, 5); assert.equal(runStatus(run('r', { phase: 'accepted' })).label, '排队');
});

test('rows place continuations below the full row, branches right and outputs beside intent; user geometry survives', () => {
  const r = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }] }), next = run('r2', { continuationOfRunId: 'r' }), branch = run('branch', { conversationId: 'two', lineage: { mode: 'fork', sourceRunId: 'r', sourceConversationId: 'one', boundaryEntryId: null } });
  const a = area([placement('intent', 'r', 'task', 100, 200), placement('card-a', 'a', 'artifact'), placement('intent2', 'r2', 'task'), placement('fork', 'branch', 'task')]); a.runRefs = ['r', 'r2', 'branch'];
  const frozen = structuredClone(a), shown = projectRowPlacements(a, [r, next, branch], [], new Set(['intent']), new Map([['card-a', 520]]));
  assert.deepEqual(shown.find(value => value.placementId === 'card-a')!.position, { x: 470, y: 200 });
  assert.deepEqual(shown.find(value => value.placementId === 'intent2')!.position, { x: 100, y: 780 });
  // The branch takes a new column past the source row's reserved primary width (row-collision D1).
  assert.equal(shown.find(value => value.placementId === 'fork')!.position.x, 470 + 750 + 30);
  assert.deepEqual(a, frozen);
  const manual = projectRowPlacements(a, [r, next, branch], [], new Set(a.placements.map(value => value.placementId)));
  assert.deepEqual(manual, a.placements);
});

test('shared display height is the natural maximum capped at 520 and never writes placement', () => {
  let seed = 18;
  for (let index = 0; index < 500; index++) {
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0; const first = 140 + seed % 700;
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0; const second = 140 + seed % 700;
    const stored = new Map([['a', 210], ['b', 250]]), before = [...stored];
    const result = sharedOutputHeights([{ ids: ['a', 'b'] }], stored, { a: first, b: second });
    assert.equal(result.get('a'), Math.min(520, Math.max(first, second))); assert.equal(result.get('a'), result.get('b')); assert.deepEqual([...stored], before);
  }
});

test('declared output slots survive partial delivery, then materialize at their original coordinates; failures explain why', () => {
  const box = { x: 10, y: 30, width: 340, height: 250 }, r = run('r'), delivery = rowDelivery(r, [deliveryMessage('expected: 3\n\n', { role: 'tool' })]);
  const empty = rowSlots(r, box, 0, delivery), partial = rowSlots(r, box, 1, delivery);
  assert.equal(empty.length, 3); assert.deepEqual(partial.map(value => value.position), empty.slice(1).map(value => value.position));
  assert.deepEqual(rowSlots({ ...r, phase: 'terminal', outcome: 'succeeded' }, box, 3, delivery), []);
  const failed = rowSlots({ ...r, phase: 'terminal', outcome: 'failed', error: { message: 'Disconnected' } as Run['error'] }, box, 1, delivery);
  assert.equal(failed.length, 2); assert.ok(failed.every(value => value.title === '未产出 · Disconnected'));
  assert.equal(rowSlots(r, box, 0, rowDelivery(r)).length, 1);
  const missing = rowSlots({ ...r, phase: 'terminal', outcome: 'succeeded' }, box, 0, rowDelivery(r));
  assert.equal(missing[0]?.kind, 'failed'); assert.match(missing[0]!.title, /没有交付成果/);
});

test('frozen text intent and Cloud declarations create static text; incidental summary always stays a note', () => {
  const r = run('r', { phase: 'terminal', outcome: 'succeeded', frozenInput: { ...run('r').frozenInput, intent: '描述一下这个建筑的构建' } });
  const delivery = rowDelivery(r, [deliveryMessage('deliverable: text\nexpected: 1\n\n# The conclusion\nDetails')]);
  assert.equal(delivery.requestedText, true); assert.equal(delivery.summary, '# The conclusion\nDetails');
  const projected = rowDelivery(r, [deliveryMessage('deliverable: text\nexpected: 2\n\nOfficial full text', { role: 'tool', tool: { name: 'aimo_delivery', status: 'succeeded' } as Message['tool'] }), message('Extra assistant chat')]);
  assert.equal(projected.summary, 'Official full text'); assert.equal(projected.expectedCount, 2);
  const slot = rowSlots(r, { x: 0, y: 0, width: 340, height: 250 }, 0, delivery)[0]!;
  assert.equal(slot.kind, 'text'); assert.equal(conclusionFirstLine(delivery.summary), 'The conclusion'); assert.equal(conclusionFirstLine('a'.repeat(70)).length, 60);
  const html = renderToStaticMarkup(h(TextResult, { text: '<script>bad()</script>\n# A title' }));
  assert.doesNotMatch(html, /<script|<iframe/); assert.match(html, /&lt;script/);
  assert.equal(rowDelivery(run('r', { phase: 'terminal' }), [message('A short explanation')]).requestedText, false);
});

test('cached composition gives primary two-column width, comparison adjacency and note exclusion; missing specs default', () => {
  const refs = ['a', 'b', 'c', 'd'].map(artifactId => ({ artifactId, version: 1 }));
  const r = run('r', { deliverableRefs: refs });
  const messages = [compositionMessage({ primary: [refs[1]], supporting: [refs[0]], notes: [refs[3]], compare: [{ artifactRefs: [refs[2], refs[0]], view: 'front' }] })];
  const a = area([placement('intent', 'r'), ...refs.map(ref => placement(`card-${ref.artifactId}`, ref.artifactId, 'artifact'))]); a.runRefs = ['r'];
  const composed = composedOutputs(r, refs.map(ref => ({ ref, placementId: `card-${ref.artifactId}` })), messages);
  assert.deepEqual(composed.map(value => value.placementId), ['card-b', 'card-c', 'card-a', 'card-d']); assert.equal(composed[1]!.compareGroup, 0);
  const shown = projectRowPlacements(a, [r], [], new Set(['intent']), new Map(), () => messages);
  assert.equal(shown.find(value => value.placementId === 'card-b')!.width, 750); assert.equal(shown.find(value => value.placementId === 'card-c')!.position.x, 1150);
  assert.equal(rowComposition(run('r')), undefined); assert.equal(composedOutputs(run('r'), [{ ref: refs[0]!, placementId: 'a' }])[0]!.role, 'supporting');
  assert.equal(projectRowPlacements(a, [r], [], new Set(['intent', 'card-b']), new Map(), () => messages).find(value => value.placementId === 'card-b')!.width, 340);
});

test('dock has two rows, human reference titles, and no host, progress, tasks, advice, cancellation or parallel controls', t => {
  const f = fixture(t); f.c.active!.draft.references = [reference()]; setDockAnchorSelection(f.c, 'a', ['intent']);
  const html = renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active!, activeRun: run('r') }));
  assert.match(html, /对着：Make a facade/); assert.match(html, /a.png/); assert.match(html, /aria-label="插话"/);
  assert.doesNotMatch(html, /刷新宿主|宿主快照|执行进度|复核义务|任务列表|获取操作建议|并行发送|取消执行|aimo-dock-suggestions|aimo-dock-history-toggle/);
  assert.equal((html.match(/aimo-dock-address-row/g) ?? []).length, 1); assert.equal((html.match(/aimo-dock-input-row/g) ?? []).length, 1);
});

test('host snapshot controls move to device content and executions move to the current intent status', t => {
  const f = fixture(t);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 0, runtime: 'durable-1', messages: [] } as unknown as Conversation);
  f.c.state.conversationViews!.one!.snapshot = { result: {} as any, observedAt: now };
  f.c.state.conversationViews!.one!.executions = { execution: { sequence: 1, progress: { executionId: 'execution', stage: 'running', elapsedMs: 12000, lastObservedAt: now, uiThread: 'busy' } } };
  const host = renderToStaticMarkup(h(HostSnapshotControls, { controller: f.c, conversationId: 'one' })); assert.match(host, /刷新宿主/); assert.match(host, /宿主快照更新时间/);
  const card = renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: run('r'), devices: [], decisions: [] }));
  assert.match(card, /12 s/); assert.match(card, /取消执行/); assert.match(card, /日志/); assert.doesNotMatch(card, /tokens|子任务|复核义务|刷新宿主/);
  const ended = renderToStaticMarkup(h(RunExecutionControls, { controller: f.c, run: run('old', { phase: 'terminal' }) })); assert.doesNotMatch(ended, /取消执行/);
});


test('generated default positions remain eligible after reload; manual positions and edits remain protected', async t => {
  const f = fixture(t), output = { ...placement('card-a', 'a', 'artifact', 370, 0), width: 360, height: 260 };
  f.c.state.areas = [area([placement('intent', 'r'), output])]; f.c.state.areas[0]!.runRefs = ['r'];
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('card-a'), false);
  f.c.active!.placements[1]!.position = { x: 12, y: 84 };
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('card-a'), false, 'geometry alone is not hand placement (row-collision D4)');
  // The persisted provenance protects a later move back onto an automatic slot too.
  await f.c.edit('a', current => ({ ...current, placements: current.placements.map(value => value.placementId === 'card-a' ? { ...value, position: { x: 370, y: 0 } } : value) }));
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('card-a'), true);
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose());
  restored.state.areas = [f.c.active!]; restored.state.runs = f.c.state.runs; restored.state.artifacts = f.c.state.artifacts;
  assert.equal(restored.rowUserPlaced(restored.state.areas[0]!).has('card-a'), true);
});


test('composition uses only the newest matching run message, validates references, and never reads Run.composition', () => {
  const r = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }, { artifactId: 'b', version: 1 }] });
  const first = compositionMessage(composition(['a']), { createdAt: '2026-10-14T16:41:00Z' });
  const latest = compositionMessage({ ...composition(['b']), projection: { anchor: 'section' } }, { messageId: 'new', createdAt: now });
  assert.equal(rowComposition(r, [latest, first])?.primary[0]?.artifactId, 'b', 'timestamp order wins over arrival order');
  assert.deepEqual(rowComposition(r, [first, latest])?.projection, { anchor: 'section' });
  const wrongRun = { ...latest, runId: 'other', createdAt: '2026-10-14T16:43:00Z' };
  const wrongTool = { ...latest, tool: { ...latest.tool!, name: 'other_tool' } };
  assert.equal(rowComposition(r, [first, wrongRun, wrongTool])?.primary[0]?.artifactId, 'a');
  assert.equal(rowComposition({ ...r, composition: composition(['a']) } as Run, []), undefined);
  for (const invalid of [null, [], {}, { ...composition(), extra: 'unknown' }, { ...composition(), primary: [{ artifactId: 'outside', version: 1 }] },
    { ...composition(), primary: [{ artifactId: 'a', version: 2 }] }, { ...composition(['a']), supporting: [{ artifactId: 'a', version: 1 }] },
    { ...composition(), compare: [{ artifactRefs: [{ artifactId: 'a', version: 1 }] }] }, { ...composition(), projection: { anchor: 'execute' } }]) {
    assert.equal(rowComposition(r, [first, compositionMessage(invalid, { createdAt: now })]), undefined, JSON.stringify(invalid));
  }
  assert.equal(rowComposition(r, [first, { ...latest, text: '{malformed' }]), undefined, 'do not resurrect a superseded valid declaration');
  assert.equal(rowComposition(r, [first, { ...latest, text: 'null' }]), undefined);
});

test('rearrange targets the original run via the existing action contract, coalesces clicks and preserves the draft', async t => {
  const f = fixture(t), gate = deferred(), target = f.runs.get('r2')!;
  target.deliverableRefs = [{ artifactId: 'a', version: 1 }];
  f.c.active!.draft = { intent: 'Keep typing', references: [reference()] };
  const before = structuredClone(f.c.active!.draft), beforeTasks = f.c.active!.runRefs.slice(), request = f.c.api.request.bind(f.c.api);
  let sent = 0, action!: CanvasVisualAction;
  f.c.api.request = async (operation, options) => {
    if (operation === 'submitCanvasVisualAction') {
      sent++; action = options!.body as CanvasVisualAction; await gate.promise;
    }
    return request(operation, options);
  };
  const first = f.c.rearrangeRow(target), second = f.c.rearrangeRow(target);
  assert.deepEqual(f.c.state.rearrangingRows, ['r2']);
  const html = renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: target, devices: [], decisions: [] }));
  assert.match(html, /disabled="" aria-busy="true"[^>]*>排布中…/);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(sent, 1);
  assertContract('CanvasVisualAction', action);
  assert.equal(action.intent.intent, '/aimo/rearrange-row'); assert.equal(action.intent.previousRunId, 'r2'); assert.equal(action.conversationId, 'two');
  assert.equal(action.expectedAreaRevision, f.c.active!.revision); assert.equal(action.expectedWorkingSetRevision, 0); assert.equal(action.intent.expectedBoardRevision, 0);
  assert.deepEqual(action.intent.inputArtifactRefs, []); assert.equal(f.c.threadOf('a'), 'one');
  f.conversations.set('two', [compositionMessage(composition(['a']), { runId: 'r2' })]); gate.resolve(); await Promise.all([first, second]);
  assert.deepEqual(f.c.state.rearrangingRows, []); assert.deepEqual(f.c.active!.draft, before); assert.deepEqual(f.c.active!.runRefs, beforeTasks);
  assert.equal(f.requests.some(value => value.operation === 'submitRun' || value.operation === 'createConversation' || value.operation === 'updateCanvasTaskArea'), false);
  assert.equal(rowComposition(target, f.c.messagesFor(target))?.primary[0]?.artifactId, 'a');
  assert.match(renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: target, devices: [], decisions: [] })), /AI 已排布/);
});

test('a composition event redraws rows and an older snapshot cannot roll it back', t => {
  const f = fixture(t), r = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }] }); f.c.state.runs = [r];
  const initial = compositionMessage(composition(), { createdAt: '2026-10-14T16:41:00Z' });
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [initial] } as Conversation);
  const before = f.c.state.rowEpoch!;
  const latest = compositionMessage(composition(['a']));
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 2, payload: latest } as any);
  assert.ok(f.c.state.rowEpoch! > before); assert.equal(rowComposition(r, f.c.messagesFor(r))?.primary[0]?.artifactId, 'a');
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [initial] } as Conversation);
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 1, payload: initial } as any);
  assert.equal(rowComposition(r, f.c.messagesFor(r))?.primary[0]?.artifactId, 'a');
  const a = area([placement('intent', 'r'), placement('card-a', 'a', 'artifact')]);
  assert.equal(projectRowPlacements(a, [r], [], new Set(['intent']), new Map(), value => f.c.messagesFor(value))[1]!.width, 750);
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 3, payload: { ...latest, text: 'broken' } } as any);
  assert.equal(projectRowPlacements(a, [r], [], new Set(['intent']), new Map(), value => f.c.messagesFor(value))[1]!.width, 340);
});

test('unavailable rearrangement falls back locally; ordinary request failures stay visible and release the button', async t => {
  for (const [status, code, fallback] of [[404, 'route_not_found', true], [501, 'not_implemented', true], [403, 'forbidden', false], [409, 'canvas_area_stale', false], [0, 'network_unavailable', false], [404, 'run_not_found', false]] as const) {
    const f = fixture(t), request = f.c.api.request.bind(f.c.api); let local = 0;
    t.mock.method(f.c as any, 'rearrangeRowLocally', async () => { local++; });
    f.c.api.request = async (operation, options) => {
      if (operation === 'submitCanvasVisualAction') throw new ApiFailure(status, { code, message: code, category: 'conflict', retryPolicy: 'never', traceId: 'test' });
      return request(operation, options);
    };
    if (fallback) await f.c.rearrangeRow(f.runs.get('r')!);
    else await assert.rejects(f.c.rearrangeRow(f.runs.get('r')!), new RegExp(code));
    assert.equal(local, fallback ? 1 : 0); assert.deepEqual(f.c.state.rearrangingRows, []);
  }
});

test('a requested written answer gets its own result beside images; composition JSON never becomes the conclusion', () => {
  const r = run('r', { phase: 'terminal', outcome: 'succeeded', frozenInput: { ...run('r').frozenInput, intent: '描述一下这个建筑的构建难度' } });
  const messages = [deliveryMessage('deliverable: text\n\n# Full answer\nDetails'), compositionMessage(composition())];
  const delivery = rowDelivery(r, messages), task = { x: 0, y: 0, width: 340, height: 250 };
  assert.equal(conclusionFirstLine(delivery.summary), 'Full answer');
  const slots = rowSlots(r, task, 1, delivery, []);
  assert.equal(slots[0]?.kind, 'text'); assert.equal(slots[0]?.position.x, 760); assert.equal(slots[0]?.text, '# Full answer\nDetails');
  assert.deepEqual(rowSlots({ ...r, deliverableRefs: [{ artifactId: 'answer', version: 1 }] }, task, 1, delivery, [{ ...artifact('answer', 'answer.md'), mediaType: 'text/markdown' }]), [], 'a delivered text file already occupies the row');
  assert.equal(rowDelivery(r, [compositionMessage(composition())]).summary, '');
});

test('reference chips reject artifact, placement and resource IDs in labels and accessible names', t => {
  const f = fixture(t), ref = reference('opaque-artifact'), card = placement(ref.cardId, 'opaque-resource', 'resource');
  f.c.state.artifacts = [artifact('opaque-artifact', 'a'.repeat(32) + '.png')];
  f.c.active!.placements.push(card); f.c.active!.draft.references = [ref];
  f.c.state.resources = [{ resourceId: 'opaque-resource', title: 'opaque-resource', artifactRef: ref.artifactRef } as any];
  for (const label of [ref.cardId, ref.artifactRef.artifactId, 'opaque-resource']) {
    ref.label = label;
    const html = renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active! }));
    assert.match(html, /图片 · 上传于 16:42/); assert.doesNotMatch(html, /opaque-artifact|opaque-resource|aaaaaaaa/);
  }
});


/** Exercise the real workspace projection using the repository's hook-driver approach, without a browser. */
function workspace(t: TestContext, controller: DesignCanvasController) {
  for (const [key, value] of Object.entries({ location: { href: 'https://aimo.test/projects/p/canvas' }, window: { innerWidth: 1200, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, requestAnimationFrame: () => 0 })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0;
  const dispatcher = {
    useState(initial: any) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], (value: any) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef(initial: any) { return slots[cursor++] ??= { current: initial }; },
    useEffect() { cursor++; }, useLayoutEffect() { cursor++; },
    useMemo(factory: () => unknown, deps: unknown[]) { const index = cursor++; if (!slots[index] || deps.some((value, i) => !Object.is(value, slots[index].deps[i]))) slots[index] = { deps, value: factory() }; return slots[index].value; },
    useCallback(callback: unknown, deps: unknown[]) { return dispatcher.useMemo(() => callback, deps); },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { cursor++; return snapshot(); },
  };
  const find = (tree: React.ReactNode, predicate: (value: React.ReactElement<any>) => boolean): React.ReactElement<any>[] => Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child) ? [child] : []), ...find((child.props as any).children, predicate)]);
  return { render() {
    cursor = 0; const previous = internals.H;
    try {
      internals.H = dispatcher; const tree = Workspace({ controller });
      const flow = find(tree, node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!;
      return { tree, nodes: flow.props.nodes as Array<{ id: string; width: number; position: { x: number; y: number }; data: any }>, find: (predicate: (value: React.ReactElement<any>) => boolean) => find(tree, predicate) };
    } finally { internals.H = previous; }
  } };
}

test('the status bar toggles the workspace storyboard and choosing an area closes it through the normal navigator', t => {
  const f = fixture(t), other = { ...area(), areaId: 'other', title: 'Other area', runRefs: [], discussionRefs: [], placements: [] };
  f.c.state.areas = [...f.c.state.areas, other];
  const view = workspace(t, f.c);
  const status = () => view.render().find(node => node.type === StatusBar)[0]!;
  assert.equal(status().props.storyboardOpen, false);
  status().props.onToggleStoryboard();
  assert.equal(status().props.storyboardOpen, true);
  const storyboard = () => view.render().find(node => node.type === Storyboard)[0]!;
  storyboard().props.onClose(); assert.equal(status().props.storyboardOpen, false);
  status().props.onToggleStoryboard();
  const navigate = t.mock.method(f.c, 'selectArea', (id: string) => { f.c.state.activeAreaId = id; });
  storyboard().props.onSelect('other');
  assert.deepEqual(navigate.mock.calls[0]!.arguments, ['other']);
  assert.equal(f.c.active!.areaId, 'other'); assert.equal(status().props.storyboardOpen, false);
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
});

test('workspace redraws primary/supporting widths from message updates; the written result is a text card, not a conclusion on the intent card', t => {
  const f = fixture(t), refs = ['a', 'b'].map(artifactId => ({ artifactId, version: 1 }));
  const r = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: refs, frozenInput: { ...run('r').frozenInput, intent: '描述构建难度并给出示意图' } });
  f.c.state.runs = [r]; f.c.state.artifacts = [artifact('a'), artifact('b')];
  const a = area([placement('intent', 'r'), { ...placement('card-a', 'a', 'artifact', 370), width: 360, height: 260 }, { ...placement('card-b', 'b', 'artifact', 760), width: 360, height: 260 }]); a.runRefs = ['r']; f.c.state.areas = [a];
  const written = deliveryMessage('deliverable: text\n\nThe structure needs staged bracing.\nFull details follow.');
  const first = compositionMessage({ ...composition(['a']), supporting: [refs[1]] });
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [written, first] } as Conversation);
  const view = workspace(t, f.c); let rendered = view.render();
  assert.equal(rendered.nodes.find(value => value.id === 'card-a')!.width, 750);
  assert.equal(rendered.nodes.find(value => value.id === 'card-b')!.position.x, 1150);
  const text = rendered.nodes.find(value => value.id.startsWith('row-slot:'))! as typeof rendered.nodes[number] & { className?: string };
  assert.equal(text.data.body.type, TextResultCard); assert.match(text.data.body.props.text, /Full details follow/);
  assert.equal(text.data.title, 'The structure needs staged bracing.', 'the first line is the text card header');
  // D16 3.2: a text result is a white card with a tertiary edge, never a tinted note.
  assert.notEqual(text.data.kind, 'note'); assert.match(text.className!, /row-text-card/);
  assert.doesNotMatch(`${text.className} ${renderToStaticMarkup(text.data.body)}`, /tertiary-container|kind-note/);
  assert.match(renderToStaticMarkup(text.data.body), /row-text-expand/);
  assert.equal(rendered.find(node => typeof node.type === 'function' && node.type.name === 'StitchAgentManager').length, 0);
  // D16 5: no lone log button on the canvas; the log is a section of the panel opened from the top bar.
  assert.equal(rendered.find(node => node.props.className === 'row-log-entry').length, 0);
  const task = rendered.nodes.find(value => value.id === 'intent')!.data.actions.find((element: any) => element.type === TaskCardBody);
  const html = renderToStaticMarkup(task); assert.doesNotMatch(html, /结论：/); assert.doesNotMatch(html, /tokens|参考了 .*条经验|task-card-packages/);
  assert.equal(rendered.nodes.find(value => value.id === 'intent')!.data.actions.length, 1, 'outputs, log and ⋯ live inside the card body');
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 2, payload: compositionMessage({ ...composition(['b']), supporting: [refs[0]] }) } as any);
  rendered = view.render(); assert.equal(rendered.nodes.find(value => value.id === 'card-b')!.width, 750); assert.equal(rendered.nodes.find(value => value.id === 'card-a')!.width, 360);
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', runId: 'r', sequence: 3, payload: { ...first, text: '{bad' } } as any);
  rendered = view.render(); assert.equal(rendered.nodes.find(value => value.id === 'card-b')!.width, 360);
  assert.equal(a.placements.find(value => value.placementId === 'card-a')!.width, 360, 'display width never writes placement');
});

test('a completed row with only an incidental text file retains a missing slot and attaches the note', t => {
  const f = fixture(t), r = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: [{ artifactId: 'a', version: 1 }] });
  f.c.state.runs = [r]; f.c.state.artifacts = [{ ...artifact('a', 'Explanation.md'), mediaType: 'text/markdown' }];
  const a = area([placement('intent', 'r'), { ...placement('card-a', 'a', 'artifact', 370), width: 360, height: 260 }]); a.runRefs = ['r']; f.c.state.areas = [a];
  const rendered = workspace(t, f.c).render();
  assert.equal(rendered.nodes.some(value => value.id === 'card-a'), false);
  const slot = rendered.nodes.find(value => value.id.startsWith('row-slot:'))!; assert.ok(slot);
  // Incidental notes fold into one "n notes" strip (D16 3.2).
  assert.equal(slot.data.rowNotes.type, RowNotes); assert.equal(slot.data.rowNotes.props.notes[0].type.name, 'ArtifactText');
  assert.match(renderToStaticMarkup(h(RowNotes, { notes: [h('p', { key: 'n' }, 'n')] })), /1 条说明/);
});


test('group and document chips also reject identities instead of displaying them as titles', () => {
  const group = placement('internal-group', 'internal-resource', 'group'); group.resourceRef.label = 'internal-resource';
  const a = area([group]); const r = reference('artifact'); a.draft.references = [r];
  const chips = referenceChips(a, [{ groupId: 'internal-group', memberIds: [], referenceKeys: [JSON.stringify(['artifact', 1, 'page-1'])], resourceIds: ['internal-resource'] }]);
  assert.equal(chips.length, 1); assert.equal(chips[0]!.kind, 'group');
  assert.doesNotMatch((chips[0] as { label: string }).label, /internal-/);
  assert.equal(referenceDocumentTitle({ entryId: 'entry', label: 'document-id', target: { kind: 'host_selector', documentId: 'document-id' } } as any), '文档');
  assert.equal(referenceDocumentTitle({ entryId: 'entry', label: 'Facade.3dm', target: {} } as any), 'Facade.3dm');
});


test('turning an annotation into an interjection freezes its exact page and version and never sends a run', async t => {
  const f = fixture(t); const oldFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'), oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document'); let focused = 0;
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (callback: () => void) => callback() });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ focus: () => { focused++; } }) } });
  t.after(() => { oldFrame ? Object.defineProperty(globalThis, 'requestAnimationFrame', oldFrame) : Reflect.deleteProperty(globalThis, 'requestAnimationFrame'); oldDocument ? Object.defineProperty(globalThis, 'document', oldDocument) : Reflect.deleteProperty(globalThis, 'document'); });
  const mark = { annotationId: 'mark-ai', author: { kind: 'agent', runId: 'r', toolCallId: 'call' }, artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-2', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', position: { x: .3, y: .4 }, color: ANNOTATION_COLOR, text: 'Check this corner' } as const;
  const board = { boardId: 'b', projectId: 'p', revision: 0, name: 'Board', cards: [], annotations: [mark], updatedAt: now };
  f.c.state.board = board;
  const request = f.c.api.request.bind(f.c.api);
  f.c.api.request = async <T>(operation: any, options?: any): Promise<T> => operation === 'getBoard' ? structuredClone(board) as T : request<T>(operation, options);
  f.c.selectThread('a', 'two');
  await prefillMarkInterjection(f.c, 'a', 'card-a', mark);
  assert.equal(f.c.threadOf('a'), 'one'); assert.equal(f.c.active!.draft.intent, mark.text);
  assert.equal(f.c.active!.draft.references[0]?.pageId, 'page-2'); assert.deepEqual(f.c.active!.draft.references[0]?.artifactRef, mark.artifactRef);
  assert.equal(focused, 1); assert.equal(f.requests.some(value => /submit|createConversation/.test(value.operation)), false);
  assert.deepEqual(f.c.state.board!.annotations, [mark]);
  await assert.rejects(prefillMarkInterjection(f.c, 'a', 'card-a', { ...mark, text: 'changed' }), /标注已改变/);
});


const authorMessage = (name: string, value: unknown, patch: Partial<Message> = {}) => message(JSON.stringify(value), { messageId: 'authored', role: 'tool', tool: { name, status: 'succeeded', toolCallId: 'call' }, ...patch });
const suggestedDecision = () => ({ proposalId: 'proposal', runId: 'r', projectId: 'p', author: { kind: 'agent', runId: 'r', toolCallId: 'call', at: now }, status: 'suggested',
  suggestion: { kind: 'decide', runId: 'r', actionId: 'action', decision: { expectedRevision: 2, clientRequestId: 'agent-call', answers: [{ questionId: 'q', kind: 'choice', optionId: 'yes' }] } } });
function decisionHooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const state: any[] = []; let cursor = 0;
  return { render() {
    cursor = 0; const before = internals.H;
    internals.H = { useState(initial: any) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial; return [state[index], (value: any) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }]; }, useEffect() {}, useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); } };
    try { return render(); } finally { internals.H = before; }
  } };
}
const elements = (tree: React.ReactNode): React.ReactElement<any>[] => Children.toArray(tree).flatMap(child => isValidElement(child) ? [child as React.ReactElement<any>, ...elements((child.props as any).children)] : []);

test('annotation receipts supply author provenance without modifying the board DTO or occupying result slots', t => {
  const f = fixture(t), mark = { annotationId: 'ordinary-id', artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, kind: 'text', position: { x: .2, y: .3 }, text: 'A spatial explanation', color: ANNOTATION_COLOR } as const;
  f.c.state.board = { boardId: 'b', projectId: 'p', revision: 1, cards: [], annotations: [mark], updatedAt: now, name: 'Board' };
  const view = workspace(t, f.c), before = view.render().nodes.map(value => ({ id: value.id, position: value.position, width: value.width }));
  assert.equal(f.c.annotationAuthor(mark), 'human', 'colour is not authorship');
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [authorMessage('aimo_annotation', { boardId: 'b', annotationIds: ['ordinary-id'], author: { kind: 'agent', runId: 'r', toolCallId: 'call' } })] } as Conversation);
  assert.equal(f.c.annotationAuthor(mark), 'agent');
  const after = view.render(); assert.deepEqual(after.nodes.map(value => ({ id: value.id, position: value.position, width: value.width })), before, 'notes stay in the existing overlay');
  assert.equal(after.nodes.find(value => value.id === 'card-a')!.data.markAuthor(mark), 'agent');
  assert.equal('author' in f.c.state.board!.annotations[0]!, false, 'the canonical annotation stays unchanged');
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 2, messages: [authorMessage('aimo_annotation', { boardId: 'another-board', annotationIds: ['ordinary-id'], author: { kind: 'agent' } })] } as Conversation);
  assert.equal(f.c.annotationAuthor(mark), 'human');
});

test('ask suggestions are inert until one click and confirmation uses the human decision endpoint exactly once', async t => {
  const f = fixture(t), record = suggestedDecision(), gate = deferred(), request = f.c.api.request.bind(f.c.api);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [authorMessage('aimo_decision', record)] } as Conversation);
  let decisions = 0;
  f.c.api.request = async (operation, options) => {
    if (operation === 'decideTaskAction') { decisions++; await gate.promise; }
    return request(operation, options);
  };
  const decision = canvasDecisions(f.runs.get('r')!, f.c.messagesFor(f.runs.get('r')!))[0]!;
  const view = decisionHooks(() => CanvasDecisionView({ controller: f.c, decision }));
  let tree = view.render(); const chip = elements(tree).find(value => value.type === CanvasAuthorChip)!;
  assert.match(renderToStaticMarkup(tree), /AI 建议 · 待确认/); assert.match(renderToStaticMarkup(tree), /is-proposed/); assert.equal(decisions, 0);
  chip.props.onConfirm(); chip.props.onConfirm(); await new Promise(resolve => setImmediate(resolve)); assert.equal(decisions, 1);
  tree = view.render(); assert.equal(elements(tree).find(value => value.type === CanvasAuthorChip)!.props.busy, true);
  f.conversations.set('one', [authorMessage('aimo_decision', { ...record, status: 'applied', result: { author: { kind: 'human', principalId: 'owner' } } })]);
  gate.resolve(); await new Promise(resolve => setImmediate(resolve)); await f.c.flush(); await new Promise(resolve => setImmediate(resolve));
  const sent = f.requests.find(value => value.operation === 'decideTaskAction')!;
  assert.deepEqual(sent.params, { id: 'r', actionId: 'action' }); assert.equal(sent.body.expectedRevision, 2); assert.deepEqual(sent.body.answers, record.suggestion.decision.answers);
  assertContract('TaskActionDecision', sent.body); assert.notEqual(sent.body.clientRequestId, 'agent-call', 'the human confirmation has its own identity');
  const applied = canvasDecisions(f.runs.get('r')!, f.c.messagesFor(f.runs.get('r')!))[0]!;
  assert.equal(applied.status, 'applied'); assert.equal(applied.author, 'human');
  assert.doesNotMatch(renderToStaticMarkup(h(CanvasDecisionView, { controller: f.c, decision: applied })), /待确认/);
});

test('yolo effects render an AI decision label without dispatching anything from rendering', t => {
  const f = fixture(t), r = f.runs.get('r')!;
  const applied = authorMessage('aimo_decision', { status: 'applied', kind: 'decide', runId: 'r', inputRequestId: 'action', answers: [{ questionId: 'q', kind: 'choice', optionId: 'yes' }], author: { kind: 'agent', runId: 'r' } });
  const decision = canvasDecisions(r, [applied])[0]!;
  const html = renderToStaticMarkup(h(CanvasDecisionView, { controller: f.c, decision }));
  assert.match(html, /canvas-author-chip is-agent[^>]*>AI</); assert.match(html, /决定/); assert.doesNotMatch(html, /待确认/); assert.equal(f.requests.length, 0);
  assert.deepEqual(canvasDecisions(r, [authorMessage('aimo_decision', { ...suggestedDecision(), suggestion: { kind: 'decide' } })]), []);
  assert.equal(rowDelivery(r, [applied]).summary, '', 'decision metadata is not a written result');
});

test('anchor suggestions confirm through the existing human publishAnchor operation', async t => {
  const f = fixture(t), ref = { artifactId: 'anchor-d13', version: 1 };
  const anchor = { schemaVersion: 'aimo/anchor-entity/v1', anchorId: 'anchor', title: 'Count', kind: 'metric', target: { type: 'rhino.objectCount', query: { visible: true } }, constraint: null,
    state: { status: 'unverified', value: null, unit: null, observedAt: null, sourceRunId: null, sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [], error: null }, projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'agent', runId: 'r', toolCallId: 'call', at: now }] };
  const target = { ...artifact(ref.artifactId, 'Count.anchor.json'), mediaType: 'application/vnd.aimo.anchor+json', kind: 'json', size: JSON.stringify(anchor).length } as Artifact;
  f.c.state.artifacts.push(target); t.mock.method(f.c, 'previewUrl', async () => '/anchor-content'); t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(anchor)));
  const record = { ...suggestedDecision(), suggestion: { kind: 'confirm_anchor', artifactRef: ref } };
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [authorMessage('aimo_decision', record)] } as Conversation);
  f.conversations.set('one', [authorMessage('aimo_decision', { ...record, status: 'applied', result: { author: { kind: 'human' } } })]);
  await f.c.confirmCanvasDecision(canvasDecisions(f.runs.get('r')!, f.c.messagesFor(f.runs.get('r')!))[0]!);
  const sent = f.requests.find(value => value.operation === 'publishAnchor')!;
  assert.deepEqual(sent.body.parentAnchorRef, ref); assert.deepEqual(JSON.parse(sent.body.content).target, anchor.target); assert.deepEqual(JSON.parse(sent.body.content).constraint, null);
  assertContract('AnchorPublishRequest', sent.body);
});

test('author-chip snapshots share one component for human, AI and pending suggestion states', () => {
  assert.deepEqual([
    renderToStaticMarkup(h(CanvasAuthorChip, { author: 'human' })),
    renderToStaticMarkup(h(CanvasAuthorChip, { author: 'agent' })),
    renderToStaticMarkup(h(CanvasAuthorChip, { author: 'agent', pending: true, onConfirm() {} })),
  ], [
    '<span class="canvas-author-chip is-human" data-author="human">人</span>',
    '<span class="canvas-author-chip is-agent" data-author="agent">AI</span>',
    '<button class="canvas-author-chip is-agent is-proposed" data-author="agent" type="button" aria-busy="false">AI 建议 · 待确认</button>',
  ]);
});


test('an applied AI answer can be changed through the same TaskActionView without starting a continuation', async t => {
  const f = fixture(t), r = run('r', { phase: 'terminal', outcome: 'succeeded', taskActions: [{ actionId: 'action', runId: 'r', revision: 3, kind: 'input', status: 'resolved', blocking: false, title: 'Choose a facade', reason: '', questions: [{ questionId: 'q', kind: 'choice', prompt: 'Pick', required: true, options: [{ optionId: 'yes', label: 'Keep' }, { optionId: 'no', label: 'Change' }] }], artifactRefs: [], targets: [] }] });
  f.runs.set('r', r); f.c.state.runs = [...f.runs.values()];
  const decision = canvasDecisions(r, [authorMessage('aimo_decision', { status: 'applied', kind: 'decide', runId: 'r', inputRequestId: 'action', answers: [{ questionId: 'q', kind: 'choice', optionId: 'yes' }], author: { kind: 'agent' } })])[0]!;
  const view = decisionHooks(() => CanvasDecisionView({ controller: f.c, decision }));
  elements(view.render()).find(value => value.type === 'button' && value.props.children === '更改决定')!.props.onClick();
  const form = elements(view.render()).find(value => value.type === TaskActionView)!;
  assert.equal(form.props.override, true);
  const input = decisionHooks(() => TaskActionView(form.props));
  elements(input.render()).find(value => typeof value.props.onClick === 'function' && value.props.children === 'Change')!.props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  const sent = f.requests.find(value => value.operation === 'decideTaskAction')!;
  assert.equal(sent.body.expectedRevision, 3); assert.deepEqual(sent.body.answers, [{ questionId: 'q', kind: 'choice', optionId: 'no' }]);
  assert.equal(f.requests.some(value => value.operation === 'submitRun' || value.operation === 'submitCanvasVisualAction' || value.operation === 'createConversation'), false);
});

test('frozen suggestions cannot be confirmed and stale proposals never dispatch a write', async t => {
  const f = fixture(t), r = f.runs.get('r')!, record = suggestedDecision();
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, frozen: true, messages: [authorMessage('aimo_decision', record)] } as Conversation);
  const decision = canvasDecisions(r, f.c.messagesFor(r))[0]!;
  assert.match(renderToStaticMarkup(h(CanvasDecisionView, { controller: f.c, decision })), /type="button" disabled=""/);
  await assert.rejects(f.c.confirmCanvasDecision(decision), /冻结/); assert.equal(f.requests.length, 0);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 2, frozen: false, messages: [authorMessage('aimo_decision', { ...record, status: 'applied' })] } as Conversation);
  await assert.rejects(f.c.confirmCanvasDecision(decision), /建议已改变/); assert.equal(f.requests.length, 0);
});


test('a human override supersedes the proposed answer and stays out of the pending-confirmation UI', t => {
  const f = fixture(t), value = { ...suggestedDecision(), status: 'overridden', result: { author: { kind: 'human', principalId: 'owner' }, answers: [{ questionId: 'q', kind: 'choice', optionId: 'no' }] } };
  const decision = canvasDecisions(f.runs.get('r')!, [authorMessage('aimo_decision', value)])[0]!;
  assert.equal(decision.status, 'overridden'); assert.equal(decision.author, 'human');
  assert.deepEqual(decision.kind === 'decide' ? decision.answers : [], value.result.answers);
  const html = renderToStaticMarkup(h(CanvasDecisionView, { controller: f.c, decision }));
  assert.match(html, /canvas-author-chip is-human/); assert.doesNotMatch(html, /AI 建议|待确认|更改决定/);
});

test('default continuation references are visible before sending and persisted with the selected ancestor in one edit', async t => {
  const f = fixture(t), source = { ...f.runs.get('r')!, phase: 'terminal' as const, outcome: 'succeeded' as const, deliverableRefs: [{ artifactId: 'a', version: 1 }] };
  f.runs.set('r', source); f.c.state.runs = [...f.runs.values()];
  f.c.prepareTurnDraft('a');
  assert.equal(referenceChips(f.c.active!, []).length, 1);
  let draft: CanvasTaskArea['draft'] | undefined;
  const original = f.c.api.request.bind(f.c.api);
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'updateCanvasTaskArea') draft = structuredClone(options.body.draft);
    if (operation === 'submitCanvasVisualAction') {
      assert.deepEqual(draft?.references.map(card => card.artifactRef), options.body.intent.inputArtifactRefs);
      assert.equal(draft?.taskInput?.runId, options.body.intent.previousRunId);
      assert.equal(draft?.taskInput?.runId, 'r');
    }
    return original(operation, options);
  };
  await f.c.submit('Continue this facade');
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1, 'clearing local references needs no second network edit');
  assert.deepEqual(f.c.active!.draft.references, []);
});

test('same-conversation rounds isolate text and references across background refresh and continue the selected older round', async t => {
  const f = fixture(t);
  for (const id of ['r', 'r2']) f.runs.set(id, { ...f.runs.get(id)!, conversationId: 'one', phase: 'terminal', outcome: 'succeeded' });
  f.c.state.runs = [...f.runs.values()];
  f.c.selectThread('a', 'one', 'r'); f.c.setTurnIntent('a', 'First draft'); f.c.active!.draft.references = [reference('a')];
  f.c.selectThread('a', 'one', 'r2'); assert.equal(f.c.active!.draft.intent, ''); assert.deepEqual(f.c.active!.draft.references, []);
  f.c.setTurnIntent('a', 'Second draft'); f.c.active!.draft.references = [reference('second')];
  await f.c.refreshRuns(); assert.equal(f.c.active!.draft.intent, 'Second draft'); assert.equal(f.c.active!.draft.references[0]?.artifactRef.artifactId, 'second');
  f.c.selectThread('a', 'one', 'r'); assert.equal(f.c.active!.draft.intent, 'First draft'); assert.equal(f.c.active!.draft.references[0]?.artifactRef.artifactId, 'a');
  await f.c.submit('Continue selected');
  assert.equal(f.requests.find(value => value.operation === 'submitCanvasVisualAction')?.body.intent.previousRunId, 'r');
  f.c.selectThread('a', 'one', 'r2'); assert.equal(f.c.active!.draft.intent, 'Second draft');
  f.c.selectThread('a', 'one', 'r'); assert.deepEqual(f.c.active!.draft.references, []);
});

test('failed admission restores references, intent and ancestor in the persisted draft', async t => {
  const f = fixture(t), before = { intent: 'Keep draft', references: [reference('a')], preference: 'auto' as const };
  f.c.active!.draft = structuredClone(before);
  f.c.state.runs = f.c.state.runs.map(value => ({ ...value, phase: 'terminal' }));
  const request = f.c.api.request.bind(f.c.api);
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'submitCanvasVisualAction') throw new ApiFailure(409, { code: 'canvas_inputs_changed', category: 'conflict', message: 'changed', retryPolicy: 'never', traceId: 'test' });
    return request(operation, options);
  };
  await assert.rejects(f.c.submit('Rejected'));
  assert.deepEqual(f.c.active!.draft, before);
  assert.deepEqual(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').at(-1)?.body.draft, before);
});

test('an interjection receipt that starts a new run registers its row and persists the ancestor', async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api);
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'submitRun') {
      assert.equal(options.body.previousRunId, 'r');
      const next = run('raced', { frozenInput: options.body }); f.runs.set('raced', next);
      f.conversations.set('one', [message('Race input', { role: 'user', runId: 'raced' })]);
      return { runId: 'raced', conversationId: 'one' } as any;
    }
    return request(operation, options);
  };
  await f.c.submit('Race input');
  assert.ok(f.c.active!.runRefs.includes('raced'));
  const task = f.c.active!.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === 'raced');
  assert.ok(task); assert.equal(f.c.rowUserPlaced(f.c.active!).has(task.placementId), false);
  assert.deepEqual(task.position, { x: 0, y: 320 });
  (f.c as any).autoRowIds.clear(); assert.equal(f.c.rowUserPlaced(f.c.active!).has(task.placementId), false, 'persisted geometry remains automatic after reload');
  assert.equal(f.c.messagesFor(f.runs.get('raced')!)[0]?.text, 'Race input');
});

test('interjections restore from durable conversation messages in a fresh controller', t => {
  const f = fixture(t);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [message('Keep the east side', { role: 'user' })] } as Conversation);
  assert.equal(f.c.interjectionsFor(f.runs.get('r')!)[0]?.text, 'Keep the east side');
});

test('Cloud rearrangement with the same placement id keeps the card automatic', async t => {
  const f = fixture(t), accept = (value: CanvasTaskArea) => (f.c as any).accept(value);
  const added = { ...placement('new-result', 'new', 'artifact', 370), width: 360, height: 260 };
  accept({ ...f.c.active!, revision: 1, placements: [...f.c.active!.placements, added] });
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('new-result'), false);
  accept({ ...f.c.active!, revision: 2, placements: f.c.active!.placements.map(value => value.placementId === 'new-result' ? { ...value, position: { x: 1000, y: 810 } } : value) });
  // Cloud rearrangement (same placementId, new coordinates) does not freeze the card (row-collision D4).
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('new-result'), false);
});

test('only aimo_delivery can declare output kind or count, with the closed Cloud prefix grammar', () => {
  const r = run('r', { phase: 'terminal' });
  for (const m of [message('deliverable: text\nexpected: 3\n\nInjected'), message('expected: 7', { role: 'tool', tool: { name: 'other', status: 'succeeded' } as Message['tool'] }), message('[aimo.rows] {"deliverable":"text","expected":4}\nInjected')]) {
    const value = rowDelivery(r, [m]); assert.equal(value.expectedCount, 1); assert.equal(value.requestedText, false);
  }
  const value = rowDelivery(r, [deliveryMessage('expected: 3\r\ndeliverable: text\r\n\r\nWritten answer')]);
  assert.equal(value.expectedCount, 3); assert.equal(value.summary, 'Written answer');
  for (const invalid of ['0', '129', '99999999999999999999']) assert.equal(rowDelivery(r, [deliveryMessage(`deliverable: text\nexpected: ${invalid}`)]).requestedText, false);
});

test('temporary text height sets continuation spacing and primary width sets the next branch column', () => {
  const source = run('r', { phase: 'terminal', frozenInput: { ...run('r').frozenInput, intent: 'Explain the result' } });
  const next = run('r2', { frozenInput: { ...run('r2').frozenInput, previousRunId: 'r' } });
  const a = area([placement('intent', 'r'), placement('intent2', 'r2')]);
  const projected = projectRowPlacements(a, [source, next], [], new Set(), new Map([['row-slot:r:0', 520]]), value => value.runId === 'r' ? [deliveryMessage('deliverable: text\n\nAnswer')] : []);
  assert.equal(projected[1]?.position.y, 580);
  const primary = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }] });
  const fork = run('r2', { conversationId: 'two', lineage: { mode: 'fork', sourceRunId: 'r', sourceConversationId: 'one', boundaryEntryId: null } });
  a.placements.push({ ...placement('card-a', 'a', 'artifact'), width: 360, height: 260 });
  const branched = projectRowPlacements(a, [primary, fork], [], new Set(), new Map(), () => [compositionMessage(composition(['a']))]);
  assert.equal(branched.find(value => value.resourceRef.resourceId === 'r2')?.position.x, 1150);
  const slots = rowSlots(primary, { x: 0, y: 0, width: 340, height: 250 }, 1, { expectedCount: 2, requestedText: false, summary: '' }, [], [750]);
  assert.equal(slots[0]?.position.x, 1150);
});

test('incidental summary preserves expected missing slots and has no conclusion action', t => {
  const f = fixture(t), r = run('r', { phase: 'terminal', outcome: 'succeeded' });
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [deliveryMessage('deliverable: cards\nexpected: 2\n\nNo image yet')] } as Conversation);
  const slots = rowSlots(r, { x: 0, y: 0, width: 340, height: 250 }, 0, rowDelivery(r, f.c.messagesFor(r)));
  assert.deepEqual(slots.map(value => value.kind), ['failed', 'failed']);
  const html = renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: r, devices: [], decisions: [] }));
  assert.doesNotMatch(html, /结论：/);
  assert.doesNotMatch(renderToStaticMarkup(h(TextResult, { text: '[bad](javascript:alert(1))\n\n<img onerror="alert(1)" src="bad">\n\n**Safe**' })), /<img|href="javascript|<iframe/);
});

test('the bundled ELK worker computes real downward coordinates through the browser worker adapter', async t => {
  const { Worker: NodeWorker } = await import('node:worker_threads');
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url), workerPath = require.resolve('elkjs/lib/elk-worker.min.js');
  assert.match(readFileSync(new URL('../build.mjs', import.meta.url), 'utf8'), /elk-worker\.min\.js.*dist\/elk-layout-engine\.js/);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  class BrowserWorker {
    onmessage?: (event: { data: unknown }) => void;
    private worker: InstanceType<typeof NodeWorker>;
    constructor(url: string) {
      assert.equal(url, '/elk-layout-engine.js');
      this.worker = new NodeWorker(`const {parentPort} = require('node:worker_threads'); global.self = global; global.postMessage = data => parentPort.postMessage(data); parentPort.on('message', data => global.onmessage({data})); require(${JSON.stringify(workerPath)});`, { eval: true });
      this.worker.on('message', data => this.onmessage?.({ data }));
    }
    postMessage(data: unknown) { this.worker.postMessage(data); }
    terminate() { void this.worker.terminate(); }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: BrowserWorker });
  t.after(() => previous ? Object.defineProperty(globalThis, 'Worker', previous) : Reflect.deleteProperty(globalThis, 'Worker'));
  const { calculateLayout } = await import('../src/design-canvas/auto-layout.js');
  const positions = await calculateLayout([{ id: 'a', width: 340, height: 250 }, { id: 'b', width: 340, height: 250 }], [{ id: 'edge', source: 'a', target: 'b' }]);
  assert.ok(positions.find(value => value.id === 'b')!.y >= positions.find(value => value.id === 'a')!.y + 310);
});

test('returning to a round that finished in the background shows its default reference before send', t => {
  const f = fixture(t);
  f.c.selectThread('a', 'two');
  f.runs.set('r', { ...f.runs.get('r')!, phase: 'terminal', deliverableRefs: [{ artifactId: 'a', version: 1 }] });
  f.c.state.runs = [...f.runs.values()];
  f.c.selectThread('a', 'one', 'r');
  assert.deepEqual(f.c.active!.draft.references.map(value => value.artifactRef), [{ artifactId: 'a', version: 1 }]);
});

test('an existing requested text artifact does not create a phantom slot in the occupied branch bounds', () => {
  const source = run('r', { phase: 'terminal', deliverableRefs: [{ artifactId: 'a', version: 1 }], frozenInput: { ...run('r').frozenInput, intent: 'Write an explanation' } });
  const fork = run('r2', { conversationId: 'two', lineage: { mode: 'fork', sourceRunId: 'r', sourceConversationId: 'one', boundaryEntryId: null } });
  const a = area([placement('intent', 'r'), { ...placement('card-a', 'a', 'artifact'), width: 360 }, placement('fork', 'r2')]);
  const shown = projectRowPlacements(a, [source, fork], [], new Set(), new Map(), () => [deliveryMessage('deliverable: text\n\nExplanation')], [{ ...artifact('a', 'Explanation.md'), mediaType: 'text/markdown' }]);
  assert.equal(shown.find(value => value.placementId === 'fork')?.position.x, 340 + 30 + 750 + 30);
});

function arrangementFixture(t: TestContext, overview = false) {
  const f = fixture(t), refs = ['a', 'b'].map(artifactId => ({ artifactId, version: 1 }));
  const first = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: refs });
  const current = run('r2', { conversationId: 'one', continuationOfRunId: 'r', phase: overview ? 'terminal' : 'running', outcome: overview ? 'succeeded' : null });
  f.runs.set('r', first); f.runs.set('r2', current); f.c.state.runs = [first, current]; f.c.state.artifacts = [artifact('a'), artifact('b')];
  f.c.state.areas = [{ ...area([placement('intent', 'r'), { ...placement('card-a', 'a', 'artifact', 370), width: 360, height: 260 }, { ...placement('card-b', 'b', 'artifact', 760), width: 360, height: 260 }, placement('intent2', 'r2', 'task', 0, 320)]), adoptedRefs: [refs[0]!] }];
  f.changeStored(() => structuredClone(f.c.active!));
  let sequence = 0; const messages = new Map<string, Message>();
  const send = (extra: object, runId = 'r') => {
    sequence = Math.max(sequence, (f.c as any).rowMessageCursors.get('one') ?? 0);
    const sourceRefs = f.c.state.runs.find(run => run.runId === runId)?.deliverableRefs ?? [];
    const message = compositionMessage({ primary: [], supporting: sourceRefs, notes: [], compare: [], ...extra }, { runId, messageId: `composition:${runId}`, createdAt: new Date(Date.parse(now) + ++sequence * 1000).toISOString() });
    messages.set(runId, message); f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: sequence, messages: [...messages.values()] } as Conversation); return message;
  };
  return { ...f, refs, first, current, send };
}

test('D15 composition validates group ownership, titles, counts and closed overview/collapse shapes', () => {
  const refs = ['a', 'b', 'c', 'd'].map(artifactId => ({ artifactId, version: 1 })), r = run('r', { deliverableRefs: refs });
  const read = (extra: object) => rowComposition(r, [compositionMessage({ ...composition(), supporting: refs, ...extra })]);
  assert.ok(read({ groups: [{ title: 'Facade', members: refs.slice(0, 2), collapsed: true }], collapse: { rows: ['older'] }, areaOverview: { title: 'Study', turns: 3, adopted: [refs[0]] } }));
  for (const invalid of [
    { groups: [{ title: ' ', members: refs.slice(0, 2) }] },
    { groups: [{ title: 'One', members: refs.slice(0, 1) }] },
    { groups: [{ title: 'Foreign', members: [refs[0], { artifactId: 'foreign', version: 1 }] }] },
    { groups: [{ title: 'Duplicate', members: [refs[0], refs[0]] }] },
    { groups: [{ title: 'A', members: refs.slice(0, 2) }, { title: 'B', members: refs.slice(1, 3) }] },
    { groups: Array.from({ length: 3 }, () => ({ title: 'Too many', members: refs.slice(0, 2) })) },
    { groups: [{ title: 'A', members: refs.slice(0, 2), collapsed: 'yes' }] },
    { collapse: { rows: ['a', 'b', 'c', 'd'] } }, { collapse: { rows: ['a', 'a'] } }, { collapse: { rows: [], other: true } },
    { areaOverview: { title: 'Overview', turns: 0, adopted: [] } }, { areaOverview: { title: 'Overview', turns: 2, adopted: [], truth: 'invented' } },
  ]) assert.equal(read(invalid), undefined, JSON.stringify(invalid));
});

/** Service snapshot fixture: exact Cloud group representation, never a client group command. */
function savedArrangement(f: ReturnType<typeof arrangementFixture>, options: { group?: boolean; groupCollapsed?: boolean; rows?: string[]; overview?: string } = {}) {
  const saved = structuredClone(f.c.active!);
  if (options.group) {
    const members = saved.placements.filter(value => ['card-a', 'card-b'].includes(value.placementId));
    const x = Math.min(...members.map(value => value.position.x)) - 24, y = Math.min(...members.map(value => value.position.y)) - 48;
    const width = Math.max(...members.map(value => value.position.x + value.width)) + 24 - x;
    const height = Math.max(...members.map(value => value.position.y + value.height)) + 24 - y;
    for (const member of members) { member.parentPlacementId = 'group:cloud-digest'; member.position = { x: member.position.x - x, y: member.position.y - y }; }
    saved.placements.push({ placementId: 'group:cloud-digest', resourceRef: { kind: 'group', resourceId: 'group:cloud-digest', label: 'Saved group title' }, position: { x, y }, width, height, collapsed: options.groupCollapsed ?? false, locked: false });
  }
  for (const task of saved.placements) if (task.resourceRef.kind === 'task' && options.rows?.includes(task.resourceRef.resourceId)) task.collapsed = true;
  if (options.overview) { saved.title = options.overview; saved.collapsed = true; }
  saved.revision++; f.changeStored(() => saved); (f.c as any).accept(saved);
  return structuredClone(saved);
}

for (const mode of ['ask', 'yolo'] as const) test(`D15 composition recovery and rendering never submit area edits (${mode})`, async t => {
  const f = arrangementFixture(t, true); f.current.frozenInput.approvalMode = mode;
  const before = structuredClone(f.c.active!);
  f.send({ groups: [{ title: 'Proposed group', members: f.refs, collapsed: true }] });
  const message = f.send({ collapse: { rows: ['r'] }, areaOverview: { title: 'Proposed overview', turns: 2, adopted: [f.refs[0]] } }, 'r2');
  const writes: string[] = [], setItem = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (key, value) => { writes.push(key); setItem(key, value); };
  workspace(t, f.c).render();
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', sequence: 10, payload: message } as any);
  await f.c.refreshCanvas(); workspace(t, f.c).render();
  assert.deepEqual(f.c.active, before);
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea' || value.operation === 'submitCanvasVisualAction'), false);
  assert.equal(writes.some(key => key.includes('.arrangement.')), false);
  assert.equal(f.c.areaOverview('a')?.suggested, mode === 'ask' ? true : undefined);
});

test('D15 saved Cloud groups render their exact relative coordinates and derive authors from the complete member set', t => {
  const f = arrangementFixture(t); f.send({ groups: [{ title: 'A different message title', members: [...f.refs].reverse(), collapsed: true }] });
  const saved = savedArrangement(f, { group: true, groupCollapsed: true });
  const rendered = workspace(t, f.c).render(), group = rendered.nodes.find(value => value.id === 'group:cloud-digest')!;
  assert.equal(group.data.author, 'agent'); assert.equal(group.data.title, 'Saved group title'); assert.equal(group.data.group.collapsed, true);
  for (const id of ['card-a', 'card-b']) {
    const node = rendered.nodes.find(value => value.id === id)! as any, placement = saved.placements.find(value => value.placementId === id)!;
    assert.equal(node.parentId, 'group:cloud-digest'); assert.deepEqual(node.position, placement.position); assert.equal(node.hidden, true);
  }
  assert.deepEqual(group.position, saved.placements.find(value => value.placementId === group.id)!.position);
  assert.equal(arrangementAuthor(f.c, 'group:cloud-digest'), 'agent');
  f.c.active!.placements.push(placement('human-outer', 'human-outer', 'group'));
  f.c.active!.placements.find(value => value.placementId === 'group:cloud-digest')!.parentPlacementId = 'human-outer';
  assert.equal(arrangementAuthor(f.c, 'human-outer'), 'human', 'a human container around an AI group is not that group');
  f.c.active!.placements.find(value => value.placementId === 'card-b')!.resourceRef.version = 2;
  assert.equal(arrangementAuthor(f.c, 'group:cloud-digest'), 'human', 'artifact version is part of the exact set');
  f.c.active!.placements.find(value => value.placementId === 'card-b')!.resourceRef = { kind: 'resource', resourceId: 'resource-b' };
  f.c.state.resources = [{ resourceId: 'resource-b', artifactRef: f.refs[1] } as any];
  assert.equal(arrangementAuthor(f.c, 'group:cloud-digest'), 'agent', 'resource-backed placements use their saved artifact version');
  f.send({ groups: [] }); assert.equal(arrangementAuthor(f.c, 'group:cloud-digest'), 'human', 'old composition membership is not retained');
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
});

test('D15 saved row collapse renders a stage strip; replaying an old suggestion cannot undo a human expansion', async t => {
  const f = arrangementFixture(t, true); const message = f.send({ collapse: { rows: ['r'] } }, 'r2');
  savedArrangement(f, { rows: ['r'] });
  let rendered = workspace(t, f.c).render(); const strip = rendered.nodes.find(value => value.id === 'row-fold:r')!;
  assert.ok(strip); assert.equal(strip.data.author, 'agent'); assert.equal(strip.data.kindText, '2 张成果');
  assert.ok(rendered.nodes.filter(value => ['intent', 'card-a', 'card-b'].includes(value.id)).every(value => (value as any).hidden));
  const positions = f.c.active!.placements.map(value => [value.placementId, value.position]);
  await f.c.setRowCollapsed('a', 'r', false);
  const updates = f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length;
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', sequence: 10, payload: message } as any);
  await f.c.refreshCanvas(); rendered = workspace(t, f.c).render();
  assert.equal(rendered.nodes.some(value => value.id === 'row-fold:r'), false); assert.equal(arrangementAuthor(f.c, 'intent'), 'human');
  assert.equal(f.c.active!.placements.find(value => value.placementId === 'intent')!.collapsed, false);
  assert.deepEqual(f.c.active!.placements.map(value => [value.placementId, value.position]), positions);
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, updates);
  await f.c.setRowCollapsed('a', 'r', true); f.send({ collapse: { rows: [] } }, 'r2');
  assert.equal(f.c.foldedRows('a')[0]?.author, 'human', 'saved human folds do not need a composition suggestion');
});

test('D15 saved area authors use the composition run mode, and the overview title comes from the saved area', t => {
  const f = arrangementFixture(t, true); f.current.frozenInput.approvalMode = 'yolo'; f.c.state.projectSettings = { approvalMode: 'ask', revision: 1 };
  f.send({ areaOverview: { title: 'Model title', turns: 2, adopted: [f.refs[0]] } }, 'r2'); savedArrangement(f, { overview: 'Saved title' });
  assert.equal(arrangementAuthor(f.c, 'area'), 'agent'); assert.equal(f.c.areaOverview('a')?.title, 'Saved title');
  const summary = workspace(t, f.c).render().find(node => typeof node.type === 'function' && node.type.name === 'StageStripCard' && node.props.data.title === 'Saved title')[0]!;
  assert.match(renderToStaticMarkup(summary), /data-author="agent"/); assert.doesNotMatch(renderToStaticMarkup(summary), /待确认|Model title/);
  f.current.frozenInput.approvalMode = 'ask'; f.c.state.projectSettings.approvalMode = 'yolo';
  assert.equal(arrangementAuthor(f.c, 'area'), 'human', 'current project settings cannot rewrite the run approval mode');
  f.current.frozenInput.approvalMode = 'yolo'; f.send({}, 'r2');
  assert.equal(arrangementAuthor(f.c, 'area'), 'human', 'a default replacement does not retain the old overview provenance');
  assert.equal(f.c.areaOverview('a')?.title, 'Saved title');
});

test('D15 ask suggestion confirmation uses one ordinary title/collapsed edit; rendering never confirms it', async t => {
  const f = arrangementFixture(t, true); f.current.frozenInput.approvalMode = 'ask'; f.c.state.projectSettings = { approvalMode: 'yolo', revision: 1 };
  f.send({ areaOverview: { title: 'Confirmed study', turns: 2, adopted: [f.refs[0]] } }, 'r2');
  const rendered = workspace(t, f.c).render(), chip = rendered.find(node => node.type === CanvasAuthorChip && node.props.label === 'AI 建议折叠 · 待确认')[0]!;
  assert.ok(chip); assert.match(renderToStaticMarkup(chip), /AI 建议折叠 · 待确认/); assert.equal(f.c.active!.collapsed, false);
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
  chip.props.onConfirm(); await f.c.flush();
  const edits = f.requests.filter(value => value.operation === 'updateCanvasTaskArea'); assert.equal(edits.length, 1);
  assert.equal(edits[0]!.body.title, 'Confirmed study'); assert.equal(edits[0]!.body.collapsed, true);
  assert.equal(f.c.areaOverview('a')?.author, 'human');
  await f.c.setAreaCollapsed('a', false); const count = f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length;
  f.send({ areaOverview: { title: 'Old suggestion again', turns: 2, adopted: [f.refs[0]] } }, 'r2'); workspace(t, f.c).render();
  assert.equal(f.c.active!.collapsed, false); assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, count);
});

test('D15 stale overview suggestions are hidden: live/missing runs, wrong counts, partial/reordered adoption or a newer default', async t => {
  const f = arrangementFixture(t, true), proposal = { title: 'Overview', turns: 2, adopted: f.refs };
  f.c.active!.adoptedRefs = [...f.refs]; f.send({ areaOverview: proposal }); assert.ok(f.c.areaOverview('a'));
  for (const adopted of [[f.refs[0]!], [...f.refs].reverse(), [{ artifactId: 'outside', version: 1 }]]) {
    f.send({ areaOverview: { ...proposal, adopted } }); assert.equal(f.c.areaOverview('a'), undefined);
  }
  f.send({ areaOverview: { ...proposal, turns: 1 } }); assert.equal(f.c.areaOverview('a'), undefined);
  f.send({ areaOverview: proposal }); const key = f.c.areaOverview('a')!.key;
  f.current.phase = 'running'; assert.equal(f.c.areaOverview('a'), undefined); await assert.rejects(f.c.setAreaCollapsed('a', true, key));
  f.current.phase = 'terminal'; f.c.state.runs = [f.first]; assert.equal(f.c.areaOverview('a'), undefined);
  f.c.state.runs = [f.first, f.current]; f.send({}, 'r2'); assert.equal(f.c.areaOverview('a'), undefined, 'do not fall back to an older run’s suggestion');
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
});

test('D15 confirmation rechecks facts in the edit queue and rejects a replaced suggestion', async t => {
  const f = arrangementFixture(t, true); f.send({ areaOverview: { title: 'Ready', turns: 2, adopted: [f.refs[0]] } }, 'r2');
  const key = f.c.areaOverview('a')!.key;
  const pending = f.c.setAreaCollapsed('a', true, key); f.current.phase = 'running';
  await assert.rejects(pending); assert.equal(f.c.active!.collapsed, false);
  f.current.phase = 'terminal'; f.send({ areaOverview: { title: 'Changed', turns: 2, adopted: [f.refs[0]] } }, 'r2');
  await assert.rejects(f.c.setAreaCollapsed('a', true, key));
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
});

test('D15 legacy browser author/preference caches are ignored and no new arrangement cache is written', async t => {
  const f = arrangementFixture(t, true); f.send({ groups: [{ title: 'Group', members: f.refs }] }); f.send({ collapse: { rows: ['r'] } }, 'r2');
  savedArrangement(f, { group: true, rows: ['r'] });
  const key = 'aimo.canvas.action.owner.p.arrangement.a'; localStorage.setItem(key, JSON.stringify({ authors: { 'group:cloud-digest': 'human', intent: 'human' }, overrides: ['group:cloud-digest', 'intent', 'area'], foldedBy: {} }));
  const reads: string[] = [], writes: string[] = [], get = localStorage.getItem.bind(localStorage), set = localStorage.setItem.bind(localStorage);
  localStorage.getItem = name => { reads.push(name); return get(name); }; localStorage.setItem = (name, value) => { writes.push(name); set(name, value); };
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); Object.assign(restored.state, structuredClone(f.c.state));
  restored.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 20, messages: [...f.c.messagesFor(f.first), ...f.c.messagesFor(f.current)] } as Conversation);
  assert.equal(arrangementAuthor(restored, 'group:cloud-digest'), 'agent'); assert.equal(restored.foldedRows('a')[0]?.author, 'agent');
  await restored.setPlacementCollapsed('a', 'group:cloud-digest', false);
  assert.equal(reads.includes(key), false); assert.equal(writes.some(value => value.includes('.arrangement.')), false);
});

test('D15 explicit selection opens saved folds, while a live run reveals a saved overview without any write', async t => {
  const f = arrangementFixture(t, true); f.send({ collapse: { rows: ['r'] } }, 'r2'); savedArrangement(f, { rows: ['r'] });
  f.c.selectThread('a', 'one', 'r'); await f.c.flush();
  assert.equal(f.c.active!.placements.find(value => value.placementId === 'intent')!.collapsed, false);
  const edits = f.requests.filter(value => value.operation === 'updateCanvasTaskArea'); assert.equal(edits.length, 1);
  f.current.frozenInput.approvalMode = 'yolo'; f.send({ areaOverview: { title: 'Overview', turns: 2, adopted: [f.refs[0]] } }, 'r2'); savedArrangement(f, { overview: 'Saved overview' });
  assert.equal(f.c.areaCollapsed('a'), true); f.current.phase = 'running'; assert.equal(f.c.areaCollapsed('a'), false);
  const rendered = workspace(t, f.c).render();
  assert.equal(rendered.find(node => node.props.className === 'design-area-summary row-area-overview').length, 0);
  assert.equal(rendered.find(node => node.props.className === 'design-flow-content')[0]?.props['aria-hidden'], false);
  assert.equal(f.c.active!.collapsed, true, 'presentation does not alter the saved area');
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1);
});

test('D15 human grouping and undo keep the existing edit path without a client composition applier', async t => {
  const f = arrangementFixture(t); const id = await f.c.groupRowCards('a', ['card-a', 'card-b'], 'Human group');
  assert.equal(arrangementAuthor(f.c, id), 'human');
  const { stepCanvasHistory } = await import('../src/design-canvas/canvas-history.js'); await stepCanvasHistory(f.c, 'a', 'undo');
  assert.equal(f.c.active!.placements.some(value => value.placementId === id), false);
  f.send({ groups: [{ title: 'Suggestion', members: f.refs, collapsed: true }] }); workspace(t, f.c).render();
  assert.equal(f.c.active!.placements.some(value => value.resourceRef.kind === 'group'), false);
});

test('D15 saved grouped results retain continuation spacing in absolute coordinates', t => {
  const f = arrangementFixture(t);
  f.c.active!.placements = f.c.active!.placements.map(value => ({ ...value, position: { ...value.position, y: value.position.y + 500 } }));
  const saved = savedArrangement(f, { group: true }); const group = saved.placements.find(value => value.resourceRef.kind === 'group')!;
  const shown = projectRowPlacements(saved, f.c.state.runs, [], new Set(['intent']), new Map(), run => f.c.messagesFor(run));
  assert.equal(shown.find(value => value.placementId === 'intent2')?.position.y, group.position.y + group.height + 60);
});

test('D15 grouping queued behind a human card edit refuses to overwrite that edit', async t => {
  const f = arrangementFixture(t), gate = deferred(), request = f.c.api.request.bind(f.c.api);
  let waiting = true;
  f.c.api.request = async (operation: any, options?: any) => { if (operation === 'getBoard' && waiting) { waiting = false; await gate.promise; } return request(operation, options); };
  const hold = f.c.edit('a', area => area);
  await new Promise(resolve => setImmediate(resolve));
  const human = f.c.edit('a', area => ({ ...area, placements: area.placements.map(value => value.placementId === 'card-a' ? { ...value, resourceRef: { ...value.resourceRef, label: 'Human title' } } : value) }));
  const grouping = f.c.groupRowCards('a', ['card-a', 'card-b'], 'Queued group');
  const rejected = assert.rejects(grouping, /内容已改变/);
  gate.resolve(); await hold; await human; await rejected;
  assert.equal(f.c.active!.placements.find(value => value.placementId === 'card-a')?.resourceRef.label, 'Human title');
  assert.equal(f.c.active!.placements.some(value => value.resourceRef.kind === 'group'), false);
});

const receiptOf = (value: Run) => ({ runId: value.runId, conversationId: value.conversationId, phase: value.phase, outcome: value.outcome, acceptedAt: value.acceptedAt, revision: value.revision, eventCursor: value.eventCursor });
const networkLoss = () => new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'Response lost', retryPolicy: 'retry_same_request', traceId: 'network' });
const registrationConflict = () => new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area changed', retryPolicy: 'never', traceId: 'conflict' });
const pendingRow = () => JSON.parse(localStorage.getItem('aimo.canvas.action.owner.p') ?? 'null');

for (const acceptedBeforeLoss of [false, true]) test(`uncertain submission preserves its persisted snapshot and replays exactly after reload (accepted=${acceptedBeforeLoss})`, async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api);
  f.runs.set('r', { ...f.runs.get('r')!, phase: 'terminal', outcome: 'succeeded' }); f.c.state.runs = [...f.runs.values()];
  f.c.setTurnIntent('a', 'Composer draft'); const bodies: CanvasVisualAction[] = []; let result: any, accepted = 0;
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation !== 'submitCanvasVisualAction') return request(operation, options);
    bodies.push(structuredClone(options.body));
    if (bodies.length === 1 && !acceptedBeforeLoss) throw networkLoss();
    if (!result) { assert.equal(options.body.expectedAreaRevision, f.stored().revision); result = await request(operation, options); result.receipt = receiptOf(f.runs.get('next')!); accepted++; }
    if (bodies.length === 1) throw networkLoss();
    return result;
  };
  await assert.rejects(f.c.submit('Frozen request'));
  assert.equal(f.c.active!.draft.intent, 'Composer draft'); assert.equal(f.stored().draft.intent, 'Frozen request');
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length, 1);
  assert.equal(pendingRow().uncertain, true); assert.equal(pendingRow().action.expectedAreaRevision, bodies[0]!.expectedAreaRevision);
  await assert.rejects(f.c.edit('a', value => ({ ...value, title: 'Must wait' })), /回执/);
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.active!.draft.intent, 'Composer draft');
  await restored.submit('Frozen request');
  assert.deepEqual(bodies[1], bodies[0]); assert.equal(accepted, 1); assert.equal(pendingRow(), null);
  assert.equal(restored.selectedRunOf('a')?.runId, 'next');
});

test('a different intent reconciles the old request before persisting or dispatching a new one', async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api), events: string[] = []; let first = true;
  f.runs.set('r', { ...f.runs.get('r')!, phase: 'terminal', outcome: 'succeeded' }); f.c.state.runs = [...f.runs.values()];
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'updateCanvasTaskArea') events.push(`draft:${options.body.draft.intent}`);
    if (operation === 'submitCanvasVisualAction') { events.push(`dispatch:${options.body.intent.intent}`); if (first) { first = false; throw networkLoss(); } }
    if (operation === 'submitRun') events.push(`dispatch:${options.body.intent}`);
    return request(operation, options);
  };
  await assert.rejects(f.c.submit('First')); await f.c.submit('Second');
  assert.ok(events.indexOf('dispatch:First', events.indexOf('dispatch:First') + 1) < events.indexOf('draft:Second'));
  assert.equal(events.filter(value => value === 'draft:First').length, 1);
});

for (const status of [409, 403]) test(`an accepted interjection receipt survives registration ${status}, and reload retries only placement`, async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api); let dispatches = 0, fail = true;
  f.c.setTurnIntent('a', 'Interjection');
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'submitRun') { dispatches++; const r = run('race', { frozenInput: options.body }); f.runs.set('race', r); return receiptOf(r) as any; }
    if (operation === 'updateCanvasTaskArea' && options.body.runRefs.includes('race') && fail) throw status === 409 ? registrationConflict() : new ApiFailure(403, { code: 'project_forbidden', category: 'auth', message: 'Unavailable', retryPolicy: 'never', traceId: 'registration' });
    return request(operation, options);
  };
  await assert.rejects(f.c.submit('Interjection'));
  assert.equal(pendingRow().phase, 'register'); assert.equal(pendingRow().receipt.runId, 'race'); assert.equal(f.stored().runRefs.includes('race'), false);
  assert.equal(f.stored().draft.taskInput?.runId, 'r', 'the submission ancestor remains on the service until registration reads it');
  assert.equal(f.c.active!.draft.intent, ''); assert.deepEqual(f.c.active!.draft.references, []);
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.active!.draft.intent, ''); assert.equal(restored.active!.draft.taskInput, undefined);
  assert.equal(restored.pendingRowSubmission('a')?.phase, 'register');
  fail = false; await restored.retryRowSubmission();
  assert.equal(dispatches, 1); assert.equal(pendingRow(), null); assert.ok(f.stored().runRefs.includes('race'));
  assert.equal(f.stored().placements.filter(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === 'race').length, 1);
  assert.equal(f.runs.get('race')!.frozenInput.previousRunId, 'r'); assert.equal(restored.selectedRunOf('a')?.runId, 'race');
});

test('a consumed persisted draft stays empty after reload without a second server cleanup edit', async t => {
  const f = fixture(t); f.c.setTurnIntent('a', 'Keep the east facade'); await f.c.reference('card-a');
  const before = f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length;
  await f.c.submit('Keep the east facade');
  assert.equal(f.requests.filter(value => value.operation === 'updateCanvasTaskArea').length - before, 1);
  assert.equal(f.stored().draft.intent, 'Keep the east facade'); assert.equal(f.stored().draft.references.length, 1, 'the service snapshot is untouched by local consumption');
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.active!.draft.intent, ''); assert.equal(restored.active!.draft.taskInput, undefined); assert.deepEqual(restored.active!.draft.references, []);
  const journal = JSON.parse(localStorage.getItem('aimo.canvas.action.owner.p.turnDrafts.b')!);
  assert.ok(journal.drafts.some(([, value]: any) => value.consumed));
});

test('acceptance consumes only its own round while another round is selected, including after reload', async t => {
  const f = fixture(t), gate = deferred(), started = deferred(), request = f.c.api.request.bind(f.c.api);
  f.c.selectThread('a', 'two'); f.c.setTurnIntent('a', 'Other draft'); await f.c.reference('card-a'); f.c.selectThread('a', 'one'); f.c.setTurnIntent('a', 'Sent draft');
  f.c.api.request = async (operation: any, options?: any) => { if (operation === 'submitRun') { started.resolve(); await gate.promise; } return request(operation, options); };
  const submit = f.c.submit('Sent draft'); await started.promise; f.c.selectThread('a', 'two'); gate.resolve(); await submit;
  assert.equal(f.c.active!.draft.intent, 'Other draft'); assert.equal(f.c.active!.draft.references.length, 1); assert.equal(f.c.threadOf('a'), 'two');
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.threadOf('a'), 'two'); assert.equal(restored.active!.draft.intent, 'Other draft'); assert.equal(restored.active!.draft.references.length, 1);
  restored.selectThread('a', 'one'); assert.equal(restored.active!.draft.intent, ''); assert.deepEqual(restored.active!.draft.references, []);
});

test('ordinary node refreshes cannot undo receipt-driven turn selection', async t => {
  const f = fixture(t), selection = new TurnSelectionChanges();
  f.runs.set('r', { ...f.runs.get('r')!, phase: 'terminal', outcome: 'succeeded' }); f.c.state.runs = [...f.runs.values()];
  assert.equal(followSelectedTurn(f.c, f.c.active, ['intent'], selection), true);
  await f.c.submit('Continue'); assert.equal(f.c.selectedRunOf('a')?.runId, 'next'); assert.equal(f.c.state.followedTurn?.runId, 'next');
  await f.c.refreshRuns(); assert.equal(followSelectedTurn(f.c, f.c.active, ['intent'], selection), false);
  assert.equal(f.c.selectedRunOf('a')?.runId, 'next');
  followSelectedTurn(f.c, f.c.active, [], selection); followSelectedTurn(f.c, f.c.active, ['intent'], selection);
  assert.equal(f.c.selectedRunOf('a')?.runId, 'r', 'a genuinely new selection still addresses its round');
});

test('Cloud row-column geometry includes the true 750-wide primary and supporting bounds', () => {
  const boxes = [{ x: 0, y: 0, width: 340, height: 250 }, { x: 370, y: 0, width: 750, height: 260 }, { x: 1150, y: 0, width: 360, height: 260 }];
  assert.equal(nextRowColumn(boxes, 0), 1540); assert.equal(nextRowColumn(boxes, 2000), 2000); assert.equal(nextRowColumn([], 0), 0);
  const refs = ['a', 'b'].map(artifactId => ({ artifactId, version: 1 }));
  const source = run('r', { deliverableRefs: refs }), fork = run('r2', { conversationId: 'two', lineage: { mode: 'fork', sourceRunId: 'r', sourceConversationId: 'one', boundaryEntryId: null } });
  const value = area([placement('intent', 'r'), { ...placement('card-a', 'a', 'artifact'), width: 360 }, { ...placement('card-b', 'b', 'artifact'), width: 360 }, placement('fork', 'r2')]);
  assert.equal(projectRowPlacements(value, [source, fork], [], new Set(), new Map(), () => [compositionMessage({ ...composition(['a']), supporting: [refs[1]] })]).find(value => value.placementId === 'fork')?.position.x, 1540);
});

test('explicit default composition replaces the same message identity; remotely moved cards stay automatic', t => {
  const f = arrangementFixture(t, true), primary = compositionMessage({ ...composition(['a']), supporting: [f.refs[1]] }, { messageId: 'composition:r' });
  f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', sequence: 1, payload: primary } as any);
  (f.c as any).autoRowIds.add('card-a');
  (f.c as any).accept({ ...f.c.active!, revision: 1, placements: f.c.active!.placements.map(value => value.placementId === 'card-a' ? { ...value, position: { x: 2500, y: 700 }, width: 750 } : value) });
  assert.equal((f.c as any).autoRowIds.has('card-a'), true, 'a remote move is not a hand move');
  const fallback = { ...primary, text: JSON.stringify({ primary: [], supporting: f.refs, notes: [], compare: [] }) };
  for (const sequence of [2, 2, 3]) f.c.acceptConversationEvent({ type: 'message.completed', conversationId: 'one', sequence, payload: fallback } as any);
  assert.equal(f.c.messagesFor(f.first).length, 1); assert.equal(rowComposition(f.first, f.c.messagesFor(f.first))?.primary.length, 0);
  const shown = projectRowPlacements(f.c.active!, f.c.state.runs, [], f.c.rowUserPlaced(f.c.active!), new Map(), run => f.c.messagesFor(run));
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('card-a'), false);
  const task = shown.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === f.first.runId)!;
  assert.equal(shown.find(value => value.placementId === 'card-a')?.position.y, task.position.y, 'the row lays the card out again');
  assert.equal(shown.find(value => value.placementId === 'card-a')?.width, 360, 'no longer primary after the fallback composition');
});

test('candidate menu snapshots include a hover/focus trigger and placing a document does not join its working set', async t => {
  const f = fixture(t), timestamp = new Date().toISOString();
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: 'doc' };
  f.c.state.devices = [{ deviceId: 'device', displayName: 'Studio', connectionState: 'online', connectorVersion: '1', observedAt: timestamp, ownerPrincipalId: 'owner' }];
  f.c.state.targetLists = [{ deviceId: 'device', observedAt: timestamp, completeness: 'complete', targets: [{ target, displayName: 'Facade.3dm', availability: 'Ready', filePath: 'D:/Facade.3dm', observation: { state: 'available', observedAt: timestamp } }] }];
  const html = renderToStaticMarkup(h(TaskScope, { controller: f.c, areaId: 'a', activeRun: false, openRequest: 1 }));
  assert.match(html, /class="design-scope-candidate-row"/); assert.match(html, /class="design-scope-more" aria-label="文件操作"/);
  const { readFileSync } = await import('node:fs'), css = readFileSync(new URL('../public/design-canvas.css', import.meta.url), 'utf8');
  assert.match(css, /\.design-scope-candidate-row\s*\{[^}]*position:\s*relative/);
  assert.equal((css.match(/\.design-scope-candidate-row\s*\{/g) ?? []).length, 1, 'candidate positioning is declared once');
  assert.match(css, /\.design-scope-candidate-row:hover \.design-scope-more, \.design-scope-candidate-row:focus-within \.design-scope-more\s*\{\s*opacity:\s*1/);
  const before = [...f.c.active!.discussionRefs]; await f.c.addDocument(target, 'Facade.3dm', 'a');
  assert.deepEqual(f.c.active!.discussionRefs, before); assert.ok(f.c.active!.placements.some(value => value.resourceRef.kind === 'document'));
  assert.equal(f.requests.some(value => ['getWorkingSet', 'updateWorkingSet', 'createConversation'].includes(value.operation)), false);
});

test('consuming the same receipt twice cannot consume a newly edited round draft', () => {
  const drafts = new TurnReferenceDrafts(), submitted = { intent: 'Sent', references: [reference()] };
  drafts.save('one', submitted.references, [], [], 'r', submitted); drafts.consume('a', 'one', 'r', 'request', submitted);
  const next = { intent: 'Next thought', references: [reference()] }; drafts.save('one', next.references, [], [], 'r', next);
  drafts.consume('a', 'one', 'r', 'request', submitted);
  assert.deepEqual(drafts.restore('one', 'r').draft, next);
  drafts.save('two', submitted.references, [], [], 'r2', submitted); drafts.consume('b', 'two', 'r2', 'request', submitted);
  assert.equal(drafts.restore('two', 'r2').draft?.intent, '', 'request identity is scoped to its area');
});

test('failed consumption storage retains the accepted receipt and the retry never resubmits a run', async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api), setItem = localStorage.setItem.bind(localStorage); let fail = false, dispatches = 0;
  localStorage.setItem = (key, value) => { if (fail && key.includes('.turnDrafts.')) throw new Error('storage unavailable'); setItem(key, value); };
  f.c.setTurnIntent('a', 'Accepted message');
  f.c.api.request = async (operation: any, options?: any) => { if (operation === 'submitRun') { dispatches++; fail = true; return receiptOf(f.runs.get('r')!) as any; } return request(operation, options); };
  await assert.rejects(f.c.submit('Accepted message'), /storage unavailable/);
  assert.equal(pendingRow().receipt.runId, 'r'); assert.equal(f.c.active!.draft.intent, '');
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.active!.draft.intent, ''); fail = false; await restored.retryRowSubmission();
  assert.equal(dispatches, 1); assert.equal(pendingRow(), null);
});

test('same-run interjections keep the selected object address instead of issuing a new turn-selection signal', async t => {
  const f = fixture(t), selection = new TurnSelectionChanges(); followSelectedTurn(f.c, f.c.active, ['card-a'], selection);
  await f.c.submit('Also check the corner'); assert.equal(f.c.selectedRunOf('a')?.runId, 'r'); assert.equal(f.c.state.followedTurn, undefined);
  assert.equal(followSelectedTurn(f.c, f.c.active, ['card-a'], selection), false);
});

function arrangementAuthor(controller: DesignCanvasController, id: string) {
  return deriveArrangementAuthor(controller.active!, id, controller.state.runs.map(run => ({ run, message: latestCompositionMessage(run, controller.messagesFor(run)), composition: rowComposition(run, controller.messagesFor(run)) })), controller.state.resources);
}

test('a human group UUID remains human even with exactly the Cloud group members', t => {
  const f = arrangementFixture(t); f.send({ groups: [{ title: 'Group', members: f.refs }] });
  savedArrangement(f, { group: true });
  assert.equal(arrangementAuthor(f.c, 'group:cloud-digest'), 'agent');
  f.c.active!.placements = f.c.active!.placements.map(value => ({ ...value, ...(value.placementId === 'group:cloud-digest' ? { placementId: 'group-human-uuid' } : {}), ...(value.parentPlacementId === 'group:cloud-digest' ? { parentPlacementId: 'group-human-uuid' } : {}) }));
  assert.equal(arrangementAuthor(f.c, 'group-human-uuid'), 'human');
});

/** Run the dock's effects and state without introducing a DOM/test-renderer dependency. */
function dockHooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0, effects: Array<() => void> = [];
  const dispatcher = {
    useState(initial: any) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], (next: any) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef(initial: any) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect: () => void, deps?: unknown[]) { const index = cursor++; if (!slots[index] || !deps || deps.some((value, i) => !Object.is(value, slots[index][i]))) { slots[index] = deps; effects.push(effect); } },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
  };
  return { render() { cursor = 0; effects = []; const previous = internals.H; try { internals.H = dispatcher; const tree = render(); for (const effect of effects) effect(); return tree; } finally { internals.H = previous; } } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('every composition compare card opens the drawer with the first two members and view; menu matches and nothing persists', t => {
  const f = fixture(t), refs = ['a', 'b', 'c'].map(artifactId => ({ artifactId, version: 1 }));
  f.c.state.runs = [run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: refs })];
  f.c.state.artifacts = refs.map(ref => artifact(ref.artifactId));
  const saved = area([placement('intent', 'r'), ...refs.map((ref, i) => placement(`card-${ref.artifactId}`, ref.artifactId, 'artifact', 370 + i * 380))]);
  f.c.state.areas = [saved];
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [compositionMessage({ primary: [], supporting: refs, notes: [], compare: [{ artifactRefs: refs, view: 'plan' }] })] } as Conversation);
  const before = structuredClone(saved), view = workspace(t, f.c);
  for (const ref of refs) {
    view.render().nodes.find(node => node.id === `card-${ref.artifactId}`)!.data.juxtapose();
    const drawer = view.render().find(node => node.type === CompareDrawer)[0]!;
    assert.equal(drawer.props.isOpen, true); assert.equal(drawer.props.initialLeft, 'a@1'); assert.equal(drawer.props.initialRight, 'b@1'); assert.equal(drawer.props.initialView, 'plan');
  }
  const node = view.render().nodes.find(node => node.id === 'card-c')!;
  node.data.onOpenContextMenu(20, 20);
  const menu = view.render().find(node => typeof node.type === 'function' && node.type.name === 'ContextMenu')[0]!;
  const entry = menu.props.state.groups.flatMap((group: any) => group.items).find((item: any) => item.id === 'juxtapose');
  assert.equal(entry.label, '并置'); entry.action();
  assert.deepEqual(saved, before);
});

test('compare drawer prefill, all five preset chips, selector replacement and repeated opening remain local', t => {
  const f = fixture(t); f.c.state.artifacts = ['a', 'b', 'c'].map(id => artifact(id, `${id}.glb`));
  const saved = area([placement('card-a', 'a', 'artifact')]);
  saved.placements[0]!.modelView = { camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 } };
  f.c.state.areas = [saved]; const before = structuredClone(saved);
  let props = { controller: f.c, areaId: 'a', isOpen: true, onClose() {}, initialLeft: 'b@1', initialRight: 'a@1', initialView: 'plan', openRequest: 1 };
  const view = dockHooks(() => CompareDrawer(props)); view.render();
  const selects = () => elements(view.render()).filter(node => node.type === 'select');
  assert.deepEqual(selects().map(node => node.props.value), ['b@1', 'a@1']);
  assert.equal(selects()[0]!.props.children.length, 4, 'other group members remain selectable');
  for (const preset of ['plan', 'section', 'elevation', 'axon', 'street']) {
    elements(view.render()).find(node => node.props['data-preset'] === preset)!.props.onClick();
    assert.equal(elements(view.render()).find(node => node.props['data-preset'] === preset)!.props['aria-pressed'], true);
  }
  selects()[1]!.props.onChange({ target: { value: 'c@1' } }); assert.equal(selects()[1]!.props.value, 'c@1');
  props = { ...props, openRequest: 2 }; view.render();
  assert.deepEqual(selects().map(node => node.props.value), ['b@1', 'a@1']);
  assert.equal(elements(view.render()).find(node => node.props['data-preset'] === 'plan')!.props['aria-pressed'], true);
  assert.deepEqual(saved, before);
});

test('compare images use the same zoom and normalized pan and reset together', async t => {
  const f = fixture(t); workspace(t, f.c);
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://aimo.test/projects/p/canvas', origin: 'https://aimo.test' } });
  f.c.state.artifacts = ['a', 'b'].map(id => artifact(id));
  f.c.api.request = async () => ({ downloadUrl: '/api/v1/artifact-content/preview' }) as any;
  const drawer = dockHooks(() => CompareDrawer({ controller: f.c, areaId: 'a', isOpen: true, onClose() {} })); drawer.render();
  const previews = () => elements(drawer.render()).filter(node => node.type === ResultPreview);
  elements(drawer.render()).find(node => node.type === 'button' && node.props.children === '放大图片')!.props.onClick();
  assert.deepEqual(previews().map(node => node.props.imageView.scale), [1.25, 1.25]);
  const preview = dockHooks(() => ResultPreview(previews()[0]!.props)); preview.render(); await tick();
  const host = elements(preview.render()).find(node => node.props.className?.includes('stitch-compare-image-viewport'))!;
  host.props.onPointerDown({ button: 0, pointerId: 1, clientX: 10, clientY: 20, preventDefault() {}, currentTarget: { setPointerCapture() {} } });
  host.props.onPointerMove({ pointerId: 1, clientX: 60, clientY: 56, currentTarget: { clientWidth: 200, clientHeight: 180 } });
  assert.deepEqual(previews().map(node => node.props.imageView), [{ scale: 1.25, x: .25, y: .2 }, { scale: 1.25, x: .25, y: .2 }]);
  host.props.onPointerUp();
  elements(drawer.render()).find(node => node.type === 'button' && node.props.children === '重置图片视图')!.props.onClick();
  assert.deepEqual(previews().map(node => node.props.imageView), [{ scale: 1, x: 0, y: 0 }, { scale: 1, x: 0, y: 0 }]);
});
for (const status of [409, 403]) for (const laterEdit of [false, true]) test(`dock preserves consumption after accepted registration ${status}, later edit ${laterEdit}`, async t => {
  const f = fixture(t), request = f.c.api.request.bind(f.c.api), gate = deferred(), registering = deferred();
  f.c.setTurnIntent('a', 'Submitted once');
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'submitRun') { const next = run('race', { frozenInput: options.body }); f.runs.set('race', next); return receiptOf(next) as any; }
    if (operation === 'updateCanvasTaskArea' && options.body.runRefs.includes('race')) { registering.resolve(); await gate.promise; throw new ApiFailure(status, { code: status === 409 ? 'canvas_area_stale' : 'project_forbidden', category: 'conflict', message: 'Registration unavailable', retryPolicy: 'never', traceId: 'register' }); }
    return request(operation, options);
  };
  const dock = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active!, activeRun: f.c.selectedRunOf('a') }));
  const button = elements(dock.render()).find(node => node.type === 'button' && node.props.className?.includes('aimo-dock-submit-btn'))!;
  button.props.onClick(); await registering.promise;
  if (laterEdit) elements(dock.render()).find(node => node.type === 'textarea')!.props.onChange({ target: { value: 'Later draft' } });
  gate.resolve(); await tick(); await tick();
  assert.equal(f.c.pendingRowSubmission('a')?.phase, 'register');
  assert.equal(f.c.active!.draft.intent, laterEdit ? 'Later draft' : '');
  assert.equal(elements(dock.render()).find(node => node.type === 'textarea')!.props.value, laterEdit ? 'Later draft' : '');
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose()); await restored.load();
  assert.equal(restored.active!.draft.intent, laterEdit ? 'Later draft' : '');
});

for (const accepted of [false, true]) test(`dock keeps later typing on ${accepted ? 'success' : 'unaccepted failure'}`, async t => {
  const f = fixture(t), gate = deferred(), started = deferred(), request = f.c.api.request.bind(f.c.api);
  f.c.setTurnIntent('a', 'Original');
  f.c.api.request = async (operation: any, options?: any) => {
    if (operation === 'submitRun') { started.resolve(); await gate.promise; if (!accepted) throw new ApiFailure(403, { code: 'project_forbidden', category: 'auth', message: 'Refused', retryPolicy: 'never', traceId: 'refused' }); }
    return request(operation, options);
  };
  const dock = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active! }));
  elements(dock.render()).find(node => node.props.className?.includes('aimo-dock-submit-btn'))!.props.onClick(); await started.promise;
  elements(dock.render()).find(node => node.type === 'textarea')!.props.onChange({ target: { value: 'Later draft' } });
  gate.resolve(); await tick(); await tick();
  assert.equal(f.c.active!.draft.intent, 'Later draft'); assert.equal(elements(dock.render()).find(node => node.type === 'textarea')!.props.value, 'Later draft');
});

test('folded row selection is invisible to shortcuts and cleanup preserves the receipt round', t => {
  const f = arrangementFixture(t, true), view = workspace(t, f.c);
  f.c.selectThread('a', 'one', 'r2');
  view.render().find(node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!.props.onNodesChange([{ type: 'select', id: 'card-a', selected: true }]);
  assert.equal(view.render().find(node => typeof node.type === 'function' && node.type.name === 'CanvasKeyboardController')[0]!.props.hasSelection, true);
  savedArrangement(f, { rows: ['r'] });
  const rendered = view.render(), keyboard = rendered.find(node => typeof node.type === 'function' && node.type.name === 'CanvasKeyboardController')[0]!;
  assert.equal(keyboard.props.hasSelection, false); assert.equal(keyboard.props.selectedNode, undefined);
  const before = structuredClone(f.c.active!.placements);
  keyboard.props.handlers.nudge(20, 20); keyboard.props.handlers.delete();
  assert.deepEqual(f.c.active!.placements, before);
  keyboard.props.handlers['select-all']();
  assert.ok(view.render().nodes.filter((node: any) => node.hidden).every((node: any) => !node.selected));
  const selection = new TurnSelectionChanges(); selection.changed('a', ['card-a']);
  setDockAnchorSelection(f.c, 'a', ['card-a']); syncVisibleDockSelection(f.c, 'a', [], selection);
  assert.equal(followSelectedTurn(f.c, f.c.active, [], selection), false);
  assert.equal(f.c.selectedRunOf('a')?.runId, 'r2');
  assert.match(renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active! })), /对着：当前轮/);
});

test('send action titles distinguish say, interject and answer; terminal cards drop the transient receipt', t => {
  const f = fixture(t);
  for (const [active, label, interject] of [[undefined, '说', false], [run('r'), '插话', true]] as const) {
    const tree = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active!, activeRun: active })).render();
    const button = elements(tree).find(node => node.props.className?.includes('aimo-dock-submit-btn'))!;
    assert.equal(button.props.title, label); assert.equal(button.props.className.includes('is-interject'), interject);
  }
  f.c.state.answering = { runId: 'r', prompt: 'Question', action: { actionId: 'action' } } as any;
  const button = elements(dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active!, activeRun: run('r') })).render()).find(node => node.props.className?.includes('aimo-dock-submit-btn'))!;
  assert.equal(button.props.title, '回答'); assert.equal(button.props.title, button.props['aria-label']); assert.equal(button.props.className.includes('is-interject'), false);
  assert.match(renderToStaticMarkup(h(TaskCardStatus, { run: run('r'), interjected: true })), /已收到插话/);
  assert.doesNotMatch(renderToStaticMarkup(h(TaskCardStatus, { run: run('r', { phase: 'terminal', outcome: 'succeeded' }), interjected: true })), /已收到插话/);
});

test('task panel headings and row statuses use only the five turn states', t => {
  const f = fixture(t), runs = [run('q', { phase: 'accepted' }), run('live'), run('wait', { phase: 'waiting_input' }), run('verify', { phase: 'recovery_required' }), run('done', { phase: 'terminal', outcome: 'failed' })];
  const tree = dockHooks(() => TaskPanel({ controller: f.c, area: f.c.active!, runs })).render();
  assert.deepEqual(elements(tree).filter(node => node.props.className === 'design-task-status').map(node => node.props.children), ['排队', '进行中', '等待你', '待核验', '已结束']);
  const summary = elements(tree).find(node => node.type === 'summary')!;
  assert.equal(summary.props.children, '排队 1 · 进行中 1 · 等待你 1 · 待核验 1 · 已结束 1');
});

test('D16 hierarchy: intent card has at most three layers, one status pill, a deduplicated dock reference list and white text cards', t => {
  const f = fixture(t);
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 0, runtime: 'durable-1', messages: [] } as unknown as Conversation);
  f.c.state.conversationViews!.one!.executions = { execution: { sequence: 1, progress: { executionId: 'execution', stage: 'running', elapsedMs: 3000, lastObservedAt: now, uiThread: 'busy' } } };
  // 1. The card body has at most three direct groups; with the header title the card shows three layers.
  const body = TaskCardBody({ controller: f.c, run: run('r'), devices: [], decisions: [] });
  const groups = Children.toArray(body.props.children).filter(isValidElement) as React.ReactElement<any>[];
  assert.ok(groups.length <= 3, `${groups.length} groups`);
  assert.deepEqual(groups.map(group => group.props.className.split(' ')[0]), ['task-layer-status', 'task-layer-actions']);
  // 2. The state is rendered once: the execution progress no longer repeats the pill's label.
  const card = renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: run('r'), devices: [], decisions: [] }));
  assert.equal((card.match(/task-status-chip/g) ?? []).length, 1); assert.equal((card.match(/进行中/g) ?? []).length, 1); assert.match(card, /3 s/);
  assert.doesNotMatch(card, /class="design-kind/, 'no 任务 kind label on the intent card');
  assert.match(card, /task-card-more/); assert.match(card, /取消/);
  // 3. Two cards of the same file version are one dock reference, folded behind one count chip.
  f.c.active!.draft.references = [reference('a'), { ...reference('a'), cardId: 'card-a-copy' }, reference('b')];
  const chips = referenceChips(f.c.active!, []);
  assert.equal(chips.length, 3);
  const listed = dockReferences([{ key: 'd1', name: 'E2E PNG replay', title: 'E2E PNG replay' }, { key: 'd2', name: 'E2E PNG replay', title: 'E2E PNG replay' }], chips, chip => chip.kind === 'card' ? chip.card.artifactRef.artifactId : chip.label);
  assert.deepEqual(listed.map(item => item.name), ['E2E PNG replay', 'a', 'b']);
  assert.equal(shortReferenceName('x'.repeat(30)).length, 24); assert.equal(shortReferenceName('short'), 'short');
  const dock = renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active!, activeRun: run('r', { phase: 'terminal', outcome: 'succeeded' }) }));
  assert.match(dock, /引用 2/); assert.doesNotMatch(dock, /aimo-dock-ref-pill/, 'references stay folded until opened');
  assert.match(dock, /对着：[^<]* · 延续/);
  // 4. A text result card carries no tinted container.
  assert.doesNotMatch(renderToStaticMarkup(h(TextResultCard, { text: 'First line\n\nBody', onExpand: () => {} })), /tertiary-container/);
});

test('D16 pass 2: the intent card carries no AI mark, and a new row under the dock pans up just enough', t => {
  const f = fixture(t), target = f.runs.get('r2')!;
  target.deliverableRefs = [{ artifactId: 'a', version: 1 }];
  f.conversations.set('two', [compositionMessage(composition(['a']), { runId: 'r2' })]);
  f.c.acceptConversation({ conversationId: 'two', projectId: 'p', eventCursor: 1, messages: [compositionMessage(composition(['a']), { runId: 'r2' })] } as Conversation);
  const html = renderToStaticMarkup(h(TaskCardBody, { controller: f.c, run: target, devices: [], decisions: [] }));
  assert.doesNotMatch(html, /canvas-author-chip/, 'the sentence is the person\'s; colour = author');
  assert.match(html, /class="task-card-rearrange" title="AI 已排布"/);
  // Dock top 800: the band starts at 776. A card ending at 790 pans 14 px; above the band or off-window, no pan.
  assert.equal(dockClearancePan(790, 800, 900), 14); assert.equal(dockClearancePan(770, 800, 900), 0); assert.equal(dockClearancePan(950, 800, 900), 0);
});

test('D16 pass 3: the reference relation is derived from frozen inputs, drawn only around the focus, and never stored', t => {
  const f = fixture(t), writes: string[] = [], setItem = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (key, value) => { writes.push(key); setItem(key, value); };
  const resource = { resourceId: 'res', projectId: 'p', kind: 'artifact', title: 'b.png', artifactRef: { artifactId: 'b', version: 1 }, revision: 1, createdAt: now, updatedAt: now } as any;
  const r = run('r', { frozenInput: { ...run('r').frozenInput, inputArtifactRefs: [{ artifactId: 'a', version: 1 }, { artifactId: 'a', version: 1 }], inputResourceIds: ['res'] } });
  const placements = [placement('intent', 'r'), placement('card-a', 'a', 'artifact', 400), placement('card-b', 'res', 'resource', 800), placement('card-c', 'c', 'artifact', 1200)];
  const input = { anchors: new Map(), runs: [r], references: [], placements, resources: [resource] };
  const before = structuredClone({ placements, runs: [r], relations: f.c.state.graphRelations });
  const linkage = assetLinkage(input);
  const intent = linkage.referenceEdges(['intent']);
  assert.deepEqual(intent.map(edge => [edge.source, edge.target]), [['card-a', 'intent'], ['card-b', 'intent']], 'one edge per referenced card, deduplicated');
  assert.deepEqual(linkage.referenceEdges(['card-a']).map(edge => [edge.source, edge.target]), [['card-a', 'intent']]);
  assert.equal(linkage.referenceEdges(['card-c']).length, 0); assert.equal(linkage.referenceEdges([]).length, 0);
  assert.deepEqual(structuredClone({ placements, runs: [r], relations: f.c.state.graphRelations }), before); assert.deepEqual(writes, []);
});

test('display decisions: the composition suggests existing representations and closed input purposes; human choices win', () => {
  const inputs = [{ artifactId: 'site', version: 2 }, { artifactId: 'brief', version: 1 }];
  const r = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }, { artifactId: 'b', version: 1 }], frozenInput: { ...run('r').frozenInput, inputArtifactRefs: inputs } });
  const declared = { ...composition(['a']), projection: { 'b@1': 'model_view', anchor: 'table' }, inputPurposes: { 'site@2': 'constraint' } };
  const parsed = rowComposition(r, [compositionMessage(declared)])!;
  assert.deepEqual(parsed.projection, declared.projection); assert.deepEqual(parsed.inputPurposes, declared.inputPurposes);
  assert.equal(suggestedRepresentation(parsed, { artifactId: 'b', version: 1 }), 'model_view');
  assert.equal(suggestedRepresentation(parsed, { artifactId: 'a', version: 1 }, { anchorId: 'anchor' }), 'table', 'older answers keyed by anchorId still apply');
  assert.equal(suggestedRepresentation(parsed, { artifactId: 'b', version: 1 }, { overridden: true }), undefined, 'a human projection or model view hides the suggestion');
  assert.equal(suggestedRepresentation(parsed, { artifactId: 'b', version: 2 }), undefined, 'suggestions name one exact version');
  assert.equal(suggestedRepresentation(rowComposition(r, [compositionMessage(composition(['a']))]), { artifactId: 'b', version: 1 }), undefined, 'absent suggestion keeps the default');
  assert.equal(inputPurposeOf(parsed, inputs[0]!), 'constraint'); assert.equal(inputPurposeOf(parsed, inputs[1]!), undefined);
  assert.equal(recommendedLabel('平面', true), '平面 · AI 推荐'); assert.equal(recommendedLabel('平面', false), '平面');
  for (const invalid of [{ ...declared, projection: { 'b@1': 'perspective' } }, { ...declared, inputPurposes: { 'other@1': 'constraint' } },
    { ...declared, inputPurposes: { 'site@2': 'unspecified' } }, { ...declared, inputPurposes: { 'site@2': '作为体量依据' } }]) {
    assert.equal(rowComposition(r, [compositionMessage(invalid)]), undefined, JSON.stringify(invalid));
  }
  // The derived reference edge carries the purpose label only from the gate, and never over a person's drawn link.
  const placements = [placement('intent', 'r'), placement('card-site', 'site', 'artifact', 400), placement('card-brief', 'brief', 'artifact', 800)];
  placements[1]!.resourceRef.version = 2;
  const linkage = (humanLinked?: (source: string, target: string) => boolean) => assetLinkage({ anchors: new Map(), runs: [r], references: [], placements, inputPurpose: (runId, ref) => runId === 'r' ? inputPurposeOf(parsed, ref) : undefined, humanLinked });
  assert.deepEqual(linkage().referenceEdges(['intent']).map(edge => [edge.source, edge.label]), [['card-site', '约束'], ['card-brief', undefined]]);
  assert.deepEqual(linkage(source => source === 'card-site').referenceEdges(['intent']).map(edge => edge.label), [undefined, undefined]);
  assert.deepEqual(assetLinkage({ anchors: new Map(), runs: [r], references: [], placements }).referenceEdges(['intent']).map(edge => edge.label), [undefined, undefined]);
});

test('Escape cancels an answer without dispatch, restores the unsent intent and reopens an empty answer', t => {
  const f = fixture(t); f.c.setTurnIntent('a', 'Unsent draft');
  const dock = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active! }));
  dock.render();
  const answering = { runId: 'r', prompt: 'Question', questionId: 'q', action: { actionId: 'action' } } as any;
  f.c.state.answering = answering;
  const field = () => elements(dock.render()).find(node => node.type === 'textarea')!;
  field().props.onChange({ target: { value: 'Discarded answer' } });
  assert.equal(field().props.value, 'Discarded answer');
  field().props.onCompositionStart();
  field().props.onKeyDown({ key: 'Escape', nativeEvent: { isComposing: true }, preventDefault() { assert.fail('IME Escape must remain with the editor'); }, stopPropagation() { assert.fail('IME Escape must remain with the editor'); } });
  assert.equal(f.c.state.answering, answering); assert.equal(field().props.value, 'Discarded answer');
  field().props.onCompositionEnd();
  let prevented = false, stopped = false;
  field().props.onKeyDown({ key: 'Escape', nativeEvent: {}, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented, true); assert.equal(stopped, true);
  assert.equal(f.c.state.answering, undefined);
  assert.equal(field().props.value, 'Unsent draft');
  assert.equal(f.c.active!.draft.intent, 'Unsent draft');
  f.c.state.answering = answering; assert.equal(field().props.value, '');
  assert.equal(f.requests.some(request => ['submitRun', 'decideTaskAction'].includes(request.operation)), false);
});


test('the workspace status bar keeps terminal turn state and queues only an area without a run', t => {
  const f = fixture(t); f.c.active!.runRefs = ['r']; f.c.active!.discussionRefs = ['one'];
  for (const outcome of ['succeeded', 'failed', 'cancelled', 'blocked'] as const) {
    const ended = run('r', { phase: 'terminal', outcome }); f.c.state.runs = [ended];
    const bar = workspace(t, f.c).render().find(node => node.type === StatusBar)[0]!;
    assert.equal(bar.props.run, ended);
    assert.equal(runStatus(bar.props.run).label, outcome === 'blocked' ? '待核验' : '已结束');
  }
  f.c.active!.runRefs = []; f.c.state.runs = [];
  const bar = workspace(t, f.c).render().find(node => node.type === StatusBar)[0]!;
  assert.equal(bar.props.run, undefined); assert.equal(runStatus(bar.props.run).label, '排队');
});


test('an open task log reacts to worker extension changes without remounting the card', t => {
  const f = fixture(t), internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  let tree: React.ReactNode, unsubscribe: (() => void) | undefined;
  const draw = () => {
    const previous = internals.H;
    internals.H = { useSyncExternalStore(subscribe: (listener: () => void) => () => void, snapshot: () => unknown) {
      unsubscribe ??= subscribe(() => { tree = draw(); }); return snapshot();
    } };
    try { return TaskCardLog({ controller: f.c, run: run('r'), devices: [], decisions: [] }); }
    finally { internals.H = previous; }
  };
  t.after(() => unsubscribe?.());
  const view = (extensions: string[]) => ({ one: { runtime: 'durable-1', frozen: false, extensions } });
  f.c.state.conversationViews = view(['aimo-core']) as any; tree = draw();
  const hasWorkers = () => elements(tree).some(node => node.type === DurableWorkerTasks);
  assert.equal(hasWorkers(), false);
  (f.c as any).publish({ conversationViews: view(['aimo-core', 'workers']) });
  assert.equal(hasWorkers(), true);
  (f.c as any).publish({ conversationViews: view(['aimo-core']) });
  assert.equal(hasWorkers(), false);
});

test('group folding and unfolding history names the group while task folding names its turn', async t => {
  const f = fixture(t);
  f.changeStored(value => ({ ...value, placements: [...value.placements, placement('group-box', 'group-box', 'group')] }));
  f.c.state.areas = [f.stored()];
  for (const [id, folded, expanded] of [['group-box', '收起分组', '展开分组'], ['intent2', '折叠轮', '展开轮']]) {
    await f.c.setPlacementCollapsed('a', id!, true);
    assert.equal(historyFor(f.c).peek('a', 'undo')?.label, folded);
    assert.equal(f.stored().placements.find(value => value.placementId === id)?.collapsed, true);
    await f.c.setPlacementCollapsed('a', id!, false);
    assert.equal(historyFor(f.c).peek('a', 'undo')?.label, expanded);
    assert.equal(f.stored().placements.find(value => value.placementId === id)?.collapsed, false);
  }
});

test('defect 1: a draft typed before any turn survives a refresh from local storage, never through the area API', t => {
  const f = fixture(t), fresh = { ...area([]), runRefs: [], discussionRefs: [] };
  f.c.state.areas = [fresh]; f.c.state.runs = [];
  assert.equal(f.c.threadOf('a'), undefined);
  f.c.setTurnIntent('a', '保留首个方案的草稿');
  assert.equal(f.requests.some(value => value.operation === 'updateCanvasTaskArea'), false);
  const reloaded = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => reloaded.dispose());
  assert.equal((reloaded as any).restoredAreaDraft(fresh).intent, '保留首个方案的草稿');
  // Once the area has a turn, the turn's own draft takes over and the area draft is not offered again.
  assert.equal((reloaded as any).restoredAreaDraft({ ...fresh, runRefs: ['r'] }).intent, '');
  assert.ok(areaDraftKey('a') !== 'a');
});

test('defect 2: consuming a send drops the sent model views but keeps a later view and the still-edited references', () => {
  const drafts = new TurnReferenceDrafts(), sent = { artifactRef: { artifactId: 'm', version: 1 }, camera: { aspect: 1 } } as any, later = { artifactRef: { artifactId: 'm', version: 2 }, camera: { aspect: 2 } } as any;
  drafts.save('one', [reference('a')], [], [], 'r', { intent: 'look', references: [reference('a')], modelViews: [sent] });
  drafts.consume('a', 'one', 'r', 'request', { intent: 'look', references: [reference('a')], modelViews: [sent] });
  assert.deepEqual(drafts.restore('one', 'r').draft?.modelViews, []);
  drafts.save('one', [reference('b')], [], [], 'r', { intent: 'next', references: [reference('b')], modelViews: [sent, later] });
  drafts.consume('a', 'one', 'r', 'request-2', { intent: 'look', references: [reference('a')], modelViews: [sent] });
  const next = drafts.restore('one', 'r').draft!;
  assert.deepEqual(next.modelViews, [later]); assert.deepEqual(next.references.map(card => card.artifactRef), [{ artifactId: 'b', version: 1 }]); assert.equal(next.intent, 'next');
});

test('defect 3: a staged local original is listed in the dock references and can be removed before upload', async t => {
  const f = fixture(t);
  f.c.state.localDrafts = [{ draftId: 'd1', areaId: 'a', name: 'baseline.png', selected: true, promoted: false, revision: 1, page: 1, rotation: 0, size: 1, mediaType: 'image/png', kind: 'image', state: 'ready', position: { x: 0, y: 0 }, width: 340, height: 250 } as any];
  const dock = renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active!, activeRun: run('r', { phase: 'terminal', outcome: 'succeeded' }) }));
  assert.match(dock, /引用 1/); assert.match(dock, /title="baseline\.png · 仅本机"/);
  const removed: unknown[] = []; t.mock.method(f.c, 'updateLocalDraft', async (_id: string, patch: unknown) => { removed.push(patch); });
  const cancelled = t.mock.method(f.c, 'cancelLocalPreparation');
  const items = dockReferences([], [], () => '', undefined, f.c.localReferences('a').map(record => ({ key: record.draftId, name: record.name, title: record.name, remove: () => { void f.c.removeLocalReference('a', record.draftId); } })));
  assert.equal(items.length, 1); assert.equal(items[0]!.name, 'baseline.png'); assert.ok(items[0]!.remove);
  await f.c.removeLocalReference('a', 'd1');
  assert.deepEqual(removed, [{ selected: false }]); assert.ok(cancelled.mock.callCount() >= 1, 'a preparation in progress is cancelled, so resumed bytes are never admitted');
});

test('defect 4: a workflow run joining a row is laid out below the row, and slots never draw above real cards', async t => {
  const f = fixture(t);
  (f.c.workflowRuns as any).host.autoRow('wf-run');
  await f.c.edit('a', value => ({ ...value, placements: [...value.placements, placement('wf-run', 'wf', 'task', 0, 290)] }));
  assert.equal(f.c.rowUserPlaced(f.c.active!).has('wf-run'), false, 'a row-layout placement is not a hand placement');
  const failed = run('r', { phase: 'terminal', outcome: 'failed' }), next = run('wf', { phase: 'terminal', outcome: 'failed', continuationOfRunId: 'r' });
  const a = { ...area([placement('intent', 'r'), placement('wf-run', 'wf', 'task', 0, 290)]), runRefs: ['r', 'wf'] };
  const shown = projectRowPlacements(a, [failed, next], [], new Set(), new Map([['row-slot:r:0', 260]]));
  assert.equal(shown.find(value => value.placementId === 'wf-run')!.position.y, 320, 'below the failed slot (260) plus the row gap');
  f.c.state.runs = [failed, run('r2', { conversationId: 'two', phase: 'terminal', outcome: 'succeeded' })];
  const nodes = workspace(t, f.c).render().nodes, slot = nodes.findIndex(value => value.id.startsWith('row-slot:r:')), card = nodes.findIndex(value => value.id === 'intent2');
  assert.ok(slot >= 0 && slot < card, 'slots are drawn beneath cards');
});

test('defect 5: an expanded intent card pushes the next row by its measured height, without a ceiling', () => {
  assert.equal(intentCardHeight({ height: 250 }, 900), 900); assert.equal(intentCardHeight({ height: 250 }, 90), 140);
  assert.equal(intentCardHeight({ height: 300, sizing: 'manual' }, 900), 300); assert.equal(intentCardHeight({ height: 250 }, undefined), 250);
  const source = run('r', { phase: 'terminal', outcome: 'succeeded' }), rerun = run('wf', { continuationOfRunId: 'r' });
  const a = { ...area([placement('intent', 'r'), placement('wf-run', 'wf', 'task', 0, 290)]), runRefs: ['r', 'wf'] };
  assert.equal(projectRowPlacements(a, [source, rerun], [], new Set(), new Map([['intent', 900]])).find(value => value.placementId === 'wf-run')!.position.y, 960);
});

test('mark/drag D2 keeps visible labels passive, lines selectable only on selected cards and preview filters out of unselected cards', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../public/design-canvas.css', import.meta.url), 'utf8');
  assert.match(css, /\.annotation-label\s*\{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.annotation-outlines polyline\.annotation-hit\s*\{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.design-resource-card\.is-selected \.annotation-outlines polyline\.annotation-hit\s*\{[^}]*pointer-events:\s*stroke/);
  assert.match(css, /\.design-resource-card:not\(\.is-selected\) \.mark-author-filters\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.annotation-label\s*\{[^}]*display:\s*flex/, 'labels stay visible');
});

test('mark/drag D3 no card moves under pen or shape (cards without a surface take attached sketches), but selection still drags them', t => {
  const f = fixture(t);
  f.c.state.areas = [area([placement('card-a', 'a', 'artifact'), placement('text', 'text', 'artifact'), placement('model', 'model', 'artifact')])];
  f.c.state.artifacts = [artifact('a'), { ...artifact('text'), mediaType: 'text/plain' }, { ...artifact('model'), mediaType: 'model/gltf-binary' }];
  const view = workspace(t, f.c), rail = (rendered: ReturnType<typeof view.render>) => rendered.find(node => typeof node.type === 'function' && node.type.name === 'ToolRail')[0]!;
  for (const tool of ['pen', 'shape']) {
    rail(view.render()).props.onTool(tool);
    const rendered = view.render();
    for (const node of rendered.nodes) {
      // Cards shown through their body (text, 3D snapshot) draw on it; a card with nothing drawable shown takes an attached sketch (draw-anywhere).
      if (node.id === 'card-a') { assert.equal(node.data.saveStroke, undefined, 'the picture preview has not loaded'); assert.match(String((node as any).className), /is-sketchable/); }
      else assert.ok(node.data.saveStroke, `${node.id}: a body card has a drawing surface`);
      assert.equal((node as any).draggable, false, `${tool}: ${node.id}`);
    }
    const flow = rendered.find(node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!;
    flow.props.onNodeClick({ shiftKey: false, metaKey: false, ctrlKey: false }, rendered.nodes[0]);
    assert.equal(view.render().find(node => node.props.className === 'design-toast').length, 0, 'no card says it cannot be drawn on');
  }
  rail(view.render()).props.onTool('select');
  assert.ok(view.render().nodes.every(node => (node as any).draggable !== false));
});

for (const mode of ['board-only', 'area-changed', 'second-conflict', 'board-unchanged', 'forbidden', 'different-conflict'] as const) test(`mark/drag D5 CAS ${mode} preserves moves, marks and conflict boundaries`, async t => {
  const f = fixture(t), original = f.c.api.request.bind(f.c.api), previous = structuredClone(f.c.active!);
  const annotation = { annotationId: 'new-mark', artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1', kind: 'text', position: { x: .5, y: .5 }, text: 'Saved concurrently' };
  const board = (revision: number) => ({ boardId: 'b', projectId: 'p', revision, cards: [], annotations: revision ? [annotation] : [], relations: [] });
  const updates: any[] = []; let reads = 0, areaReads = 0;
  f.c.state.board = board(0) as any;
  const published: any[] = []; f.c.integration.changedBoard = value => published.push(structuredClone(value));
  f.c.api.request = async <T>(operation: any, options?: any): Promise<T> => {
    if (operation === 'getBoard') return board(reads++ === 0 || mode === 'board-unchanged' ? 0 : 1) as T;
    if (operation === 'getCanvasTaskArea') {
      areaReads++;
      return { ...structuredClone(previous), ...(mode === 'area-changed' ? { revision: previous.revision + 1, title: 'Remote title', boardRevision: 1 } : {}) } as T;
    }
    if (operation === 'updateCanvasTaskArea') {
      updates.push(structuredClone(options.body));
      if (updates.length === 1 || mode === 'second-conflict') throw new ApiFailure(mode === 'forbidden' ? 403 : 409, { code: mode === 'different-conflict' ? 'canvas_inputs_changed' : 'canvas_area_stale', category: 'conflict', message: 'Concurrent change', retryPolicy: 'never', traceId: 'mark-drag' });
      const saved = await original<T>(operation, options);
      return { ...saved, boardRevision: 2 } as T;
    }
    return original<T>(operation, options);
  };
  const { recordCanvasEdit, stepCanvasHistory } = await import('../src/design-canvas/canvas-history.js');
  const from = previous.placements.find(value => value.placementId === 'card-a')!.position, to = { x: 120, y: 25 };
  const move = recordCanvasEdit(f.c, 'a', 'Move card', { kind: 'move', moves: [{ placementId: 'card-a', before: from, after: to }] });
  if (mode === 'board-only') {
    await move;
    assert.equal(updates.length, 2); assert.equal(areaReads, 1);
    assert.equal(updates[1].expectedRevision, previous.revision); assert.equal(updates[1].expectedBoardRevision, 1);
    assert.deepEqual({ ...updates[1], expectedBoardRevision: 0 }, updates[0], 'retry changes only the board CAS revision');
    assert.deepEqual(f.c.active!.placements.find(value => value.placementId === 'card-a')!.position, to);
    assert.equal(f.c.hasUnsavedChanges, false);
    assert.deepEqual(f.c.state.board?.annotations, [annotation]); assert.equal(f.c.state.board?.revision, 2);
    assert.deepEqual(published.at(-1), f.c.state.board);
    assert.equal(historyFor(f.c).peek('a', 'undo')?.label, 'Move card');
    await stepCanvasHistory(f.c, 'a', 'undo');
    assert.deepEqual(f.c.active!.placements.find(value => value.placementId === 'card-a')!.position, from);
    assert.deepEqual(f.c.state.board?.annotations, [annotation]);
  } else {
    await assert.rejects(move, /Concurrent change/);
    assert.equal(updates.length, mode === 'second-conflict' ? 2 : 1);
    assert.equal(f.c.hasUnsavedChanges, true);
    assert.deepEqual(f.c.active!.placements.find(value => value.placementId === 'card-a')!.position, to, 'failed move stays in the local unsaved draft');
    assert.equal(historyFor(f.c).peek('a', 'undo'), undefined, 'failed writes do not leave a false undo step');
    if (mode === 'forbidden' || mode === 'different-conflict') { assert.equal(reads, 1); assert.equal(areaReads, 0); }
  }
});

test('mark/drag D4 dragging a different card ends menu marking while dragging the marked card keeps it', t => {
  const f = fixture(t), view = workspace(t, f.c);
  let rendered = view.render();
  const card = rendered.nodes.find(node => node.id === 'card-a')!;
  // The hook driver skips preview effects; give this card the callback a loaded preview receives.
  card.data.saveMark = async () => {};
  card.data.onOpenContextMenu(200, 200);
  rendered = view.render();
  const menu = rendered.find(node => typeof node.type === 'function' && node.type.name === 'ContextMenu')[0]!;
  const mark = menu.props.state.groups.flatMap((group: any) => group.items).find((item: any) => item.id === 'mark');
  assert.ok(mark); mark.action();
  rendered = view.render(); assert.equal(rendered.nodes.find(node => node.id === 'card-a')!.data.marking, true);
  let flow = rendered.find(node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!;
  flow.props.onNodeDragStart({}, card, [card]);
  rendered = view.render(); assert.equal(rendered.nodes.find(node => node.id === 'card-a')!.data.marking, true);
  flow = rendered.find(node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!;
  const other = rendered.nodes.find(node => node.id === 'intent')!;
  flow.props.onNodeDragStart({}, other, [other]);
  assert.equal(view.render().nodes.find(node => node.id === 'card-a')!.data.marking, undefined);
});

test('source chip returns from a result to its exact turn and queues a transient log request', t => {
  const f = fixture(t), source = f.runs.get('r')!;
  source.deliverableRefs = [{ artifactId: 'a', version: 1 }]; f.c.state.runs = [...f.runs.values()];
  f.c.selectThread('a', 'two', 'r2');
  const writes: string[] = [], setItem = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (key, value) => { writes.push(key); setItem(key, value); };
  const before = structuredClone(f.c.active!.placements), view = workspace(t, f.c), chip = view.render().nodes.find(node => node.id === 'card-a')!.data.sourceChip;
  assert.equal(chip.type.name, 'ResultSourceChip'); assert.equal(chip.props.source.runId, 'r');
  chip.props.onOpen();
  assert.equal(f.c.selectedRunOf('a')?.runId, 'r'); assert.equal(f.c.threadOf('a'), 'one');
  assert.equal(f.c.state.openLogRunId, 'r'); assert.equal(f.c.state.openLogPlacementId, 'intent');
  assert.deepEqual(f.c.active!.placements, before);
  assert.ok(writes.every(key => !/source|openLog/i.test(key)), 'source and log state are not persisted');
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
  const flow = view.render().find(node => typeof node.type === 'function' && node.type.name === 'FlowSurface')[0]!;
  assert.equal(flow.props.nodes.find((node: any) => node.id === 'intent').selected, true);
});

test('a mounted log drawer consumes only its run request, can close and reopen, and never saves it', t => {
  const f = fixture(t), r = run('r');
  const body = TaskCardBody({ controller: f.c, run: r, devices: [], decisions: [] });
  const actions = elements(body).find(node => node.props.className === 'task-layer-actions nodrag')!;
  const drawer = elements(actions).find(node => typeof node.type === 'function' && node.type.name === 'TaskLogDrawer')!;
  const hooks = dockHooks(() => (drawer.type as Function)(drawer.props));
  assert.equal((hooks.render() as any).props.open, false);
  f.c.openLogFor('r2'); hooks.render(); assert.equal(f.c.state.openLogRunId, 'r2');
  f.c.openLogFor('r'); hooks.render(); assert.equal(f.c.state.openLogRunId, undefined);
  let tree = hooks.render() as any; assert.equal(tree.props.open, true);
  tree.props.onToggle({ currentTarget: { open: false } }); assert.equal((hooks.render() as any).props.open, false);
  f.c.openLogFor('r'); hooks.render(); tree = hooks.render() as any; assert.equal(tree.props.open, true);
  assert.equal(f.c.state.openLogRunId, undefined);
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
});

test('copies of one task card render before effects run; the one-shot log request opens exactly one drawer', t => {
  const f = fixture(t), r = run('r');
  const drawerOf = (placementId: string) => {
    const body = TaskCardBody({ controller: f.c, run: r, devices: [], decisions: [], placementId });
    return elements(elements(body).find(node => node.props.className === 'task-layer-actions nodrag')!).find(node => typeof node.type === 'function' && node.type.name === 'TaskLogDrawer')!;
  };
  /** Like dockHooks, but effects wait so both copies render against the same snapshot first. */
  const deferred = (placementId: string) => {
    const drawer = drawerOf(placementId), internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const slots: any[] = []; let cursor = 0, effects: Array<() => void> = [];
    const dispatcher = {
      useState(initial: any) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (next: any) => { slots[index] = next; }]; },
      useEffect(effect: () => void, deps?: unknown[]) { const index = cursor++; if (!slots[index] || !deps || deps.some((value, i) => !Object.is(value, slots[index][i]))) { slots[index] = deps; effects.push(effect); } },
      useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
    };
    return {
      render() { cursor = 0; effects = []; const previous = internals.H; try { internals.H = dispatcher; return (drawer.type as Function)(drawer.props); } finally { internals.H = previous; } },
      flush() { for (const effect of effects) effect(); effects = []; },
      open: () => slots[0] as boolean,
    };
  };
  const a = deferred('copy-a'), b = deferred('copy-b');
  a.render(); b.render(); a.flush(); b.flush();
  f.c.openLogFor('r'); a.render(); b.render(); a.flush(); b.flush();
  assert.deepEqual([a.open(), b.open()], [true, false], 'an untargeted request is consumed once');
  assert.equal(f.c.state.openLogRunId, undefined);
  const c = deferred('copy-a'), d = deferred('copy-b'); c.render(); d.render(); c.flush(); d.flush();
  f.c.openLogFor('r', 'copy-b'); c.render(); d.render(); c.flush(); d.flush();
  assert.deepEqual([c.open(), d.open()], [false, true], 'a targeted request opens only its intent card');
  f.c.openLogFor('r', 'copy-b');
  assert.equal(f.c.consumeOpenLog('r', 'copy-a'), false); assert.equal(f.c.consumeOpenLog('r2', 'copy-b'), false);
  assert.equal(f.c.consumeOpenLog('r', 'copy-b'), true); assert.equal(f.c.consumeOpenLog('r', 'copy-b'), false);
  assert.equal(f.c.state.openLogPlacementId, undefined);
});

test('anchor source uses its observed run and renders once in its own visible header', async t => {
  const f = fixture(t), anchorFile = { ...artifact('source-chip-anchor'), mediaType: ANCHOR_MEDIA_TYPE };
  const anchor = {
    schemaVersion: ANCHOR_SCHEMA, anchorId: 'source-chip-anchor', title: 'Facade cost', kind: 'metric',
    target: { type: 'artifact.scalar', artifactRef: { artifactId: 'scalar', version: 1 }, jsonPointer: '/cost', valueType: 'number', unit: '(1)' },
    constraint: null, state: { status: 'observed', value: 2, unit: '(1)', observedAt: now, sourceRunId: 'r2', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: { artifactId: 'scalar', version: 1 } }], error: null },
    projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'agent', runId: 'r2', toolCallId: 'tool', at: now }],
  };
  const parsed = await readAnchorArtifact(anchorFile, async () => `data:application/json,${encodeURIComponent(JSON.stringify(anchor))}`);
  assert.ok('anchor' in parsed);
  f.c.state.artifacts = [anchorFile]; f.c.active!.placements.push(placement('anchor-card', anchorFile.artifactId, 'artifact', 800));
  const node = workspace(t, f.c).render().nodes.find(value => value.id === 'anchor-card')!;
  assert.equal(node.data.body.type, AnchorCardBody); assert.equal(node.data.sourceChip, undefined);
  assert.equal(node.data.body.props.sourceChip.props.source.runId, 'r2', 'observed source overrides artifact origin');
  const html = renderToStaticMarkup(node.data.body);
  assert.equal((html.match(/class="result-source-chip /g) ?? []).length, 1);
  assert.match(html, /design-anchor-card-header[^]*第 2 轮/);
});

test('the gate\'s representation suggestion is the default for anchor and model cards until a person chooses', async t => {
  const f = fixture(t), anchorFile = { ...artifact('suggested-anchor'), mediaType: ANCHOR_MEDIA_TYPE }, glb = artifact('m', 'm.glb');
  const anchor = {
    schemaVersion: ANCHOR_SCHEMA, anchorId: 'suggested-anchor', title: 'Facade cost', kind: 'metric',
    target: { type: 'artifact.scalar', artifactRef: { artifactId: 'scalar', version: 1 }, jsonPointer: '/cost', valueType: 'number', unit: '(1)' },
    constraint: { operator: 'lte', value: 3, unit: '(1)', sourceRefs: [{ kind: 'artifact', artifactRef: { artifactId: 'scalar', version: 1 } }] }, state: { status: 'observed', value: 2, unit: '(1)', observedAt: now, sourceRunId: 'r', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: { artifactId: 'scalar', version: 1 } }], error: null },
    projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'agent', runId: 'r', toolCallId: 'tool', at: now }],
  };
  assert.ok('anchor' in await readAnchorArtifact(anchorFile, async () => `data:application/json,${encodeURIComponent(JSON.stringify(anchor))}`));
  f.c.state.artifacts = [anchorFile, glb];
  f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: 1, messages: [compositionMessage({ ...composition(), projection: { 'suggested-anchor@1': 'table', 'm@1': 'plan' } })] } as Conversation);
  f.c.active!.placements.push(placement('anchor-card', anchorFile.artifactId, 'artifact', 800), placement('model-card', 'm', 'artifact', 1200));
  const nodes = () => workspace(t, f.c).render().nodes;
  const anchorNode = nodes().find(value => value.id === 'anchor-card')!;
  assert.equal(anchorNode.data.body.props.representation, 'table');
  const preview = renderToStaticMarkup(h(AnchorCardBody, { ...anchorNode.data.body.props, zoom: 'preview' }));
  assert.match(preview, /data-representation="table"/); assert.doesNotMatch(preview, /design-anchor-card-projection/, 'the table replaces the projection');
  assert.match(renderToStaticMarkup(h(AnchorCardBody, { ...anchorNode.data.body.props, representation: undefined, zoom: 'preview' })), /design-anchor-card-requirement/, 'without a projection the requirement leads');
  const modelNode = nodes().find(value => value.id === 'model-card')!;
  assert.equal(modelNode.data.body.props.suggested, 'plan', 'the model card opens on the suggested representation');
  assert.equal(modelNode.data.lifecycle.props.suggested, 'plan', 'the representation menu marks it');
  // A person's model view or a newer version is their choice: the suggestion no longer applies.
  f.c.active!.placements.find(value => value.placementId === 'model-card')!.modelView = { camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 } } as CanvasPlacement['modelView'];
  f.c.state.artifacts = [anchorFile, { ...anchorFile, version: 2 }, glb];
  const after = nodes();
  assert.equal(after.find(value => value.id === 'model-card')!.data.body.props.suggested, undefined);
  assert.equal(after.find(value => value.id === 'model-card')!.data.lifecycle.props.suggested, undefined);
  assert.equal(after.find(value => value.id === 'anchor-card')!.data.body.props.representation, undefined);
});

test('requested text stays a result card even when composition puts its exact version in notes', t => {
  const f = fixture(t), file = { ...artifact('requested', 'Design.md'), version: 2, mediaType: 'text/markdown' };
  const ref = { artifactId: file.artifactId, version: file.version }, task = placement('intent', 'r');
  for (const declared of [true, false]) {
    const r = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: [ref], frozenInput: { ...run('r').frozenInput, intent: declared ? 'Make a facade' : 'Explain the facade' } });
    f.c.state.runs = [r]; f.c.state.artifacts = [file];
    f.c.state.areas = [{ ...area([task, { ...placement('written', file.artifactId, 'artifact'), width: 360, height: 260, resourceRef: { kind: 'artifact', resourceId: file.artifactId, version: 2 } }]), runRefs: ['r'] }];
    f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: declared ? 1 : 2, messages: [deliveryMessage(`${declared ? 'deliverable: text\n\n' : ''}Full answer`), compositionMessage({ ...composition(), notes: [ref] })] } as Conversation);
    const before = structuredClone(f.c.active!), rendered = workspace(t, f.c).render(), card = rendered.nodes.find(node => node.id === 'written');
    assert.ok(card, 'explicit and intent-based text both override composition notes');
    assert.equal(card.data.body.type.name, 'ArtifactText'); assert.equal(card.data.rowNotes, undefined);
    assert.equal(card.position.x, task.position.x + task.width + 30, 'the former notes entry participates in row layout');
    assert.equal(card.position.y, task.position.y);
    assert.equal(rendered.nodes.some(node => node.id.startsWith('row-slot:')), false, 'no duplicate summary card');
    assert.equal(rendered.nodes.some(node => node.data.rowNotes), false);
    assert.deepEqual(f.c.active!, before, 'classification does not persist');
  }
});

test('two incidental texts still fold when the turn also requests a text deliverable', t => {
  const f = fixture(t), files = ['requested', 'note-one', 'note-two'].map(id => ({ ...artifact(id, `${id}.md`), mediaType: 'text/markdown' }));
  const requested = { artifactId: 'requested', version: 1 }, notes = files.slice(1).map(file => ({ artifactId: file.artifactId, version: file.version }));
  const r = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: [requested], artifactRefs: [requested, ...notes] });
  f.c.state.runs = [r]; f.c.state.artifacts = files;
  f.c.state.areas = [{ ...area([placement('intent', 'r'), ...files.map(file => ({ ...placement(`card-${file.artifactId}`, file.artifactId, 'artifact'), width: 360, height: 260 }))]), runRefs: ['r'] }];
  for (const arranged of [false, true]) {
    f.c.acceptConversation({ conversationId: 'one', projectId: 'p', eventCursor: arranged ? 2 : 1, messages: [deliveryMessage('deliverable: text\n\nRequested answer'), ...(arranged ? [compositionMessage({ ...composition(), notes: [requested] })] : [])] } as Conversation);
    const rendered = workspace(t, f.c).render(), card = rendered.nodes.find(node => node.id === 'card-requested')!;
    assert.ok(card); assert.equal(rendered.nodes.some(node => /^card-note-/.test(node.id)), false);
    assert.equal(card.data.rowNotes.type, RowNotes); assert.equal(card.data.rowNotes.props.notes.length, 2);
    assert.deepEqual(card.data.rowNotes.props.notes.map((note: any) => note.props.artifact.artifactId), ['note-one', 'note-two']);
    assert.match(renderToStaticMarkup(h(RowNotes, { notes: [h('p', { key: 1 }, 'one'), h('p', { key: 2 }, 'two')] })), /2 条说明/);
    assert.equal(rendered.nodes.some(node => node.id.startsWith('row-slot:')), false);
  }
});

test('requested text classification and summary slots match exact delivery versions', () => {
  const text = { ...artifact('written', 'answer.md'), version: 2, mediaType: 'text/markdown' };
  const r = run('r', { phase: 'terminal', outcome: 'succeeded', deliverableRefs: [{ artifactId: 'written', version: 2 }] });
  const delivery = rowDelivery(r, [deliveryMessage('deliverable: text\n\nAnswer')]);
  assert.equal(isRequestedTextDeliverable(r, delivery, text), true);
  assert.equal(isRequestedTextDeliverable(r, delivery, { ...text, version: 1 }), false);
  assert.equal(isRequestedTextDeliverable(r, delivery, artifact('image')), false);
  assert.equal(isRequestedTextDeliverable(r, delivery, undefined), false);
  assert.equal(isRequestedTextDeliverable(r, { ...delivery, requestedText: false }, text), false);
  assert.equal(isRequestedTextDeliverable({ ...r, deliverableRefs: [] }, delivery, text), false);
  const box = { x: 0, y: 0, width: 340, height: 250 };
  assert.deepEqual(rowSlots(r, box, 1, delivery, [text]), []);
  assert.equal(rowSlots(r, box, 1, delivery, [{ ...text, version: 1 }])[0]?.kind, 'text', 'a previous version cannot suppress the requested summary');
});

/** Attention decay (aimo-canvas-attention-decay 6.2/6.3): two finished turns, the dock on the second. */
function attentionFixture(t: TestContext) {
  const f = fixture(t);
  for (const id of ['r', 'r2']) Object.assign(f.runs.get(id)!, { phase: 'terminal', outcome: 'succeeded' });
  f.c.state.runs = [...f.runs.values()];
  // Both intent cards sit where the row grammar puts them, so neither counts as placed by hand.
  f.c.active!.placements.splice(0, f.c.active!.placements.length, placement('intent', 'r', 'task', 0, 0), placement('intent2', 'r2', 'task', 370, 0));
  f.c.selectThread('a', 'two', 'r2');
  return f;
}
const attentionAnchor = (anchorId: string, evidence: string, patch: Record<string, unknown> = {}) => ({
  schemaVersion: ANCHOR_SCHEMA, anchorId, title: `Anchor ${anchorId}`, kind: 'metric', target: { type: 'artifact.scalar', artifactRef: { artifactId: evidence, version: 1 }, jsonPointer: '/w', valueType: 'number', unit: 'm' },
  constraint: { operator: 'gte', value: 2.4, unit: 'm', sourceRefs: [{ kind: 'artifact', artifactRef: { artifactId: evidence, version: 1 } }] },
  state: { status: 'observed', value: 2.6, unit: 'm', observedAt: now, sourceRunId: 'observer', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: { artifactId: evidence, version: 1 } }], error: null },
  projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: 'owner', at: now }], ...patch,
});
async function placeAnchor(f: ReturnType<typeof fixture>, id: string, content: object, x: number) {
  const file = { ...artifact(id, `${id}.anchor.json`), mediaType: ANCHOR_MEDIA_TYPE, origin: 'uploaded' } as Artifact;
  const parsed = await readAnchorArtifact(file, async () => `data:application/json,${encodeURIComponent(JSON.stringify(content))}`);
  assert.ok('anchor' in parsed);
  f.c.state.artifacts = [...f.c.state.artifacts, file]; f.c.active!.placements.push(placement(id, id, 'artifact', x, 600));
  return file;
}

test('auto view after every turn ended folds other turns into derived strips, never hides them, and writes nothing', t => {
  const f = attentionFixture(t), before = structuredClone(f.c.active!.placements), view = workspace(t, f.c);
  let rendered = view.render();
  assert.equal(rendered.find(node => node.type === StatusBar)[0]!.props.viewMode, 'auto', 'the three-way view switch is unchanged');
  const strip = rendered.nodes.find(node => node.id === 'attention-fold:r') as any;
  assert.ok(strip, 'the finished turn outside the circle is a stage strip, not gone');
  assert.match(strip.className, /row-fold-strip/); assert.match(strip.className, /is-attention-fold/);
  assert.equal(strip.type, 'stage'); assert.equal(strip.data.author, undefined, 'a derived fold carries no author chip');
  assert.equal((rendered.nodes.find(node => node.id === 'intent') as any).hidden, true);
  assert.notEqual((rendered.nodes.find(node => node.id === 'intent2') as any).hidden, true, 'the turn the dock addresses stays');
  assert.equal(rendered.nodes.some(node => node.id === 'row-fold:r'), false, 'no saved fold is implied');
  strip.data.open();
  rendered = view.render();
  assert.equal(rendered.nodes.some(node => node.id === 'attention-fold:r'), false);
  assert.notEqual((rendered.nodes.find(node => node.id === 'intent') as any).hidden, true, 'opening the strip keeps the turn open for the session');
  assert.deepEqual(f.c.active!.placements, before);
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
});

test('a stale anchor reads "needs review" with its reason; the reason opens the replacing turn and its log', async t => {
  const f = attentionFixture(t);
  const derived = { ...artifact('derived', 'derived.png', 'r'), parentRefs: [{ artifactId: 'model', version: 1 }] } as Artifact;
  f.runs.get('r')!.artifactRefs = [{ artifactId: 'derived', version: 1 }];
  f.c.state.runs = [...f.runs.values()]; f.c.state.artifacts = [...f.c.state.artifacts, artifact('model'), derived];
  const file = await placeAnchor(f, 'stale-anchor', attentionAnchor('stale-anchor', 'model'), 0);
  f.runs.get('r2')!.frozenInput = { ...f.runs.get('r2')!.frozenInput, inputArtifactRefs: [{ artifactId: file.artifactId, version: 1 }] };
  f.c.state.runs = [...f.runs.values()];
  const view = workspace(t, f.c);
  let rendered = view.render();
  const body = rendered.nodes.find(node => node.id === 'stale-anchor')!.data.body;
  assert.equal(body.props.stale.reason, '依据已变 · 第 1 轮〈Make a facade〉');
  const html = renderToStaticMarkup(body);
  assert.match(html, /design-anchor-card is-satisfied is-stale/); assert.match(html, /待复核/); assert.match(html, /design-anchor-card-reason/);
  assert.doesNotMatch(html, /tertiary/);
  const intent2 = rendered.nodes.find(node => node.id === 'intent2')!.data.actions.find((action: any) => action.type === TaskCardBody)!;
  assert.equal(intent2.props.basisChanged, true, 'a turn that froze the stale anchor shows "basis changed"');
  assert.match(renderToStaticMarkup(h(TaskCardBody, intent2.props)), /依据已变/);
  assert.equal((rendered.nodes.find(node => node.id === 'intent') as any).hidden, true, 'the replacing turn starts folded');
  const frames: Array<() => void> = []; Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (callback: () => void) => frames.push(callback) });
  body.props.stale.open();
  for (const frame of frames.splice(0)) frame();
  rendered = view.render();
  assert.notEqual((rendered.nodes.find(node => node.id === 'intent') as any).hidden, true, 'the fold opens before focusing');
  assert.equal(f.c.selectedRunOf('a')?.runId, 'r'); assert.equal(f.c.state.openLogRunId, 'r');
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
});

test('unaffected satisfied anchors fold into "satisfied n" in the working view and open from the list', async t => {
  const f = attentionFixture(t);
  f.c.state.artifacts = [...f.c.state.artifacts, artifact('model'), artifact('model-b')];
  await placeAnchor(f, 'quiet-anchor', attentionAnchor('quiet-anchor', 'model-b'), 400);
  localStorage.setItem('aimo.canvas.stageViewMode', 'working');
  const view = workspace(t, f.c);
  let rendered = view.render();
  assert.equal(rendered.nodes.find(node => node.id === 'quiet-anchor')!.data.body.props.stale, undefined);
  assert.equal((rendered.nodes.find(node => node.id === 'quiet-anchor') as any).hidden, true);
  const chip = () => view.render().find(node => node.props?.className === 'attention-archive nodrag nopan')[0];
  assert.match(renderToStaticMarkup(chip()!), /满足 1/);
  elements(chip()).find(node => node.type === 'button')!.props.onClick();
  const item = elements(chip()).filter(node => node.type === 'button')[1]!;
  assert.equal(item.props.title, 'Anchor quiet-anchor');
  item.props.onClick();
  rendered = view.render();
  assert.notEqual((rendered.nodes.find(node => node.id === 'quiet-anchor') as any).hidden, true);
  assert.equal(chip(), undefined);
  assert.equal(f.requests.some(request => request.operation === 'updateCanvasTaskArea'), false);
});

test('the turn the dock addresses keeps its source turn open in either lens', t => {
  const f = attentionFixture(t);
  f.runs.get('r2')!.frozenInput = { ...f.runs.get('r2')!.frozenInput, previousRunId: 'r' };
  f.c.state.runs = [...f.runs.values()];
  const rendered = workspace(t, f.c).render();
  assert.equal(rendered.nodes.some(node => node.id === 'attention-fold:r'), false);
  assert.notEqual((rendered.nodes.find(node => node.id === 'intent') as any).hidden, true);
});

test('card ownership: a running turn folds with the results it already has, and the strip says it is still running', async t => {
  const f = arrangementFixture(t); const first = f.c.state.runs.find(value => value.runId === 'r')!;
  f.c.state.runs = f.c.state.runs.map(value => value.runId === 'r' ? { ...first, phase: 'running', outcome: null } as unknown as Run : value);
  await f.c.setRowCollapsed('a', 'r', true);
  assert.equal(f.c.active!.placements.find(value => value.placementId === 'intent')!.collapsed, true, 'a running turn can be folded');
  assert.deepEqual(f.c.foldedRows('a')[0]?.members.sort(), ['card-a', 'card-b', 'intent']);
  const rendered = workspace(t, f.c).render(), strip = rendered.nodes.find(value => value.id === 'row-fold:r')!;
  assert.equal(strip.data.kindText, '进行中 · 2 项成果');
  assert.ok(rendered.nodes.filter(value => ['intent', 'card-a', 'card-b'].includes(value.id)).every(value => (value as any).hidden));
  assert.equal((rendered.nodes.find(value => value.id === 'intent2') as any)?.hidden, undefined, 'the next turn stays');
});

test('card ownership: results line up with a task card drawn inside a group box', () => {
  const r = run('r', { deliverableRefs: [{ artifactId: 'a', version: 1 }] });
  const a = area([{ ...placement('box', 'box', 'group', 500, 400), width: 800, height: 400 }, { ...placement('intent', 'r', 'task', 24, 48), parentPlacementId: 'box' }, placement('card-a', 'a', 'artifact')]); a.runRefs = ['r'];
  const shown = projectRowPlacements(a, [r], [], new Set(['intent']));
  const intent = a.placements.find(value => value.placementId === 'intent')!;
  assert.deepEqual(shown.find(value => value.placementId === 'card-a')!.position, { x: 524 + intent.width + 30, y: 448 });
});

test('a synced TXT/Markdown upload keeps its text body without a producing turn; a note without a turn keeps its note body', () => {
  assert.equal(textBody({ mediaType: 'text/plain', name: 'brief.txt' }, false, false), true);
  assert.equal(textBody({ mediaType: 'text/markdown', name: 'brief.md' }, false, false), true);
  assert.equal(textBody({ mediaType: 'text/markdown', name: 'result.md' }, true, false), true);
  assert.equal(textBody({ mediaType: 'text/vnd.aimo.note+markdown', name: 'note.md' }, false, true), false);
  assert.equal(textBody({ mediaType: 'image/svg+xml', name: 'plan.svg' }, false, false), false);
});

test('a drawable body keeps one annotation wrapper whether or not the pen is on, so a live 3D view never remounts', () => {
  const drawable = { saveStroke: () => undefined, saveMark: () => undefined };
  assert.equal(annotatedBody(drawable), true, 'pen off');
  assert.equal(annotatedBody({ ...drawable, drawing: { color: 'red' } }), true, 'pen on');
  assert.equal(annotatedBody({}), false, 'a body that cannot carry marks renders bare');
  assert.equal(annotatedBody({ marks: [{}] }), true);
});

test('RC2: after a refresh a branch Cloud placed beside a source row at y≠0 is still automatic', t => {
  const f = fixture(t), branch = { ...placement('fork', 'r2', 'task', 1200, 320) };
  const restored = new DesignCanvasController(f.c.api, 'p', 'b'); t.after(() => restored.dispose());
  restored.state.areas = [area([placement('intent', 'r', 'task', 0, 320), branch])]; restored.state.runs = f.c.state.runs;
  assert.equal(restored.rowUserPlaced(restored.state.areas[0]!).size, 0);
  restored.state.areas[0]!.placements[1] = { ...branch, locked: true };
  assert.deepEqual([...restored.rowUserPlaced(restored.state.areas[0]!)], ['fork'], 'locking is a fact of hand placement');
});

test('RC6: a card without a position lands on the first clear spot, never on row 0', async t => {
  const f = fixture(t);
  const spot = f.c.clearSpot('a', { width: 340, height: 250 });
  const projected = projectRows(f.c.active!, f.c.state.runs, [], f.c.rowUserPlaced(f.c.active!), { messagesFor: value => f.c.messagesFor(value), artifacts: f.c.state.artifacts });
  assertNoOverlap([...absoluteBoxes(projected.placements), ...projected.slots.map(slot => ({ id: slot.id, ...slot.position, width: slot.width, height: slot.height })), { id: 'new', ...spot, width: 340, height: 250 }]);
  await f.c.addArtifact({ artifactId: 'upload', version: 1 }, 'a');
  assert.deepEqual(f.c.active!.placements.at(-1)!.position, spot);
});

test('review 2: files uploaded without a position take clear spots around existing cards and each other', t => {
  const f = fixture(t);
  f.c.state.areas = [{ ...f.c.active!, runRefs: [], placements: [placement('free', 'free', 'artifact', 380, 0), placement('first', 'first', 'artifact', 0, 0)] }];
  const queue = new UploadQueue(f.c); t.after(() => queue.clear());
  void queue.add([new File(['a'], 'a.txt', { type: 'text/plain' }), new File(['b'], 'b.txt', { type: 'text/plain' })], 'a').catch(() => undefined);
  const boxes = queue.snapshot().map(entry => ({ id: entry.id, ...entry.position, width: entry.width, height: entry.height }));
  assert.equal(boxes.length, 2);
  assertNoOverlap([...absoluteBoxes(f.c.active!.placements), ...boxes]);
});

test('review 3: the clear spot avoids cards at the size the canvas shows them, not their saved size', t => {
  const f = fixture(t);
  f.c.noteShownBoxes('a', [{ x: 0, y: 0, width: 340, height: 520 }]);
  const spot = f.c.clearSpot('a', { width: 340, height: 250 });
  assert.equal(spot.y, 520 + 60);
  assertNoOverlap([{ id: 'shown', x: 0, y: 0, width: 340, height: 520 }, { id: 'new', ...spot, width: 340, height: 250 }]);
});

test('uploads without a position land inside the visible canvas; when it is full the view follows the card', t => {
  const f = fixture(t), revealed: Array<{ x: number; y: number }> = [];
  f.c.view = { areaId: 'a', visible: () => [{ x: 4000, y: 3000, width: 1400, height: 600 }], reveal: box => revealed.push(box) };
  f.c.noteShownBoxes('a', [{ x: 0, y: 0, width: 340, height: 250 }]);
  const [first, second] = f.c.clearSpots('a', [{ width: 340, height: 250 }, { width: 340, height: 250 }]);
  for (const spot of [first!, second!]) assert.ok(spot.x >= 4000 && spot.x + 340 <= 5400 && spot.y >= 3000 && spot.y + 250 <= 3600);
  assertNoOverlap([{ id: 'a', ...first!, width: 340, height: 250 }, { id: 'b', ...second!, width: 340, height: 250 }]);
  assert.deepEqual(revealed, []);
  f.c.noteShownBoxes('a', [{ x: 3000, y: 2000, width: 3000, height: 2000 }]);
  const [hidden] = f.c.clearSpots('a', [{ width: 340, height: 250 }]);
  assert.equal(revealed.length, 1); assert.deepEqual({ x: revealed[0]!.x, y: revealed[0]!.y }, hidden);
});

test('a result put back in its row from the results chip stays automatic; a plain added card is a hand placement', async t => {
  const f = fixture(t);
  await f.c.addArtifact({ artifactId: 'back', version: 1 }, 'a', { x: 370, y: 0 }, true);
  await f.c.addArtifact({ artifactId: 'free', version: 1 }, 'a', { x: 2000, y: 0 });
  const id = (artifactId: string) => f.c.active!.placements.find(value => value.resourceRef.resourceId === artifactId)!.placementId;
  assert.equal(f.c.rowUserPlaced(f.c.active!).has(id('back')), false);
  assert.equal(f.c.rowUserPlaced(f.c.active!).has(id('free')), true);
});

test('selection-only references occupy the address row and removal leaves the dock at two rows', async t => {
  const { readFileSync } = await import('node:fs');
  const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-no-image.json', import.meta.url), 'utf8'));
  const f = fixture(t), ref = reference('capture');
  f.c.active!.draft.references = [ref];
  f.c.state.captureRecords = { [`${ref.artifactRef.artifactId}@${ref.artifactRef.version}`]: record };
  const renderDock = () => renderToStaticMarkup(h(DialogueDock, { controller: f.c, area: f.c.active! }));
  const html = renderDock();
  assert.match(html, /aimo-dock-selection/); assert.doesNotMatch(html, /aimo-dock-ref-count/);
  assert.equal((html.match(/class="aimo-dock-(?:address|input)-row"/g) ?? []).length, 2);
  const tree = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active! })).render();
  const remove = elements(tree).find(node => node.type === 'button' && node.props.className === 'aimo-dock-ref-remove')!;
  let removed: string | undefined; f.c.unreference = async id => { removed = id; f.c.active!.draft.references = []; };
  remove.props.onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(removed, ref.cardId); assert.doesNotMatch(renderDock(), /aimo-dock-selection/);
  assert.equal((renderDock().match(/class="aimo-dock-(?:address|input)-row"/g) ?? []).length, 2);
});

test('expanded references stay inside the address row instead of making a third dock row', t => {
  const f = fixture(t); f.c.active!.draft.references = [reference('a')];
  const view = dockHooks(() => DialogueDock({ controller: f.c, area: f.c.active! }));
  elements(view.render()).find(node => node.props.className === 'aimo-dock-ref-count')!.props.onClick();
  const tree = view.render() as React.ReactElement<any>;
  const direct = Children.toArray(tree.props.children).filter(isValidElement) as React.ReactElement<any>[];
  assert.deepEqual(direct.filter(node => node.type === 'div').map(node => node.props.className), ['aimo-dock-address-row', 'aimo-dock-input-row']);
  assert.ok(elements(direct[0]!).some(node => node.props.className === 'aimo-dock-references'));
});
