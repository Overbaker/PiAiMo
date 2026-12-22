// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { buildModels, runtimeConversationBusy } from '../../../packages/durable-host/src/index.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { ConversationModelRouter } from '../src/durable/model-router.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { ProjectWorkspace } from '../src/workspace/index.js';
import { REARRANGE_ROW, type CompositionGatePort } from '../src/row-composition.js';
import { REDRAFT_BRIEF_ANCHORS } from '../src/anchor-seeding.js';
import { ANCHOR_SCHEMA, unverifiedAnchorState } from '../src/anchor-entities.js';
import { id, now } from '../src/store.js';
import { publishRowMessage } from '../src/row-messages.js';
import type { RunRecord } from '../src/records.js';
import type { CanvasTaskArea, CanvasVisualAction } from '@aimo/contracts';

async function eventually(check: () => boolean | Promise<boolean>, diagnostic: () => string = () => ''): Promise<void> {
  const until = Date.now() + 12_000;
  while (!await check()) { if (Date.now() > until) throw new Error('Durable row did not settle: ' + diagnostic()); await new Promise(resolve => setTimeout(resolve, 15)); }
}

async function fixture(t: TestContext, gate?: CompositionGatePort, brief = false, nativePolicy = false) {
  const directory = await mkdtemp(join(tmpdir(), 'aimo-durable-rows-')), settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text', 'image'], reasoning: true }] });
  const models = createModels(); models.setProvider(faux.provider);
  const compositionPolicyPath = nativePolicy ? join(directory, 'workers.json') : undefined;
  if (nativePolicy) {
    await writeFile(compositionPolicyPath!, JSON.stringify({ revision: 'rows-fast', allowed: [{ provider: faux.provider.id, id: 'parent' }], aliases: { luna: { provider: faux.provider.id, id: 'parent' } }, presets: { quick: { model: 'luna' } }, tiers: { fast: 'quick' } }));
    const complete = models.completeSimple.bind(models);
    models.completeSimple = (async (model: any, context: any, options: any) => {
      if (!context.systemPrompt?.startsWith('Arrange one completed design run.')) return complete(model, context, options);
      assert.equal(model.provider, faux.provider.id); assert.equal(model.id, 'parent'); assert.equal(options.reasoning, 'minimal');
      const answer = await gate!(JSON.parse(context.messages[0].content[0].text), options.signal);
      return fauxAssistantMessage(answer ?? '{}');
    }) as typeof models.completeSimple;
  }
  let legacyOpens = 0;
  const legacy = { history: () => [], open: async () => { legacyOpens++; throw new Error('Legacy must not run'); } };
  const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }];
  const workspace = new ProjectWorkspace({ projectDirectory: () => directory, ensure: async () => {}, stop: async () => {}, remove: async () => {}, exec: async () => ({ exitCode: 0, timedOut: false, stderr: Buffer.alloc(0), stdout: Buffer.from(JSON.stringify([{ name: 'brief', content: '### Requirement: Capacity\nThe design SHALL provide at least 3 buildings.\n#### Scenario: Scheme\n- **THEN** the count is at least 3.' }])) }) });
  workspace.prepare = async () => {};
  let service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000', accounts, piFactory: legacy, experience: false, compositionGate: nativePolicy ? undefined : gate, ...(brief ? { projectWorkspace: workspace } : {}) });
  const errors: unknown[] = [];
  const start = () => startCloudDurable({ sessions: service, dataDirectory: directory, settingsPath, compositionPolicyPath,
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'high' }, compaction: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'medium' } } }, { registry: models }),
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'rows' }, load: loadDurableExtension, onError: error => errors.push(error),
    fixture: { environment: async context => new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }) },
  });
  let ports = await start(), conversations = new DurableConversations(service, ports), http: CloudHttp | undefined;
  let router = new ConversationModelRouter(service.services, conversations), areas = new CanvasTaskAreas(service, undefined, router);
  const login = service.auth.createSession('owner'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = service.createProject(actor, 'Rows');
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, title: 'Area', expectedBoardRevision: 0, clientRequestId: id() });
  const close = async () => { if (http) { await http.close(); http = undefined; } else { await ports.close(); await service.close(); } };
  t.after(async () => { await close(); await rm(directory, { recursive: true, force: true }); });
  const current = () => service.store.require<CanvasTaskArea>('canvas_task_area', area.areaId);
  const action = (conversationId: string, intent: string, runId?: string): CanvasVisualAction => {
    const a = current(), clientRequestId = id();
    return { clientRequestId, conversationId, expectedAreaRevision: a.revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversationId).revision, intent: { clientRequestId, intent, boardId: a.boardId, expectedBoardRevision: service.board(actor, a.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], ...(runId ? { previousRunId: runId } : {}) } };
  };
  const fileDeliverables = (runId: string) => service.store.require<RunRecord>('run', runId).run.artifactRefs.map(ref => { const a = service.artifacts.get(ref); return { kind: 'file', artifactRef: ref, evidence: { sha256: a.contentHash, size: a.size } }; });
  const diagnostic = () => JSON.stringify({ errors: errors.map(String), runs: service.store.all<RunRecord>('run').map(r => ({ phase: r.run.phase, outcome: r.run.outcome, completion: r.completion, refs: r.run.artifactRefs })), seedErrors: service.store.all('brief_anchor_seed_error'), messages: service.store.all<any>('durable_message').map(m => ({ role: m.role, tool: m.tool, text: m.text.slice(0, 2500) })) });
  const request = async (path: string, method = 'GET', body?: unknown) => {
    if (!http) { http = new CloudHttp(service, { publicUrl: 'http://localhost:3000', durable: ports }); await http.listen(0); }
    const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    return fetch(`http://127.0.0.1:${address.port}/api/v1/${path}`, { method, headers: { cookie: `aimo_session=${login.sessionId}`, 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  const get = async (path: string) => {
    const response = await request(path);
    assert.equal(response.status, 200); return response.json() as Promise<any>;
  };
  return { get service() { return service; }, get ports() { return ports; }, get conversations() { return conversations; }, get areas() { return areas; }, get legacyOpens() { return legacyOpens; }, actor, project, area, faux, errors, action, current, fileDeliverables, diagnostic, get, request,
    reopen: async () => { await close(); service = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://localhost:3000', accounts, piFactory: legacy, experience: false, compositionGate: nativePolicy ? undefined : gate, ...(brief ? { projectWorkspace: workspace } : {}) }); ports = await start(); conversations = new DurableConversations(service, ports); router = new ConversationModelRouter(service.services, conversations); areas = new CanvasTaskAreas(service, undefined, router); },
  };
}

test('Durable declaration → visual delivery → composition → restart snapshot and failed rearrangement reset', { timeout: 30_000 }, async t => {
  let gateCalls = 0, fail = false;
  const f = await fixture(t, async facts => { gateCalls++; if (fail) throw new Error('offline'); return JSON.stringify({ primary: [facts.artifacts[0]!.artifactRef], supporting: [facts.artifacts[1]!.artifactRef], notes: [facts.artifacts[2]!.artifactRef], compare: [{ artifactRefs: facts.artifacts.slice(0, 2).map(a => a.artifactRef), view: 'plan' }] }); }, false, true);
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'User discussion' });
  const active = () => f.service.store.require<string>('durable_active_run', conversation.conversationId);
  const call = (name: string, args: Record<string, unknown>, callId: string) => fauxAssistantMessage(fauxToolCall(name, args, { id: callId }), { stopReason: 'toolUse' });
  f.faux.setResponses([
    call('aimo_declare_delivery', { deliverable: 'cards', expected: 3 }, 'declare'),
    () => {
      const early = f.service.store.require<any>('durable_message', `delivery:${active()}`);
      assert.equal(early.text, 'deliverable: cards\nexpected: 3'); assert.equal(early.tool.status, 'running'); assert.equal(gateCalls, 0);
      return call('aimo_create_visual', { name: 'main', format: 'html', content: '<p>Main result</p>' }, 'main');
    },
    call('aimo_create_visual', { name: 'support', format: 'html', content: '<p>Support result</p>' }, 'support'),
    call('aimo_create_visual', { name: 'note', format: 'html', content: '<p>Incidental note</p>' }, 'note'),
    () => call('aimo_complete', { summary: 'Results delivered.', deliverables: f.fileDeliverables(active()) }, 'complete'),
    () => call('aimo_annotate', { artifactRef: f.service.store.require<RunRecord>('run', active()).run.deliverableRefs![0], marks: [{ kind: 'box', box: { x: .1, y: .1, w: .4, h: .4 }, label: 'Main result' }] }, 'annotate'),
    fauxAssistantMessage('Done.'),
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Deliver main.html and a supporting card.'));
  await eventually(async () => { await f.conversations.read(f.actor, conversation.conversationId); return f.service.composition.state(accepted.receipt.runId)?.status === 'ready' && f.service.board(f.actor, f.project.defaultBoardId).annotations.length === 1; }, f.diagnostic);
  const snapshot = await f.conversations.read(f.actor, conversation.conversationId);
  assert.equal(snapshot.currentRun!.outcome, 'succeeded', JSON.stringify(snapshot.currentRun));
  const message = snapshot.messages.find(m => m.tool?.name === 'aimo_composition')!; assert.ok(message);
  assert.equal(f.service.board(f.actor, f.project.defaultBoardId).annotations.length, 1);
  assert.ok(snapshot.messages.some(m => m.tool?.name === 'aimo_annotation'));
  assert.match(snapshot.messages.find(m => m.tool?.name === 'aimo_delivery')!.text, /^deliverable: cards\nexpected: 3\n/);
  assert.equal(snapshot.eventCursor, f.service.store.cursor(conversation.conversationId));
  assert.deepEqual(f.areas.read(f.actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').map(p => [p.position.x, p.position.y, p.width]), [[370, 0, 750], [1150, 0, 360]]);
  assert.equal(gateCalls, 1); assert.equal(f.legacyOpens, 0); assert.deepEqual(f.errors, []);
  assert.deepEqual((await f.get(`conversations/${conversation.conversationId}`)).messages.find((m: any) => m.messageId === message.messageId), message);
  await f.reopen();
  const restored = await f.conversations.read(f.actor, conversation.conversationId);
  assert.deepEqual(restored.messages.find(m => m.messageId === message.messageId), message); assert.equal(gateCalls, 1);
  assert.deepEqual((await f.get(`conversations/${conversation.conversationId}`)).messages.find((m: any) => m.messageId === message.messageId), message);
  const cursor = restored.eventCursor; fail = true;
  await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, REARRANGE_ROW, accepted.receipt.runId));
  const reset = (await f.conversations.read(f.actor, conversation.conversationId)).messages.find(m => m.messageId === message.messageId)!;
  assert.deepEqual(JSON.parse(reset.text), { primary: [], supporting: snapshot.currentRun!.deliverableRefs, notes: [], compare: [] });
  assert.ok(f.service.store.replay(conversation.conversationId, cursor).some(e => e.type === 'message.completed' && e.payload.messageId === message.messageId && e.payload.text === reset.text), 'another connected client receives the reset');
  assert.equal(f.areas.read(f.actor, f.area.areaId).placements.filter(p => p.resourceRef.kind === 'artifact').length, 3);
});

test('brief seeding and redrafting use Durable identities, preserve the empty user thread and place their anchor cards', { timeout: 30_000 }, async t => {
  const f = await fixture(t, undefined, true);
  const create = f.ports.composition.create.bind(f.ports.composition);
  let release!: () => void, reserved: string | undefined;
  const pending = new Promise<void>(resolve => { release = resolve; });
  f.ports.composition.create = async input => {
    reserved = input.context.conversationId;
    assert.equal(f.service.store.require<any>('canvas_background_conversation', reserved).purpose, 'brief_anchors');
    await pending; return create(input);
  };
  const responses = () => {
    const background = () => f.service.store.all<{ conversationId: string }>('canvas_background_conversation').at(-1)!.conversationId;
    const run = () => f.service.store.require<RunRecord>('run', f.service.store.require<string>('durable_active_run', background()));
    f.faux.setResponses([
      () => {
        const record = run(), source = record.run.frozenInputRefs[0]!;
        const requirement = JSON.parse(readFileSync(f.service.artifacts.path(source), 'utf8')).requirements[0];
        const content = { schemaVersion: ANCHOR_SCHEMA, anchorId: requirement.anchorId, title: 'Building count', kind: 'metric', target: { type: 'rhino.objectCount', query: { names: ['Building'] } }, constraint: { operator: 'gte', value: 3, unit: '1', sourceRefs: [{ kind: 'artifact', artifactRef: source, locator: '/requirements/0/text' }] }, state: unverifiedAnchorState(), projection: null, assetRefs: [], shared: [], parentAnchorRef: requirement.parentAnchorRef, authors: [{ kind: 'agent', runId: record.run.runId, toolCallId: 'draft', at: now() }] };
        return fauxAssistantMessage(fauxToolCall('aimo_create_visual', { name: 'Building count', format: 'anchor', content: JSON.stringify(content) }, { id: id() }), { stopReason: 'toolUse' });
      },
      () => fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'Brief anchor drafted.', deliverable: 'cards', expected: 1, deliverables: f.fileDeliverables(run().run.runId) }, { id: id() }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('Drafted.'),
    ]);
  };
  responses(); f.areas.read(f.actor, f.area.areaId);
  await eventually(() => !!reserved, f.diagnostic);
  assert.deepEqual((await f.get(`projects/${f.project.projectId}/conversations`)).conversations, [], 'reserved background identity is hidden before runtime creation resolves');
  for (const [path, method] of [[`conversations/${reserved}`, 'GET'], [`conversations/${reserved}/runs`, 'POST'], [`conversations/${reserved}/abort`, 'POST']]) {
    const response = await f.request(path!, method!, method === 'GET' ? undefined : {});
    assert.equal(response.status, 403); assert.equal((await response.json() as any).code, 'conversation_forbidden');
  }
  f.ports.composition.create = create; release();
  await eventually(() => { f.areas.read(f.actor, f.area.areaId); return f.service.store.get<any>('brief_anchor_seed', f.project.projectId)?.status === 'succeeded'; }, f.diagnostic);
  assert.deepEqual(f.current().discussionRefs, []); assert.equal(f.current().runRefs.length, 1);
  const first = f.service.store.require<RunRecord>('run', f.current().runRefs[0]!);
  assert.equal(first.durable, true); assert.equal(f.conversations.metadata.read(first.run.conversationId).runtime, 'durable-1');
  assert.ok(f.conversations.metadata.read(first.run.conversationId).durableId);
  await assert.rejects(f.conversations.read(f.actor, first.run.conversationId), /access is not granted/);
  await assert.rejects(f.conversations.submit(f.actor, first.run.conversationId, first.run.frozenInput), /access is not granted/);
  await assert.rejects(f.conversations.stop(f.actor, first.run.conversationId), /access is not granted/);
  for (const [path, method] of [[`conversations/${first.run.conversationId}`, 'GET'], [`conversations/${first.run.conversationId}/runs`, 'POST'], [`conversations/${first.run.conversationId}/abort`, 'POST'], [`runs/${first.run.runId}`, 'GET'], [`runs/${first.run.runId}/cancel`, 'POST']]) {
    const response = await f.request(path!, method!, method === 'GET' ? undefined : {});
    assert.equal(response.status, 403); assert.equal((await response.json() as any).code, 'conversation_forbidden');
  }
  assert.equal(f.current().placements.filter(p => p.resourceRef.kind === 'artifact').length, 1);
  const user = await f.conversations.create(f.actor, f.project.projectId, { title: 'User discussion' });
  responses();
  const redraft = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(user.conversationId, REDRAFT_BRIEF_ANCHORS));
  await eventually(() => { f.areas.read(f.actor, f.area.areaId); return f.service.store.get<any>('brief_anchor_seed', f.project.projectId)?.status === 'succeeded'; }, f.diagnostic);
  assert.notEqual(redraft.receipt.conversationId, user.conversationId);
  assert.deepEqual(f.current().discussionRefs, []);
  const latest = f.service.store.require<RunRecord>('run', redraft.receipt.runId).run.deliverableRefs![0]!;
  assert.ok(f.current().placements.some(p => p.resourceRef.kind === 'artifact' && p.resourceRef.resourceId === latest.artifactId));
  const listed = (await f.get(`projects/${f.project.projectId}/conversations`)).conversations;
  assert.deepEqual(listed.map((c: any) => c.conversationId), [user.conversationId]);
  assert.equal(f.legacyOpens, 0); assert.deepEqual(f.errors, []);
});

test('Durable exposes text declarations and agent decisions, and a human can override the recorded AI answer', { timeout: 30_000 }, async t => {
  const f = await fixture(t, async () => undefined);
  f.service.updateProjectSettings(f.actor, f.project.projectId, { expectedRevision: 0, approvalMode: 'yolo' });
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Decisions' });
  const active = () => f.service.store.require<string>('durable_active_run', conversation.conversationId);
  let inputId = '';
  const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args, { id: id() }), { stopReason: 'toolUse' });
  f.faux.setResponses([
    call('aimo_declare_delivery', { deliverable: 'text', expected: 1 }),
    call('aimo_ask', { questions: [{ id: 'direction', kind: 'preference', prompt: 'Choose a direction', options: ['East', 'West'], default: 'East' }] }),
    call('aimo_decide', { action: 'list' }),
    () => {
      const input = f.service.store.all<any>('durable_input_request').find(row => row.runId === active() && row.status === 'open')!;
      assert.ok(input); inputId = input.inputRequestId;
      return call('aimo_decide', { actionId: inputId, expectedRevision: input.inputRevision, answers: [{ kind: 'choice', questionId: input.questions[0].questionId, optionId: input.questions[0].options[0].optionId }] });
    },
    call('aimo_complete', { summary: 'The chosen direction is East.', deliverables: [] }),
    fauxAssistantMessage('Done.'),
  ]);
  const receipt = await f.conversations.submit(f.actor, conversation.conversationId, f.action(conversation.conversationId, 'Describe the chosen direction.').intent);
  await eventually(async () => { const snapshot = await f.conversations.read(f.actor, conversation.conversationId); return snapshot.messages.some(m => m.tool?.name === 'aimo_delivery' && m.tool.status === 'succeeded'); }, f.diagnostic);
  const recorded = f.service.store.require<any>('input_answer', `${receipt.runId}:${inputId}`);
  assert.equal(recorded.author.kind, 'agent');
  const before = await f.conversations.read(f.actor, conversation.conversationId), input = before.currentRun!.inputRequest!;
  assert.match(before.messages.find(m => m.tool?.name === 'aimo_delivery')!.text, /^deliverable: text\nexpected: 1\n\nThe chosen direction/);
  // Wait for the parent turn as well as its delivered status, so this override must not start another model turn.
  await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, f.conversations.durableId(conversation.conversationId)));
  const question = input.questions[0]!; assert.equal(question.kind, 'choice'); if (question.kind !== 'choice') return;
  await f.conversations.answer(f.actor, receipt.runId, { clientRequestId: id(), inputRequestId: inputId, inputRevision: input.inputRevision, answers: [{ kind: 'choice', questionId: question.questionId, optionId: question.options[1]!.optionId }] });
  const after = await f.conversations.read(f.actor, conversation.conversationId);
  assert.equal(f.service.store.require<any>('input_answer', `${receipt.runId}:${inputId}`).author.kind, 'human');
  assert.equal(after.currentRun!.inputRequest!.inputRevision, input.inputRevision + 1);
  assert.equal(f.legacyOpens, 0); assert.deepEqual(f.errors, []);
});

