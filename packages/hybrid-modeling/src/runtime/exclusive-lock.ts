// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/*
 * Owner locks held by the operating system. Kept identical in apps/cloud, packages/hybrid-modeling and
 * packages/experience-memory, which share no runtime dependency; change all three together.
 */

/** `previousPid`: the process that held the lock before, as it recorded itself (absent for a new file or a shared hold). */
export interface ExclusiveLock { release(): void; readonly previousPid?: number }

const held = new Map<string, { database: DatabaseSync; holders: number }>();
const busy = (error: unknown): boolean => { const code = (error as { errcode?: number }).errcode; return code !== undefined && [5, 6].includes(code & 0xff); };

/**
 * Takes the exclusive lock of a small SQLite file, or returns undefined when another holder has it. The kernel
 * keeps the lock for the life of this process and drops it when the process ends however it ends, so no recorded
 * PID, clock or namespace decides ownership: a lock left by a crash or power loss is free at the next start (a
 * PID lock once refused every start for days after its PID went to an SSH tunnel, 2026-10-09), and two starters
 * can never both win. `shared` lets this process hold the same path more than once; it is released with the last
 * holder. The holding process must never open, copy or read the lock file itself: closing any descriptor of a file
 * drops all of the process's locks on it (POSIX), which SQLite cannot notice.
 */
export function holdExclusive(path: string, { shared = false }: { shared?: boolean } = {}): ExclusiveLock | undefined {
  const key = resolve(path), present = held.get(key);
  if (present) { if (!shared) return undefined; present.holders++; return release(key); }
  const database = new DatabaseSync(key, { timeout: 0 });
  let previous: number | undefined;
  try {
    // In exclusive locking mode the lock taken by the first write is kept until the connection closes.
    database.exec('PRAGMA locking_mode = EXCLUSIVE');
    database.exec('BEGIN EXCLUSIVE');
    database.exec('CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), pid INTEGER NOT NULL)');
    const before = database.prepare('SELECT pid FROM owner WHERE id = 1').get() as { pid?: number } | undefined;
    database.prepare('INSERT OR REPLACE INTO owner (id, pid) VALUES (1, ?)').run(process.pid);
    database.exec('COMMIT');
    previous = typeof before?.pid === 'number' ? before.pid : undefined;
  } catch (error) {
    try { if (database.isTransaction) database.exec('ROLLBACK'); } catch { /* closing releases it */ }
    database.close();
    if (busy(error)) return undefined;
    throw error;
  }
  held.set(key, { database, holders: 1 });
  return release(key, previous);
}

function release(key: string, previousPid?: number): ExclusiveLock {
  let done = false;
  return { ...(previousPid !== undefined ? { previousPid } : {}), release: () => {
    const entry = held.get(key); if (done || !entry) return;
    done = true;
    if (--entry.holders > 0) return;
    held.delete(key); entry.database.close();
  } };
}
