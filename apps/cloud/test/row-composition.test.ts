// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fc from 'fast-check';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ArtifactRef, CanvasTaskArea, CanvasVisualAction } from '@aimo/contracts';
import { COMPOSITION_TIMEOUT_MS, REARRANGE_ROW, consultCompositionGate, createPiCompositionGatePort, createDurableCompositionGatePort, parseComposition, type CompositionFacts, type CompositionGatePort, type RowComposition } from '../src/row-composition.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { actor, eventually, ManagedPiFactory, serviceAt } from './support/round2.js';
import { id, now } from '../src/store.js';
import { ANCHOR_SCHEMA, unverifiedAnchorState } from '../src/anchor-entities.js';

const refs: ArtifactRef[] = ['one', 'two', 'three'].map(artifactId => ({ artifactId, version: 1 }));
const facts = (): CompositionFacts => ({ runId: 'run', intent: 'Explain the building', interjections: [], summary: 'Three results', processSummary: '', process: [], artifacts: refs.map(artifactRef => ({ artifactRef, name: artifactRef.artifactId, kind: 'json', mediaType: artifactRef.artifactId === 'three' ? 'text/plain' : 'application/json', sizeBytes: 80, dimensions: null, metrics: null, requested: null, ...(artifactRef.artifactId === 'one' ? { anchor: { anchorId: 'count', target: null, constraint: null, state: null } } : {}) })) });
const composition = (): RowComposition => ({ primary: [refs[0]!], supporting: [refs[1]!], notes: [refs[2]!], compare: [{ artifactRefs: refs.slice(0, 2), view: 'plan' }], projection: { count: 'table' } });

test('closed composition vocabulary rejects unknown fields, projection values, duplicates and non-delivered versions', () => {
  assert.deepEqual(parseComposition(JSON.stringify(composition()), facts()), composition());
  const invalid = [
    { ...composition(), layout: 'grid' }, { ...composition(), primary: refs },
    { ...composition(), projection: { count: 'perspective' } }, { ...composition(), projection: { foreign: 'plan' } },
    { ...composition(), projection: { count: ['table'] } },
    { ...composition(), supporting: [{ artifactId: 'two', version: 2 }] },
    { ...composition(), notes: [{ artifactId: 'foreign', version: 1 }] },
    { ...composition(), notes: [refs[0]] }, { ...composition(), notes: [] },
    { ...composition(), compare: [{ artifactRefs: [refs[0]], mode: 'diff' }] },
    { ...composition(), compare: [{ artifactRefs: [refs[0], { artifactId: 'foreign', version: 1 }] }] },
    { ...composition(), compare: [{ artifactRefs: refs.slice(0, 2), view: 12 }] },
    { ...composition(), notes: ['prose instead of an exact reference'] },
  ];
  for (const value of invalid) assert.equal(parseComposition(JSON.stringify(value), facts()), undefined, JSON.stringify(value));
  fc.assert(fc.property(fc.string({ minLength: 1 }).filter(s => !['table', 'plan', 'section', 'elevation'].includes(s)), value => {
    assert.equal(parseComposition(JSON.stringify({ ...composition(), projection: { count: value } }), facts()), undefined);
  }), { seed: 3401, numRuns: 80 });
});

test('non-text and explicitly requested text notes become supporting; compare views use only preset vocabulary', () => {
  for (const mediaType of ['image/png', 'model/gltf-binary', 'application/json', 'application/vnd.aimo.anchor+json']) {
    const input = facts(); input.artifacts[2]!.mediaType = mediaType;
    const parsed = parseComposition(JSON.stringify(composition()), input)!;
    assert.deepEqual(parsed.notes, []); assert.deepEqual(parsed.supporting, [refs[1], refs[2]]);
  }
  const requested = facts(); requested.artifacts[2]!.requested = true;
  assert.deepEqual(parseComposition(JSON.stringify(composition()), requested)!.notes, []);
  for (const view of ['plan', 'section', 'elevation', 'axon', 'street']) {
    assert.ok(parseComposition(JSON.stringify({ ...composition(), compare: [{ artifactRefs: refs.slice(0, 2), view }] }), facts()));
  }
  for (const view of ['table', 'perspective', 'arbitrary', '']) assert.equal(parseComposition(JSON.stringify({ ...composition(), compare: [{ artifactRefs: refs.slice(0, 2), view }] }), facts()), undefined);
});

