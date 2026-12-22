// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract, canonicalJson, type ArtifactRef, type InputRequest } from '@aimo/contracts';
import { AGENT_ANNOTATION_COLOR, annotationFor, validateAnnotateRequest, type AnnotateRequest } from '../src/canvas-agent-actions.js';
import { ANCHOR_SCHEMA, unverifiedAnchorState, type AnchorV1 } from '../src/anchor-entities.js';
import { actor, account, eventually, ManagedPiFactory, serviceAt } from './support/round2.js';
import { id, now } from '../src/store.js';
import type { PiCallbacks } from '../src/pi.js';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import { AiMoSessionService } from '../src/sessions.js';
import { deferredAnswerItems } from '../src/approval-mode.js';

const ref = { artifactId: 'image', version: 1 };
const request = (): AnnotateRequest => ({ artifactRef: ref, marks: [
  { kind: 'circle', box: { x: .1, y: .1, w: .3, h: .4 }, label: 'Corner' },
  { kind: 'box', box: { x: .5, y: .5, w: .5, h: .5 }, label: 'Facade' },
  { kind: 'arrow', points: [[1, 1], [0, 0]], label: 'Beam' },
] });

test('annotation validation rejects unknown shapes, coordinates, labels and counts before drawing', () => {
  const good = request(); assert.equal(validateAnnotateRequest(good).pageId, 'page-1');
  const mark = good.marks[0]!;
  for (const marks of [[], Array(9).fill(mark), [{ ...mark, kind: 'polygon' }], [{ ...mark, label: 'x'.repeat(41) }], [{ ...mark, label: '  ' }], [{ ...mark, box: { x: .8, y: 0, w: .3, h: .1 } }], [{ ...mark, box: { x: 0, y: 0, w: 0, h: 1 } }], [{ ...mark, points: [[0, 0], [1, 1]] }], [{ kind: 'arrow', points: [[0, 0], [0, 0]], label: 'same' }], [{ kind: 'arrow', points: [[0, 0], [1.1, 1]], label: 'outside' }], [{ kind: 'arrow', points: [[0, 0], [NaN, 1]], label: 'invalid' }]]) {
    assert.throws(() => validateAnnotateRequest({ ...good, marks }));
  }
  assert.doesNotThrow(() => validateAnnotateRequest({ ...good, marks: [{ ...mark, label: '🏠'.repeat(40) }] }));
  assert.throws(() => validateAnnotateRequest({ ...good, author: { kind: 'human' } }));
});

test('property: normalized shape conversion yields standard bounded stroke annotations with exact labels', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 1000 }), fc.integer({ min: 1, max: 1000 }), (iw, ih) => {
    for (const kind of ['circle', 'box'] as const) {
      const mark = { kind, box: { x: 0, y: 0, w: iw / 1000, h: ih / 1000 }, label: 'Edge' };
      const annotation = annotationFor(mark, { artifactRef: ref, pageId: 'page-2', marks: [mark] }, 'mark');
      assertContract('Annotation', annotation); assert.equal(annotation.kind, 'stroke');
      if (annotation.kind !== 'stroke') return;
      assert.ok(annotation.points.every(p => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
      assert.deepEqual(annotation.points[0], annotation.points.at(-1));
      assert.equal(annotation.text, 'Edge'); assert.equal(annotation.color, AGENT_ANNOTATION_COLOR);
      assert.deepEqual(annotation.coordinateSpace, { kind: 'normalized', width: 1, height: 1 });
    }
  }), { seed: 3501, numRuns: 100 });
});

async function fixture(t: TestContext, mode: 'ask' | 'yolo', work: (callbacks: PiCallbacks, runId: string, source: ArtifactRef, service: ReturnType<typeof serviceAt>) => Promise<void>, anchor = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-canvas-agent-'));
  let service: ReturnType<typeof serviceAt>, source: ArtifactRef;
  const factory = new ManagedPiFactory(async (_manager, callbacks, context) => work(callbacks, context.runId, source, service));
  service = serviceAt(directory, factory, true, { experience: false });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Canvas tools'), conversation = service.createConversation(actor, project.projectId, { title: 'Tools' });
  source = service.artifacts.createManaged(project.projectId, undefined, 'source.svg', '<svg/>', 'image', 'image/svg+xml', [], actor.principalId);
  if (anchor) {
    const content: AnchorV1 = { schemaVersion: ANCHOR_SCHEMA, anchorId: 'brief:count:1', title: 'Count', kind: 'metric', target: { type: 'rhino.objectCount', query: { names: ['Building'] } }, constraint: { operator: 'eq', value: 3, unit: '1', sourceRefs: [{ kind: 'artifact', artifactRef: source }] }, state: unverifiedAnchorState(), projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: actor.principalId, at: now() }] };
    source = service.artifacts.createAnchor(project.projectId, 'Count', JSON.stringify(content), content.authors[0]!);
  }
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Review the source.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [source], selectionRefs: [], annotations: [], approvalMode: mode });
  const finish = () => eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'model run did not finish');
  return { get service() { return service; }, source, project, receipt, finish,
    reopen: async () => { await service.close(); service = serviceAt(directory, factory, false, { experience: false }); },
  };
}

