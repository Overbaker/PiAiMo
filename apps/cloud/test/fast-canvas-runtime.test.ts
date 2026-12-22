// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxProvider, fauxAssistantMessage, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { buildModels } from '../../../packages/durable-host/src/models.js';
import { durableConversationId } from '../../../packages/durable-host/src/runtime/conversations.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { ConversationModelRouter } from '../src/durable/model-router.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import type { CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction } from '@aimo/contracts';
import { BACKGROUND_CONTEXT, defineDoc } from '../../../packages/durable-host/test/pi-support.js';
import type { RunRecord } from '../src/records.js';
import { id } from '../src/store.js';

async function fixture(t: TestContext, enabled = true, thinking: 'low' | 'off' = 'low', latency = false) {
  const directory = await mkdtemp(join(tmpdir(), 'aimo-fast-runtime-')), settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const faux = fauxProvider({ ...(latency ? { provider: 'openrouter' } : {}), models: [{ id: 'parent', input: ['text'], reasoning: true }, { id: 'fast', input: ['text'], reasoning: true }] });
  const registry = createModels(); registry.setProvider(faux.provider);
  const models = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'parent' } } }, { registry, provider: faux.provider });
  if (enabled) {
    Object.assign(models.roles, { canvasPlanner: { ...models.parent, role: 'canvasPlanner', id: 'fast', model: { provider: faux.provider.id, modelId: 'fast' }, thinkingLevel: thinking, ...(latency ? { providerRouting: { sort: 'latency' } } : {}) } });
    Object.assign(models.health, { canvasPlanner: { available: true } });
  }
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000',
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }],
    piFactory: { history: () => [], open: async () => { throw new Error('legacy must not run'); } }, experience: false, compositionGate: async () => undefined });
  const errors: unknown[] = [];
  const ports = await startCloudDurable({ sessions: service, dataDirectory: directory, settingsPath, models,
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'canvas-fast' }, load: loadDurableExtension, onError: error => errors.push(error),
    fixture: { environment: async context => new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }) } });
  t.after(async () => { await ports.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  const login = service.auth.createSession('owner'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = service.createProject(actor, 'Fast canvas');
  const conversations = new DurableConversations(service, ports), areas = new CanvasTaskAreas(service, undefined, new ConversationModelRouter(service.services, conversations));
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, title: 'Canvas', expectedBoardRevision: 0, clientRequestId: id() });
  const { areaId, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  areas.update(actor, areaId, { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision,
    placements: [{ placementId: 'group:options', resourceRef: { kind: 'group', resourceId: 'options', label: 'Options' }, position: { x: 20, y: 20 }, width: 500, height: 300, collapsed: false, locked: false }] } as CanvasTaskAreaUpdate);
  const conversation = await conversations.create(actor, project.projectId, { title: 'Arrange' });
  const action = (intent: string): CanvasVisualAction => {
    const area = service.store.require<CanvasTaskArea>('canvas_task_area', areaId), clientRequestId = id();
    return { clientRequestId, conversationId: conversation.conversationId, command: { kind: 'canvas-arrangement', selectedPlacementIds: [] }, expectedAreaRevision: area.revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversation.conversationId).revision,
      intent: { clientRequestId, intent, boardId: area.boardId, expectedBoardRevision: service.board(actor, area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], approvalMode: 'yolo' } };
  };
  async function settled(runId: string) {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      await conversations.read(actor, conversation.conversationId);
      const run = service.store.require<RunRecord>('run', runId);
      if (run.run.phase === 'terminal') return run;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(JSON.stringify({ errors: errors.map(String), runs: service.store.all('run'), tasks: (await ports.runtime.storage.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items }));
  }
  const durableId = () => durableConversationId(String(service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(conversation.conversationId)!.durable_id));
  const entries = () => ports.runtime.storage.scanEntries({ conversationId: durableId() }, 100, undefined, BACKGROUND_CONTEXT);
  return { service, ports, models, faux, areas, actor, areaId, project, conversation, conversations, action, settled, entries, durableId, errors };
}

test('actual canvas admission uses the qualified planner, original edit guard and authoritative completion with no parent generation', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}'); }]);
  const action = f.action('Fold Options.'), accepted = await f.areas.submitRouted(f.actor, f.areaId, action);
  const run = await f.settled(accepted.receipt.runId);
  assert.equal(run.run.outcome, 'succeeded'); assert.deepEqual(calls, ['fast']);
  assert.equal(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'group:options')?.collapsed, true);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  const entries = await f.entries();
  assert.equal(entries.items.filter(entry => entry.kind === 'aimo.canvas_model').length, 1);
  assert.equal(entries.items.filter(entry => entry.kind === 'aimo.canvas_user').length, 1);
  assert.equal(entries.items.filter(entry => entry.kind === 'aimo.delivery').length, 1);
  assert.equal((await f.areas.submitRouted(f.actor, f.areaId, action)).receipt.runId, run.run.runId);
  assert.deepEqual(calls, ['fast']); assert.deepEqual(f.errors, []);
});