for (const mode of ['ask', 'yolo'] as const) test(`D15 Durable groups and terminal-row collapse persist; ${mode} overview respects approval mode`, { timeout: 30_000 }, async t => {
  let calls = 0;
  const f = await fixture(t, async facts => {
    calls++;
    const refs = facts.artifacts.map(a => a.artifactRef), area = facts.area!;
    return JSON.stringify({ primary: refs.slice(0, 1), supporting: refs.slice(1), notes: [], compare: [],
      groups: area.groupable.length ? [{ title: 'Alternatives', members: refs, collapsed: true }] : [],
      collapse: { rows: area.rows.filter(r => r.runId !== facts.runId && r.terminal && !r.humanEdited).slice(0, 3).map(r => r.runId) },
      ...(area.rows.every(r => r.terminal) && !area.humanExpanded ? { areaOverview: { title: 'Completed alternatives', turns: area.rows.length, adopted: area.adopted } } : {}),
    });
  });
  f.service.updateProjectSettings(f.actor, f.project.projectId, { expectedRevision: 0, approvalMode: mode });
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Grouped rows' });
  const active = () => f.service.store.require<string>('durable_active_run', conversation.conversationId);
  const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args, { id: id() }), { stopReason: 'toolUse' });
  const submit = async (previousRunId?: string) => {
    f.faux.setResponses([
      call('aimo_create_visual', { name: 'main', format: 'html', content: '<p>Main</p>' }),
      call('aimo_create_visual', { name: 'other', format: 'html', content: '<p>Other</p>' }),
      () => call('aimo_complete', { summary: 'Alternatives delivered.', deliverables: f.fileDeliverables(active()) }),
      fauxAssistantMessage('Done.'),
    ]);
    const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Deliver two alternatives.', previousRunId));
    await eventually(async () => { await f.conversations.read(f.actor, conversation.conversationId); return f.service.composition.state(accepted.receipt.runId)?.status === 'ready'; }, f.diagnostic);
    f.areas.read(f.actor, f.area.areaId);
    return accepted.receipt.runId;
  };
  const first = await submit(), second = await submit(first);
  const area = f.areas.read(f.actor, f.area.areaId);
  assert.equal(area.placements.filter(p => p.resourceRef.kind === 'group').length, 2, f.diagnostic());
  assert.equal(area.placements.filter(p => p.parentPlacementId).length, 4);
  assert.equal(area.placements.find(p => p.resourceRef.resourceId === first)!.collapsed, true);
  assert.equal(area.placements.find(p => p.resourceRef.resourceId === second)!.collapsed, false);
  assert.equal(area.collapsed, mode === 'yolo'); assert.equal(area.title, mode === 'yolo' ? 'Completed alternatives' : 'Area');
  const applied = f.service.store.get<any>('canvas_area_overview', area.areaId);
  if (mode === 'ask') assert.equal(applied, undefined);
  else { assert.equal(applied.author.kind, 'agent'); assert.equal(applied.author.runId, second); assert.equal(applied.overview.turns, 2); }
  const edits = f.service.store.all<any>('canvas_area_edit');
  assert.ok(edits.some(edit => edit.author.kind === 'agent' && edit.author.runId === second));
  assert.equal(edits.some(edit => edit.author.kind === 'human'), false);
  const snapshot = await f.conversations.read(f.actor, conversation.conversationId);
  const composition = snapshot.messages.find(m => m.runId === second && m.tool?.name === 'aimo_composition')!;
  const spec = JSON.parse(composition.text);
  assert.equal(spec.groups.length, 1); assert.deepEqual(spec.collapse, { rows: [first] });
  assert.deepEqual(spec.areaOverview, { title: 'Completed alternatives', turns: 2, adopted: [] });
  await f.reopen();
  assert.deepEqual(f.areas.read(f.actor, area.areaId), area); assert.equal(calls, 2);
  const restored = await f.get(`conversations/${conversation.conversationId}`);
  assert.deepEqual(restored.messages.find((m: any) => m.messageId === composition.messageId), composition);
  // The same human area-update path expands a row and the area. Replaying agent projection cannot undo it.
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const expanded = f.areas.update(f.actor, areaId, { ...fields, collapsed: false, expectedRevision: revision, expectedBoardRevision: boardRevision,
    placements: area.placements.map(p => p.resourceRef.resourceId === first ? { ...p, collapsed: false } : p) });
  await f.areas.submitRouted(f.actor, areaId, f.action(conversation.conversationId, REARRANGE_ROW, second));
  const human = f.areas.read(f.actor, areaId);
  assert.equal(human.placements.find(p => p.resourceRef.resourceId === first)!.collapsed, false);
  assert.equal(human.collapsed, false);
  assert.equal(f.service.store.all<any>('canvas_row_interaction').some(r => r.runId === first && r.author.kind === 'human'), true);
  assert.ok(human.revision >= expanded.revision); assert.equal(f.legacyOpens, 0); assert.deepEqual(f.errors, []);
});