test('timeout, provider error and malformed output yield no composition; late answers stay discarded', async () => {
  assert.equal(COMPOSITION_TIMEOUT_MS, 2000);
  let signal: AbortSignal | undefined, finish!: (value: string) => void;
  const promise = new Promise<string>(resolve => { finish = resolve; });
  const result = await consultCompositionGate(async (_facts, incoming) => { signal = incoming; return promise; }, facts(), 15);
  assert.equal(result, undefined); assert.equal(signal!.aborted, true);
  finish(JSON.stringify(composition())); await Promise.resolve(); assert.equal(result, undefined);
  assert.equal(await consultCompositionGate(async () => { throw new Error('offline'); }, facts()), undefined);
  assert.equal(await consultCompositionGate(async () => 'not JSON', facts()), undefined);
  assert.equal(await consultCompositionGate(undefined, facts()), undefined);
});

test('Pi composition port selects workers tiers.fast, makes one text call and uses minimal reasoning', async () => {
  const calls: any[] = [];
  const model = { provider: 'openai-codex', id: 'gpt-6-luna', api: 'openai-codex-responses', input: ['text'], reasoning: true };
  const runtime = { getModel: (provider: string, id: string) => provider === model.provider && id === model.id ? model : undefined, hasConfiguredAuth: () => true,
    completeSimple: async (...args: unknown[]) => { calls.push(args); return { content: [{ type: 'text', text: JSON.stringify(composition()) }] }; } };
  const policy = { revision: 'r', allowed: [model], aliases: { luna: { provider: model.provider, id: model.id } }, presets: { quick: { model: 'luna', thinkingLevel: 'max' } }, tiers: { fast: 'quick' } } as unknown as WorkerModelPolicy;
  const port = createPiCompositionGatePort({ runtime: async () => runtime as unknown as ModelRuntime, policy });
  assert.deepEqual(await consultCompositionGate(port, facts()), composition());
  assert.equal(calls.length, 1); assert.equal(calls[0][0], model);
  assert.equal(calls[0][2].reasoning, 'minimal'); assert.ok(calls[0][2].signal instanceof AbortSignal);
  assert.deepEqual(calls[0][1].messages[0].content.map((v: any) => v.type), ['text']);
});

test('production composition uses the Durable registry and workers fast tier without a legacy factory', async () => {
  const calls: any[] = [];
  const model = { provider: 'openai-codex', id: 'gpt-6-luna' };
  const registry = { getModel: (provider: string, id: string) => provider === model.provider && id === model.id ? model : undefined,
    checkAuth: async (provider: string, options: any) => { assert.equal(provider, model.provider); assert.ok(options.signal); return true; },
    completeSimple: async (...args: any[]) => { calls.push(args); return { stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(composition()) }] }; } };
  const policy = { revision: 'r', allowed: [model], aliases: { luna: model }, presets: { quick: { model: 'luna' } }, tiers: { fast: 'quick' } } as WorkerModelPolicy;
  const port = createDurableCompositionGatePort({ models: registry, roles: { workerFast: { provider: 'ignored', id: 'ignored' } } } as never, policy);
  assert.deepEqual(await consultCompositionGate(port, facts()), composition());
  assert.equal(calls.length, 1); assert.equal(calls[0][0], model); assert.equal(calls[0][2].reasoning, 'minimal');
});