test('typed mixed request fails clearly without escalating to an unrestricted parent', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([
    (_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('{"status":"defer","reasonCode":"out_of_scope"}'); },
    (_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('I need the Rhino target before changing geometry.'); },
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options and extrude the Rhino wall.'));
  assert.equal((await f.settled(accepted.receipt.runId)).run.outcome, 'failed'); assert.deepEqual(calls, ['fast']);
  const entries = await f.entries();
  assert.equal(entries.items.filter(entry => entry.kind === 'aimo.canvas_user').length, 0);
  assert.equal(entries.items.filter(entry => entry.kind === 'pi.user').length, 0);
  assert.equal(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'group:options')?.collapsed, false);
});

test('a changed canvas fails typed snapshot CAS without editing or escalating', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([
    (_context, _options, _state, model) => {
      calls.push(model.id);
      const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
      area.placements.find(p => p.placementId === 'group:options')!.position.x = 888; area.revision++;
      f.service.store.put('canvas_task_area', area.areaId, area);
      return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}');
    },
    (_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('The canvas changed while arranging it.'); },
  ]);
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
  assert.equal((await f.settled(accepted.receipt.runId)).run.outcome, 'failed');
  const group = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'group:options')!;
  assert.equal(group.collapsed, false); assert.equal(group.position.x, 888); assert.deepEqual(calls, ['fast']);
  assert.equal(f.service.store.all('durable_canvas_call').length, 0);
});

test('in-flight canvas task blocks a competing run and ordinary stop cancels without edits', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  f.faux.setResponses([(_context, options) => { entered(); return new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); }]);
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
  await started;
  await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, f.action('Expand Options.')), /still running/);
  await f.conversations.stop(f.actor, f.conversation.conversationId);
  const run = await f.settled(accepted.receipt.runId);
  assert.equal(run.run.outcome, 'cancelled');
  assert.equal(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'group:options')?.collapsed, false);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('absent canvas planner role keeps ordinary generation without a planner probe', { timeout: 20000 }, async t => {
  const f = await fixture(t, false), calls: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('Ordinary response.'); }]);
  const action = f.action('Fold Options.'); delete action.command;
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, action);
  await f.settled(accepted.receipt.runId); assert.deepEqual(calls, ['parent']);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.canvas_fast' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('ask mode keeps the existing proposal boundary while completing without a heavy reviewer', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  f.faux.setResponses([fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}')]);
  const action = f.action('Fold Options.'); action.intent.approvalMode = 'ask';
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, action), run = await f.settled(accepted.receipt.runId);
  assert.equal(run.run.outcome, 'succeeded'); assert.match(run.completion?.summary ?? '', /proposed/);
  assert.equal(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'group:options')?.collapsed, false);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  const ledger = (await f.entries()).items.find(entry => entry.kind === 'aimo.canvas_model');
  const data = ledger?.data as { taskId: string; requestId: string; model: Array<{ usage: unknown; timestamp: number }> };
  assert.ok(data.model[0]!.usage); assert.equal(typeof data.model[0]!.timestamp, 'number');
  assert.equal(data.requestId, `user:${action.clientRequestId}`); assert.ok(data.taskId);
});