test('annotate uses the human board patch path, records agent provenance, is replay-safe and survives restart', async t => {
  let result: any;
  const f = await fixture(t, 'ask', async (callbacks, runId, source, service) => {
    const patch = service.patchBoard.bind(service); let calls = 0;
    service.patchBoard = (...args) => { calls++; return patch(...args); };
    const input = { ...request(), artifactRef: source, pageId: 'page-2' };
    result = await callbacks.annotate!('mark-call', input);
    assert.deepEqual(await callbacks.annotate!('mark-call', input), result); assert.equal(calls, 1);
    assert.throws(() => callbacks.annotate!('mark-call', { ...input, pageId: 'page-3' }), /reused/);
    const board = service.board(actor, service.getRun(actor, runId).run.frozenInput.boardId);
    assert.equal(board.annotations.length, 3);
    for (const annotation of board.annotations) {
      assert.match(annotation.annotationId, /:agent:/); assert.equal(annotation.color, AGENT_ANNOTATION_COLOR);
      const provenance = service.store.require<any>('annotation_author', canonicalJson([board.boardId, annotation.annotationId]));
      assert.deepEqual(provenance.author, result.author); assert.equal(provenance.author.kind, 'agent');
      assert.equal(provenance.author.runId, runId); assert.equal(provenance.author.toolCallId, 'mark-call');
    }
    await callbacks.complete('Annotations explain the referenced image.', []);
  });
  await f.finish(); assert.equal(f.service.getRun(actor, f.receipt.runId).run.outcome, 'succeeded');
  const board = f.service.board(actor, f.project.defaultBoardId);
  await f.reopen(); assert.deepEqual(f.service.board(actor, board.boardId), board);
  const note = f.service.conversation(actor, f.receipt.conversationId).messages.find(m => m.tool?.name === 'aimo_annotation')!;
  assert.equal(JSON.parse(note.text).purpose, 'note');
  const saved = f.service.patchBoard(actor, board.boardId, { expectedRevision: board.revision, operations: [{ kind: 'remove_annotation', annotationId: result.annotationIds[0] }] });
  assert.equal(saved.annotations.length, 2, 'a person deletes an AI mark through the usual board patch');
});

test('annotation rejects intermediate, foreign and wrong-version artifacts but accepts this run delivery', async t => {
  const f = await fixture(t, 'yolo', async (callbacks, runId, source, service) => {
    const generated = await callbacks.createVisual!('result', 'svg', '<svg></svg>', { kind: 'agent', runId, toolCallId: 'create', at: now() });
    assert.throws(() => callbacks.annotate!('intermediate', { ...request(), artifactRef: generated }), /frozen input or delivered/);
    assert.throws(() => callbacks.annotate!('wrong-version', { ...request(), artifactRef: { ...source, version: 2 } }), /frozen input or delivered/);
    const foreign = service.createProject(actor, 'Other');
    const otherRef = service.artifacts.createManaged(foreign.projectId, undefined, 'other.svg', '<svg/>', 'image', 'image/svg+xml', [], actor.principalId);
    assert.throws(() => callbacks.annotate!('foreign', { ...request(), artifactRef: otherRef }), /frozen input or delivered/);
    await callbacks.complete('Delivered result.', [generated]);
    await callbacks.annotate!('delivered', { ...request(), artifactRef: generated });
  });
  await f.finish(); assert.equal(f.service.getRun(actor, f.receipt.runId).run.outcome, 'succeeded', JSON.stringify(f.service.getRun(actor, f.receipt.runId).run.error));
  assert.equal(f.service.board(actor, f.project.defaultBoardId).annotations.length, 3);
});

test('anchor confirmation in ask is a pending suggestion; the human Confirm path applies it with human authorship', async t => {
  let proposal: any;
  const f = await fixture(t, 'ask', async (callbacks, _runId, source, service) => {
    const before = service.artifacts.list(service.artifacts.get(source).projectId).length;
    proposal = await callbacks.confirmAnchor!('confirm', source);
    assert.equal(proposal.status, 'suggested');
    assert.equal(service.artifacts.list(service.artifacts.get(source).projectId).length, before);
    await callbacks.complete('Confirmation proposed.', []);
  }, true);
  await f.finish();
  const original = JSON.parse(readFileSync(f.service.artifacts.path(f.source), 'utf8')) as AnchorV1;
  const confirmed = f.service.publishAnchor(actor, f.project.projectId, { parentAnchorRef: f.source, content: JSON.stringify({ ...original, parentAnchorRef: f.source }) });
  assert.equal(JSON.parse(readFileSync(f.service.artifacts.path(confirmed), 'utf8')).authors[0].kind, 'human');
  assert.equal(f.service.store.require<any>('canvas_decision_proposal', proposal.proposalId).status, 'applied');
});