async function fixture(t: TestContext, gate: CompositionGatePort, rejectedCompletion = false, richFacts = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-composition-'));
  let service: ReturnType<typeof serviceAt>;
  const factory = new ManagedPiFactory(async (manager, callbacks, context) => {
    const delivered = [];
    manager.appendMessage({ role: 'user', content: 'Also explain the east elevation.', timestamp: Date.now() });
    callbacks.syncHistory();
    if (richFacts) {
      const projectId = service.getRun(actor, context.runId).projectId;
      const source = service.artifacts.createManaged(projectId, context.runId, 'measurements.json', JSON.stringify({ dimensions: { width: 10, height: 20 }, metrics: { count: 3 } }), 'json', 'application/json');
      // A saved model-derived plan names this exact version; the gate may only suggest that kind for it.
      service.store.transaction(() => service.store.put('design_representation', `${projectId}:plan-1:1`, { representationId: 'plan-1', projectId, version: 1, representation: { kind: 'plan', sourceRef: { sourceModelRef: source } } }));
      const author = { kind: 'agent' as const, runId: context.runId, toolCallId: id(), at: now() };
      delivered.push(source, await callbacks.createVisual!('count', 'anchor', JSON.stringify({ schemaVersion: ANCHOR_SCHEMA, anchorId: 'count', title: 'Count', kind: 'metric', target: { type: 'artifact.scalar', artifactRef: source, jsonPointer: '/metrics/count', valueType: 'number', unit: '1' }, constraint: { operator: 'eq', value: 3, unit: '1', sourceRefs: [{ kind: 'artifact', artifactRef: source }] }, state: unverifiedAnchorState(), projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [author] }), author));
      delivered.push(await callbacks.createVisual!('requested-description', 'html', '<p>Requested text.</p>', author));
    } else for (let i = 0; i < 3; i++) delivered.push(await callbacks.createVisual!(`result-${i}`, 'html', `<p>Result ${i}</p>`, { kind: 'agent', runId: context.runId, toolCallId: id(), at: now() }));
    await callbacks.complete(rejectedCompletion ? '' : 'deliverable: cards\nexpected: 3\n\nThree verified outputs.', delivered);
  });
  service = serviceAt(directory, factory, true, { compositionGate: gate, experience: false });
  let areas = new CanvasTaskAreas(service);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = service.createProject(actor, 'Composition'), conversation = service.createConversation(actor, project.projectId, { title: 'Row' });
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: id() });
  const action = (intent: string, runId?: string): CanvasVisualAction => {
    const latest = service.store.require<CanvasTaskArea>('canvas_task_area', area.areaId), clientRequestId = id();
    return { clientRequestId, conversationId: conversation.conversationId, expectedAreaRevision: latest.revision, expectedWorkingSetRevision: 0, intent: { clientRequestId, intent, boardId: area.boardId, expectedBoardRevision: service.board(actor, area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], ...(runId ? { previousRunId: runId } : {}) } };
  };
  const accepted = areas.submit(actor, area.areaId, action(richFacts ? 'Deliver measurements.json and requested-description.html with a count anchor.' : 'Deliver result-0 and two supporting outputs.'));
  const finish = () => eventually(() => service.getRun(actor, accepted.receipt.runId).run.phase === 'terminal', 'run not settled');
  const messages = () => service.conversation(actor, conversation.conversationId).messages.filter(m => m.tool?.name === 'aimo_composition');
  return { get service() { return service; }, get areas() { return areas; }, factory, area, accepted, action, finish, messages,
    reopen: async () => { await service.close(); service = serviceAt(directory, factory, false, { compositionGate: gate, experience: false }); areas = new CanvasTaskAreas(service); },
  };
}

const arrange = (input: CompositionFacts): string => JSON.stringify({ primary: [input.artifacts[1]!.artifactRef], supporting: [input.artifacts[0]!.artifactRef], notes: [input.artifacts[2]!.artifactRef], compare: [] });

