// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, type CanvasTaskArea, type ArtifactRef } from '@aimo/contracts';
import { createModels, fauxProvider, fauxAssistantMessage, NodeExecutionEnv, BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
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

async function fixture(t: TestContext, count = 9) {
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

test('actual producer makes bounded tools-empty requests, progressively publishes, journals native receipts and delivers', { timeout: 20000 }, async t => {
  const f = await fixture(t), calls: string[] = [];
  const completeSimple=f.models.models.completeSimple.bind(f.models.models);let closedRequests=0;
  t.mock.method(f.models.models,'completeSimple',(...args:Parameters<typeof completeSimple>)=>{assert.deepEqual(args[1].tools,[]);assert.equal(args[2]?.maxRetries,0);assert.equal(args[2]?.transport,'sse');closedRequests++;return completeSimple(...args);});
  f.faux.setResponses([0, 1].map((_, i) => (context: any, options: any, _state: any, model: any) => {
    calls.push(model.id); assert.equal(options.maxRetries, 0);
    assert.equal(f.anchors().length, i * 8);
    return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(context) }));
  }));
  const run = await f.seed(), finished = await f.terminal(run.run.runId);
  if(finished.run.outcome!=='succeeded'){
    const batchTasks=(await f.ports.runtime.storage.scanTasks({kind:'aimo.worker_batch'},100,undefined,BACKGROUND_CONTEXT)).items;
    const snapshots=[];
    for(const task of batchTasks)for(const child of(await f.ports.runtime.storage.scanConversations({ownerTaskId:task.id},100,undefined,BACKGROUND_CONTEXT)).items){snapshots.push({taskId:task.id,journal:await f.ports.runtime.harness.snapshot(WorkerBatchJournal,child.id,BACKGROUND_CONTEXT),entries:(await f.ports.runtime.storage.scanEntries({conversationId:child.id},100,undefined,BACKGROUND_CONTEXT)).items});}
    console.error('BATCH_DIAGNOSTIC '+JSON.stringify({snapshots,reservations:await f.ports.runtime.harness.snapshot(Reservations,BACKGROUND_CONTEXT)}));
  }
  assert.equal(finished.run.outcome, 'succeeded', JSON.stringify({ run: finished, jobs: (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch_job' }, 100, undefined, BACKGROUND_CONTEXT)).items, batches: (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT)).items, candidate: f.service.store.all('brief_anchor_batch_candidate'), errors: f.errors.map(String) })); assert.deepEqual(calls, ['fast', 'fast']); assert.equal(closedRequests,2); assert.equal(f.anchors().length, 9); assert.equal(finished.run.deliverableRefs?.length, 9);
  for (const artifact of f.anchors()) { const anchor = JSON.parse(readFileSync(f.service.artifacts.path(artifact), 'utf8')); assert.deepEqual(anchor.state, unverifiedAnchorState()); assert.equal(anchor.authors[0].runId, run.run.runId); }
  const batches = await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT);
  assert.equal(batches.items.length, 2);
  for (const task of batches.items) {
    const children = (await f.ports.runtime.storage.scanConversations({ ownerTaskId: task.id }, 100, undefined, BACKGROUND_CONTEXT)).items;
    assert.equal(children.length, 1); assert.equal(children[0]!.owner?.taskId, task.id);
    const entries = (await f.ports.runtime.storage.scanEntries({ conversationId: children[0]!.id }, 100, undefined, BACKGROUND_CONTEXT)).items;
    const model = entries.filter(entry => entry.kind === 'aimo.worker_batch_model');
    assert.equal(model.length, 1); assert.equal(model[0]!.data?.taskId, String(task.id)); assert.equal(model[0]!.data?.runId, run.run.runId);
    assert.equal(entries.some(entry => entry.kind === 'pi.assistant'), false);
    assert.ok((model[0]!.data?.model as any[])[0].usage);
  }
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
  assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 2);
  assert.equal(f.errors.length, 0);
  const view=await new WorkerTaskProjection(f.ports.runtime.harness).read(durableConversationId(String(f.service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(run.run.conversationId)!.durable_id)));
  const publicList=assertContract('WorkerTaskList',workerTaskList(view,run.run.runId));
  assert.equal(publicList.tasks.length,2); assert.equal(publicList.tasks.every(task=>task.state==='succeeded'&&task.acceptance==='pending'),true);
  assert.deepEqual(publicList.tasks.map(task=>(task.result?.structured as any).stageIds.length),[8,1]);
  assert.equal(publicList.tasks.every(task=>(task.result?.structured as any).recordedModelResponses===1),true);
  assert.equal(workerTaskList(view,'other-run').tasks.length,0);
  const damaged=assertContract('WorkerTaskList',workerTaskList({...view,batches:view.batches.map(batch=>({...batch,receipt:null,usage:null}))},run.run.runId));
  assert.equal(damaged.tasks.every(task=>task.state==='interrupted'&&task.usage.cost===null&&task.failureCode==='worker_batch_receipt_unlinked'),true);
  assert.equal(damaged.tasks.every(task=>task.result?.text.includes('linkage is unavailable')&&(task.result.structured as any).recordedModelResponses===0),true);
});

test('default producer stays ordinary with zero batch probing and no server nomination from copied prefix', { timeout: 20000 }, async t => {
  const f = await fixture(t, 1), calls: string[] = [];
  f.faux.setResponses([(context: any, _options: any, _state: any, model: any) => { calls.push(model.id); return fauxAssistantMessage('Drafting through ordinary conversation.'); }]);
  const run = await f.seed(false); await f.terminal(run.run.runId);
  assert.deepEqual(calls, ['parent']);
  assert.equal(f.service.store.all('brief_anchor_batch_candidate').length, 0);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('one invalid member refuses the whole real batch without ordinary fallback', { timeout: 20000 }, async t => {
  const f = await fixture(t, 2), calls: string[] = [];
  f.faux.setResponses([(context: any, _options: any, _state: any, model: any) => { calls.push(model.id); const anchors = answer(context); anchors[1]!.anchorId = 'forged'; return fauxAssistantMessage(canonicalAnchorJson({ anchors })); }]);
  const run = await f.seed(); assert.equal((await f.terminal(run.run.runId)).run.outcome, 'failed');
  assert.deepEqual(calls, ['fast']); assert.equal(f.anchors().length, 0); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0);
});

test('a later rejected batch keeps earlier canonical drafts visible and never launches ordinary tools', { timeout: 20000 }, async t => {
  const f = await fixture(t, 9), calls: string[] = [];
  f.faux.setResponses([0, 1].map((_, i) => (context: any, _options: any, _state: any, model: any) => {
    calls.push(model.id); assert.equal(f.anchors().length, i * 8);
    const anchors = answer(context); if (i) anchors[0]!.state.value = 42;
    return fauxAssistantMessage(canonicalAnchorJson({ anchors }));
  }));
  const run = await f.seed(); assert.equal((await f.terminal(run.run.runId)).run.outcome, 'failed');
  assert.deepEqual(calls, ['fast', 'fast']); assert.equal(f.anchors().length, 8); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 1);
  assert.equal((await f.ports.runtime.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, BACKGROUND_CONTEXT)).items.length, 0);
});