test('empty canvas stays on the ordinary route without adding a classifier round trip', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId); area.placements = []; area.revision++;
  f.service.store.put('canvas_task_area', area.areaId, area);
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('Ordinary explanation.'); }]);
  const action = f.action('Explain daylight analysis.'); delete action.command;
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, action);
  await f.settled(accepted.receipt.runId); assert.deepEqual(calls, ['parent']);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.canvas_fast' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('raw thinking stays in its ledger and explicit off uses the SDK default-off path without retries', { timeout: 20000 }, async t => {
  const f = await fixture(t, true, 'off'), thinking = 'private-provider-thinking-sentinel'.repeat(300);
  assert.equal(f.models.roles.canvasPlanner?.thinkingLevel, 'off');
  f.faux.setResponses([(_context, options) => {
    // Pi 1.1 SimpleStreamOptions represents off by omitting active reasoning.
    assert.equal(options?.onPayload, undefined); assert.equal(options?.reasoning, undefined); assert.equal(options?.maxRetries, 0);
    return fauxAssistantMessage([{ type: 'thinking', thinking }, { type: 'text', text: '{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}' }]);
  }]);
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
  await f.settled(accepted.receipt.runId);
  const jobs = await f.ports.runtime.harness.snapshot(defineDoc({ checkpointWhen: () => false, kind: 'aimo.canvas_fast_jobs', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {}, active: {} }) }), f.durableId(), BACKGROUND_CONTEXT);
  assert.doesNotMatch(JSON.stringify(jobs), /private-provider-thinking-sentinel/);
  assert.doesNotMatch(JSON.stringify(jobs), /"answer":/);
  assert.match(JSON.stringify((await f.entries()).items.find(entry => entry.kind === 'aimo.canvas_model')), /private-provider-thinking-sentinel/);
});

