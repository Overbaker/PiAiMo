// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, bytesHash, digest, durableWrite, id, now } from '../src/store.js';
import { Auth, credentialHash } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { ProjectKnowledge } from '../src/knowledge/service.js';
import type { Actor } from '../src/auth.js';
import { KnowledgeProcess, KnowledgeProcessError } from '../src/knowledge/process.js';
import { AiMoSessionService } from '../src/sessions.js';
import { account, actor as cloudActor, eventually, ManagedPiFactory, newTask, waitForAbort } from './support/round2.js';

const root = resolve(import.meta.dirname, '../../..');
const python = join(root, '.aimo-build/knowledge-venv/bin/python');
const cache = join(root, '.aimo-build/knowledge-models');
const fixtureOptions = { python: 'fixture-python', database: 'fixture.db', cache: 'fixture-cache', model: 'fixture-model', revision: 'fixture-revision', dimension: 3 };
const prepared = (content: string) => ({ content, metadata: {}, clauses: [], chunks: [{ index: 0, start: 0, end: content.length, content }], profile: 'fixture-profile' });
const waitFor = async (condition: () => boolean, message: string) => {
  const deadline = Date.now() + 2000;
  while (!condition()) { assert.ok(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 5)); }
};

test('knowledge process contains child pipe failures and starts a fresh child after exit', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-process-'));
  const script = join(directory, 'recoverable-worker.mjs');
  const marker = join(directory, 'first-child-exited');
  durableWrite(script, `import { existsSync, writeFileSync } from 'node:fs';
const marker = process.argv[process.argv.indexOf('--database') + 1];
if (!existsSync(marker)) { writeFileSync(marker, 'ready'); process.exit(17); }
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const request = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    process.stdout.write(JSON.stringify({ id: request.id, result: { ready: true } }) + '\\n');
  }
});
`);
  const monitored: unknown[] = [];
  const monitor = (error: unknown) => monitored.push(error);
  process.on('uncaughtExceptionMonitor', monitor);
  const options = { ...fixtureOptions, python: process.execPath, script, database: marker, timeoutMs: 1000 };
  const transport = new KnowledgeProcess(options);
  const missing = new KnowledgeProcess({ ...options, python: join(directory, 'missing-python') });
  try {
    await assert.rejects(transport.request('ping', {}), error => error instanceof KnowledgeProcessError && error.code === 'knowledge_backend_unavailable');
    assert.deepEqual(await transport.request('ping', {}), { ready: true }, 'a later request starts a new child after the recoverable exit');
    await assert.rejects(missing.request('ping', {}), error => error instanceof KnowledgeProcessError && error.code === 'knowledge_backend_unavailable');
    await missing.close();
    await transport.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(monitored, [], 'spawn and stdin failures do not escape as uncaught exceptions');
  } finally {
    process.removeListener('uncaughtExceptionMonitor', monitor);
    await Promise.all([transport.close(), missing.close()]);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('reused knowledge job persists every request identity before returning', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-request-'));
  const store = new Store(join(directory, 'data'), true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]); auth.grant('owner', 'project');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  let releasePrepare!: () => void;
  const prepareGate = new Promise<void>(resolve => { releasePrepare = resolve; });
  const process = { request: async <T>(action: string, payload: any): Promise<T> => {
    if (action === 'prepare') { await prepareGate; return prepared(payload.content) as T; }
    return {} as T;
  }, close: () => {} };
  const service = new ProjectKnowledge(store, auth, artifacts, fixtureOptions, process);
  try {
    const ref = artifacts.createManaged('project', 'fixture-run', 'request.txt', 'request identity', 'file', 'text/plain');
    const first = service.enqueue(actor, 'project', ref, 'request-one');
    const reused = service.enqueue(actor, 'project', ref, 'request-two');
    assert.equal(reused.jobId, first.jobId);
    assert.equal(store.get<{ jobId: string }>('knowledge_request', 'project:owner:request-two')?.jobId, first.jobId, 'early reuse persists the new request receipt');
    releasePrepare();
    await waitFor(() => service.job(actor, first.jobId).state === 'indexed', 'fixture index did not complete');
    assert.equal(service.enqueue(actor, 'project', ref, 'request-three').jobId, first.jobId);
    assert.equal(store.get<{ jobId: string }>('knowledge_request', 'project:owner:request-three')?.jobId, first.jobId, 'indexed reuse persists the new request receipt');
  } finally { releasePrepare(); await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('source removal persists generation cleanup, replays it on restart, and fences same-generation reindex', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-cleanup-'));
  const store = new Store(join(directory, 'data'), true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]); auth.grant('owner', 'project');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const ref = artifacts.createManaged('project', 'fixture-run', 'cleanup.txt', 'cleanup generation', 'file', 'text/plain');
  const failedDeletes: any[] = [];
  const failingProcess = { request: async <T>(action: string, payload: any): Promise<T> => {
    if (action === 'prepare') return prepared(payload.content) as T;
    if (action === 'delete') { failedDeletes.push(payload); throw new KnowledgeProcessError('knowledge_backend_unavailable'); }
    return {} as T;
  }, close: () => {} };
  const first = new ProjectKnowledge(store, auth, artifacts, fixtureOptions, failingProcess);
  const job = first.enqueue(actor, 'project', ref, 'initial');
  await waitFor(() => first.job(actor, job.jobId).state === 'indexed', 'initial fixture index did not complete');
  await first.remove(actor, 'project', ref.artifactId);
  assert.equal(first.list(actor, 'project').sources.length, 0, 'tombstone is visible before vector cleanup succeeds');
  assert.deepEqual(failedDeletes, [{ projectId: 'project', sourceId: ref.artifactId, generation: job.generation }]);
  assert.deepEqual(store.all<any>('knowledge_cleanup'), [{ projectId: 'project', sourceId: ref.artifactId, generation: job.generation }], 'cleanup intent survives the failed delete');
  await first.close();

  const replayedDeletes: any[] = [];
  const replayProcess = { request: async <T>(action: string, payload: any): Promise<T> => { if (action === 'delete') replayedDeletes.push(payload); return {} as T; }, close: () => {} };
  const replay = new ProjectKnowledge(store, auth, artifacts, fixtureOptions, replayProcess);
  await waitFor(() => store.all('knowledge_cleanup').length === 0, 'startup cleanup was not replayed');
  assert.deepEqual(replayedDeletes, [{ projectId: 'project', sourceId: ref.artifactId, generation: job.generation }]);
  await replay.close();

  const intent = { projectId: 'project', sourceId: ref.artifactId, generation: job.generation };
  store.put('knowledge_cleanup', digest(intent).slice(7), intent);
  let releasePrepare!: () => void;
  const prepareGate = new Promise<void>(resolve => { releasePrepare = resolve; });
  const unsafeDeletes: any[] = [];
  const reindexProcess = { request: async <T>(action: string, payload: any): Promise<T> => {
    if (action === 'prepare') { await prepareGate; return prepared(payload.content) as T; }
    if (action === 'delete') unsafeDeletes.push(payload);
    return {} as T;
  }, close: () => {} };
  const reindex = new ProjectKnowledge(store, auth, artifacts, fixtureOptions, reindexProcess);
  try {
    const retried = reindex.enqueue(actor, 'project', ref, 'reindex');
    assert.equal(retried.generation, job.generation, 'same immutable source keeps its effective generation');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(unsafeDeletes.length, 0, 'cleanup waits while the same generation is being rebuilt');
    releasePrepare();
    await waitFor(() => reindex.job(actor, retried.jobId).state === 'indexed', 'same-generation reindex did not complete');
    await waitFor(() => store.all('knowledge_cleanup').length === 0, 'obsolete cleanup intent was not cleared');
    assert.equal(unsafeDeletes.length, 0, 'old cleanup never deletes the newly active same generation');
  } finally { releasePrepare(); await reindex.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('search rechecks current authorization after an in-flight vector query', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-revoke-'));
  const store = new Store(join(directory, 'data'), true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]); auth.grant('owner', 'project');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  let releaseSearch!: () => void; let markSearchStarted!: () => void;
  const searchGate = new Promise<void>(resolve => { releaseSearch = resolve; });
  const searchStarted = new Promise<void>(resolve => { markSearchStarted = resolve; });
  let generation = '';
  const process = { request: async <T>(action: string, payload: any): Promise<T> => {
    if (action === 'prepare') return prepared(payload.content) as T;
    if (action === 'search') {
      markSearchStarted(); await searchGate;
      return { results: [{ sourceId: payload.active[0].sourceId, generation, content: 'protected hit', score: 1, metadata: { chunk_id: 0 } }] } as T;
    }
    return {} as T;
  }, close: () => {} };
  const service = new ProjectKnowledge(store, auth, artifacts, fixtureOptions, process);
  try {
    const ref = artifacts.createManaged('project', 'fixture-run', 'protected.txt', 'protected source', 'file', 'text/plain');
    const job = service.enqueue(actor, 'project', ref, 'index'); generation = job.generation;
    await waitFor(() => service.job(actor, job.jobId).state === 'indexed', 'protected fixture did not index');
    const pending = service.search(actor, 'project', 'protected');
    await searchStarted;
    store.delete('membership', 'owner:project');
    releaseSearch();
    assert.deepEqual(await pending, { status: 'empty', results: [] }, 'a hit authorized before query is suppressed after access is revoked');
  } finally { releaseSearch(); await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('real knowledge load keeps Cloud responsive, publishes one active version, and survives restart', { timeout: 180000, skip: !existsSync(python) || !existsSync(cache) }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-load-'));
  const dataDirectory = join(directory, 'data');
  const knowledge = {
    python, script: join(root, 'services/knowledge/worker.py'), database: join(directory, 'index.db'), cache,
    model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512,
  };
  const factory = new ManagedPiFactory(async (_manager, _callbacks, _context, signal) => waitForAbort(signal));
  const options = { dataDirectory, publicUrl: 'http://127.0.0.1:1', accounts: [account], piFactory: factory, knowledge };
  let service = new AiMoSessionService({ ...options, initialize: true });
  let phase = 'setup';
  try {
    const task = newTask(service);
    const receipt = service.submit(cloudActor, task.conversation.conversationId, task.intent);
    await eventually(() => factory.opens === 1, 'Cloud model fixture did not start');

    const english = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'landscape-en.txt', 'Rain gardens, planted swales, and permeable paths manage landscape runoff around accessible outdoor seating.', 'file', 'text/plain');
    phase = 'index English baseline';
    const englishJob = service.knowledge!.enqueue(cloudActor, task.project.projectId, english, 'english');
    await eventually(() => service.knowledge!.job(cloudActor, englishJob.jobId).state === 'indexed', 'English baseline did not index', 45000);

    const bilingualText = Array.from({ length: 72 }, (_, index) => `第 ${index} 段：参数化幕墙采用竖向遮阳构件并校核日照。 Parametric facade segment ${index} uses vertical fins and daylight checks. ` + '立面分格 facade rhythm shading depth daylight access '.repeat(24)).join('\n');
    const bilingual = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'facade-bilingual.md', bilingualText, 'file', 'text/markdown');
    const chinese = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'structure-zh.txt', '结构网格采用规则柱距，并在转换层记录荷载路径与抗侧力构件。', 'file', 'text/plain');
    const longJob = service.knowledge!.enqueue(cloudActor, task.project.projectId, bilingual, 'bilingual-v1');
    const chineseJob = service.knowledge!.enqueue(cloudActor, task.project.projectId, chinese, 'chinese');
    await eventually(() => service.knowledge!.job(cloudActor, longJob.jobId).state === 'running', 'Bilingual load did not enter running', 45000);

    phase = 'search during multi-batch load';
    const searchDuringLoad = service.knowledge!.search(cloudActor, task.project.projectId, 'permeable landscape rain garden');
    const during = await searchDuringLoad;
    assert.equal(during.status, 'found');
    assert.deepEqual(during.results[0]!.sourceRef, english);
    assert.equal(service.knowledge!.job(cloudActor, longJob.jobId).state, 'running', 'interactive search completed before the multi-batch indexing job');

    phase = 'cancel Cloud run during multi-batch load';
    const eventCursor = service.store.cursor(task.conversation.conversationId);
    const cancelStarted = performance.now();
    service.cancel(cloudActor, receipt.runId, 'cancel-during-embedding');
    const cancelDurationMs = performance.now() - cancelStarted;
    assert.ok(cancelDurationMs < 1000, `Cloud cancellation took ${cancelDurationMs.toFixed(1)}ms while embeddings ran`);
    const cancelEvents = service.store.replay(task.conversation.conversationId, eventCursor);
    assert.ok(cancelEvents.some(event => event.runId === receipt.runId && ['run.stateChanged', 'run.finished'].includes(event.type)), 'cancellation event committed while embeddings ran');
    await eventually(() => service.getRun(cloudActor, receipt.runId).run.cancelSummary.modelStopped, 'Cloud model fixture did not observe cancellation');
    assert.equal(service.store.all('worker_task').length, 0, 'ordinary knowledge jobs do not consume or create agent task slots');

    phase = 'finish multi-batch sources';
    await eventually(() => service.knowledge!.job(cloudActor, longJob.jobId).state === 'indexed', 'Bilingual load did not finish', 90000);
    await eventually(() => service.knowledge!.job(cloudActor, chineseJob.jobId).state === 'indexed', 'Chinese source did not finish', 90000);
    const indexedLong = service.knowledge!.job(cloudActor, longJob.jobId);
    assert.ok((indexedLong.chunks ?? 0) > 64, `expected more than one 64-chunk batch, got ${indexedLong.chunks ?? 0}`);

    phase = 'publish artifact version two';
    const priorArtifact = service.artifacts.get(bilingual);
    const updatedText = Array.from({ length: 66 }, (_, index) => `更新 ${index}：蓝色陶板幕墙使用加深竖向遮阳。 Updated blue ceramic facade ${index} uses deeper vertical fins. ` + '蓝色陶板 updated facade deep shading daylight '.repeat(24)).join('\n');
    const updatedBytes = Buffer.from(updatedText, 'utf8');
    const updatedRef = { artifactId: bilingual.artifactId, version: 2 };
    durableWrite(service.artifacts.path(updatedRef), updatedBytes, true);
    service.store.put('artifact', updatedRef.artifactId + ':2', { ...priorArtifact, version: 2, size: updatedBytes.length, contentHash: bytesHash(updatedBytes), parentRefs: [bilingual], createdAt: now() });
    const updatedJob = service.knowledge!.enqueue(cloudActor, task.project.projectId, updatedRef, 'bilingual-v2');
    assert.deepEqual(service.knowledge!.list(cloudActor, task.project.projectId).sources.find(source => source.sourceId === bilingual.artifactId)?.sourceRef, bilingual, 'prior generation remains active until the update publishes');
    await eventually(() => service.knowledge!.job(cloudActor, updatedJob.jobId).state === 'indexed', 'Updated generation did not finish', 90000);
    assert.notEqual(updatedJob.generation, longJob.generation);
    const active = service.knowledge!.list(cloudActor, task.project.projectId).sources.find(source => source.sourceId === bilingual.artifactId)!;
    assert.deepEqual(active.sourceRef, updatedRef); assert.equal(active.generation, updatedJob.generation);
    assert.ok((await service.knowledge!.search(cloudActor, task.project.projectId, '蓝色陶板 加深竖向遮阳')).results.every(hit => hit.sourceId !== bilingual.artifactId || hit.generation === updatedJob.generation));

    phase = 'close before restart';
    await service.close();
    service = new AiMoSessionService(options);
    phase = 'search after restart';
    const restored = service.knowledge!.list(cloudActor, task.project.projectId).sources.find(source => source.sourceId === bilingual.artifactId)!;
    assert.deepEqual(restored.sourceRef, updatedRef); assert.equal(restored.generation, updatedJob.generation);
    const restoredSearch = await service.knowledge!.search(cloudActor, task.project.projectId, 'updated blue ceramic facade vertical fins');
    assert.ok(restoredSearch.results.some(hit => hit.sourceId === bilingual.artifactId && hit.generation === updatedJob.generation), 'restart reads only the published updated generation');
    phase = 'delete updated source';
    await service.knowledge!.remove(cloudActor, task.project.projectId, bilingual.artifactId);
    assert.ok((await service.knowledge!.search(cloudActor, task.project.projectId, 'permeable landscape rain garden')).results.some(hit => hit.sourceId === english.artifactId), 'deleting the updated source preserves unrelated vectors');
    assert.equal(service.store.all('worker_task').length, 0);
  } catch (error) {
    throw new Error(`real knowledge load failed during ${phase}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('real knowledge process uses fixed local embeddings, persists idempotent project sources and revokes before cleanup', { timeout: 60000, skip: !existsSync(python) || !existsSync(cache) }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-service-'));
  const store = new Store(join(directory, 'data'), true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]);
  auth.grant('owner', 'project'); auth.grant('owner', 'other');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const service = new ProjectKnowledge(store, auth, artifacts, {
    python, script: join(root, 'services/knowledge/worker.py'), database: join(directory, 'index.db'), cache,
    model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512,
  });
  try {
    const ref = artifacts.createManaged('project', 'source-fixture', '幕墙资料.md', '---\ntitle: 幕墙案例\nstandard_code: SAMPLE\nnormative: true\n---\n## 条文 1.2\n幕墙采用参数化分格，竖向遮阳构件形成进深。\nCurtain wall panels use vertical shading fins.', 'file', 'text/markdown');
    const requestId = id(); const job = service.enqueue(actor, 'project', ref, requestId);
    assert.equal(service.enqueue(actor, 'project', ref, requestId).jobId, job.jobId);
    const deadline = Date.now() + 40000;
    while (['queued', 'running'].includes(service.job(actor, job.jobId).state)) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.equal(service.job(actor, job.jobId).state, 'indexed', JSON.stringify(service.job(actor, job.jobId)));
    const landscape = artifacts.createManaged('project', 'source-fixture', 'landscape.md', 'Garden drainage uses slopes and planted swales. Landscape paths connect outdoor seating and accessible ramps. 园林排水与缓坡步道。', 'file', 'text/markdown');
    const otherJob = service.enqueue(actor, 'project', landscape, id());
    while (['queued', 'running'].includes(service.job(actor, otherJob.jobId).state)) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 20)); }
    const result = await service.search(actor, 'project', '幕墙竖向遮阳分格');
    assert.equal(result.status, 'found'); assert.deepEqual(result.results[0]!.sourceRef, ref);
    assert.equal((await service.search(actor, 'other', '幕墙')).status, 'empty');
    assert.deepEqual((await service.search(actor, 'project', 'vertical curtain wall shading fins', 1)).results[0]!.sourceRef, ref);
    const clause = await service.read(actor, 'project', ref.artifactId, job.generation, '1.2') as any;
    assert.equal(clause.status, 'found'); assert.equal(clause.metadata.normative, false);
    assert.match(clause.clauses[0].content, /竖向遮阳/);
    await service.remove(actor, 'project', ref.artifactId);
    assert.ok((await service.search(actor, 'project', '幕墙')).results.every(hit => hit.sourceId !== ref.artifactId));
    assert.equal(service.list(actor, 'project').sources.length, 1, 'removing one source preserves unrelated sources');
    await assert.rejects(service.read(actor, 'project', ref.artifactId), /not available/);
    assert.equal(artifacts.get(ref).availability, 'available', 'removing knowledge does not delete the source artifact');
    assert.throws(() => service.enqueue(actor, 'other', ref, id()), /not available in this project/);
  } finally { await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('knowledge index recovers a lost write acknowledgement through idempotent retry', { timeout: 60000, skip: !existsSync(python) || !existsSync(cache) }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-knowledge-retry-'));
  const store = new Store(join(directory, 'data'), true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]); auth.grant('owner', 'project');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const options = { python, script: join(root, 'services/knowledge/worker.py'), database: join(directory, 'index.db'), cache, model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512 };
  const transport = new KnowledgeProcess(options); let loseAck = true;
  const service = new ProjectKnowledge(store, auth, artifacts, options, { request: async <T>(action: string, payload: unknown) => {
    const result = await transport.request<T>(action, payload);
    if (action === 'upsert' && loseAck) { loseAck = false; throw new KnowledgeProcessError('knowledge_timeout'); }
    return result;
  }, close: () => transport.close() });
  try {
    const ref = artifacts.createManaged('project', 'fixture-run', 'facade.txt', '幕墙采用竖向遮阳构件。', 'file', 'text/plain');
    const job = service.enqueue(actor, 'project', ref, id()); const deadline = Date.now() + 45000;
    const wait = async () => { while (['queued', 'running'].includes(service.job(actor, job.jobId).state)) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 20)); } };
    await wait(); assert.equal(service.job(actor, job.jobId).state, 'failed'); assert.equal(service.list(actor, 'project').sources.length, 0);
    const retry = service.enqueue(actor, 'project', ref, id()); assert.equal(retry.jobId, job.jobId);
    await wait(); assert.equal(service.job(actor, job.jobId).state, 'indexed');
    assert.equal((await service.search(actor, 'project', '幕墙')).results.length, 1, 'upsert does not duplicate the vector after lost ack');
  } finally { await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});
