// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSession, MemoryStorage, type StorageWrite, type Tx } from '@earendil-works/pi-durable';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT, createContextKey, withContextValue } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';

const committing = new AsyncLocalStorage<() => void>();
class CommitCheckedDatabase extends DatabaseSync {
  override exec(sql: string): void {
    if (sql.trim().toUpperCase() === 'COMMIT') committing.getStore()?.();
    super.exec(sql);
  }
}

const CommitCheck = createContextKey<() => void>('aimo commit authorization');
const batchChecks = new WeakMap<readonly StorageWrite[], () => void>();
let checksInstalled: Promise<void> | undefined;

interface CommitTransaction extends Tx {
  readonly context: Context;
  settleSuccess(): Promise<readonly StorageWrite[]>;
  holdable(): unknown;
}

async function installCommitChecks(): Promise<void> {
  const probe = createSession(new MemoryStorage());
  try {
    await probe.commit(tx => {
      const prototype = Object.getPrototypeOf(tx) as CommitTransaction;
      if (typeof prototype.settleSuccess !== 'function' || typeof prototype.holdable !== 'function'
        || typeof Object.getOwnPropertyDescriptor(prototype, 'context')?.get !== 'function') {
        throw new Error('Unsupported Pi transaction authorization boundary.');
      }
      const settle = prototype.settleSuccess;
      prototype.settleSuccess = async function() {
        const check = this.context.value(CommitCheck);
        const writes = await settle.call(this);
        if (check) {
          batchChecks.set(writes, check);
          this.holdable = () => undefined;
        }
        return writes;
      };
    }, BACKGROUND_CONTEXT);
  } finally { await probe.close(BACKGROUND_CONTEXT); }
}

class CommitAuthorizationError extends Error {
  constructor(cause: unknown) { super('Commit authorization was withdrawn.', { cause }); }
}

function authorize(check: (() => void) | undefined): void {
  try { check?.(); }
  catch (error) { throw new CommitAuthorizationError(error); }
}

export function guardedCommitContext(check: () => void): Context { return withContextValue(CommitCheck, check, BACKGROUND_CONTEXT); }

export interface DurableStoragePragmas {
  readonly journalMode: string | undefined;
  readonly synchronous: number | undefined;
}

export type DurableStorage = SqliteStorage & { readPragmas(): Promise<DurableStoragePragmas> };

export async function openDurableStorage(path: string): Promise<DurableStorage> {
  await (checksInstalled ??= installCommitChecks());
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
  const database = new NodeSqliteDatabase(new CommitCheckedDatabase(path, { timeout: 5000 }));
  const readPragmas = async (): Promise<DurableStoragePragmas> => {
    const journal = await database.get<{ journal_mode: string }>('PRAGMA journal_mode');
    const synchronous = await database.get<{ synchronous: number }>('PRAGMA synchronous');
    return { journalMode: journal?.journal_mode, synchronous: synchronous?.synchronous };
  };
  try {
    await database.exec('PRAGMA journal_mode = WAL');
    await database.exec('PRAGMA synchronous = FULL');
    const pragmas = await readPragmas();
    if (pragmas.journalMode?.toLowerCase() !== 'wal' || pragmas.synchronous !== 2) {
      throw new Error(`Durable storage requires WAL/FULL; got ${pragmas.journalMode}/${pragmas.synchronous}`);
    }
    const storage = await SqliteStorage.open(database);
    const commit = storage.commit.bind(storage);
    storage.commit = async (batches, receive, context) => {
      const checks = batches.map(writes => batchChecks.get(writes));
      if (!checks.some(check => check !== undefined)) {
        return committing.run(() => authorize(context.value(CommitCheck)), () => commit(batches, receive, context));
      }
      let stored = 0;
      for (const [index, writes] of batches.entries()) {
        try {
          const result = await committing.run(() => authorize(checks[index]),
            () => commit([writes], (_index, seq) => receive(index, seq), context));
          stored += result.stored;
          if ('refused' in result) return { stored, refused: result.refused };
        } catch (error) {
          if (error instanceof CommitAuthorizationError) return { stored, refused: error };
          throw error;
        }
      }
      return { stored };
    };
    return Object.assign(storage, { readPragmas });
  } catch (error) {
    await database.close().catch(() => {});
    throw error;
  }
}