test('D15 text-only completion can suggest or apply an overview without artifact cards', { timeout: 30_000 }, async t => {
  let calls = 0;
  const f = await fixture(t, async facts => {
    calls++; assert.deepEqual(facts.artifacts, []); assert.ok(facts.area!.rows.every(row => row.terminal));
    return JSON.stringify({ primary: [], supporting: [], notes: [], compare: [], areaOverview: { title: 'Completed explanation', turns: 1, adopted: [] } });
  });
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Explanation' });
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'The entrance faces east.', deliverable: 'text', deliverables: [] }, { id: id() }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Done.'),
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Describe the entrance.'));
  await eventually(async () => { await f.conversations.read(f.actor, conversation.conversationId); return f.service.composition.state(accepted.receipt.runId)?.status === 'ready'; }, f.diagnostic);
  const area = f.areas.read(f.actor, f.area.areaId);
  assert.equal(area.collapsed, false); assert.equal(area.title, 'Area'); assert.equal(calls, 1);
  const message = (await f.conversations.read(f.actor, conversation.conversationId)).messages.find(m => m.tool?.name === 'aimo_composition')!;
  const overview = JSON.parse(message.text).areaOverview;
  // Confirmation is an ordinary human area edit, with the same revision and author records as AI application.
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const confirmed = f.areas.update(f.actor, areaId, { ...fields, title: overview.title, collapsed: true, expectedRevision: revision, expectedBoardRevision: boardRevision });
  assert.equal(confirmed.collapsed, true); assert.equal(confirmed.title, overview.title);
  assert.equal(f.service.store.all<any>('canvas_area_edit').at(-1).author.kind, 'human');
  await f.reopen(); assert.equal(f.areas.read(f.actor, areaId).collapsed, true); assert.equal(calls, 1);
});