test('a committed stop wins before Cloud publication and late model return cannot publish', { timeout: 20000 }, async t => {
  const f = await fixture(t, 2); let entered = false, release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  f.faux.setResponses([async (context: any) => { entered = true; await blocked; return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(context) })); }]);
  const run = await f.seed(); await f.wait(() => entered);
  const nativeId = durableConversationId(String(f.service.store.db.prepare('SELECT durable_id FROM durable_conversations WHERE conversation_id=?').get(run.run.conversationId)!.durable_id));
  const before = await f.ports.runtime.harness.snapshot(RuntimeStatus, nativeId, BACKGROUND_CONTEXT);
  const stopping = f.ports.runtime.stop({ tenant: f.project.projectId, projectId: f.project.projectId, principalId: 'owner', conversationId: run.run.conversationId });
  try {
    await f.wait(async () => (await f.ports.runtime.harness.snapshot(RuntimeStatus, nativeId, BACKGROUND_CONTEXT))!.stopRevision > before!.stopRevision);
    release(); await stopping;
    await f.wait(async () => (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT)).items.every(task => task.state.status === 'terminal'));
    assert.equal(f.anchors().length, 0); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0); assert.equal(f.faux.state.callCount, 1);
  } finally { release(); await stopping; }
});

test('authorization revoked before provider return retains the billed native response and publishes no anchors', { timeout: 20000 }, async t => {
  const f = await fixture(t, 2);
  f.faux.setResponses([(context: any) => {
    f.service.store.delete('membership', `owner:${f.project.projectId}`);
    return fauxAssistantMessage(canonicalAnchorJson({ anchors: answer(context) }));
  }]);
  await f.seed();
  await f.wait(async () => {
    const batches = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT)).items;
    return batches.length === 1 && batches[0]!.state.status === 'terminal';
  });
  const task = (await f.ports.runtime.storage.scanTasks({ kind: 'aimo.worker_batch' }, 100, undefined, BACKGROUND_CONTEXT)).items[0]!;
  const child = (await f.ports.runtime.storage.scanConversations({ ownerTaskId: task.id }, 100, undefined, BACKGROUND_CONTEXT)).items[0]!;
  const entries = (await f.ports.runtime.storage.scanEntries({ conversationId: child.id }, 100, undefined, BACKGROUND_CONTEXT)).items;
  assert.equal(entries.filter(entry => entry.kind === 'aimo.worker_batch_model').length, 1);
  assert.equal(f.anchors().length, 0); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0); assert.equal(f.faux.state.callCount, 1);
});

