// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { loadLocalPiRuntime } from '../../../apps/cloud/src/pi-config.js';
import { KnowledgeProcess } from '../../../apps/cloud/src/knowledge/process.js';
import { SseJsonResponseModelObserver } from '@aimo/agent-orchestrator/pi';
import { PiReview } from '../src/pi/index.js';
import { KnowledgeWorkerIndex } from '../src/knowledge/index.js';
import { SqliteMemoryStore } from '../src/sqlite/index.js';
import { ExperienceMemory } from '../src/runtime/index.js';
import { RegisteredSources, ScopedPolicy, FileArtifacts, LocalCapacity } from '../src/adapters/index.js';
import { hash } from '../src/contracts/index.js';
import type { Scope, LearningEvent, Policy } from '../src/contracts/index.js';

const configDirectory = process.argv[2];
if (!configDirectory) throw new Error('Provide the configured Pi authentication directory explicitly.');
const output = resolve(process.argv[3] ?? '.aimo-build/experience-live-' + Date.now()); mkdirSync(output, { recursive: true });
const configured = await loadLocalPiRuntime(configDirectory, join(output, 'model-cache'), false, ['antigravity']);
const model = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const scope: Scope = { tenantId: 'verification', projectId: 'synthetic-memory', audience: 'personal', subjectId: 'verification-user' };
const sources = new RegisteredSources(), policies = new ScopedPolicy();
const text = 'Synthetic test user explicitly says: In future project notes, express dimensions in millimeters and label assumptions. This is a durable formatting preference.';
const ref = { id: 'synthetic-user-preference', revision: 1, hash: hash(text) };
sources.add(scope, { ref, text, lineage: 'synthetic-user-turn', environment: {}, evidence: [{ kind: 'preference', status: 'pass', subject: scope.subjectId }] });
const policy: Policy = { revision: 1, enabled: true, autoPublish: true, resumeInterrupted: false, model, inputTokens: 16000, outputTokens: 2048, timeoutMs: 120000, maxAttempts: 1, dailyCost: 1, attemptCostLimit: 1, debounceMs: 0, staleDays: 30, archiveDays: 90, maintenanceMs: 86400000 };
policies.set(scope, policy);
const store = new SqliteMemoryStore(join(output, 'memory.sqlite')), journal = new SqliteMemoryStore(join(output, 'index-journal.sqlite'));
const worker = new KnowledgeProcess({ python: resolve('.aimo-build/knowledge-venv/bin/python'), script: resolve('services/knowledge/worker.py'), database: join(output, 'vectors.db'), model: 'BAAI/bge-small-zh-v1.5', revision: '7999e1d3359715c523056ef9478215996d62a620', dimension: 512, cache: resolve('.aimo-build/knowledge-models'), timeoutMs: 90000 });
let memory: ExperienceMemory | undefined;
try {
  const { profile } = await worker.request<{ profile: string }>('ping', {});
  const index = new KnowledgeWorkerIndex(worker, journal, profile, async s => { if (hash(s) !== hash(scope)) throw new Error('verification_scope_invalid'); });
  memory = new ExperienceMemory(store, { source: { local: sources }, policy: { local: policies }, artifact: { local: new FileArtifacts(join(output, 'artifacts')) }, capacity: { local: new LocalCapacity(1) }, index: { milvus: index }, review: { pi: new PiReview({ runtime: configured.runtime, cwd: output, thinkingLevel: 'off', responseModelObserver: new SseJsonResponseModelObserver([{ provider: model.provider }]), onOutput: text => writeFileSync(join(output, 'SYNTHETIC-RESPONSE.txt'), text) }) } }, { revision: 1, mode: 'active', source: 'local', policy: 'local', artifact: 'local', capacity: 'local', index: 'milvus', review: 'pi' });
  const data = { version: 1 as const, eventId: 'preference-1', scope, streamId: 'synthetic-conversation', sequence: 1, sourceRevision: 1, occurredAt: Date.now(), kind: 'completed' as const, sourceRefs: [ref] };
  await memory.ingest({ ...data, payloadHash: hash(data) } satisfies LearningEvent);
  const job = await memory.runNext();
  await memory.flushIndex();
  const recall = await memory.search(scope, 'dimension units millimeters assumptions');
  if (recall.hits[0]) await memory.feedback(scope, { id: 'independent-task-use', retrievalId: recall.retrievalId, memoryId: recall.hits[0].memory.id, revision: recall.hits[0].memory.revision, consumer: 'synthetic-next-task', stage: 'used', outcome: 'unknown', evidenceRefs: [] });
  const result = { at: new Date().toISOString(), source: 'synthetic explicit-user-preference fixture, not real design acceptance', model, observed: job?.attempts[0]?.observedModel, identity: job?.attempts[0]?.observedModel ? 'independent-response-observed' : 'unverified', usage: job?.attempts[0]?.usage, state: job?.state, failure: job?.failure, profile, recallStatus: recall.status, recalled: recall.hits.map(h => h.memory.id), feedback: store.scan('feedback').length, complete: job?.state === 'proposed' && recall.status === 'complete' && recall.hits.length > 0 };
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  if (!result.complete) process.exitCode = 1;
} finally { await memory?.close(); await worker.close(); store.close(); journal.close(); }
