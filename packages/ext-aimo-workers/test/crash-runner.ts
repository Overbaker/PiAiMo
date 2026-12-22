// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { fixture, context, packageOf } from './support.js';
import type { StorageWrite } from '@earendil-works/pi-durable';

const [path, boundary, side] = process.argv.slice(2);
const storage = await openNodeSqliteStorage(path!);
const commit = storage.commit.bind(storage);
function matches(writes: readonly StorageWrite[]) {
  return writes.some(write => boundary === 'supervisor' ? write.type === 'task' && write.value.kind === 'aimo.worker_supervisor' && write.value.state.status === 'pending'
    : boundary === 'worker' ? write.type === 'task' && write.value.kind === 'aimo.worker' && write.value.state.status === 'pending'
    : boundary === 'conversation' ? write.type === 'conversation' && !!write.value.owner
    : boundary === 'submission' ? write.type === 'submission' && write.value.requestId?.startsWith('worker:') && ['queued', 'placed'].includes(write.value.status)
    : boundary === 'checkpoint' ? write.type === 'task' && write.value.kind === 'aimo.worker' && write.value.state.status === 'running' && (write.value.state.checkpoint as { phase: string }).phase === 'wait' : false);
}
storage.commit = async (batches, receive, ctx) => {
  const crash = batches.some(matches);
  if (crash && side === 'before') process.exit(77);
  const result = await commit(batches, receive, ctx);
  if (crash && side === 'after') process.exit(77);
  return result;
};
const f = await fixture({ storage });
await f.delegate([packageOf('p')]);
f.harness.resume(); await f.conversation.waitForIdle(context);
await f.harness.close(context);
