// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, mock } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createSession, defineDoc, SessionFailed, type ConversationId } from '@earendil-works/pi-durable';
import { commitWrites, registerStorageConformance } from '@earendil-works/pi-durable/testing';
import { guardedCommitContext, openDurableStorage } from '../src/index.js';
import { withDirectory } from './helpers.js';

function matchObject(actual: unknown, expected: unknown): void {
  if (expected === null || typeof expected !== 'object') {
    assert.deepEqual(actual, expected);
    return;
  }
  assert.ok(actual !== null && typeof actual === 'object');
  for (const [key, value] of Object.entries(expected)) matchObject((actual as Record<string, unknown>)[key], value);
}

function expect(actual: unknown, message?: string) {
  return {
    toBeTruthy: () => assert.ok(actual, message),
    toBe: (expected: unknown) => assert.equal(actual, expected),
    toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
    toMatchObject: (expected: unknown) => matchObject(actual, expected),
    toBeGreaterThan: (expected: number) => assert.ok(typeof actual === 'number' && actual > expected),
    rejects: {
      toThrow: (includes: string) => assert.rejects(Promise.resolve(actual), error => error instanceof Error && error.message.includes(includes)),
    },
  };
}

registerStorageConformance({ describe, it, expect }, 'Durable SQLite storage conformance', use => withDirectory(async directory => {
  const storage = await openDurableStorage(join(directory, 'durable.sqlite'));
  try {
    await use(storage);
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}));

it('reads WAL and FULL back from the storage connection', () => withDirectory(async directory => {
  const path = join(directory, 'nested', 'durable.sqlite');
  const storage = await openDurableStorage(path);
  try {
    assert.deepEqual(await storage.readPragmas(), { journalMode: 'wal', synchronous: 2 });
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
  const reopened = await openDurableStorage(path);
  try {
    assert.deepEqual(await reopened.readPragmas(), { journalMode: 'wal', synchronous: 2 });
  } finally {
    await reopened.close(BACKGROUND_CONTEXT);
  }
}));

it('rejects storage that cannot enable WAL', async () => {
  await assert.rejects(openDurableStorage(':memory:'), /requires WAL\/FULL; got memory\/2/);
});

it('rejects a synchronous pragma that does not read back as FULL', () => withDirectory(async directory => {
  const original = NodeSqliteDatabase.prototype.get;
  const patched = mock.method(NodeSqliteDatabase.prototype, 'get', async function (this: NodeSqliteDatabase, sql: string, ...params: Parameters<NodeSqliteDatabase['get']> extends [string, ...infer P] ? P : never) {
    if (sql === 'PRAGMA synchronous') return { synchronous: 1 };
    return original.call(this, sql, ...params);
  });
  try {
    await assert.rejects(openDurableStorage(join(directory, 'durable.sqlite')), /requires WAL\/FULL; got wal\/1/);
  } finally {
    patched.mock.restore();
  }
  const database = new DatabaseSync(join(directory, 'durable.sqlite'));
  database.exec('BEGIN EXCLUSIVE; ROLLBACK');
  database.close();
}));

it('checks direct storage writes once at SQLite commit and rolls back on withdrawal', () => withDirectory(async directory => {
  const storage = await openDurableStorage(join(directory, 'guarded.sqlite'));
  try {
    const id = await storage.mintId<ConversationId>();
    let checks = 0;
    const context = guardedCommitContext(() => { checks++; throw new Error('revoked'); });
    await assert.rejects(commitWrites(storage, [{ type: 'conversation', value: { id } }], context), /Commit authorization was withdrawn/);
    assert.equal(checks, 1);
    assert.equal(await storage.conversation(id, BACKGROUND_CONTEXT), undefined);
    await commitWrites(storage, [{ type: 'conversation', value: { id } }], BACKGROUND_CONTEXT);
    assert.deepEqual(await storage.conversation(id, BACKGROUND_CONTEXT), { id });
  } finally { await storage.close(BACKGROUND_CONTEXT); }
}));

it('checks each queued commit at storage time and preserves the successful prefix', { timeout: 10_000 }, () => withDirectory(async directory => {
  const path = join(directory, 'grouped.sqlite');
  const storage = await openDurableStorage(path);
  const session = createSession(storage);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const admitted = Promise.withResolvers<void>();
  const sizes: number[] = [];
  const commit = storage.commit.bind(storage);
  storage.commit = async (batches, receive, context) => {
    sizes.push(batches.length);
    if (sizes.length === 1) { entered.resolve(); await release.promise; }
    return commit(batches, receive, context);
  };
  let inTransaction = false;
  const transaction = NodeSqliteDatabase.prototype.transaction;
  const patched = mock.method(NodeSqliteDatabase.prototype, 'transaction', async function(this: NodeSqliteDatabase, work: Parameters<NodeSqliteDatabase['transaction']>[0]) {
    inTransaction = true;
    try { return await transaction.call(this, work); }
    finally { inTransaction = false; }
  });
  const ids: ConversationId[] = [];
  const checks: string[] = [];
  const transactionStates: boolean[] = [];
  const withdrawn = new Error('second authority withdrawn');
  let revoked = false;
  try {
    const blocker = session.commit(async tx => { ids[0] = (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id; }, BACKGROUND_CONTEXT);
    await entered.promise;
    const first = session.commit(async tx => { ids[1] = (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id; }, guardedCommitContext(() => {
      transactionStates.push(inTransaction);
      checks.push('first');
    }));
    const second = session.commit(async tx => { ids[2] = (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id; }, guardedCommitContext(() => {
      transactionStates.push(inTransaction);
      checks.push('second');
      if (revoked) throw withdrawn;
    }));
    const later = session.commit(async tx => { ids[3] = (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id; }, BACKGROUND_CONTEXT);
    const barrier = session.commit(() => admitted.resolve(), BACKGROUND_CONTEXT);
    const outcomes = Promise.allSettled([blocker, first, second, later, barrier]);
    await admitted.promise;
    assert.deepEqual(checks, []);
    revoked = true;
    release.resolve();
    const results = await outcomes;
    assert.deepEqual(sizes, [1, 3]);
    assert.equal(results[0]!.status, 'fulfilled');
    assert.equal(results[1]!.status, 'fulfilled');
    const rejected = results[2]!;
    assert.equal(rejected.status, 'rejected');
    if (rejected.status !== 'rejected') throw new Error('withdrawn commit succeeded');
    assert.equal(rejected.reason.message, 'Commit authorization was withdrawn.');
    assert.equal(rejected.reason.cause, withdrawn);
    assert.equal(results[3]!.status, 'rejected');
    if (results[3]!.status === 'rejected') assert.ok(results[3]!.reason instanceof SessionFailed);
    assert.deepEqual(checks, ['first', 'second']);
    assert.deepEqual(transactionStates, [true, true]);
    const end = await session.closed;
    assert.equal(end.kind, 'failed');
    if (end.kind === 'failed') assert.equal(end.error, rejected.reason);
    const reopened = await openDurableStorage(path);
    try {
      for (const id of ids.slice(0, 2)) assert.deepEqual(await reopened.conversation(id, BACKGROUND_CONTEXT), { id });
      for (const id of ids.slice(2)) assert.equal(await reopened.conversation(id, BACKGROUND_CONTEXT), undefined);
    } finally { await reopened.close(BACKGROUND_CONTEXT); }
  } finally {
    release.resolve();
    await session.close(BACKGROUND_CONTEXT);
    patched.mock.restore();
  }
}));

it('does not defer authorization of guarded document writes', () => withDirectory(async directory => {
  const path = join(directory, 'deferred-guard.sqlite');
  const storage = await openDurableStorage(path);
  const session = createSession(storage);
  const document = defineDoc({ checkpointWhen: () => false, kind: 'guarded', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ value: 0 }) });
  let id!: ConversationId;
  try {
    id = await session.commit(async tx => {
      const conversation = await tx.createConversation({ ownership: { kind: 'ownerless' } });
      await tx.doc(document, conversation.id);
      return conversation.id;
    }, BACKGROUND_CONTEXT);
    let checks = 0;
    await assert.rejects(session.commit(async tx => { (await tx.doc(document, id)).value = 1; },
      guardedCommitContext(() => { checks++; throw new Error('revoked'); }),
      { persistence: { kind: 'deferred', withinMs: Infinity } }), /Commit authorization was withdrawn/);
    assert.equal(checks, 1);
    assert.equal((await session.closed).kind, 'failed');
  } finally { await session.close(BACKGROUND_CONTEXT); }
  const reopened = createSession(await openDurableStorage(path));
  try { assert.deepEqual(await reopened.snapshot(document, id, BACKGROUND_CONTEXT), { value: 0 }); }
  finally { await reopened.close(BACKGROUND_CONTEXT); }
}));
