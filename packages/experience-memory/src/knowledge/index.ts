// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hash, parse, scopeKey, MemoryError } from '../contracts/index.js';
import type { Scope, IndexDocument, IndexReceipt, IndexPort, KVStore } from '../contracts/index.js';

export interface KnowledgeWorkerPort { request<T>(action: string, payload: unknown): Promise<T>; }
interface Version { scope: Scope; memoryId: string; revision: number; generation: string; fingerprint: string; state: 'prepared' | 'indexed' | 'removed'; }

/** Host-owned manifest journal over the existing worker. No Python spawning or embedding code. */
export class KnowledgeWorkerIndex implements IndexPort {
  constructor(private readonly worker: KnowledgeWorkerPort, private readonly journal: KVStore, readonly profile: string, private readonly authorize: (scope: Scope, write: boolean) => Promise<void>) {}
  private key(scope: Scope, memoryId: string): string { return scopeKey(scope) + ':' + memoryId + ':' + this.profile; }
  async upsert(document: IndexDocument, key: string): Promise<IndexReceipt> {
    parse('scope', document.scope);
    if (document.profile !== this.profile || !document.memoryId || !Number.isSafeInteger(document.revision) || document.revision < 1 || Buffer.byteLength(document.text) > 1024 * 1024) throw new MemoryError('index_document_invalid');
    await this.authorize(document.scope, true);
    const source = this.key(document.scope, document.memoryId), versionKey = source + ':' + document.revision;
    const fingerprint = hash(document), generation = hash({ fingerprint, key });
    const initial: Version = { scope: document.scope, memoryId: document.memoryId, revision: document.revision, generation, fingerprint, state: 'prepared' };
    const version = this.journal.transaction(() => {
      const prior = this.journal.get<Version>('memory_index_versions', versionKey);
      if (prior && (prior.fingerprint !== fingerprint || prior.generation !== generation)) throw new MemoryError('index_revision_conflict');
      if (prior?.state === 'removed') throw new MemoryError('index_revision_removed');
      const requested = this.journal.get<{ revision: number; generation: string }>('memory_index_requested', source);
      if (requested && requested.revision > document.revision) throw new MemoryError('index_superseded');
      this.journal.put('memory_index_requested', source, { revision: document.revision, generation });
      if (!prior) this.journal.insert('memory_index_versions', versionKey, initial);
      return prior ?? initial;
    });
    if (version.state === 'indexed') return { key, status: 'indexed' };
    const prepared = await this.worker.request<{ profile: string; chunks: unknown[] }>('prepare', { content: document.text });
    if (prepared.profile !== this.profile || !Array.isArray(prepared.chunks)) throw new MemoryError('index_profile_mismatch');
    for (let offset = 0; offset < prepared.chunks.length; offset += 32) {
      await this.authorize(document.scope, true);
      if (this.journal.get<{ generation: string }>('memory_index_requested', source)?.generation !== generation) throw new MemoryError('index_superseded');
      await this.worker.request('upsert', { projectId: scopeKey(document.scope), sourceId: document.memoryId, generation, chunks: prepared.chunks.slice(offset, offset + 32) });
    }
    await this.authorize(document.scope, true);
    this.journal.transaction(() => {
      if (this.journal.get<{ generation: string }>('memory_index_requested', source)?.generation !== generation || this.journal.get<Version>('memory_index_versions', versionKey)?.state === 'removed') throw new MemoryError('index_superseded');
      this.journal.put('memory_index_versions', versionKey, { ...version, state: 'indexed' });
      this.journal.put('memory_index_active', source, { ...version, state: 'indexed' });
    });
    return { key, status: 'indexed' };
  }
  async remove(scope: Scope, memoryId: string, revision: number, key: string): Promise<IndexReceipt> {
    await this.authorize(scope, true);
    const source = this.key(scope, memoryId), versionKey = source + ':' + revision;
    const version = this.journal.get<Version>('memory_index_versions', versionKey);
    if (!version) return { key, status: 'indexed' };
    this.journal.transaction(() => {
      this.journal.put('memory_index_versions', versionKey, { ...version, state: 'removed' });
      if (this.journal.get<Version>('memory_index_active', source)?.revision === revision) this.journal.delete('memory_index_active', source);
      if (this.journal.get<{ revision: number }>('memory_index_requested', source)?.revision === revision) this.journal.put('memory_index_requested', source, { revision, generation: 'removed' });
      this.journal.put('memory_index_cleanup', versionKey, version);
    });
    await this.worker.request('delete', { projectId: scopeKey(scope), sourceId: memoryId, generation: version.generation });
    this.journal.delete('memory_index_cleanup', versionKey);
    return { key, status: 'indexed' };
  }
  async search(scope: Scope, query: string, limit: number): Promise<{ hits: { memoryId: string; revision: number; score: number }[]; complete: boolean }> {
    await this.authorize(scope, false);
    if (!query || query.length > 16000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new MemoryError('index_query_invalid');
    const selected: Version[] = []; let after = '', complete = true;
    for (;;) {
      const page = this.journal.scan<Version>('memory_index_active', scopeKey(scope) + ':', after, 1000); if (!page.length) break;
      for (const row of page) { after = row.key; if (row.key.endsWith(':' + this.profile)) selected.push(row.value); }
      if (selected.length >= 10000) { complete = false; break; }
    }
    const result = await this.worker.request<{ results: { sourceId: string; generation: string; score: number }[] }>('search', { projectId: scopeKey(scope), query, topK: limit, active: selected.map(s => ({ sourceId: s.memoryId, generation: s.generation })) });
    await this.authorize(scope, false);
    const hits = [];
    for (const hit of result.results) {
      const active = this.journal.get<Version>('memory_index_active', this.key(scope, hit.sourceId));
      if (!active || active.generation !== hit.generation || !Number.isFinite(hit.score)) { complete = false; continue; }
      hits.push({ memoryId: active.memoryId, revision: active.revision, score: hit.score });
    }
    return { hits, complete };
  }
}
