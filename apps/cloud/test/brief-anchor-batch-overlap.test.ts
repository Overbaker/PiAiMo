// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, type CanvasTaskArea, type ArtifactRef } from '@aimo/contracts';
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, NodeExecutionEnv, BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { RuntimeStatus, durableConversationId } from '@aimo/durable-host';
import { buildModels } from '../../../packages/durable-host/src/models.js';
import { AnchorSeeding } from '../src/anchor-seeding.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, unverifiedAnchorState, canonicalAnchorJson, type AnchorV1 } from '../src/anchor-entities.js';
import { briefAnchorBatchSpecs, freezeBriefAnchorCandidate, validateBriefAnchorBatch, publishBriefAnchorBatch, type BriefAnchorCandidate } from '../src/brief-anchor-batch.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { ConversationModelRouter } from '../src/durable/model-router.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { ProjectWorkspace } from '../src/workspace/index.js';
import type { RunRecord } from '../src/records.js';
import { id } from '../src/store.js';
import { WorkerTaskProjection } from '@aimo/durable-host';
import { workerTaskList } from '../src/durable/workers.js';
import { assertContract } from '@aimo/contracts';
import { WorkerBatchJournal, Reservations } from '@aimo/ext-aimo-workers';
import { ReviewObligationsDoc, type ReviewObligation } from '@aimo/ext-aimo-advisory-sidecar';
import { anchorDraftGuidance, anchorDraftPlaceholderAuthor } from '../src/anchor-draft-contract.js';

async function fixture(t: TestContext, count = 17) {
  const directory = await mkdtemp(join(tmpdir(), 'aimo-anchor-batch-')), settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0', manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const specs = [{ name: 'capacity', content: Array.from({ length: count }, (_, i) => `### Requirement: Building ${i + 1}\nThe design SHALL provide exactly ${i + 1} buildings.\n#### Scenario: Capacity ${i + 1}\n- **THEN** count is ${i + 1}\n`).join('\n') }];
  const workspace = new ProjectWorkspace({ projectDirectory: () => directory, ensure: async () => {}, stop: async () => {}, remove: async () => {}, exec: async () => ({ exitCode: 0, stdout: Buffer.from(JSON.stringify(specs)), stderr: Buffer.alloc(0), timedOut: false }) });
  workspace.prepare = async () => {};
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text'], reasoning: true }, { id: 'fast', input: ['text'], reasoning: true }] });
  const registry = createModels(); registry.setProvider(faux.provider);
  const models = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'parent' }, workerFast: { provider: faux.provider.id, id: 'fast', thinkingLevel: 'off' } } }, { registry, provider: faux.provider });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000', projectWorkspace: workspace,
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }],
    workers: { policy: { allowed: [{ provider: faux.provider.id, id: 'fast' }], serviceFastModel: { provider: faux.provider.id, id: 'fast' }, revision: 'overlap-test' }, limits: { concurrent: 2, perRun: 2, perPrincipal: 2, perProvider: 2 } },
    piFactory: { history: () => [], open: async () => { throw new Error('legacy must not run'); } }, experience: false, compositionGate: async () => undefined });
  const errors: unknown[] = [];
  const ports = await startCloudDurable({ sessions: service, dataDirectory: directory, settingsPath, models,
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'brief-batch' }, load: loadDurableExtension, onError: error => errors.push(error),
    fixture: { briefAnchorBatch: true, environment: async context => new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) { if (key === 'id') return context.conversationId; const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value; } }) } });
  t.after(async () => { await ports.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  const login = service.auth.createSession('owner'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = service.createProject(actor, 'Brief batches');
  const conversations = new DurableConversations(service, ports), router = new ConversationModelRouter(service.services, conversations), areas = new CanvasTaskAreas(service, undefined, router);
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, title: 'Canvas', expectedBoardRevision: 0, clientRequestId: id() });
  const anchors = () => service.artifacts.list(project.projectId).filter(a => a.mediaType === ANCHOR_MEDIA_TYPE);
  const wait = async (predicate: () => boolean | Promise<boolean>) => { const until = Date.now() + 12_000; while (!await predicate()) { if (Date.now() >= until) assert.fail('fixture did not settle: ' + errors.map(String).join('\n')); await new Promise(resolve => setTimeout(resolve, 10)); } };
  const seed = async (enabled = true) => {
    new AnchorSeeding(service, () => {}, router, { briefAnchorBatch: enabled }).open(actor, area);
    await wait(() => service.store.all<RunRecord>('run').length > 0);
    return service.store.all<RunRecord>('run')[0]!;
  };
  const terminal = async (runId: string) => { await wait(() => service.store.require<RunRecord>('run', runId).run.phase === 'terminal'); return service.store.require<RunRecord>('run', runId); };
  return { service, project, area, actor, ports, models, faux, router, anchors, wait, seed, terminal, errors };
}

