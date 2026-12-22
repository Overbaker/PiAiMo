// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import { migrateLegacySnapshot } from '../src/durable/snapshot-adapter.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';

const context: HostContext = { tenant: 'p', principalId: 'alice', projectId: 'p', conversationId: 'c' };
const built = { document: { snapshotId: 's1' }, targets: [], pages: [] } as never;
const store = (entries: Record<string, unknown>) => ({ get: <T>(bucket: string, key: string) => entries[`${bucket} ${key}`] as T | undefined });
const durable = (initial?: unknown) => {
  let value = initial; const writes: unknown[] = [];
  return { writes, get value() { return value; }, snapshot: async () => value as never, replaceSnapshot: async (_context: HostContext, next: unknown) => { writes.push(next); value = next; } };
};
const key = snapshotConversationKey(context);
const legacy = { [`aimo.snapshot ${key}`]: { snapshotId: 's1' }, [`host_snapshot_blob ${canonicalJson([key, 's1'])}`]: built };

test('a conversation from before Durable owned snapshots gets its service snapshot moved over once', async () => {
  const conversations = durable();
  assert.equal(await migrateLegacySnapshot(store(legacy), conversations, context), true);
  assert.deepEqual(conversations.value, built);
  assert.equal(await migrateLegacySnapshot(store(legacy), conversations, context), false, 'the second time Durable already has it');
  assert.equal(conversations.writes.length, 1);
});

test('a Durable snapshot is never replaced by the service copy, and nothing is written without one', async () => {
  const current = { document: { snapshotId: 'newer' } };
  const kept = durable(current);
  assert.equal(await migrateLegacySnapshot(store(legacy), kept, context), false);
  assert.equal(kept.value, current); assert.equal(kept.writes.length, 0);
  const empty = durable();
  assert.equal(await migrateLegacySnapshot(store({}), empty, context), false);
  assert.equal(await migrateLegacySnapshot(store({ [`aimo.snapshot ${key}`]: { snapshotId: 'gone' } }), empty, context), false, 'a document without its blob');
  assert.equal(empty.writes.length, 0);
});