test('canonical batch validation preserves exact source/parent/explicit target and actual Store rollback emits zero events', { timeout: 20000 }, async t => {
  const f = await fixture(t, 2);
  f.faux.setResponses([fauxAssistantMessage('Ordinary draft fixture.')]);
  const run = await f.seed(false); await f.terminal(run.run.runId);
  const conversation = { conversationId: run.run.conversationId };
  const requirements = [0, 1].map(i => ({ anchorId: `brief:test:${i}`, title: `Door ${i}`, spec: 'doors', text: 'At least 3 doors.', parentAnchorRef: null, target: { type: 'rhino.objects', query: { userStrings: { IfcClass: 'IfcDoor' } } } }));
  const source = f.service.artifacts.createManaged(f.project.projectId, undefined, 'brief-requirements.json', canonicalJson({ requirements }), 'json', 'application/json', [], 'owner');
  const candidate = freezeBriefAnchorCandidate(f.service, { principalId: 'owner', projectId: f.project.projectId, areaId: f.area.areaId, boardId: f.area.boardId, conversationId: conversation.conversationId, clientRequestId: id(), source, runId: run.run.runId });
  const spec = briefAnchorBatchSpecs(candidate)[0]!, author = { kind: 'agent' as const, runId: candidate.runId!, toolCallId: 'atomic-test', at: new Date().toISOString() };
  const anchors = answer({ messages: [{ content: JSON.stringify({ contract: spec, author }) }] });
  const texts = validateBriefAnchorBatch(f.service, candidate, spec, canonicalAnchorJson({ anchors }), author);
  assert.throws(() => validateBriefAnchorBatch(f.service, candidate, spec, `{\"anchors\":[],\"anchors\":${canonicalAnchorJson(anchors)}}`, author));
  assert.throws(() => validateBriefAnchorBatch(f.service, candidate, spec, canonicalAnchorJson({ anchors: [...anchors].reverse() }), author));
  for (const mutate of [(a: any) => a[1].target.query.userStrings.IfcClass = 'IfcWall', (a: any) => a[1].constraint.sourceRefs[0].locator = '/requirements/0/text', (a: any) => a[1].parentAnchorRef = source, (a: any) => a[1].state.value = 3]) {
    const wrong = structuredClone(anchors); mutate(wrong); assert.throws(() => validateBriefAnchorBatch(f.service, candidate, spec, canonicalAnchorJson({ anchors: wrong }), author));
  }
  const observed: unknown[] = [];
  const visibleCounts: number[] = [];
  f.service.store.events.on(conversation.conversationId, event => { observed.push(event); visibleCounts.push(f.anchors().length); });
  const original = f.service.artifacts.createVisual.bind(f.service.artifacts); let writes = 0;
  const mock = t.mock.method(f.service.artifacts, 'createVisual', (...args: Parameters<typeof original>) => { const result = original(...args); if (++writes === 2) throw new Error('injected-after-real-second-publication'); return result; });
  assert.throws(() => publishBriefAnchorBatch(f.service, candidate, spec, texts, author, () => {}), /injected/);
  assert.equal(writes, 2); assert.equal(observed.length, 0); assert.equal(f.anchors().length, 0); assert.equal(f.service.store.all('anchor_publication').length, 0); assert.equal(f.service.store.all('cloud_visual_publication').length, 0); assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0);
  mock.mock.restore();
  f.service.store.events.on(conversation.conversationId, () => { throw new Error('external-listener-failed-after-commit'); });
  const published = publishBriefAnchorBatch(f.service, candidate, spec, texts, author, () => {});
  assert.equal(f.anchors().length, 2); assert.ok(observed.length > 0); assert.ok(visibleCounts.every(count => count === 2));
  f.service.store.events.removeAllListeners(conversation.conversationId);
  assert.deepEqual(publishBriefAnchorBatch(f.service, candidate, spec, texts, author, () => {}), published); assert.equal(f.anchors().length, 2);
  const bytes = readFileSync(f.service.artifacts.path(source), 'utf8'); assert.equal(bytes.length > 0, true);
  await writeFile(f.service.artifacts.path(source), bytes.replace(/At least 3/g, 'At least 4'));
  assert.throws(() => validateBriefAnchorBatch(f.service, candidate, spec, canonicalAnchorJson({ anchors }), author), /source_changed/);
  assert.deepEqual(publishBriefAnchorBatch(f.service, candidate, spec, texts, author, () => { throw new Error('authorization-revoked'); }), published);
  await writeFile(f.service.artifacts.path(source), bytes);
  for (const count of [1, 8, 9, 128]) {
    const batches = briefAnchorBatchSpecs({ ...candidate, publicationDigests: Object.fromEntries(Array.from({length:count},(_,i)=>[`brief:${i}`,'sha256:test'])), requirements: Array.from({ length: count }, (_, i) => ({ ...requirements[0]!, anchorId: `brief:${i}` })) } as BriefAnchorCandidate);
    assert.equal(batches.flatMap(batch => batch.stageIds).length, count);
    assert.ok(batches.every(batch => batch.stageIds.length >= 1 && batch.stageIds.length <= 8));
    assert.deepEqual(batches, briefAnchorBatchSpecs({ ...candidate, publicationDigests: Object.fromEntries(Array.from({length:count},(_,i)=>[`brief:${i}`,'sha256:test'])), requirements: Array.from({ length: count }, (_, i) => ({ ...requirements[0]!, anchorId: `brief:${i}` })) } as BriefAnchorCandidate));
  }
  assert.throws(() => briefAnchorBatchSpecs({ ...candidate, requirements: Array.from({ length: 129 }, (_, i) => ({ ...requirements[0]!, anchorId: `brief:${i}` })) } as BriefAnchorCandidate), /requirements_invalid/);
});