function answer(context: any): AnchorV1[] {
  const prompt = JSON.parse(context.messages.at(-1).content) as any;
  return prompt.contract.payload.requirements.map((r: any) => {
    const ref = { kind: 'artifact' as const, artifactRef: prompt.contract.payload.source, locator: r.locator };
    return { schemaVersion: ANCHOR_SCHEMA, anchorId: r.anchorId, title: r.title, kind: r.target ? 'selection' : 'metric', target: r.target ?? { type: 'rhino.objectCount', query: { names: [r.title] } }, constraint: { operator: 'eq', value: 3, unit: '1', sourceRefs: [ref] }, state: unverifiedAnchorState(), projection: null, assetRefs: [{ ref, purpose: 'requirement' }], shared: [], parentAnchorRef: r.parentAnchorRef, authors: [prompt.author] };
  });
}

const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
function overlapAdmission(t: TestContext) {
  const prior = process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP;
  process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP = '1';
  t.after(() => { if (prior === undefined) delete process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP; else process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP = prior; });
}

const requiredReview = (): ReviewObligation => ({ obligationId: 'manual-review', required: true,
  basis: { evidenceIds: [], planRevision: 0, targetRef: '', targetIncarnation: '', producingExecution: '' },
  evidence: [], criteria: ['A required review must not be bypassed by this fast path.'], requestId: 'review:manual', status: 'pending', verdict: null, waiver: null });