test('verified completion waits for composition before any placement; messages, grouping and cache survive restart', async t => {
  let release!: () => void, calls = 0, received: CompositionFacts | undefined;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, async input => { calls++; received = input; await wait; return arrange(input); });
  await eventually(() => calls === 1, 'gate not reached');
  assert.ok(f.service.getRun(actor, f.accepted.receipt.runId).completion, 'verification precedes the gate');
  assert.equal(f.areas.read(actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').length, 0, 'polling cannot place outputs while the gate waits');
  assert.match(received!.summary, /Three verified/); assert.ok(received!.interjections.some(s => /east elevation/.test(s)));
  assert.equal(received!.artifacts.length, 3); assert.ok(received!.artifacts.every(a => a.sizeBytes > 0 && a.mediaType === 'text/html'));
  release(); await f.finish();
  assert.equal(f.service.getRun(actor, f.accepted.receipt.runId).run.outcome, 'succeeded');
  const placed = f.areas.read(actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact');
  assert.deepEqual(placed.map(p => ({ x: p.position.x, y: p.position.y, width: p.width, height: p.height })), [{ x: 370, y: 0, width: 750, height: 260 }, { x: 1150, y: 0, width: 360, height: 260 }]);
  assert.equal(f.messages().length, 1); const message = f.messages()[0]!;
  assert.equal(message.runId, f.accepted.receipt.runId); assert.deepEqual(JSON.parse(message.text), JSON.parse(arrange(received!)));
  assert.ok(f.service.store.replay(f.accepted.receipt.conversationId, 0).some(e => e.type === 'message.completed' && e.payload.tool?.name === 'aimo_composition'));
  await f.reopen(); assert.deepEqual(f.messages(), [message]);
  f.areas.read(actor, f.area.areaId); await f.service.composition.compose(message.runId!); assert.equal(calls, 1);
});

test('rearrange replaces one message, preserves user placement, changes automatic widths and deduplicates retries', async t => {
  let calls = 0;
  const f = await fixture(t, async input => { calls++; return calls === 1 ? arrange(input) : JSON.stringify({ primary: [input.artifacts[0]!.artifactRef], supporting: [input.artifacts[1]!.artifactRef, input.artifacts[2]!.artifactRef], notes: [], compare: [] }); });
  await f.finish(); const oldMessage = f.messages()[0]!;
  const area = f.areas.read(actor, f.area.areaId), primary = area.placements.find(p => p.width === 750)!;
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const moved = { ...primary, position: { x: -600, y: 600 } };
  f.areas.update(actor, areaId, { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision, placements: area.placements.map(p => p.placementId === primary.placementId ? moved : p) });
  const request = f.action(REARRANGE_ROW, f.accepted.receipt.runId);
  const [a, b] = await Promise.all([f.areas.submitRouted(actor, areaId, request), f.areas.submitRouted(actor, areaId, request)]);
  assert.equal(a.receipt.runId, f.accepted.receipt.runId); assert.deepEqual(a, b); assert.equal(calls, 2);
  assert.equal(f.factory.opens, 1, 'rearranging never starts a conversation model run');
  const placed = a.area.placements.filter(p => p.resourceRef.kind === 'artifact');
  assert.deepEqual(placed.find(p => p.placementId === moved.placementId), moved);
  assert.ok(placed.some(p => p.placementId !== moved.placementId && p.width === 750));
  assert.equal(f.messages().length, 1); assert.equal(f.messages()[0]!.messageId, oldMessage.messageId); assert.notEqual(f.messages()[0]!.text, oldMessage.text);
  assert.deepEqual(await f.areas.submitRouted(actor, areaId, request), a); assert.equal(calls, 2);
  await assert.rejects(f.areas.submitRouted(actor, areaId, { ...request, expectedAreaRevision: request.expectedAreaRevision + 1 }), /reused/);
});

test('gate failures emit a default composition and place all outputs by the default rule; failed verification skips the gate', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; throw new Error('provider unavailable'); });
  await f.finish(); assert.equal(f.messages().length, 1); assert.equal(calls, 1);
  assert.equal(f.service.getRun(actor, f.accepted.receipt.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.areas.read(actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').map(p => [p.position.x, p.width]), [[370, 360], [760, 360], [1150, 360]]);
  const rejected = await fixture(t, async () => { calls++; return undefined; }, true);
  await rejected.finish(); assert.equal(calls, 1); assert.equal(rejected.messages().length, 0);
});

test('two-second timeout publishes a default message and late model output never replaces the default placements', async t => {
  let resolve!: (text: string) => void, input!: CompositionFacts;
  const f = await fixture(t, async facts => { input = facts; return new Promise<string>(done => { resolve = done; }); });
  const start = Date.now(); await f.finish();
  assert.ok(Date.now() - start >= 1900); assert.equal(f.messages().length, 1);
  const before = f.areas.read(actor, f.area.areaId).placements;
  resolve(arrange(input)); await new Promise(done => setTimeout(done, 20));
  assert.equal(f.messages().length, 1); assert.deepEqual(f.areas.read(actor, f.area.areaId).placements, before);
});

test('a failed rearrangement replaces the old composition and restores automatic cards to defaults', async t => {
  let calls = 0;
  const f = await fixture(t, async input => { calls++; return calls === 1 ? arrange(input) : '{"unexpected":"layout"}'; });
  await f.finish(); assert.equal(f.messages().length, 1);
  const cursor = f.service.store.cursor(f.accepted.receipt.conversationId);
  const reply = await f.areas.submitRouted(actor, f.area.areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId));
  assert.equal(f.messages().length, 1);
  assert.deepEqual(JSON.parse(f.messages()[0]!.text).notes, []);
  assert.ok(f.service.store.replay(f.accepted.receipt.conversationId, cursor).some(e => e.type === 'message.completed' && e.payload.tool?.name === 'aimo_composition'));
  assert.deepEqual(reply.area.placements.filter(p => p.resourceRef.kind === 'artifact').map(p => [p.position.x, p.width]), [[370, 360], [760, 360], [1150, 360]]);
  await f.reopen(); assert.equal(f.messages().length, 1); assert.equal(calls, 2);
});

test('all-note composition places no automatic cards; unfinished or foreign rows cannot be rearranged', async t => {
  let release!: () => void, entered = false;
  const wait = new Promise<void>(done => { release = done; });
  const f = await fixture(t, async input => { entered = true; await wait; return JSON.stringify({ primary: [], supporting: [], notes: input.artifacts.map(a => a.artifactRef), compare: [] }); });
  await eventually(() => entered, 'gate not reached');
  await assert.rejects(f.areas.submitRouted(actor, f.area.areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId)), /finished/);
  release(); await f.finish();
  assert.equal(f.areas.read(actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').length, 0);
  const request = f.action(REARRANGE_ROW, f.accepted.receipt.runId);
  await assert.rejects(f.areas.submitRouted(actor, f.area.areaId, { ...request, conversationId: id() }), /scope/);
});

test('shutdown aborts a pending gate, and restart releases its placement barrier without another model call', async t => {
  let calls = 0, observedSignal: AbortSignal | undefined;
  const f = await fixture(t, async (_input, signal) => { calls++; observedSignal = signal; return new Promise<string>(() => {}); });
  await eventually(() => calls === 1, 'gate not reached');
  await f.reopen();
  assert.equal(observedSignal!.aborted, true);
  assert.equal(f.service.composition.state(f.accepted.receipt.runId)!.status, 'fallback');
  assert.equal(f.messages().length, 1);
  assert.equal(f.areas.read(actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').length, 3);
  assert.equal(calls, 1);
});

test('gate facts include artifact dimensions, measured values, explicit requests and anchor tension without inventing observations', async t => {
  let received: CompositionFacts | undefined;
  const f = await fixture(t, async input => { received = input; return JSON.stringify({ primary: [], supporting: input.artifacts.map(a => a.artifactRef), notes: [], compare: [], projection: { count: 'table' } }); }, false, true);
  await f.finish(); assert.equal(f.messages().length, 1);
  assert.deepEqual(received!.artifacts[0]!.dimensions, { width: 10, height: 20 });
  assert.deepEqual(received!.artifacts[0]!.metrics, { count: 3 });
  assert.equal(received!.artifacts[0]!.requested, true); assert.equal(received!.artifacts[2]!.requested, true);
  const anchor = received!.artifacts[1]!.anchor!;
  assert.equal(anchor.anchorId, 'count'); assert.deepEqual(anchor.state, unverifiedAnchorState());
  assert.equal((anchor.constraint as { value: number }).value, 3);
  assert.deepEqual(received!.artifacts[0]!.representations, ['plan']);
  assert.deepEqual(received!.artifacts[1]!.representations, ['table', 'plan', 'section', 'elevation']);
  assert.equal(received!.artifacts[2]!.representations, undefined, 'cards without a second representation are never offered one');
  assert.equal(received!.inputs, undefined);
});

test('projection generalizes to any delivered version with an existing representation; input purposes are a closed vocabulary', () => {
  const input = facts();
  input.artifacts[0]!.representations = ['table', 'plan', 'section', 'elevation'];
  input.artifacts[1]!.representations = ['plan', 'section'];
  input.inputs = [{ artifactRef: { artifactId: 'site', version: 2 }, name: 'site.png', kind: 'image', mediaType: 'image/png' }];
  const valid = { ...composition(), projection: { count: 'table', 'two@1': 'section' }, inputPurposes: { 'site@2': 'constraint' } };
  assert.deepEqual(parseComposition(JSON.stringify(valid), input), valid);
  assert.deepEqual(parseComposition(JSON.stringify({ ...composition(), projection: { 'one@1': 'plan' } }), input)!.projection, { 'one@1': 'plan' }, 'anchors may be keyed by exact version too');
  // Missing optional suggestions fall back to the current defaults.
  const bare = parseComposition(JSON.stringify({ primary: [refs[0]], supporting: [refs[1]], notes: [refs[2]], compare: [] }), input)!;
  assert.equal(bare.projection, undefined); assert.equal(bare.inputPurposes, undefined);
  for (const invalid of [
    { ...composition(), projection: { 'two@1': 'elevation' } }, // a representation this artifact lacks
    { ...composition(), projection: { 'three@1': 'table' } }, // no representation at all
    { ...composition(), projection: { 'two@2': 'plan' } }, // not the delivered version
    { ...composition(), projection: { 'foreign@1': 'plan' } },
    { ...composition(), projection: { count: 'table', 'one@1': 'plan' } }, // one artifact, two suggestions
    { ...composition(), projection: { 'two@1': 'perspective' } },
    { ...composition(), inputPurposes: { 'site@1': 'constraint' } }, // unknown input version
    { ...composition(), inputPurposes: { 'one@1': 'reference' } }, // an output is not an input
    { ...composition(), inputPurposes: { 'site@2': 'unspecified' } },
    { ...composition(), inputPurposes: { 'site@2': 'used as massing basis' } }, // free text is never accepted
    { ...composition(), inputPurposes: ['constraint'] },
  ]) assert.equal(parseComposition(JSON.stringify(invalid), input), undefined, JSON.stringify(invalid));
  assert.equal(parseComposition(JSON.stringify({ ...composition(), inputPurposes: { 'site@2': 'constraint' } }), facts()), undefined, 'no inputs means no purposes');
});

test('D15 validates bounded groups, protected terminal rows, and the exact completed-area overview', () => {
  const input = facts();
  input.area = { areaId: 'area', groupable: refs, adopted: [refs[0]!], humanExpanded: false,
    rows: ['run', 'old', 'older', 'oldest'].map(runId => ({ runId, terminal: true, humanEdited: false })) };
  const valid = { ...composition(), groups: [{ title: 'Alternatives', members: refs.slice(0, 2), collapsed: true }], collapse: { rows: ['old', 'older', 'oldest'] }, areaOverview: { title: 'Finished study', turns: 4, adopted: [refs[0]] } };
  assert.deepEqual(parseComposition(JSON.stringify(valid), input), valid);
  const invalid = [
    { ...valid, groups: [...valid.groups, ...valid.groups, ...valid.groups] },
    ...['', ' ', 'x'.repeat(41)].map(title => ({ ...valid, groups: [{ ...valid.groups[0], title }] })),
    { ...valid, groups: [{ ...valid.groups[0], collapsed: 'yes' }] },
    { ...valid, groups: [{ ...valid.groups[0], members: [{ artifactId: 'foreign', version: 1 }, refs[0]] }] },
    { ...valid, groups: [{ ...valid.groups[0], members: [refs[0], { ...refs[1], version: 2 }] }] },
    { ...valid, groups: [{ ...valid.groups[0], members: refs }] }, // A note has no card to group.
    { ...valid, groups: [...valid.groups, ...valid.groups] }, // No double parenting.
    { ...valid, groups: [{ ...valid.groups[0], style: 'stack' }] },
    { ...valid, collapse: { rows: ['run'] } }, { ...valid, collapse: { rows: ['foreign'] } },
    { ...valid, collapse: { rows: ['old', 'older', 'oldest', 'run'] } },
    { ...valid, collapse: { rows: ['old', 'old'] } }, { ...valid, collapse: { rows: ['old'], all: true } },
    { ...valid, areaOverview: { ...valid.areaOverview, turns: 3 } },
    { ...valid, areaOverview: { ...valid.areaOverview, adopted: [refs[1]] } },
    { ...valid, areaOverview: { ...valid.areaOverview, title: 'x'.repeat(161) } },
    { ...valid, areaOverview: { ...valid.areaOverview, applied: true } },
  ];
  for (const value of invalid) assert.equal(parseComposition(JSON.stringify(value), input), undefined, JSON.stringify(value));
  for (const field of ['terminal', 'humanEdited'] as const) {
    const changed = structuredClone(input); changed.area!.rows[1]![field] = field === 'humanEdited';
    assert.equal(parseComposition(JSON.stringify(valid), changed), undefined);
    assert.equal(parseComposition(JSON.stringify({ ...composition(), collapse: { rows: ['old'] } }), changed), undefined);
  }
  const busy = structuredClone(input); busy.area!.rows[0]!.terminal = false;
  assert.equal(parseComposition(JSON.stringify(valid), busy), undefined);
  const protectedArea = structuredClone(input); protectedArea.area!.humanExpanded = true;
  assert.equal(parseComposition(JSON.stringify(valid), protectedArea), undefined);
  const protectedGroup = structuredClone(input); protectedGroup.area!.groupable = [];
  assert.equal(parseComposition(JSON.stringify(valid), protectedGroup), undefined);
  assert.equal(parseComposition(JSON.stringify(valid), facts()), undefined);
  const unicode = { ...valid, groups: [{ ...valid.groups[0], title: '🌳'.repeat(40) }] };
  assert.ok(parseComposition(JSON.stringify(unicode), input));
  const four = structuredClone(input), fourth = { artifactId: 'four', version: 1 };
  four.artifacts.push({ ...four.artifacts[0]!, artifactRef: fourth }); four.area!.groupable.push(fourth);
  const twoGroups = { primary: [], supporting: [...refs, fourth], notes: [], compare: [], groups: [{ title: 'A', members: refs.slice(0, 2) }, { title: 'B', members: [refs[2], fourth] }] };
  assert.deepEqual(parseComposition(JSON.stringify(twoGroups), four), twoGroups);
});

test('D15 groups use relative placements, stable identities and shared edit authors; human edits survive restart and reflow', async t => {
  let calls = 0;
  const f = await fixture(t, async input => {
    calls++;
    return JSON.stringify({ ...JSON.parse(arrange(input)), groups: input.area?.groupable.length ? [{ title: 'Study', members: input.artifacts.slice(0, 2).map(a => a.artifactRef), collapsed: true }] : [] });
  });
  await f.finish();
  const initial = f.areas.read(actor, f.area.areaId), group = initial.placements.find(p => p.resourceRef.kind === 'group')!;
  assert.ok(group); assert.equal(group.collapsed, true);
  const members = initial.placements.filter(p => p.parentPlacementId === group.placementId);
  assert.equal(members.length, 2);
  assert.deepEqual(members.map(p => [p.position.x + group.position.x, p.position.y + group.position.y, p.width]), [[370, 0, 750], [1150, 0, 360]]);
  const edits = f.service.store.all<any>('canvas_area_edit');
  assert.equal(edits.at(-1).author.kind, 'agent'); assert.equal(edits.at(-1).author.runId, f.accepted.receipt.runId);
  await f.areas.submitRouted(actor, f.area.areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId));
  const again = f.areas.read(actor, f.area.areaId);
  assert.equal(again.placements.filter(p => p.resourceRef.kind === 'group').length, 1);
  assert.equal(again.placements.find(p => p.resourceRef.kind === 'group')!.placementId, group.placementId);
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = again;
  const moved = { ...group, collapsed: false, position: { x: -600, y: 400 } };
  f.areas.update(actor, areaId, { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision, placements: again.placements.map(p => p.placementId === group.placementId ? moved : p) });
  const owned = f.areas.read(actor, areaId).placements;
  await f.reopen();
  await f.areas.submitRouted(actor, areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId));
  assert.deepEqual(f.areas.read(actor, areaId).placements, owned);
  assert.equal(f.service.store.all<any>('canvas_row_interaction')[0].author.kind, 'human');
  assert.equal(calls, 3);
});

test('D15 revalidates a pending answer after a human moves the current task', async t => {
  let release!: () => void, entered = false;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, async input => { entered = true; await wait; return JSON.stringify({ ...JSON.parse(arrange(input)), groups: [{ title: 'Study', members: input.artifacts.slice(0, 2).map(a => a.artifactRef) }] }); });
  await eventually(() => entered, 'gate not entered');
  const area = f.areas.read(actor, f.area.areaId);
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  f.areas.update(actor, areaId, { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision, placements: area.placements.map(p => ({ ...p, position: { x: 100, y: 200 } })) });
  release(); await f.finish();
  assert.equal(f.service.composition.state(f.accepted.receipt.runId)!.status, 'ready');
  assert.equal(f.areas.read(actor, areaId).placements.some(p => p.resourceRef.kind === 'group'), false);
  assert.equal(JSON.parse(f.messages()[0]!.text).groups, undefined);
});

test('D15 a moved intention preserves the whole grouped row even after a failed rearrangement', async t => {
  let fail = false;
  const f = await fixture(t, async input => fail ? undefined : JSON.stringify({ ...JSON.parse(arrange(input)), groups: [{ title: 'Study', members: input.artifacts.slice(0, 2).map(a => a.artifactRef) }] }));
  await f.finish();
  const area = f.areas.read(actor, f.area.areaId);
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const changed = f.areas.update(actor, areaId, { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision,
    placements: area.placements.map(p => p.resourceRef.kind === 'task' ? { ...p, position: { x: -900, y: 600 } } : p) });
  fail = true;
  await f.areas.submitRouted(actor, areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId));
  const after = f.areas.read(actor, areaId);
  for (const placement of changed.placements) assert.deepEqual(after.placements.find(p => p.placementId === placement.placementId), placement);
  assert.equal(after.placements.filter(p => p.resourceRef.kind === 'group').length, 1);
  assert.equal(after.placements.filter(p => p.resourceRef.kind === 'artifact').length, 3, 'default restores the previously incidental note without moving saved cards');
});