test('natural batch failure can settle while stop waits on a held conversation gate', {timeout:20000},async t=>{
  const f=await fixture(t,2);let entered=false,releaseModel!:()=>void,releaseGate!:()=>void,held=false;
  const modelBlocked=new Promise<void>(r=>{releaseModel=r;}),gateBlocked=new Promise<void>(r=>{releaseGate=r;});
  f.faux.setResponses([async(context:any)=>{entered=true;await modelBlocked;const anchors=answer(context);anchors[0]!.anchorId='invalid';return fauxAssistantMessage(canonicalAnchorJson({anchors}));}]);
  const run=await f.seed();await f.wait(()=>entered);
  const bound={tenant:f.project.projectId,projectId:f.project.projectId,principalId:'owner',conversationId:run.run.conversationId};
  const holding=f.ports.runtime.services.gate.run(bound,async()=>{held=true;await gateBlocked;});await f.wait(()=>held);
  const stopping=f.ports.runtime.stop(bound);
  try{
    releaseModel();
    // Failure bookkeeping must not re-enter the gate held by stop's predecessor.
    await f.wait(async()=>{const jobs=(await f.ports.runtime.storage.scanTasks({kind:'aimo.worker_batch_job'},100,undefined,BACKGROUND_CONTEXT)).items;return jobs.length===1&&jobs[0]!.state.status==='terminal';});
    assert.equal(f.anchors().length,0);assert.equal(f.faux.state.callCount,1);
  }finally{releaseModel();releaseGate();await holding;await stopping;}
});

