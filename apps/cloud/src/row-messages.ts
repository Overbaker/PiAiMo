// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, type Message } from '@aimo/contracts';
import type { RunRecord } from './records.js';
import type { Store } from './store.js';

/** One persisted identity and event stream for row metadata in either runtime. */
export function publishRowMessage(store: Store, record: RunRecord, value: Message): void {
  store.transaction(() => {
    const streamKey = `${record.run.conversationId}:${value.messageId}`;
    const old = record.durable ? store.get<Message>('durable_message', value.messageId) : store.get<{ message: Message }>('stream_projection', streamKey)?.message;
    const message = { ...value, createdAt: old?.createdAt ?? value.createdAt };
    if (record.durable) {
      const { conversationId: _conversation, ...prior } = (old ?? {}) as Message & { conversationId?: string };
      if (canonicalJson(prior) === canonicalJson(message)) return;
      store.put('durable_message', message.messageId, { ...message, conversationId: record.run.conversationId });
      store.delete('stream_projection', streamKey);
    } else {
      if (old && canonicalJson(old) === canonicalJson(message)) return;
      store.put('stream_projection', streamKey, { conversationId: record.run.conversationId, afterMessageId: null, message });
    }
    store.append(record.run.conversationId, 'message.completed', message, record.run.runId);
  });
}