for (const failure of [false, true]) test(`review 6: area edits during rearrangement preserve existing groups (provider failure: ${failure})`, async t => {
  let calls = 0, entered = false, release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, async input => {
    calls++;
    if (calls > 1) { entered = true; await waiting; if (failure) return undefined; }
    return JSON.stringify({ ...JSON.parse(arrange(input)), groups: [{ title: 'Study', members: input.artifacts.slice(0, 2).map(a => a.artifactRef) }] });
  });
  await f.finish();
  const area = f.areas.read(actor, f.area.areaId), originalPlacements = area.placements;
  const rearrange = f.areas.submitRouted(actor, area.areaId, f.action(REARRANGE_ROW, f.accepted.receipt.runId));
  await eventually(() => entered, 'gate not entered');
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  f.areas.update(actor, areaId, { ...fields, title: 'Human name', collapsed: true, expectedRevision: revision, expectedBoardRevision: boardRevision });
  release(); await rearrange;
  const result = f.areas.read(actor, areaId);
  assert.equal(result.title, 'Human name'); assert.equal(result.collapsed, true);
  for (const placement of originalPlacements) assert.deepEqual(result.placements.find(p => p.placementId === placement.placementId), placement);
  assert.equal(f.service.composition.state(f.accepted.receipt.runId)!.arrangementAbandoned, true);
  const spec = JSON.parse(f.messages()[0]!.text);
  assert.equal(spec.groups, undefined); assert.equal(spec.collapse, undefined); assert.equal(spec.areaOverview, undefined);
});
