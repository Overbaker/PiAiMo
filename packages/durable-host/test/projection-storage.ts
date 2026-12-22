// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { ProductEvent } from '@aimo/host-api';

export class TestProjectionStorage {
  readonly db: DatabaseSync;
  readonly events = new EventEmitter();
  constructor(directory: string, _initialize = true, _unused?: unknown, readonly retainedEvents = 20_000) {
    this.db = new DatabaseSync(join(directory, 'projection.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS records(bucket TEXT, id TEXT, json TEXT, PRIMARY KEY(bucket,id)); CREATE TABLE IF NOT EXISTS events(conversation_id TEXT, sequence INTEGER, json TEXT)');
  }
  get<T>(bucket: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT json FROM records WHERE bucket=? AND id=?').get(bucket, id);
    return row ? JSON.parse(String(row.json)) as T : undefined;
  }
  put(bucket: string, id: string, value: unknown): void {
    this.db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)').run(bucket, id, JSON.stringify(value));
  }
  all<T>(bucket: string): T[] {
    return this.db.prepare('SELECT json FROM records WHERE bucket=?').all(bucket).map(row => JSON.parse(String(row.json)) as T);
  }
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  cursor(conversationId: string): number { return this.get<number>('cursor', conversationId) ?? 0; }
  replay(conversationId: string, after: number): ProductEvent[] {
    return this.db.prepare('SELECT json FROM events WHERE conversation_id=? AND sequence>? ORDER BY sequence').all(conversationId, after)
      .map(row => JSON.parse(String(row.json)) as ProductEvent);
  }
  close(): void { this.db.close(); }
}