test('ordinary product seed passes shared guidance to the model and native publication replaces the supplied placeholder author', { timeout: 20000 }, async t => {
  const f = await fixture(t, 1); let supplied: AnchorV1 | undefined;
  f.faux.setResponses([
    (transcript: any) => {
      const run = f.service.store.all<RunRecord>('run')[0]!, source = run.run.frozenInput.inputArtifactRefs[0]!;
      const userText = transcript.messages.filter((message: any) => message.role === 'user').flatMap((message: any) => typeof message.content === 'string' ? [message.content] : message.content.filter((part: any) => part.type === 'text').map((part: any) => part.text)).join('\n');
      assert.equal(userText.includes(anchorDraftGuidance(source)), true);
      const contractText = userText.split('Anchor draft contract JSON (template markers are instructions for filling fields, not design answers):\n')[1]!.split('\nEnd anchor draft contract.')[0]!;
      const contract = JSON.parse(contractText), requirement = JSON.parse(readFileSync(f.service.artifacts.path(source), 'utf8')).requirements[0];
      const ref = { ...contract.numericConstraint.sourceRefs[0], locator: '/requirements/0/text' };
      supplied = { ...contract.anchorTemplate, anchorId: requirement.anchorId, title: requirement.title, kind: 'metric', target: { type: 'rhino.objectCount', query: { names: [requirement.title] } },
        constraint: { ...contract.numericConstraint, operator: 'eq', value: Number(/exactly (\d+)/i.exec(requirement.text)![1]), unit: '1', sourceRefs: [ref] },
        assetRefs: [{ ref, purpose: 'requirement' }], parentAnchorRef: requirement.parentAnchorRef };
      assert.deepEqual(supplied!.authors, [anchorDraftPlaceholderAuthor()]);
      return fauxAssistantMessage(fauxToolCall('aimo_create_visual', { name: requirement.title, format: 'anchor', content: canonicalAnchorJson(supplied) }, { id: 'native-anchor-publication' }), { stopReason: 'toolUse' });
    },
    () => {
      const artifact = f.anchors()[0]!;
      return fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'Unverified brief drafts await human confirmation.', deliverable: 'cards', expected: 1,
        deliverables: [{ kind: 'file', artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, evidence: { sha256: artifact.contentHash, size: artifact.size } }] }, { id: 'native-anchor-complete' }), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage('Drafts delivered.'),
  ]);
  const run = await f.seed(false), finished = await f.terminal(run.run.runId);
  assert.equal(finished.run.outcome, 'succeeded', JSON.stringify(finished));
  assert.equal(f.anchors().length, 1);
  const persisted = JSON.parse(readFileSync(f.service.artifacts.path(f.anchors()[0]!), 'utf8')) as AnchorV1;
  assert.equal(persisted.authors[0]!.kind, 'agent');
  assert.equal((persisted.authors[0] as any).runId, run.run.runId);
  assert.equal((persisted.authors[0] as any).toolCallId, 'native-anchor-publication');
  assert.notEqual(persisted.authors[0]!.at, anchorDraftPlaceholderAuthor().at);
  assert.deepEqual(persisted.state, unverifiedAnchorState());
  assert.deepEqual(supplied!.authors, [anchorDraftPlaceholderAuthor()]);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 10, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('required review obligations refuse real batch admission before any model starts', { timeout: 20000 }, async t => {
  const f = await fixture(t, 1);
  const transition = f.ports.runtime.receipts.transition.bind(f.ports.runtime.receipts);
  const commit = f.ports.runtime.harness.commit.bind(f.ports.runtime.harness);
  let seeded = false, refused = false, starts = 0;
  f.faux.setResponses([() => { starts++; return fauxAssistantMessage('unexpected'); }]);
  t.mock.method(f.ports.runtime.harness, 'commit', async (...args: Parameters<typeof commit>) => {
    try { return await commit(...args); }
    catch (error) { if (error instanceof Error && error.message === 'brief_batch_required_reviews') refused = true; throw error; }
  });
  t.mock.method(f.ports.runtime.receipts, 'transition', async (...args: Parameters<typeof transition>) => {
    const result = await transition(...args);
    if (args[1] === 'user_input' && !seeded) {
      const nativeId = durableConversationId(String(f.service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(args[0].conversationId)!.durable_id));
      await f.ports.runtime.harness.commit(async tx => { (await tx.doc(ReviewObligationsDoc, nativeId)).obligations['manual-review'] = requiredReview(); }, BACKGROUND_CONTEXT);
      seeded = true;
    }
    return result;
  });
  await f.seed(); await f.wait(() => refused);
  assert.equal(seeded, true); assert.equal(starts, 0); assert.equal(f.faux.state.callCount, 0);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 10, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 10, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  assert.equal(f.anchors().length, 0);
});

test('a required review added during generation prevents final delivery and preserves the actual response usage', { timeout: 20000 }, async t => {
  const f = await fixture(t, 1), blocked = gate();
  let entered = false;
  f.faux.setResponses([async (transcript: any) => {
    entered = true; await blocked.promise;
    return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(transcript) }));
  }]);
  try {
    const run = await f.seed(); await f.wait(() => entered);
    const nativeId = durableConversationId(String(f.service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(run.run.conversationId)!.durable_id));
    await f.ports.runtime.harness.commit(async tx => { (await tx.doc(ReviewObligationsDoc, nativeId)).obligations['manual-review'] = requiredReview(); }, BACKGROUND_CONTEXT);
    blocked.release();
    await f.wait(async () => (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 10, undefined, BACKGROUND_CONTEXT)).items.some(task => task.state.status === 'terminal'));
    const job = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 10, undefined, BACKGROUND_CONTEXT)).items[0]!;
    assert.notEqual(job.state.status === 'terminal' && job.state.outcome.status, 'completed');
    assert.match(JSON.stringify(job.state), /brief_batch_required_reviews/);
    assert.equal(f.faux.state.callCount, 1);
    assert.equal((await f.ports.runtime.storage.scanEntries({ conversationId: nativeId }, 100, undefined, BACKGROUND_CONTEXT)).items.filter(entry => entry.kind === 'aimo.delivery').length, 0);
    assert.notEqual((await f.ports.runtime.harness.snapshot(RuntimeStatus, nativeId, BACKGROUND_CONTEXT))!.state, 'delivered');
    const batch = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 10, undefined, BACKGROUND_CONTEXT)).items[0]!;
    const child = (await f.ports.runtime.storage.scanConversations({ ownerTaskId: batch.id }, 10, undefined, BACKGROUND_CONTEXT)).items[0]!;
    const journal = (await f.ports.runtime.harness.snapshot(WorkerBatchJournal, child.id, BACKGROUND_CONTEXT))!;
    assert.ok(journal.receipt);
    assert.equal(typeof journal.answer!.usage.input, 'number'); assert(Number(journal.answer!.usage.input) > 0);
    assert.equal(typeof journal.answer!.usage.output, 'number'); assert(Number(journal.answer!.usage.output) > 0);
    const entries = (await f.ports.runtime.storage.scanEntries({ conversationId: child.id }, 10, undefined, BACKGROUND_CONTEXT)).items.filter(entry => entry.kind === 'aimo.worker_batch_model');
    assert.equal(entries.length, 1); assert.deepEqual((entries[0]!.data as any).model[0].usage, journal.answer!.usage);
    const review = (await f.ports.runtime.harness.snapshot(ReviewObligationsDoc, nativeId, BACKGROUND_CONTEXT))!.obligations['manual-review']!;
    assert.equal(review.required, true); assert.equal(review.waiver, null);
  } finally { blocked.release(); }
});