test('D15 yolo refreshes the overview author and turn count when an already collapsed area completes text-only work', { timeout: 30_000 }, async t => {
  const f = await fixture(t, async facts => JSON.stringify({ primary: [], supporting: [], notes: [], compare: [], areaOverview: { title: 'Explanation', turns: facts.area!.rows.length, adopted: [] } }));
  f.service.updateProjectSettings(f.actor, f.project.projectId, { expectedRevision: 0, approvalMode: 'yolo' });
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Explanation' });
  let previous: string | undefined;
  for (let turns = 1; turns <= 2; turns++) {
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'The entrance faces east.', deliverable: 'text', deliverables: [] }, { id: id() }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('Done.'),
    ]);
    const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Describe the entrance.', previous));
    await eventually(async () => { await f.conversations.read(f.actor, conversation.conversationId); return f.service.composition.state(accepted.receipt.runId)?.status === 'ready'; }, f.diagnostic);
    const area = f.areas.read(f.actor, f.area.areaId), applied = f.service.store.require<any>('canvas_area_overview', area.areaId);
    assert.equal(area.collapsed, true); assert.equal(area.title, 'Explanation'); assert.equal(applied.overview.turns, turns);
    assert.equal(applied.author.kind, 'agent'); assert.equal(applied.author.runId, accepted.receipt.runId);
    previous = accepted.receipt.runId;
  }
});

