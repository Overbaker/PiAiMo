// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import type { LocalAgentJob, LocalAgentStart } from '@aimo/contracts/executor';
import { protectOwner } from '../security.js';
export interface JobRecord { start: LocalAgentStart; job: LocalAgentJob; image: string; container: string; servers?: { id: string; revision: number }[] }
/** Tool execution receipt journal beneath the cloud Durable task. Never an agent/session store. */
export class LocalAgentJournal {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path); protectOwner(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL);');
  }
  get(id: string): JobRecord | undefined { const row = this.db.prepare('SELECT data FROM jobs WHERE id=?').get(id); return row ? JSON.parse(String(row.data)) : undefined; }
  all(): JobRecord[] { return this.db.prepare('SELECT data FROM jobs').all().map(row => JSON.parse(String(row.data))); }
  put(record: JobRecord): void { this.db.prepare('INSERT INTO jobs(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(record.job.jobId, JSON.stringify(record)); }
  close(): void { this.db.close(); }
}
