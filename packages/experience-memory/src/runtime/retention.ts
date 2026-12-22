// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hash, scopeKey, refKey, MemoryError } from '../contracts/index.js';
import type { Scope, Ref, Memory, KVStore, ArtifactPort, Job } from '../contracts/index.js';
import { MemoryCatalog, memoryKey } from '../core/index.js';

interface Garbage { scope: Scope; ref: Ref; backend: string; graceMs: number; state: 'pending' | 'removed' | 'referenced'; }
interface Purge { id: string; scope: Scope; ids: string[]; state: 'prepared' | 'metadata_removed'; }
export class Retention {
  constructor(private readonly store: KVStore, private readonly catalog: MemoryCatalog, private readonly now = Date.now) {}
  pending(scope: Scope): Purge[] {
    const result: Purge[] = []; let after = '';
    for (;;) { const page = this.store.scan<Purge>('purges', scopeKey(scope) + ':', after, 1000); if (!page.length) break; for (const row of page) { after = row.key; if (row.value.state === 'prepared') result.push(row.value); } }
    return result;
  }
  prepare(scope: Scope, ids: string[], requestKey: string): Purge {
    if (!ids.length || ids.length > 128 || new Set(ids).size !== ids.length || !requestKey || requestKey.length > 512) throw new MemoryError('purge_request_invalid');
    const key = memoryKey(scope, hash(requestKey));
    return this.store.transaction(() => {
      const prior = this.store.get<Purge>('purges', key);
      if (prior) { if (hash(prior.ids) !== hash(ids)) throw new MemoryError('idempotency_conflict'); return prior; }
      for (const id of ids) {
        const m = this.catalog.get(scope, id);
        if (!m || !['archived', 'revoked', 'rejected', 'superseded'].includes(m.state)) throw new MemoryError('purge_requires_archival');
      }
      const purge: Purge = { id: key, scope, ids, state: 'prepared' };
      for (const id of ids) this.store.put('purged_memory', memoryKey(scope, id), { at: this.now() });
      this.store.insert('purges', key, purge); return purge;
    });
  }
  removeMetadata(purge: Purge, graceMs: number, index: { backend: string; profile: string }): void {
    this.store.transaction(() => {
      const latest = this.store.get<Purge>('purges', purge.id)!;
      if (latest.state === 'metadata_removed') return;
      for (const id of latest.ids) {
        const key = memoryKey(latest.scope, id);
        const m = this.store.get<Memory>('memories', key);
        if (m) this.catalog.enqueueIndex({ ...m, state: 'revoked' }, index.backend, index.profile);
        let after = '';
        for (;;) {
          const page = this.store.scan<Memory>('revisions', key + ':', after, 1000); if (!page.length) break;
          for (const row of page) {
            after = row.key;
            const backend = this.store.get<string>('body_backend', memoryKey(latest.scope, refKey(row.value.bodyRef)));
            if (backend) this.store.put('garbage', hash({ scope: latest.scope, ref: row.value.bodyRef, backend }), { scope: latest.scope, ref: row.value.bodyRef, backend, graceMs, state: 'pending' } satisfies Garbage);
            this.store.delete('revisions', row.key);
          }
        }
        this.store.delete('memories', key);
      }
      // Command replies and curator reports can contain old body/fact text. Preserve only receipt identity.
      let after = '';
      for (;;) {
        const page = this.store.scan<{ signature: string; result: unknown }>('commands', scopeKey(latest.scope) + ':', after, 1000); if (!page.length) break;
        for (const row of page) { after = row.key; if (latest.ids.some(id => JSON.stringify(row.value.result).includes(id))) this.store.put('commands', row.key, { signature: row.value.signature, result: { purged: true } }); }
      }
      after = '';
      for (;;) {
        const page = this.store.scan<Job>('jobs', '', after, 1000); if (!page.length) break;
        for (const row of page) { after = row.key; if (scopeKey(row.value.scope) === scopeKey(latest.scope) && row.value.targets?.some(v => latest.ids.includes(v.id))) this.store.put('consolidation_reports', row.key, { purged: true }); }
      }
      this.store.put('purges', latest.id, { ...latest, state: 'metadata_removed' });
      this.store.insert('ledger', memoryKey(latest.scope, hash({ purge: latest.id })), { id: latest.id, scope: latest.scope, memoryIds: latest.ids, actor: 'retention', reason: 'purge', at: this.now() });
    });
  }
  async collect(scope: Scope, artifacts: Record<string, ArtifactPort>): Promise<{ removed: number; pending: number }> {
    let after = '', removed = 0, pending = 0;
    for (;;) {
      const page = this.store.scan<Garbage>('garbage', '', after, 100); if (!page.length) break;
      for (const row of page) {
        after = row.key; const g = row.value;
        if (scopeKey(g.scope) !== scopeKey(scope) || g.state !== 'pending') continue;
        let referenced = false, cursor = '';
        for (;;) {
          const refs = this.store.scan<Memory>('revisions', '', cursor, 1000); if (!refs.length) break;
          for (const ref of refs) { cursor = ref.key; if (refKey(ref.value.bodyRef) === refKey(g.ref)) referenced = true; }
          if (referenced) break;
        }
        if (referenced) { this.store.put('garbage', row.key, { ...g, state: 'referenced' }); continue; }
        try {
          if (await artifacts[g.backend]?.remove?.(scope, g.ref, this.now() - g.graceMs)) { this.store.put('garbage', row.key, { ...g, state: 'removed' }); removed++; }
          else pending++;
        } catch { pending++; }
      }
    }
    return { removed, pending };
  }
}
