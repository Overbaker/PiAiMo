// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash, scopeKey } from '../src/contracts/index.js';
import type { Scope, Source, Candidate, Policy, LearningEvent, AdapterRegistry, Modules, IndexPort, IndexDocument, ReviewPort } from '../src/contracts/index.js';
import { SqliteMemoryStore } from '../src/sqlite/index.js';
import { RegisteredSources, ScopedPolicy, FileArtifacts, LocalCapacity, unavailableIndex } from '../src/adapters/index.js';
import { ExperienceMemory } from '../src/runtime/index.js';

export const scope: Scope = { tenantId: 't1', projectId: 'p1', audience: 'project' };
export const policy: Policy = { revision: 1, enabled: true, autoPublish: true, resumeInterrupted: true, model: { provider: 'fixture', id: 'fast' }, inputTokens: 24000, outputTokens: 3000, timeoutMs: 1000, maxAttempts: 3, dailyCost: 10, attemptCostLimit: 1, debounceMs: 0, staleDays: 30, archiveDays: 90, maintenanceMs: 1000 };
export function source(text = 'Use a tree access parameter for branch-preserving GH inputs.', id = 'source1'): Source {
  return { ref: { id, revision: 1, hash: hash(text) }, text, lineage: 'task1', environment: { host: 'GH8' }, evidence: [{ kind: 'execution', status: 'pass' }] };
}
export function candidate(s: Source): Candidate {
  return { kind: 'case', identity: 'gh-tree-input', abstract: 'Preserve GH tree inputs', overview: 'Set parameter access to tree.', body: 'Validated workflow for branch-preserving GH inputs.', facts: [{ id: 'tree-access', text: s.text, sourceRefs: [s.ref] }], sourceRefs: [s.ref], environment: s.environment, limitations: ['GH8'], outcome: 'success', visualRequired: false, generalized: false };
}
export function event(s: Source, sequence = 1, eventId = 'e' + sequence): LearningEvent {
  const value = { version: 1 as const, eventId, scope, streamId: 'conversation1', sequence, sourceRevision: 1, occurredAt: 1, kind: 'completed' as const, sourceRefs: [s.ref] };
  return { ...value, payloadHash: hash(value) };
}
/** Contract fixture, deliberately named so it cannot be mistaken for a real vector backend. */
export class FixtureIndex implements IndexPort {
  profile = 'fixture-profile-1';
  docs = new Map<string, IndexDocument>();
  async upsert(doc: IndexDocument, key: string) { this.docs.set(scopeKey(doc.scope) + ':' + doc.memoryId + ':' + doc.revision, structuredClone(doc)); return { key, status: 'indexed' as const }; }
  async remove(s: Scope, id: string, revision: number, key: string) { this.docs.delete(scopeKey(s) + ':' + id + ':' + revision); return { key, status: 'indexed' as const }; }
  async search(s: Scope, _q: string, limit: number) { return { hits: [...this.docs.values()].filter(d => scopeKey(d.scope) === scopeKey(s)).slice(0, limit).map(d => ({ memoryId: d.memoryId, revision: d.revision, score: 0.9 })), complete: true }; }
}
export function fixture(review?: ReviewPort) {
  const directory = mkdtempSync(join(tmpdir(), 'experience-test-'));
  const database = join(directory, 'memory.sqlite'), store = new SqliteMemoryStore(database);
  const sources = new RegisteredSources(), policies = new ScopedPolicy(), index = new FixtureIndex();
  const s = source(); sources.add(scope, s); policies.set(scope, policy);
  const defaultReview: ReviewPort = { async review(req) { return { candidates: [candidate(req.snapshot.sources[0]!)], observedModel: req.model, usage: { input: 100, output: 80, cacheRead: 0, cacheWrite: 0, cost: 0.01 } }; } };
  const adapters: AdapterRegistry = { source: { local: sources }, policy: { local: policies }, artifact: { local: new FileArtifacts(join(directory, 'artifacts')) }, review: { fast: review ?? defaultReview, other: defaultReview }, index: { fixture: index, disabled: unavailableIndex, other: new FixtureIndex() }, capacity: { local: new LocalCapacity(1) } };
  const config: Modules = { revision: 1, mode: 'active', source: 'local', policy: 'local', artifact: 'local', review: 'fast', index: 'fixture', capacity: 'local' };
  let now = Date.now();
  const memory = new ExperienceMemory(store, adapters, config, () => now);
  return { memory, store, adapters, config, s, sources, policies, index, database, directory, now: () => now, advance(ms: number) { now += ms; }, async close() { await memory.close(); store.close(); rmSync(directory, { recursive: true, force: true }); } };
}
