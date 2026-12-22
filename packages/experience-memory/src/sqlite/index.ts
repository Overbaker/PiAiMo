// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { KVStore } from '../contracts/index.js';
import { MemoryError } from '../contracts/index.js';

export class SqliteMemoryStore implements KVStore {
  private db: DatabaseSync;
  private depth = 0;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;');
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > 1) { this.db.close(); throw new MemoryError('storage_version_unsupported'); }
    this.db.exec('CREATE TABLE IF NOT EXISTS records(bucket TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(bucket,key)); PRAGMA user_version=1;');
  }
  transaction<T>(work: () => T): T {
    const nested = this.depth++;
    const name = 'tx' + nested;
    try {
      this.db.exec(nested ? 'SAVEPOINT ' + name : 'BEGIN IMMEDIATE');
      try {
        const result = work();
        if (result && typeof (result as { then?: unknown }).then === 'function') throw new MemoryError('async_transaction_forbidden');
        this.db.exec(nested ? 'RELEASE ' + name : 'COMMIT'); return result;
      } catch (error) { this.db.exec(nested ? 'ROLLBACK TO ' + name : 'ROLLBACK'); if (nested) this.db.exec('RELEASE ' + name); throw error; }
    } finally { this.depth--; }
  }
  get<T>(bucket: string, key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM records WHERE bucket=? AND key=?').get(bucket, key);
    return row ? JSON.parse(String(row.value)) as T : undefined;
  }
  put(bucket: string, key: string, value: unknown): void {
    this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(bucket,key) DO UPDATE SET value=excluded.value').run(bucket, key, JSON.stringify(value));
  }
  insert(bucket: string, key: string, value: unknown): void {
    this.db.prepare('INSERT INTO records VALUES(?,?,?)').run(bucket, key, JSON.stringify(value));
  }
  delete(bucket: string, key: string): void { this.db.prepare('DELETE FROM records WHERE bucket=? AND key=?').run(bucket, key); }
  scan<T>(bucket: string, prefix = '', after = '', limit = 1000): { key: string; value: T }[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new MemoryError('invalid_page');
    return this.db.prepare('SELECT key,value FROM records WHERE bucket=? AND key>=? AND key<? AND key>? ORDER BY key LIMIT ?').all(bucket, prefix, prefix + '\uffff', after, limit).map(r => ({ key: String(r.key), value: JSON.parse(String(r.value)) as T }));
  }
  close(): void { this.db.close(); }
  compact(): void {
    if (this.depth) throw new MemoryError('storage_transaction_active');
    const result = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (Number(result?.busy) !== 0) throw new MemoryError('storage_checkpoint_busy');
    this.db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
  }
}