test('review 6: a human rename during the gate drops all area arrangement while preserving the ordinary composition', { timeout: 30_000 }, async t => {
  let release!: () => void, entered = false;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, async facts => {
    entered = true; await waiting;
    const refs = facts.artifacts.map(a => a.artifactRef);
    return JSON.stringify({ primary: refs.slice(0, 1), supporting: refs.slice(1), notes: [], compare: [],
      groups: [{ title: 'Agent group', members: refs }], collapse: { rows: [] }, areaOverview: { title: 'Agent title', turns: 1, adopted: [] } });
  });
  f.service.updateProjectSettings(f.actor, f.project.projectId, { expectedRevision: 0, approvalMode: 'yolo' });
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Study' });
  const active = () => f.service.store.require<string>('durable_active_run', conversation.conversationId);
  const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args, { id: id() }), { stopReason: 'toolUse' });
  f.faux.setResponses([
    call('aimo_create_visual', { name: 'a', format: 'html', content: '<p>A</p>' }),
    call('aimo_create_visual', { name: 'b', format: 'html', content: '<p>B</p>' }),
    () => call('aimo_complete', { summary: 'Delivered.', deliverables: f.fileDeliverables(active()) }), fauxAssistantMessage('Done.'),
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Deliver two cards.'));
  await eventually(() => entered, f.diagnostic);
  const area = f.areas.read(f.actor, f.area.areaId);
  assert.deepEqual(f.service.composition.state(accepted.receipt.runId)!.areaAtRequest, { areaId: area.areaId, revision: area.revision });
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  f.areas.update(f.actor, areaId, { ...fields, title: 'Human title', expectedRevision: revision, expectedBoardRevision: boardRevision });
  release();
  await eventually(() => f.service.composition.state(accepted.receipt.runId)?.status === 'ready', f.diagnostic);
  const result = f.areas.read(f.actor, areaId);
  assert.equal(result.title, 'Human title'); assert.equal(result.collapsed, false);
  assert.equal(result.placements.some(p => p.resourceRef.kind === 'group'), false);
  assert.deepEqual(result.placements.filter(p => p.resourceRef.kind === 'artifact').map(p => p.width), [750, 360]);
  const message = (await f.conversations.read(f.actor, conversation.conversationId)).messages.find(m => m.tool?.name === 'aimo_composition')!;
  const spec = JSON.parse(message.text);
  assert.equal(spec.primary.length, 1); assert.equal(spec.supporting.length, 1);
  for (const key of ['groups', 'collapse', 'areaOverview']) assert.equal(key in spec, false);
  assert.equal(f.service.composition.state(accepted.receipt.runId)!.arrangementAbandoned, true);
  await f.reopen(); assert.equal(f.areas.read(f.actor, areaId).title, 'Human title'); assert.equal(f.areas.read(f.actor, areaId).collapsed, false);
});

