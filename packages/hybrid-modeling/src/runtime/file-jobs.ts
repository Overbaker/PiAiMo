// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/// <reference types="node" />
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { requireThat, type JobPort, type JobRecord } from '../core/contracts.js';
import { snapshot } from '../core/validation.js';
import { MUTABLE_JOB_FIELDS } from '../adapters/memory.js';
import { holdExclusive, type ExclusiveLock } from './exclusive-lock.js';

function atomicWrite(path: string, text: string): void {
  const temp = path + '.' + process.pid + '.tmp', fd = openSync(temp, 'w', 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
}

/**
 * Durable job store: one fsync'd JSON file per job, replaced atomically. A single process owns the directory at a
 * time (exclusive lock file); a restarted process re-reads every recorded fact, including receipts and provider ids.
 */
export class FileJobs implements JobPort {
  private readonly rows = new Map<string, JobRecord>();
  private readonly lock: ExclusiveLock;
  constructor(private readonly directory: string) {
    mkdirSync(join(directory, 'jobs'), { recursive: true, mode: 0o700 });
    // Held by the operating system for this process's life; this process may open the store again (crash-restart).
    const lock = holdExclusive(join(directory, 'owner-lock.sqlite'), { shared: true });
    requireThat(lock !== undefined, 'job_store_locked', 'another process');
    this.lock = lock!;
    try {
      // Older releases recorded the owner as a PID file; holding the lock proves that record stale.
      rmSync(join(directory, 'owner.lock'), { force: true });
      for (const name of readdirSync(join(directory, 'jobs'))) {
        if (!name.endsWith('.json')) continue;
        const record = JSON.parse(readFileSync(join(directory, 'jobs', name), 'utf8')) as JobRecord; this.rows.set(record.id, snapshot(record));
      }
    } catch (error) { this.lock.release(); throw error; }
  }
  close(): void { this.lock.release(); }
  find(scope: string, submissionKey: string): JobRecord | undefined {
    const row = [...this.rows.values()].find(r => r.scope === scope && r.submissionKey === submissionKey); return row ? snapshot(row) : undefined;
  }
  admit(record: JobRecord): JobRecord {
    const found = this.find(record.scope, record.submissionKey);
    if (found) { requireThat(found.requestHash === record.requestHash, 'submission_conflict'); return found; }
    requireThat(/^[A-Za-z0-9_-]{1,128}$/.test(record.id) && !this.rows.has(record.id), 'job_id_collision');
    this.persist(record); return snapshot(record);
  }
  get(scope: string, id: string): JobRecord | undefined { const r = this.rows.get(id); return r?.scope === scope ? snapshot(r) : undefined; }
  list(scope: string): JobRecord[] { return [...this.rows.values()].filter(r => r.scope === scope).map(r => snapshot(r)); }
  update(scope: string, id: string, expected: JobRecord['state'], patch: Partial<JobRecord>): boolean {
    // Compare against the durable record, so a stale writer (an abandoned attempt) cannot overwrite a newer state.
    const path = join(this.directory, 'jobs', id + '.json');
    if (existsSync(path)) this.rows.set(id, snapshot(JSON.parse(readFileSync(path, 'utf8')) as JobRecord));
    const r = this.get(scope, id); if (!r || r.state !== expected) return false;
    requireThat(Object.keys(patch).every(k => MUTABLE_JOB_FIELDS.includes(k)), 'immutable_job_identity');
    this.persist({ ...r, ...patch }); return true;
  }
  private persist(record: JobRecord): void {
    const frozen = snapshot(record); atomicWrite(join(this.directory, 'jobs', frozen.id + '.json'), JSON.stringify(frozen)); this.rows.set(frozen.id, frozen);
  }
}