test('normal continuation with whole selected card refs stays on the fast route without reading card instructions', { timeout: 20000 }, async t => {
  const f = await fixture(t), models: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { models.push(model.id); return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}'); }]);
  const first = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
  await f.settled(first.receipt.runId);
  const ref = f.service.artifacts.createManaged(f.project.projectId, first.receipt.runId, 'Study Sheet', 'These file contents are not canvas arrangement instructions.', 'file', 'text/plain');
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
  area.placements.push({ placementId: 'sheet:selected', resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, position: { x: 0, y: 500 }, width: 300, height: 250, collapsed: false, locked: false }); area.revision++;
  f.service.store.put('canvas_task_area', area.areaId, area);
  const { areaId: _area, projectId: _project, boardId: _board, revision, boardRevision: _boardRevision, createdAt: _created, updatedAt: _updated, ...savedFields } = area;
  f.areas.update(f.actor, area.areaId, { ...savedFields, expectedRevision: revision, expectedBoardRevision: f.service.board(f.actor, area.boardId).revision,
    draft: { ...area.draft, intent: 'Move Study Sheet to x=500 y=200.', references: [{ cardId: 'sheet:selected', artifactRef: ref, pageId: 'page-1', position: { x: 0, y: 500 }, width: 300, height: 250, rotation: 0 }] } });
  f.faux.setResponses([(request, _options, _state, model) => {
    models.push(model.id);
    const text = request.messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');
    assert.match(text, /selectedPlacementIds/); assert.match(text, /sheet:selected/); assert.match(text, /continuation/);
    assert.doesNotMatch(text, /These file contents/);
    return fauxAssistantMessage('{"status":"planned","operations":[{"op":"move","targets":["sheet:selected"],"position":{"x":500,"y":200}}]}');
  }]);
  const next = f.action('Move Study Sheet to x=500 y=200.'); next.intent.previousRunId = first.receipt.runId;
  next.command!.selectedPlacementIds = ['sheet:selected'];
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, next); await f.settled(accepted.receipt.runId);
  assert.deepEqual(models, ['fast', 'fast']);
  assert.deepEqual(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === 'sheet:selected')?.position, { x: 500, y: 200 });
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  assert.deepEqual(f.service.store.get('canvas_fast_eligibility', accepted.receipt.runId), { reason: 'qualified_canvas_scope', eligible: true });
  const partial = f.action('Read the selected part of Study Sheet.'); delete partial.command; partial.intent.previousRunId = accepted.receipt.runId;
  partial.intent.inputArtifactRefs = [ref]; partial.intent.selectionRefs = [{ artifactRef: ref, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, region: { x: 0, y: 0, width: 0.5, height: 1 } }];
  f.faux.setResponses([(_context, _options, _state, model) => { models.push(model.id); return fauxAssistantMessage('Ordinary content analysis.'); }]);
  const partialRun = await f.areas.submitRouted(f.actor, f.areaId, partial); await f.settled(partialRun.receipt.runId);
  assert.deepEqual(f.service.store.get('canvas_fast_eligibility', partialRun.receipt.runId), { reason: 'canvas_command_not_requested', eligible: false });
  const duplicated = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
  duplicated.placements.push({ ...duplicated.placements.find(p => p.placementId === 'sheet:selected')!, placementId: 'sheet:duplicate', position: { x: 1000, y: 200 } }); duplicated.revision++;
  f.service.store.put('canvas_task_area', duplicated.areaId, duplicated);
  const ambiguous = f.action('Move the selected Study Sheet.'); delete ambiguous.command; ambiguous.intent.previousRunId = partialRun.receipt.runId;
  ambiguous.intent.inputArtifactRefs = [ref]; ambiguous.intent.selectionRefs = [{ ...partial.intent.selectionRefs[0]!, region: { x: 0, y: 0, width: 1, height: 1 } }];
  f.faux.setResponses([(_context, _options, _state, model) => { models.push(model.id); return fauxAssistantMessage('Which copy should move?'); }]);
  const ambiguousRun = await f.areas.submitRouted(f.actor, f.areaId, ambiguous); await f.settled(ambiguousRun.receipt.runId);
  assert.deepEqual(f.service.store.get('canvas_fast_eligibility', ambiguousRun.receipt.runId), { reason: 'canvas_command_not_requested', eligible: false });
  assert.deepEqual(models, ['fast', 'fast', 'parent', 'parent']);

});

test('an existing task-only canvas can fold and move a prior turn on the fast route', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}'); }]);
  const first = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.')); await f.settled(first.receipt.runId);
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
  area.placements = area.placements.filter(p => p.resourceRef.kind === 'task'); area.revision++;
  assert.equal(area.placements.length, 1);
  const previousPlacement = area.placements[0]!.placementId;
  f.service.store.put('canvas_task_area', area.areaId, area);
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage(JSON.stringify({ status: 'planned', operations: [{ op: 'fold', targets: [previousPlacement] }, { op: 'move', targets: [previousPlacement], position: { x: 150, y: 250 } }] })); }]);
  const next = f.action('Fold turn 1 and move turn 1 to x=150 y=250.'); next.intent.previousRunId = first.receipt.runId;
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, next); await f.settled(accepted.receipt.runId);
  const changed = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).placements.find(p => p.placementId === previousPlacement)!;
  assert.equal(changed.collapsed, true); assert.deepEqual(changed.position, { x: 150, y: 250 });
  assert.deepEqual(calls, ['fast', 'fast']);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('ordinary canvas generation never probes the configured fast planner', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('Ordinary response.'); }]);
  const action = f.action('Generate an architectural concept.'); delete action.command;
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, action); await f.settled(accepted.receipt.runId);
  assert.deepEqual(calls, ['parent']);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.canvas_fast' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('typed unavailable planner, empty area and forged placement are synchronous refusals', { timeout: 20000 }, async t => {
  const unavailable = await fixture(t, false);
  await assert.rejects(unavailable.areas.submitRouted(unavailable.actor, unavailable.areaId, unavailable.action('Fold Options.')), /temporarily unavailable/);
  assert.equal(unavailable.faux.state.callCount, 0);
  const f = await fixture(t);
  const forged = f.action('Move the selected card.'); forged.command!.selectedPlacementIds = ['other-project-card'];
  await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, forged), /existing cards/);
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId); area.placements = []; area.revision++;
  f.service.store.put('canvas_task_area', area.areaId, area);
  await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, f.action('Arrange the canvas.')), /existing cards/);
  assert.equal(f.faux.state.callCount, 0);
});

