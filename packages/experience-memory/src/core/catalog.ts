// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { MemoryError, hash, scopeKey, refKey, parse } from '../contracts/index.js';
import type { Candidate, Fact, KVStore, LedgerEntry, Memory, Policy, Ref, Scope, Source, IndexWork, Feedback } from '../contracts/index.js';

export const memoryKey = (scope: Scope, id: string): string => scopeKey(scope) + ':' + id;
const versionKey = (scope: Scope, id: string, revision: number): string => memoryKey(scope, id) + ':' + String(revision).padStart(12, '0');
const readable = (memory: Memory): boolean => memory.state === 'published' || memory.state === 'stale';

/** Pure domain policy. Evidence comes from trusted, freshly read source records. */
export function qualification(candidate: Candidate, scope: Scope, sources: Source[]): string {
  const records = sources.filter(s => candidate.sourceRefs.some(r => refKey(r) === refKey(s.ref)));
  const pass = (kind: string) => records.some(s => s.evidence.some(e => e.kind === kind && e.status === 'pass'));
  if (candidate.kind === 'improvement') return 'improvement_candidate';
  if (candidate.kind === 'preference') {
    const userSources = new Set(records.filter(s => s.evidence.some(e => e.kind === 'preference' && e.status === 'pass' && e.subject === scope.subjectId)).map(s => refKey(s.ref)));
    return scope.audience === 'personal' && candidate.facts.every(f => f.sourceRefs.every(r => userSources.has(refKey(r)))) ? 'qualified' : 'preference_unconfirmed';
  }
  if (candidate.outcome === 'failure') return records.some(s => s.evidence.some(e => e.kind === 'execution' && e.status === 'fail')) ? 'qualified' : 'failure_unconfirmed';
  for (const required of new Set(records.flatMap(s => s.requiredEvidence ?? []))) if (!pass(required)) return required + '_unconfirmed';
  if (candidate.outcome !== 'success' || !pass('execution')) return 'execution_unconfirmed';
  if (candidate.codeRef && !records.some(s => s.evidence.some(e => e.kind === 'execution' && e.status === 'pass' && e.artifact && refKey(e.artifact) === refKey(candidate.codeRef!)))) return 'code_unconfirmed';
  if ((candidate.visualRequired || records.some(s => s.requiredEvidence?.includes('visual'))) && !records.some(s => s.evidence.some(e => e.kind === 'visual' && e.status === 'pass' && (!candidate.codeRef || e.artifact && refKey(e.artifact) === refKey(candidate.codeRef))))) return 'visual_unconfirmed';
  if (candidate.generalized && new Set(records.filter(s => s.evidence.some(e => e.kind === 'execution' && e.status === 'pass')).map(s => s.lineage)).size < 2) return 'independent_evidence_missing';
  return 'qualified';
}

