// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { buildModels } from '../../../packages/durable-host/src/index.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { ConversationModelRouter } from '../src/durable/model-router.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, constraintAnchor, unverifiedAnchorState, type AnchorV1 } from '../src/anchor-entities.js';
import { BRIEF_ANCHOR_SEED, inputRequirements } from '../src/anchor-seeding.js';
import { id, now } from '../src/store.js';
import type { RunRecord } from '../src/records.js';
import type { CanvasTaskArea, CanvasVisualAction } from '@aimo/contracts';

async function eventually(check: () => boolean | Promise<boolean>, diagnostic: () => string = () => ''): Promise<void> {
  const until = Date.now() + 12_000;
  while (!await check()) { if (Date.now() > until) throw new Error('Did not settle: ' + diagnostic()); await new Promise(resolve => setTimeout(resolve, 15)); }
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'aimo-constraints-')), settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text', 'image'], reasoning: true }] });
  const models = createModels(); models.setProvider(faux.provider);
  const legacy = { history: () => [], open: async () => { throw new Error('Legacy must not run'); } };
  const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }];
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000', accounts, piFactory: legacy, experience: false, compositionGate: async () => undefined });
  const errors: unknown[] = [];
  const ports = await startCloudDurable({ sessions: service, dataDirectory: directory, settingsPath,
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'high' }, compaction: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'medium' } } }, { registry: models }),
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'constraints' }, load: loadDurableExtension, onError: error => errors.push(error),
    fixture: { environment: async context => new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }) },
  });
  const conversations = new DurableConversations(service, ports), areas = new CanvasTaskAreas(service, undefined, new ConversationModelRouter(service.services, conversations));
  const login = service.auth.createSession('owner'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = service.createProject(actor, 'Constraints');
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, title: 'Area', expectedBoardRevision: 0, clientRequestId: id() });
  t.after(async () => { await ports.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  const current = () => service.store.require<CanvasTaskArea>('canvas_task_area', area.areaId);
  const action = (conversationId: string, intent: string): CanvasVisualAction => {
    const a = current(), clientRequestId = id();
    return { clientRequestId, conversationId, expectedAreaRevision: a.revision, expectedWorkingSetRevision: service.getWorkingSet(actor, conversationId).revision, intent: { clientRequestId, intent, boardId: a.boardId, expectedBoardRevision: service.board(actor, a.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
  };
  const diagnostic = () => JSON.stringify({ errors: errors.map(String), messages: service.store.all<any>('durable_message').map(m => ({ role: m.role, tool: m.tool, text: m.text.slice(0, 800) })) });
  const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage(fauxToolCall(name, args, { id: id() }), { stopReason: 'toolUse' });
  /** The text of the latest tool result the model saw. */
  const lastResult = (transcript: { messages: Array<{ role: string; content?: unknown }> }): string => {
    const result = transcript.messages.at(-1) as { role: string; content: Array<{ type: string; text?: string }> };
    assert.equal(result.role, 'toolResult'); return result.content.map(block => block.text ?? '').join('');
  };
  const turn = async (intent: string, responses: Parameters<typeof faux.setResponses>[0]) => {
    const conversation = await conversations.create(actor, project.projectId, { title: intent.slice(0, 40) });
    faux.setResponses(responses);
    const accepted = await areas.submitRouted(actor, area.areaId, action(conversation.conversationId, intent));
    await eventually(async () => { const snapshot = await conversations.read(actor, conversation.conversationId); return snapshot.currentRun?.phase === 'terminal'; }, diagnostic);
    return service.store.require<RunRecord>('run', accepted.receipt.runId);
  };
  const anchors = () => service.artifacts.list(project.projectId).filter(a => a.mediaType === ANCHOR_MEDIA_TYPE).map(artifact => ({ artifact, anchor: JSON.parse(readFileSync(service.artifacts.path(artifact), 'utf8')) as AnchorV1 }));
  return { service, actor, project, area, call, lastResult, turn, anchors, errors };
}

const entranceTarget = { type: 'rhino.objectCount', query: { layers: ['入口'] } };

test('a person publishes a first version without a parent; the server stamps the author', async t => {
  const f = await fixture(t);
  const content = constraintAnchor({ name: '入口数量', kind: 'metric', target: entranceTarget as AnchorV1['target'], constraint: null }, null, { anchorId: 'constraint:person', author: { kind: 'human', principalId: 'someone-else', at: now() }, parentAnchorRef: null, observedAt: now() });
  const ref = f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify(content) });
  const [published] = f.anchors();
  assert.deepEqual({ artifactId: published!.artifact.artifactId, version: published!.artifact.version }, ref);
  assert.equal(published!.anchor.parentAnchorRef, null);
  assert.deepEqual(published!.anchor.authors.map(a => a.kind === 'human' && a.principalId), ['owner']);
  assert.deepEqual(published!.anchor.state, unverifiedAnchorState());
});

test('aimo_set_constraint registers an intent requirement once, is delivered without being listed, and respects a person', { timeout: 40_000 }, async t => {
  const f = await fixture(t);
  const args = { name: '入口数量', kind: 'metric', target: entranceTarget, constraint: { operator: 'gte', value: 2, unit: null }, source: 'intent' };
  let first = '', again = '';
  const run = await f.turn('入口不少于 2 个', [
    f.call('aimo_declare_delivery', { deliverable: 'text', expected: 1 }),
    f.call('aimo_set_constraint', args),
    transcript => { first = f.lastResult(transcript); return f.call('aimo_set_constraint', args); },
    transcript => { again = f.lastResult(transcript); return f.call('aimo_complete', { summary: 'Registered the entrance requirement.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  const applied = JSON.parse(first), existing = JSON.parse(again);
  assert.equal(applied.status, 'applied', first); assert.equal(existing.status, 'existing', again);
  assert.deepEqual(existing.artifactRef, applied.artifactRef);
  assert.match(applied.anchorId, /^constraint:/);
  // Delivered automatically: visible on the canvas without the agent listing it in aimo_complete.
  assert.ok(run.run.deliverableRefs?.some(ref => ref.artifactId === applied.artifactRef.artifactId), JSON.stringify(run.run.deliverableRefs));
  const [{ anchor }] = f.anchors() as [{ anchor: AnchorV1 }];
  assert.equal(anchor.authors[0]!.kind, 'agent'); assert.equal(anchor.parentAnchorRef, null); assert.deepEqual(anchor.state, unverifiedAnchorState());
  const source = anchor.constraint!.sourceRefs[0]!;
  assert.equal(source.kind, 'artifact'); assert.equal(source.locator, '/intent');
  if (source.kind !== 'artifact') return;
  assert.equal(f.service.artifacts.get(source.artifactRef).name, 'intent-requirements.json');
  assert.deepEqual(JSON.parse(readFileSync(f.service.artifacts.path(source.artifactRef), 'utf8')), { intent: '入口不少于 2 个' });

  // A person confirms a different value; the agent can no longer register another value for the same target.
  const human = { ...anchor, constraint: { ...anchor.constraint!, value: 3 }, parentAnchorRef: applied.artifactRef };
  f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify(human), parentAnchorRef: applied.artifactRef });
  let refused = '', observed = '';
  await f.turn('入口不少于 4 个', [
    f.call('aimo_set_constraint', { ...args, constraint: { operator: 'gte', value: 4, unit: null } }),
    transcript => { refused = f.lastResult(transcript); return f.call('aimo_set_constraint', { ...args, constraint: { operator: 'gte', value: 3, unit: null }, observed: { value: 3, unit: null, evidenceRefs: [source] } }); },
    transcript => { observed = f.lastResult(transcript); return f.call('aimo_complete', { summary: 'Checked.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  assert.match(refused, /constraint_owned_by_human/);
  // Observing the person's requirement is allowed: same definition, new state, the person's version is the parent.
  const observation = JSON.parse(observed);
  assert.equal(observation.status, 'applied', observed);
  const latest = f.anchors().find(entry => entry.artifact.artifactId === observation.artifactRef.artifactId)!.anchor;
  assert.equal(latest.state.status, 'observed'); assert.equal(latest.constraint!.value, 3); assert.equal(latest.anchorId, anchor.anchorId);
  assert.deepEqual(f.errors, []);
});

test('a person\'s constraint under a fresh anchorId on the same target governs every agent call, whatever the first match', { timeout: 40_000 }, async t => {
  const f = await fixture(t);
  const args = { name: '入口数量', kind: 'metric', target: entranceTarget, constraint: { operator: 'gte', value: 2, unit: null }, source: 'intent' };
  let first = '';
  await f.turn('入口不少于 2 个', [
    f.call('aimo_set_constraint', args),
    transcript => { first = f.lastResult(transcript); return f.call('aimo_complete', { summary: 'Registered.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  const applied = JSON.parse(first);
  assert.equal(applied.status, 'applied', first);
  // The person publishes their own requirement as a new constraint (fresh anchorId, no parent) on the same target.
  const [{ anchor: agentAnchor }] = f.anchors() as [{ anchor: AnchorV1 }];
  const person = constraintAnchor({ name: '入口数量', kind: 'metric', target: entranceTarget as AnchorV1['target'], constraint: { operator: 'gte', value: 3, unit: null } }, agentAnchor.constraint!.sourceRefs[0]!, { anchorId: 'constraint:person-entrance', author: { kind: 'human', principalId: 'owner', at: now() }, parentAnchorRef: null, observedAt: now() });
  const personRef = f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify(person) });
  const before = f.anchors().length;
  const results: string[] = [];
  await f.turn('入口检查', [
    f.call('aimo_set_constraint', args),
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_set_constraint', { ...args, constraint: { operator: 'gte', value: 5, unit: null } }); },
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_set_constraint', { ...args, constraint: { operator: 'gte', value: 3, unit: null } }); },
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_complete', { summary: 'Checked.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  assert.match(results[0]!, /constraint_owned_by_human/, 'the older agent constraint with the same value cannot answer for the target');
  assert.match(results[1]!, /constraint_owned_by_human/, 'nor be updated to another value');
  const agreeing = JSON.parse(results[2]!);
  assert.equal(agreeing.status, 'existing', results[2]); assert.deepEqual(agreeing.artifactRef, personRef); assert.equal(agreeing.anchorId, 'constraint:person-entrance');
  assert.equal(f.anchors().length, before, 'nothing was published over the person');
  assert.deepEqual(f.errors, []);
});

test('brief drafting runs must keep their anchor identities and cannot use aimo_set_constraint', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  let refused = '';
  await f.turn(`${BRIEF_ANCHOR_SEED}\nDraft anchors.`, [
    f.call('aimo_set_constraint', { name: 'Count', kind: 'metric', target: entranceTarget, constraint: null }),
    transcript => { refused = f.lastResult(transcript); return f.call('aimo_complete', { summary: 'Nothing drafted.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  assert.match(refused, /brief_anchor_draft_required/);
  assert.equal(f.anchors().length, 0);
});

test('input requirements keep sentences with a number and unit and hash them into stable identities', () => {
  const inputs = [
    { source: { kind: 'intent' as const, runId: 'r1' }, label: 'intent', text: '做一个方案。入口净宽不小于 2.4 m；外观要明快' },
    { source: { kind: 'artifact' as const, artifactRef: { artifactId: 'brief', version: 1 } }, label: 'brief.md', text: '# 任务书\n- 容积率不大于 3.5\n- 建筑高度不超过 24米\n1. 风格现代\n入口净宽不小于 2.4 m' },
  ];
  const found = inputRequirements(inputs);
  assert.deepEqual(found.map(r => r.text), ['入口净宽不小于 2.4 m', '容积率不大于 3.5', '建筑高度不超过 24米']);
  assert.ok(found.every(r => /^brief:input:[0-9a-f]{16}$/.test(r.anchorId)));
  assert.deepEqual(inputRequirements([...inputs].reverse()).map(r => r.anchorId).sort(), found.map(r => r.anchorId).sort());
});

test('intent tool registers two requirements on one region and observes the human definition with boolean evidence', { timeout: 40_000 }, async t => {
  const f = await fixture(t);
  const ref = f.service.artifacts.createManaged(f.project.projectId, undefined, '参考立面', 'image', 'image', 'image/png', [], 'owner');
  const target = { type: 'artifact.region', artifactRef: ref, pageId: 'page-1', box: { x: 0, y: 0, w: 0.5, h: 1 }, annotationId: 'mark-1' };
  const args = { name: '竖向节奏', kind: 'intent', target, constraint: { text: '保持竖向节奏' }, source: 'intent' };
  const results: string[] = [];
  await f.turn('参考图的节奏和材料应贯穿后续方案', [
    f.call('aimo_set_constraint', args),
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_set_constraint', { ...args, name: '材料', constraint: { text: '保持木质材料' } }); },
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_set_constraint', { ...args, target: { ...target, annotationId: 'mark-edited' } }); },
    transcript => { results.push(f.lastResult(transcript)); return f.call('aimo_complete', { summary: 'Registered.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  const [first, second, duplicate] = results.map(result => JSON.parse(result));
  assert.equal(first.status, 'applied', results[0]); assert.equal(second.status, 'applied', results[1]); assert.equal(duplicate.status, 'existing', results[2]);
  assert.notEqual(first.anchorId, second.anchorId); assert.deepEqual(duplicate.artifactRef, first.artifactRef);
  const original = JSON.parse(readFileSync(f.service.artifacts.path(first.artifactRef), 'utf8')) as AnchorV1;
  const confirmed = f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify({ ...original, parentAnchorRef: first.artifactRef }), parentAnchorRef: first.artifactRef });
  let rejected = '', observed = '';
  await f.turn('核对参考图的竖向节奏', [
    f.call('aimo_set_constraint', { ...args, observed: { value: 1, unit: null, confidence: 0.9, evidenceRefs: [{ kind: 'artifact', artifactRef: ref }] } }),
    transcript => { rejected = f.lastResult(transcript); return f.call('aimo_set_constraint', { ...args, target: { ...target, annotationId: 'hint-changed' }, observed: { value: true, unit: null, confidence: 0.9, evidenceRefs: [{ kind: 'artifact', artifactRef: ref }] } }); },
    transcript => { observed = f.lastResult(transcript); return f.call('aimo_complete', { summary: 'Judged.', deliverables: [] }); },
    fauxAssistantMessage('Done.'),
  ]);
  assert.match(rejected, /意图观察/);
  const result = JSON.parse(observed); assert.equal(result.status, 'applied', observed);
  const latest = JSON.parse(readFileSync(f.service.artifacts.path(result.artifactRef), 'utf8')) as AnchorV1;
  assert.deepEqual(latest.parentAnchorRef, confirmed); assert.deepEqual(latest.target, original.target);
  assert.equal(latest.state.value, true); assert.equal(latest.state.confidence, 0.9); assert.ok(latest.state.sourceRunId);
  assert.deepEqual(f.errors, []);
});