test('typed arrangement preserves an unrelated unsent generation draft and its selected task', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  f.faux.setResponses([fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}')]);
  const first = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.')); await f.settled(first.receipt.runId);
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
  const ref = f.service.artifacts.createManaged(f.project.projectId, first.receipt.runId, 'Unsent brief', 'Do not read this for arrangement.', 'file', 'text/plain');
  area.draft = { ...area.draft, intent: 'Unsent ordinary geometry instructions', references: [{ cardId: 'brief-reference', artifactRef: ref, pageId: 'page-1', position: { x: 0, y: 0 }, width: 300, height: 200, rotation: 0 }], taskInput: { runId: first.receipt.runId, placementId: area.placements.find(p => p.resourceRef.kind === 'task' && p.resourceRef.resourceId === first.receipt.runId)!.placementId } };
  area.revision++; const draft = structuredClone(area.draft); f.service.store.put('canvas_task_area', area.areaId, area);
  f.faux.setResponses([fauxAssistantMessage('{"status":"planned","operations":[{"op":"unfold","targets":["group:options"]}]}')]);
  const action = f.action('Expand Options.'); action.command!.selectedPlacementIds = ['group:options'];
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, action); await f.settled(accepted.receipt.runId);
  assert.deepEqual(f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId).draft, draft);
  assert.deepEqual(f.service.store.require<RunRecord>('run', accepted.receipt.runId).run.frozenInputRefs, []);
});

test('invalid typed answers and scope escapes never run unrestricted parent tools; copied retry requires command', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage('not JSON'); }]);
  const original = f.action('Fold Options.');
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, original);
  assert.equal((await f.settled(accepted.receipt.runId)).run.outcome, 'failed');
  const retry = f.action(original.intent.intent); delete retry.command; retry.intent.previousRunId = accepted.receipt.runId;
  await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, retry), /scope is preserved/);
  const area = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.areaId);
  const forbidden = area.placements.find(p => p.resourceRef.kind === 'task')!.placementId;
  f.faux.setResponses([(_context, _options, _state, model) => { calls.push(model.id); return fauxAssistantMessage(JSON.stringify({ status: 'planned', operations: [{ op: 'fold', targets: [forbidden] }] })); }]);
  const scoped = f.action('Fold Options.'); scoped.command!.selectedPlacementIds = ['group:options'];
  const second = await f.areas.submitRouted(f.actor, f.areaId, scoped);
  assert.equal((await f.settled(second.receipt.runId)).run.outcome, 'failed');
  assert.deepEqual(calls, ['fast', 'fast']);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('typed commands cannot enter legacy runtime, shortcut mutations or host execution contexts', { timeout: 20000 }, async t => {
  const f = await fixture(t);
  for (const text of ['/aimo/redraft-brief-anchors', '/aimo/rearrange-row']) {
    await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, f.action(text)), /other command shortcuts/);
  }
  const legacy = new CanvasTaskAreas(f.service);
  await assert.rejects(legacy.submitRouted(f.actor, f.areaId, f.action('Fold Options.')), /Durable conversation/);
  const host = f.action('Fold Options.');
  host.intent.executionContext = { location: 'connector', deviceId: 'unrelated-device', workspaceId: 'unrelated-workspace', grantRevision: 1 };
  await assert.rejects(f.areas.submitRouted(f.actor, f.areaId, host), /not document inputs or host scope changes/);
  assert.equal(f.faux.state.callCount, 0);
  assert.equal(f.service.store.all('run').length, 0);
});