export class MemoryCatalog {
  constructor(readonly store: KVStore, readonly now = Date.now) {}
  get(scope: Scope, id: string, revision?: number): Memory | undefined {
    if (this.store.get('purged_memory', memoryKey(scope, id))) return undefined;
    return this.store.get<Memory>(revision ? 'revisions' : 'memories', revision ? versionKey(scope, id, revision) : memoryKey(scope, id));
  }
  list(scope: Scope, after = '', limit = 100): { key: string; value: Memory }[] { return this.store.scan('memories', scopeKey(scope) + ':', after, limit); }
  revoked(scope: Scope, refs: Ref[]): boolean { return refs.some(r => this.store.get('tombstones', scopeKey(scope) + ':' + r.id) !== undefined); }
  available(memory: Memory): boolean { return readable(memory) && !this.revoked(memory.scope, memory.sourceRefs); }
  related(scope: Scope, candidate: Pick<Candidate, 'kind' | 'identity' | 'environment'>): Memory[] {
    const matches: Memory[] = []; let after = '';
    for (;;) {
      const page = this.list(scope, after, 1000); if (!page.length) break;
      for (const row of page) {
        after = row.key; const m = row.value;
        if (m.kind === candidate.kind && m.identity === candidate.identity && hash(m.environment) === hash(candidate.environment) && !['revoked', 'rejected', 'superseded', 'archived'].includes(m.state)) matches.push(m);
        if (matches.length > 128) throw new MemoryError('identity_candidates_over_budget');
      }
    }
    return matches;
  }
  command<T>(scope: Scope, key: string, payload: unknown, work: () => T): T {
    return this.store.transaction(() => {
      const id = memoryKey(scope, key), signature = hash(payload);
      const prior = this.store.get<{ signature: string; result: T }>('commands', id);
      if (prior) { if (prior.signature !== signature) throw new MemoryError('idempotency_conflict'); return prior.result; }
      const result = work(); this.store.insert('commands', id, { signature, result }); return result;
    });
  }
  receipt<T>(scope: Scope, key: string, payload: unknown): T | undefined {
    const prior = this.store.get<{ signature: string; result: T }>('commands', memoryKey(scope, key));
    if (!prior) return undefined;
    if (prior.signature !== hash(payload)) throw new MemoryError('idempotency_conflict'); return prior.result;
  }
  save(memory: Memory, expected: number, actor: string, reason: string): Memory {
    return this.store.transaction(() => {
    if (this.store.get('purged_memory', memoryKey(memory.scope, memory.id))) throw new MemoryError('memory_purged');
    const previous = this.get(memory.scope, memory.id);
    if ((previous?.revision ?? 0) !== expected) throw new MemoryError('revision_conflict');
    const next = parse<Memory>('memory', { ...memory, revision: expected + 1, updatedAt: this.now() });
    this.store.insert('revisions', versionKey(memory.scope, memory.id, next.revision), next);
    this.store.put('memories', memoryKey(memory.scope, memory.id), next);
    const entry: LedgerEntry = { id: randomUUID(), scope: memory.scope, memoryId: memory.id, before: expected, after: next.revision, actor, reason, at: this.now() };
    this.store.insert('ledger', memoryKey(memory.scope, entry.id), entry);
    return next;
    });
  }
  create(scope: Scope, raw: Candidate, sources: Source[], bodyRef: Ref, policy: Policy, publish: boolean, artifactBackend: string): Memory {
    return this.store.transaction(() => {
    const candidate = parse<Candidate>('candidate', raw);
    if (this.revoked(scope, candidate.sourceRefs)) throw new MemoryError('source_revoked');
    const allowed = new Map(sources.map(s => [refKey(s.ref), s]));
    for (const r of candidate.sourceRefs) if (!allowed.has(refKey(r))) throw new MemoryError('source_not_in_snapshot');
    for (const fact of candidate.facts) for (const r of fact.sourceRefs) if (!candidate.sourceRefs.some(s => refKey(s) === refKey(r))) throw new MemoryError('fact_source_missing');
    if (new Set(candidate.facts.map(f => f.id)).size !== candidate.facts.length) throw new MemoryError('duplicate_fact');
    for (const source of sources.filter(s => candidate.sourceRefs.some(r => refKey(r) === refKey(s.ref)))) {
      for (const [k, v] of Object.entries(source.environment)) if (candidate.environment[k] !== v) throw new MemoryError('environment_mismatch');
    }
    const contentHash = hash(candidate), duplicateKey = scopeKey(scope) + ':' + contentHash;
    const existingId = this.store.get<string>('duplicates', duplicateKey);
    if (existingId) { const existing = this.get(scope, existingId); if (existing && existing.state !== 'revoked') return existing; }
    const conflicts = this.related(scope, candidate).filter(m => m.contentHash !== contentHash && this.available(m));
    const qualificationDecision = qualification(candidate, scope, sources);
    const decision = qualificationDecision === 'qualified' && conflicts.length ? 'identity_conflict_pending' : qualificationDecision;
    const { body: _body, ...content } = candidate;
    const dependencies = [...new Map([...candidate.sourceRefs, ...(candidate.codeRef ? [candidate.codeRef] : []), ...sources.filter(s => candidate.sourceRefs.some(r => refKey(r) === refKey(s.ref))).flatMap(s => s.evidence.flatMap(e => e.artifact ? [e.artifact] : []))].map(r => [refKey(r), r])).values()];
    if (this.revoked(scope, dependencies)) throw new MemoryError('source_revoked');
    const memory: Memory = { ...content, sourceRefs: dependencies, scope, id: randomUUID(), revision: 0, bodyRef, contentHash, pinned: false,
      state: publish && policy.autoPublish && decision === 'qualified' ? 'published' : 'candidate', createdAt: this.now(), updatedAt: this.now(),
      evidence: sources.filter(s => candidate.sourceRefs.some(r => refKey(r) === refKey(s.ref))).flatMap(s => s.evidence.map(observation => ({ source: s.ref, lineage: s.lineage, observation }))),
      policyRevision: policy.revision, extractorVersion: 'experience-v1', decision,
      ...(conflicts.length ? { conflictsWith: conflicts.map(m => ({ id: m.id, revision: m.revision })) } : {}) };
    const saved = this.save(memory, 0, 'review', decision);
    this.store.put('body_backend', memoryKey(scope, refKey(bodyRef)), artifactBackend);
    this.store.put('duplicates', duplicateKey, saved.id);
    return saved;
    });
  }
  change(scope: Scope, id: string, expected: number, action: 'publish' | 'reject' | 'archive' | 'restore' | 'pin' | 'unpin', actor: string): Memory {
    const current = this.get(scope, id); if (!current) throw new MemoryError('memory_not_found');
    if (this.revoked(scope, current.sourceRefs) || current.state === 'revoked') throw new MemoryError('source_revoked');
    let next = { ...current };
    if (action === 'pin' || action === 'unpin') next.pinned = action === 'pin';
    else {
      const targets = { publish: 'published', reject: 'rejected', archive: 'archived', restore: 'candidate' } as const;
      next.state = targets[action];
      if (action === 'publish') next.decision = 'manual_publication:' + current.decision;
    }
    return this.save(next, expected, actor, action);
  }
  rollback(scope: Scope, id: string, expected: number, revision: number, actor: string): Memory {
    const prior = this.get(scope, id, revision); if (!prior) throw new MemoryError('revision_not_found');
    if (this.revoked(scope, prior.sourceRefs)) throw new MemoryError('source_revoked');
    return this.save({ ...prior, state: 'candidate', decision: 'rollback_requires_publication' }, expected, actor, 'rollback:' + revision);
  }
  merge(scope: Scope, targetId: string, expected: number, sourceVersions: { id: string; revision: number }[], actor: string, bodyRef: Ref, artifactBackend: string): Memory {
    return this.store.transaction(() => {
      const target = this.get(scope, targetId); if (!target) throw new MemoryError('memory_not_found');
      const others = sourceVersions.map(s => { const m = this.get(scope, s.id); if (!m || m.revision !== s.revision) throw new MemoryError('revision_conflict'); return m; });
      if (!others.length || others.some(m => m.id === target.id) || new Set(others.map(m => m.id)).size !== others.length) throw new MemoryError('invalid_merge');
      for (const m of [target, ...others]) {
        if (m.identity !== target.identity || m.kind !== target.kind || hash(m.environment) !== hash(target.environment) || m.outcome !== target.outcome || m.pinned || this.revoked(scope, m.sourceRefs) || ['revoked', 'superseded', 'archived', 'rejected'].includes(m.state)) throw new MemoryError('merge_identity_conflict');
      }
      // Lossless merge only. Semantic rewriting must be proposed separately, not hidden in consolidation.
      const facts = new Map<string, Fact>();
      for (const m of [target, ...others]) for (const f of m.facts) { const old = facts.get(f.id); if (old && hash(old) !== hash(f)) throw new MemoryError('fact_conflict'); facts.set(f.id, f); }
      const sourceRefs = [...new Map([target, ...others].flatMap(m => m.sourceRefs).map(r => [refKey(r), r])).values()];
      const saved = this.save({ ...target, bodyRef, facts: [...facts.values()], sourceRefs, state: 'candidate', decision: 'merge_requires_publication',
        limitations: [...new Set([target, ...others].flatMap(m => m.limitations))],
        evidence: [target, ...others].flatMap(m => m.evidence), contentHash: hash({ bodyRef, facts: [...facts.values()], sourceRefs }) }, expected, actor, 'merge');
      this.store.put('body_backend', memoryKey(scope, refKey(bodyRef)), artifactBackend);
      for (const m of others) this.save({ ...m, state: 'superseded' }, m.revision, actor, 'merged_into:' + saved.id);
      return saved;
    });
  }
  revoke(scope: Scope, sourceId: string): number {
    return this.store.transaction(() => {
      this.store.put('tombstones', scopeKey(scope) + ':' + sourceId, { at: this.now() });
      let count = 0, after = '';
      for (;;) {
        const page = this.list(scope, after, 1000); if (!page.length) break;
        for (const { key, value: m } of page) { after = key; if (m.sourceRefs.some(r => r.id === sourceId) && m.state !== 'revoked') { this.save({ ...m, state: 'revoked' }, m.revision, 'policy', 'source_revoked'); count++; } }
      }
      return count;
    });
  }
  enqueueIndex(memory: Memory, backend: string, profile: string): IndexWork {
    // Remove each concrete old generation, never a whole source that might have a newer write.
    let after = '';
    for (;;) {
      const page = this.store.scan<IndexWork>('index', '', after, 1000); if (!page.length) break;
      for (const { key, value: old } of page) {
        after = key;
        if (old.action !== 'upsert' || old.memoryId !== memory.id || scopeKey(old.scope) !== scopeKey(memory.scope)) continue;
        if (old.revision === memory.revision && this.available(memory) && old.backend === backend && old.profile === profile) continue;
        const deletionKey = hash({ remove: old.key });
        if (!this.store.get('index', deletionKey)) this.store.insert('index', deletionKey, { ...old, key: deletionKey, action: 'remove', state: 'pending' });
      }
    }
    const action = this.available(memory) ? 'upsert' : 'remove';
    const key = hash({ scope: memory.scope, memoryId: memory.id, revision: memory.revision, backend, profile, action, contentHash: memory.contentHash });
    const prior = this.store.get<IndexWork>('index', key); if (prior) return prior;
    const work: IndexWork = { key, scope: memory.scope, memoryId: memory.id, revision: memory.revision, backend, profile, action, state: 'pending' };
    this.store.insert('index', key, work); return work;
  }
  indexState(memory: Memory, backend: string, profile: string): string {
    if (!this.available(memory)) return 'not_published';
    const key = hash({ scope: memory.scope, memoryId: memory.id, revision: memory.revision, backend, profile, action: 'upsert', contentHash: memory.contentHash });
    return this.store.get<IndexWork>('index', key)?.state ?? 'pending';
  }
  feedback(scope: Scope, raw: Feedback): Feedback {
    const feedback = parse<Feedback>('feedback', raw);
    const m = this.get(scope, feedback.memoryId, feedback.revision); if (!m || !this.available(m)) throw new MemoryError('memory_unavailable');
    const receipt = this.store.get<{ memories: { id: string; revision: number }[] }>('retrievals', memoryKey(scope, feedback.retrievalId));
    if (!receipt?.memories.some(r => r.id === m.id && r.revision === m.revision)) throw new MemoryError('retrieval_not_found');
    if (feedback.stage !== 'used' && feedback.outcome !== 'unknown') throw new MemoryError('outcome_without_use');
    const lineage = hash({ scope, id: m.id, revision: m.revision, consumer: feedback.consumer, stage: feedback.stage });
    const old = this.store.get<Feedback>('feedback', lineage);
    if (old) { if (hash({ ...old, id: '' }) !== hash({ ...feedback, id: '' })) throw new MemoryError('feedback_conflict'); return old; }
    this.store.insert('feedback', lineage, feedback);
    if (feedback.stage === 'used') { this.store.put('last_used', versionKey(scope, m.id, m.revision), this.now()); this.store.put('content_used', memoryKey(scope, m.id) + ':' + m.contentHash, this.now()); }
    return feedback;
  }
  maintain(scope: Scope, policy: Policy, dryRun = false): { id: string; state: string }[] {
    const key = scopeKey(scope), now = this.now();
    const last = this.store.get<number>('maintenance', key);
    if (last !== undefined && now - last < policy.maintenanceMs) return [];
    if (last === undefined && !dryRun) { this.store.put('maintenance', key, now); return []; }
    const actions: { id: string; state: string }[] = [];
    this.store.transaction(() => {
      let after = '';
      for (;;) {
        const page = this.list(scope, after, 1000); if (!page.length) break;
        for (const { key, value: m } of page) {
          after = key; if (!this.available(m) || m.pinned) continue;
          const used = this.store.get<number>('content_used', memoryKey(scope, m.id) + ':' + m.contentHash) ?? m.createdAt;
          const age = (now - used) / 86400000, createdAge = (now - m.createdAt) / 86400000;
          const state = createdAge >= policy.staleDays && age >= policy.archiveDays ? 'archived' : age >= policy.staleDays ? 'stale' : 'published';
          if (state !== m.state) { actions.push({ id: m.id, state }); if (!dryRun) this.save({ ...m, state }, m.revision, 'curator', 'inactivity'); }
        }
      }
      if (!dryRun) this.store.put('maintenance', key, now);
    });
    return actions;
  }
}
