// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type AssetPort, type AssetRef, type JobPort, type JobRecord } from '../core/contracts.js';
import { snapshot, validateAsset, canonical } from '../core/validation.js';
/** Fields a job may change after admission; identity, input and frozen profile never change. */
export const MUTABLE_JOB_FIELDS: readonly string[] = ['state', 'receipt', 'output', 'error', 'provider', 'attempts', 'lateResult'];
/** In-memory test/offline adapter only. Production must inject scoped persistent storage. */
export class MemoryJobs implements JobPort {
  private rows = new Map<string, JobRecord>();
  find(scope: string, submissionKey: string): JobRecord | undefined {
    const row = [...this.rows.values()].find(r => r.scope === scope && r.submissionKey === submissionKey);
    return row ? snapshot(row) : undefined;
  }
  admit(record: JobRecord): JobRecord {
    const found = this.find(record.scope, record.submissionKey);
    if (found) { requireThat(found.requestHash === record.requestHash, 'submission_conflict'); return snapshot(found); }
    requireThat(!this.rows.has(record.id), 'job_id_collision'); this.rows.set(record.id, snapshot(record)); return snapshot(record);
  }
  get(scope: string, id: string): JobRecord | undefined { const r = this.rows.get(id); return r?.scope === scope ? snapshot(r) : undefined; }
  update(scope: string, id: string, expected: JobRecord['state'], patch: Partial<JobRecord>): boolean {
    const r = this.get(scope, id); if (!r || r.state !== expected) return false;
    requireThat(Object.keys(patch).every(k => MUTABLE_JOB_FIELDS.includes(k)), 'immutable_job_identity');
    this.rows.set(id, snapshot({ ...r, ...patch })); return true;
  }
  list(scope: string): JobRecord[] { return [...this.rows.values()].filter(r => r.scope === scope).map(r => snapshot(r)); }
}
export class MemoryAssets implements AssetPort {
  private rows = new Map<string, { ref: AssetRef; data: Uint8Array }>();
  constructor(private readonly hash: (data: Uint8Array) => string, private readonly id: () => string) {}
  async read(ref: AssetRef, signal: AbortSignal): Promise<Uint8Array> {
    signal.throwIfAborted(); validateAsset(ref);
    const row = this.rows.get(ref.id); requireThat(row && canonical(row.ref) === canonical(ref), 'asset_unavailable');
    return row.data.slice();
  }
  async write(data: Uint8Array, metadata: Omit<AssetRef, 'id' | 'version' | 'hash' | 'bytes'>, signal: AbortSignal): Promise<AssetRef> {
    signal.throwIfAborted(); const ref = snapshot({ ...metadata, id: this.id(), version: '1', hash: this.hash(data), bytes: data.byteLength });
    validateAsset(ref); requireThat(!this.rows.has(ref.id), 'asset_id_collision');
    this.rows.set(ref.id, { ref, data: data.slice() }); return ref;
  }
}