test('latency routing is request-local, retained in task and ledger identity, and replay does not call again', { timeout: 20000 }, async t => {
  const f = await fixture(t, true, 'low', true);
  const original = f.models.models.getModel('openrouter', 'fast');
  const before = JSON.stringify(original);
  let calls = 0;
  f.faux.setResponses([async (_context, options, _state, model) => {
    calls++;
    assert.ok(options?.onPayload);
    const payload = { model: 'fast', provider: { allow_fallbacks: false, only: ['test-provider'] } };
    const routed = await options.onPayload(payload, model);
    assert.deepEqual(routed, { ...payload, provider: { ...payload.provider, sort: 'latency' } });
    assert.deepEqual(payload.provider, { allow_fallbacks: false, only: ['test-provider'] });
    return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}');
  }]);
  const action = f.action('Fold Options.'), accepted = await f.areas.submitRouted(f.actor, f.areaId, action);
  assert.equal((await f.settled(accepted.receipt.runId)).run.outcome, 'succeeded');
  const tasks = await f.ports.runtime.storage.scanTasks({ kind: 'aimo.canvas_fast' }, 100, undefined, BACKGROUND_CONTEXT);
  assert.deepEqual((tasks.items[0]!.input as any).model.providerRouting, { sort: 'latency' });
  const entry = (await f.entries()).items.find(entry => entry.kind === 'aimo.canvas_model');
  assert.deepEqual((entry?.data as any).modelResolution.providerRouting, { sort: 'latency' });
  assert.equal(JSON.stringify(f.models.models.getModel('openrouter', 'fast')), before);
  delete (f.models.roles.canvasPlanner as any).providerRouting;
  await f.areas.submitRouted(f.actor, f.areaId, action);
  assert.equal(calls, 1);
});


test('a valid canvas answer after five seconds retains the bounded fifteen-second opportunity', { timeout: 20000 }, async t => {
  const f = await fixture(t), budgets: number[] = [], timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { budgets.push(ms); return timeout(ms); });
  f.faux.setResponses([async (_context, options) => {
    assert.equal(options?.maxRetries, 0);
    await new Promise(resolve => setTimeout(resolve, 5100));
    assert.equal(options?.signal?.aborted, false);
    return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}');
  }]);
  const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
  assert.equal((await f.settled(accepted.receipt.runId)).run.outcome, 'succeeded');
  assert.ok(budgets.includes(15000));
});

test('canvas request budget is capped by the original deadline and expired admission sends zero model calls', { timeout: 20000 }, async t => {
  for (const remaining of [3000, -1]) {
    const f = await fixture(t), budgets: number[] = [], timeout = AbortSignal.timeout;
    const timer = t.mock.method(AbortSignal, 'timeout', (ms: number) => { budgets.push(ms); return timeout(ms); });
    const checkAuth = f.models.registry.checkAuth.bind(f.models.registry);
    const auth = t.mock.method(f.models.registry, 'checkAuth', async (...args: Parameters<typeof checkAuth>) => {
      const result = await checkAuth(...args);
      for (const run of f.service.store.all<RunRecord>('run')) {
        run.run.deliveryPolicy = { ...run.run.deliveryPolicy!, deadlineAt: new Date(Date.now() + remaining).toISOString() };
        f.service.store.put('run', run.run.runId, run);
      }
      return result;
    });
    let calls = 0;
    f.faux.setResponses([() => { calls++; return fauxAssistantMessage('{"status":"planned","operations":[{"op":"fold","targets":["group:options"]}]}'); }]);
    const accepted = await f.areas.submitRouted(f.actor, f.areaId, f.action('Fold Options.'));
    const run = await f.settled(accepted.receipt.runId);
    assert.equal(calls, remaining > 0 ? 1 : 0);
    assert.equal(run.run.outcome, remaining > 0 ? 'succeeded' : 'failed');
    if (remaining > 0) assert.ok(budgets.some(ms => ms > 0 && ms <= remaining));
    else assert.equal(budgets.includes(15000), false);
    auth.mock.restore(); timer.mock.restore();
  }
});