test('a committed Cloud run cancellation fence prevents late publication without dropping the response', {timeout:20000},async t=>{
  const f=await fixture(t,2);let entered=false,release!:()=>void;const blocked=new Promise<void>(r=>{release=r;});
  f.faux.setResponses([async(context:any)=>{entered=true;await blocked;return fauxAssistantMessage(canonicalAnchorJson({anchors:answer(context)}));}]);
  const run=await f.seed();await f.wait(()=>entered);
  f.service.store.transaction(()=>{const current=f.service.store.require<RunRecord>('run',run.run.runId);current.run.cancelSummary.requested=true;current.run.phase='cancelling';f.service.store.put('run',current.run.runId,current);});
  const stopping=f.ports.runtime.stop({tenant:f.project.projectId,projectId:f.project.projectId,principalId:'owner',conversationId:run.run.conversationId});
  try{release();await stopping;await f.wait(async()=>{const tasks=(await f.ports.runtime.storage.scanTasks({kind:'aimo.worker_batch'},100,undefined,BACKGROUND_CONTEXT)).items;return tasks.length===1&&tasks[0]!.state.status==='terminal';});assert.equal(f.anchors().length,0);assert.equal(f.service.store.all('brief_anchor_batch_publication').length,0);const tasks=(await f.ports.runtime.storage.scanTasks({kind:'aimo.worker_batch'},100,undefined,BACKGROUND_CONTEXT)).items;const child=(await f.ports.runtime.storage.scanConversations({ownerTaskId:tasks[0]!.id},100,undefined,BACKGROUND_CONTEXT)).items[0]!;assert.equal((await f.ports.runtime.storage.scanEntries({conversationId:child.id},100,undefined,BACKGROUND_CONTEXT)).items.filter(e=>e.kind==='aimo.worker_batch_model').length,1);}finally{release();await stopping;}
});


test('a concurrent real human anchor publication fences the whole pending batch', { timeout: 20000 }, async t => {
  const f = await fixture(t, 2); let humanRef: ArtifactRef | undefined;
  f.faux.setResponses([(context: any) => {
    const anchors = answer(context), human = { kind: 'human' as const, principalId: 'owner', at: new Date().toISOString() };
    const edited = { ...anchors[0]!, title: 'Human decision', authors: [human] };
    humanRef = f.service.artifacts.createAnchor(f.project.projectId, edited.title, canonicalAnchorJson(edited), human);
    return fauxAssistantMessage(canonicalAnchorJson({ anchors }));
  }]);
  const run = await f.seed(); assert.equal((await f.terminal(run.run.runId)).run.outcome, 'failed');
  assert.equal(f.anchors().length, 1); assert.equal(f.anchors()[0]!.artifactId, humanRef!.artifactId);
  assert.equal(f.service.store.all('brief_anchor_batch_publication').length, 0);
  const tasks = (await f.ports.runtime.storage.scanTasks({kind:'aimo.worker_batch'},100,undefined,BACKGROUND_CONTEXT)).items;
  const children = (await f.ports.runtime.storage.scanConversations({ownerTaskId:tasks[0]!.id},100,undefined,BACKGROUND_CONTEXT)).items;
  const entries = (await f.ports.runtime.storage.scanEntries({conversationId:children[0]!.id},100,undefined,BACKGROUND_CONTEXT)).items;
  assert.equal(entries.filter(e=>e.kind==='aimo.worker_batch_model').length,1);
});