test('server-only overlap freezes dispatch and publishes an independent later batch before the first finishes', { timeout: 20000 }, async t => {
  overlapAdmission(t);
  const f = await fixture(t), gates = [gate(), gate(), gate()], entered: string[] = [];
  f.faux.setResponses(Array.from({ length: 3 }, () => async (transcript: any) => {
    const spec = JSON.parse(transcript.messages.at(-1).content).contract;
    entered.push(spec.id); await gates[Number(spec.id.slice(6)) - 1]!.promise;
    return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(transcript) }));
  }));
  try {
    const run = await f.seed(); await f.wait(() => entered.length === 2);
    assert.equal(f.anchors().length, 0);
    const job = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 10, undefined, BACKGROUND_CONTEXT)).items[0]!;
    assert.equal((job.input as any).dispatch, 'bounded-overlap');
    // The admission switch may be disabled after acceptance; persisted jobs keep their mode.
    delete process.env.AIMO_BRIEF_ANCHOR_BATCH_OVERLAP;
    gates[1]!.release(); await f.wait(() => f.anchors().length === 8 && entered.includes('brief-3'));
    assert.notEqual(f.service.store.require<RunRecord>('run', run.run.runId).run.phase, 'terminal');
    const publishedIds = f.anchors().map(artifact => JSON.parse(readFileSync(f.service.artifacts.path(artifact), 'utf8')).anchorId);
    const candidate = f.service.store.all<BriefAnchorCandidate>('brief_anchor_batch_candidate')[0]!;
    assert.deepEqual(publishedIds.sort(), candidate.requirements.slice(8, 16).map(requirement => requirement.anchorId).sort());
    gates[2]!.release(); await f.wait(() => f.anchors().length === 9);
    gates[0]!.release(); const terminal = await f.terminal(run.run.runId);
    assert.equal(terminal.run.outcome, 'succeeded'); assert.equal(terminal.run.deliverableRefs?.length, 17);
    assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 3); assert.equal(f.errors.length, 0);
  } finally { gates.forEach(item => item.release()); }
});

test('overlap stop fences every in-flight Cloud publication and prevents pending batch admission', { timeout: 20000 }, async t => {
  overlapAdmission(t);
  const f = await fixture(t), blocked = gate(); let entered = 0;
  f.faux.setResponses(Array.from({ length: 3 }, () => async (transcript: any) => {
    entered++; await blocked.promise; return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(transcript) }));
  }));
  try {
    const run = await f.seed(); await f.wait(() => entered === 2);
    const nativeId = durableConversationId(String(f.service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(run.run.conversationId)!.durable_id));
    const before = await f.ports.runtime.harness.snapshot(RuntimeStatus, nativeId, BACKGROUND_CONTEXT);
    const stopping = f.ports.runtime.stop({ tenant: f.project.projectId, projectId: f.project.projectId, principalId: 'owner', conversationId: run.run.conversationId });
    try {
      await f.wait(async () => (await f.ports.runtime.harness.snapshot(RuntimeStatus, nativeId, BACKGROUND_CONTEXT))!.stopRevision > before!.stopRevision);
      blocked.release(); await stopping;
      assert.equal(entered, 2); assert.equal(f.anchors().length, 0); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0);
      const children = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 10, undefined, BACKGROUND_CONTEXT)).items;
      let receipts = 0;
      for (const child of children) for (const conversation of (await f.ports.runtime.storage.scanConversations({ ownerTaskId: child.id }, 10, undefined, BACKGROUND_CONTEXT)).items) {
        receipts += (await f.ports.runtime.storage.scanEntries({ conversationId: conversation.id }, 10, undefined, BACKGROUND_CONTEXT)).items.filter(entry => entry.kind === 'aimo.worker_batch_model').length;
      }
      assert.equal(receipts, 2);
    } finally { blocked.release(); await stopping; }
  } finally { blocked.release(); }
});
