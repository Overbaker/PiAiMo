// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';

const processLocks = new Map<string, DatabaseSync>();
const retryIntervalMs = 100;
const logIntervalMs = 10_000;

export interface OwnerLock {
  readonly path: string;
  release(): void;
}

export interface OwnerLockOptions {
  readonly log?: (message: string) => void;
}

export async function acquireOwnerLock(path: string, options: OwnerLockOptions = {}): Promise<OwnerLock> {
  if (!path || path === ':memory:') throw new Error('Owner lock requires a file-backed database');
  const lockPath = resolve(path);
  if (processLocks.has(lockPath)) throw new Error(`Owner lock is already held by this process: ${lockPath}`);
  await mkdir(dirname(lockPath), { recursive: true });
  const database = new DatabaseSync(lockPath, { timeout: 0 });
  const log = options.log ?? console.warn;
  let nextLog = performance.now() + logIntervalMs;
  try {
    const mode = database.prepare('PRAGMA locking_mode = EXCLUSIVE').get();
    if (mode?.locking_mode !== 'exclusive') throw new Error('Owner lock requires EXCLUSIVE locking mode');
    for (;;) {
      try {
        database.exec('PRAGMA journal_mode = DELETE');
        database.exec('BEGIN EXCLUSIVE');
        database.exec('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER NOT NULL)');
        database.prepare('INSERT OR REPLACE INTO owner (id, pid) VALUES (1, ?)').run(process.pid);
        database.exec('COMMIT');
        processLocks.set(lockPath, database);
        return Object.freeze({
          path: lockPath,
          release: () => {
            if (processLocks.get(lockPath) !== database) return;
            processLocks.delete(lockPath);
            database.close();
          },
        });
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        const code = (error as { errcode?: number }).errcode;
        if (code === undefined || (code & 0xff) !== 5) throw error;
      }
      const now = performance.now();
      if (now >= nextLog) {
        log(`Waiting for Durable storage owner lock: ${lockPath}`);
        nextLog = now + logIntervalMs;
      }
      await setTimeout(retryIntervalMs);
    }
  } catch (error) {
    database.close();
    throw error;
  }
}