test('yolo confirms through the same publication path with agent author; a human can publish an overriding definition', async t => {
  let result: any;
  const f = await fixture(t, 'yolo', async (callbacks, _runId, source) => {
    result = await callbacks.confirmAnchor!('confirm', source); assert.equal(result.status, 'applied');
    assert.deepEqual(await callbacks.confirmAnchor!('confirm', source), result);
    await callbacks.complete('Confirmed anchor.', [result.artifactRef]);
  }, true);
  await f.finish(); assert.equal(f.service.getRun(actor, f.receipt.runId).run.outcome, 'succeeded');
  const confirmed = JSON.parse(readFileSync(f.service.artifacts.path(result.artifactRef), 'utf8')) as AnchorV1;
  assert.equal(confirmed.authors[0]!.kind, 'agent'); assert.deepEqual(confirmed.parentAnchorRef, f.source);
  const overridden = f.service.publishAnchor(actor, f.project.projectId, { parentAnchorRef: result.artifactRef, content: JSON.stringify({ ...confirmed, parentAnchorRef: result.artifactRef, constraint: { ...confirmed.constraint, value: 4 } }) });
  const human = JSON.parse(readFileSync(f.service.artifacts.path(overridden), 'utf8'));
  assert.equal(human.authors[0].kind, 'human'); assert.equal(human.constraint.value, 4);
  assert.deepEqual(human.state, unverifiedAnchorState());
});

for (const mode of ['ask', 'yolo'] as const) test(`${mode} decision answers use the same decision path with explicit provenance and human override`, async t => {
  let actionId = '', result: any, finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const f = await fixture(t, mode, async (callbacks, runId, _source, service) => {
    actionId = id();
    const input: InputRequest = { inputRequestId: actionId, runId, inputRevision: 0, createdAt: now(), status: 'open', blocking: false, questions: [{ questionId: 'direction', kind: 'choice', prompt: 'Choose a direction', required: true, options: [{ optionId: 'east', label: 'East' }, { optionId: 'west', label: 'West' }] }] };
    service.store.put('deferred_input_request', `${runId}:${actionId}`, input);
    const list: any = await callbacks.decide!('list', { action: 'list' }); assert.equal(list.actions[0].actionId, actionId);
    result = await callbacks.decide!('decide', { actionId, expectedRevision: 0, answers: [{ kind: 'choice', questionId: 'direction', optionId: 'east' }] });
    assert.equal(result.status, mode === 'ask' ? 'suggested' : 'applied');
    assert.deepEqual(await callbacks.decide!('decide', { actionId, expectedRevision: 0, answers: [{ kind: 'choice', questionId: 'direction', optionId: 'east' }] }), result);
    assert.equal(service.store.get('input_answer', `${runId}:${actionId}`) !== undefined, mode === 'yolo');
    await wait;
    callbacks.noticeDelivered?.(service.store.all<any>('deferred_input_answer').map(value => value.itemId));
    await callbacks.complete('Decision handled.', []);
  });
  await eventually(() => result !== undefined, 'decision tool did not finish');
  const source = f.service.store.require<InputRequest>('deferred_input_request', `${f.receipt.runId}:${actionId}`);
  f.service.decideTaskAction(actor, f.receipt.runId, actionId, { clientRequestId: id(), expectedRevision: source.inputRevision, answers: [{ kind: 'choice', questionId: 'direction', optionId: 'west' }] });
  const answer = f.service.store.require<any>('input_answer', `${f.receipt.runId}:${actionId}`);
  assert.equal(answer.answers[0].optionId, 'west'); assert.equal(answer.author.kind, 'human');
  if (mode === 'yolo') assert.ok(f.service.store.all<any>('decision_history').some(entry => entry.author.kind === 'agent' && entry.answers[0].optionId === 'east'));
  else assert.equal(f.service.store.require<any>('canvas_decision_proposal', result.proposalId).status, 'overridden');
  finish(); await f.finish(); assert.equal(f.service.getRun(actor, f.receipt.runId).run.outcome, 'succeeded');
  await f.reopen(); assert.equal(f.service.store.require<any>('input_answer', `${f.receipt.runId}:${actionId}`).author.kind, 'human');
});