test('review 6: composition replacement between runtime read and outer read retains the captured cursor', { timeout: 30_000 }, async t => {
  const f = await fixture(t, async () => JSON.stringify({ primary: [], supporting: [], notes: [], compare: [] }));
  const conversation = await f.conversations.create(f.actor, f.project.projectId, { title: 'Snapshot' });
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'The entrance faces east.', deliverable: 'text', deliverables: [] }, { id: id() }), { stopReason: 'toolUse' }), fauxAssistantMessage('Done.'),
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.area.areaId, f.action(conversation.conversationId, 'Describe the entrance.'));
  await eventually(async () => { await f.conversations.read(f.actor, conversation.conversationId); return f.service.composition.state(accepted.receipt.runId)?.status === 'ready'; }, f.diagnostic);
  const original = f.ports.runtimeStart.read.bind(f.ports.runtimeStart);
  let capturedCursor = -1, capturedRevision = -1, oldText = '', replacedText = '';
  f.ports.runtimeStart.read = async (...args) => {
    const view = await original(...args);
    capturedCursor = view.eventCursor; capturedRevision = view.currentRun!.revision;
    const message = view.messages.find(m => m.tool?.name === 'aimo_composition')!;
    oldText = message.text; replacedText = JSON.stringify({ ...JSON.parse(message.text), groups: [] });
    f.service.store.transaction(() => {
      const record = f.service.store.require<RunRecord>('run', accepted.receipt.runId);
      record.run.revision++; f.service.store.put('run', record.run.runId, record);
      publishRowMessage(f.service.store, record, { ...message, text: replacedText });
    });
    return view;
  };
  const snapshot = await f.conversations.read(f.actor, conversation.conversationId);
  f.ports.runtimeStart.read = original;
  assert.equal(snapshot.messages.find(m => m.tool?.name === 'aimo_composition')!.text, oldText);
  assert.equal(snapshot.currentRun!.revision, capturedRevision); assert.equal(snapshot.eventCursor, capturedCursor);
  const replay = f.service.store.replay(conversation.conversationId, snapshot.eventCursor);
  assert.ok(replay.some(e => e.type === 'message.completed' && e.payload.text === replacedText));
  const next = await f.conversations.read(f.actor, conversation.conversationId);
  assert.equal(next.messages.find(m => m.tool?.name === 'aimo_composition')!.text, replacedText);
  assert.equal(next.currentRun!.revision, capturedRevision + 1); assert.ok(next.eventCursor > capturedCursor);
});
