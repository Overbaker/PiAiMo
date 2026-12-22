// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { JsonValue } from '@aimo/host-api';
import { MAX_STORE_TOTAL_CHARS, MAX_STORE_VALUE_CHARS } from '@earendil-works/pi-codemode';
import type { CodemodeStoreWrites } from '@earendil-works/pi-codemode';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { CodemodeStore } from './documents.js';
import type { InnerContext } from './types.js';

export async function commitStore(api: ToolExecutionApi, writes: CodemodeStoreWrites, context: InnerContext): Promise<string[]> {
  return api.commit(async tx => {
    const document = await tx.doc(CodemodeStore, api.conversationId);
    const refused: string[] = [];
    for (const key of writes.delete) delete document.values[key];
    let total = Object.entries(document.values).reduce<number>((length, [key, value]) => length + key.length + JSON.stringify(value).length, 0);
    for (const [key, value] of Object.entries(writes.set)) {
      const json = JSON.stringify(value);
      const previous = Object.hasOwn(document.values, key) ? key.length + JSON.stringify(document.values[key]).length : 0;
      if (json === undefined || json.length > MAX_STORE_VALUE_CHARS || total - previous + key.length + json.length > MAX_STORE_TOTAL_CHARS) {
        refused.push(key);
        continue;
      }
      document.values = { ...document.values, [key]: JSON.parse(json) as JsonValue };
      total = total - previous + key.length + json.length;
    }
    document.revision += 1;
    return refused;
  }, context);
}