test('real SDK exposes annotate, refuses an overflowing box and saves corrected marks through the production callback', { timeout: 20_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-annotate-sdk-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let turn = 0, failure: unknown, source: ArtifactRef;
  runtime.registerProvider('annotation-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'scripted', name: 'scripted', reasoning: false, input: ['text'], cost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
    let content: AssistantMessage['content'];
    const call = (name: string, args: Record<string, unknown>): AssistantMessage['content'] => [{ type: 'toolCall', id: `call-${turn}`, name, arguments: args }];
    try {
      assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_annotate'), JSON.stringify({turn, roles: context.messages.map(m => m.role), tools: getCurrentTools(context.messages)?.map(t => t.name)}));
      assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_confirm_anchor'));
      assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_decide'));
      assert.match(getCurrentSystemPrompt(context.messages)!, /annotations explain, they are not decisions/);
      switch (++turn) {
        case 1: content = call('aimo_annotate', { artifactRef: source, marks: [{ kind: 'box', box: { x: .9, y: .2, w: .3, h: .2 }, label: 'outside' }] }); break;
        case 2:
          assert.match(JSON.stringify(context.messages.at(-1)), /annotation_invalid/);
          content = call('aimo_annotate', { ...request(), artifactRef: source }); break;
        case 3:
          assert.match(JSON.stringify(context.messages.at(-1)), /annotationIds/);
          content = call('aimo_complete', { summary: 'Spatial explanation annotated.', artifactRefs: [] }); break;
        default: content = [{ type: 'text', text: 'Done.' }];
      }
    } catch (error) { failure = error; content = [{ type: 'text', text: 'Fixture failed.' }]; }
    const stopReason = content.some(part => part.type === 'toolCall') ? 'toolUse' : 'stop';
    const message: AssistantMessage = { role: 'assistant', content, stopReason, api: 'openai-completions', provider: 'annotation-test', model: 'scripted', timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  } });
  await runtime.setRuntimeApiKey('annotation-test', 'test-only');
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://localhost', accounts: [account], experience: false, pi: { provider: 'annotation-test', model: 'scripted', modelRuntime: runtime } });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Annotations'), conversation = service.createConversation(actor, project.projectId, { title: 'Annotate' });
  source = service.artifacts.createManaged(project.projectId, undefined, 'source.svg', '<svg/>', 'image', 'image/svg+xml', [], actor.principalId);
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Mark the corner, facade and beam.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [source], selectionRefs: [], annotations: [] });
  await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'SDK annotation run did not finish');
  assert.ifError(failure); assert.equal(turn, 4);
  assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded', JSON.stringify(service.getRun(actor, receipt.runId).run.error));
  assert.equal(service.board(actor, project.defaultBoardId).annotations.length, 3);
});

test('a person can override a finished AI decision without restarting completed execution', async t => {
  let actionId = '';
  const f = await fixture(t, 'yolo', async (callbacks, runId, _source, service) => {
    actionId = id();
    service.store.put('deferred_input_request', `${runId}:${actionId}`, { inputRequestId: actionId, runId, inputRevision: 0, createdAt: now(), status: 'open', blocking: false, questions: [{ questionId: 'direction', kind: 'choice', prompt: 'Direction', required: true, options: [{ optionId: 'east', label: 'East' }, { optionId: 'west', label: 'West' }] }] });
    await callbacks.decide!('apply', { actionId, expectedRevision: 0, answers: [{ questionId: 'direction', kind: 'choice', optionId: 'east' }] });
    const notices = deferredAnswerItems(service.store, runId);
    assert.equal(JSON.parse(notices[0]!.content).author.kind, 'agent');
    assert.match(JSON.parse(notices[0]!.content).guidance, /agent applied/);
    callbacks.noticeDelivered?.(notices.map(value => value.id));
    await callbacks.complete('Decision recorded.', []);
  });
  await f.finish();
  const decision = { clientRequestId: id(), expectedRevision: 1, answers: [{ questionId: 'direction', kind: 'choice' as const, optionId: 'west' }] };
  assert.throws(() => f.service.decideTaskAction(actor, f.receipt.runId, actionId, { ...decision, expectedRevision: 0 }), /already answered/);
  const result = f.service.decideTaskAction(actor, f.receipt.runId, actionId, decision);
  assert.equal(result.phase, 'terminal'); assert.equal(result.outcome, 'succeeded');
  assert.equal(f.service.store.require<any>('input_answer', `${f.receipt.runId}:${actionId}`).author.kind, 'human');
  assert.deepEqual(f.service.decideTaskAction(actor, f.receipt.runId, actionId, decision), result);
  assert.equal(f.service.store.all<any>('decision_history').filter(row => row.runId === f.receipt.runId).length, 2);
});
