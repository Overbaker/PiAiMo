// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ToolExecutionApi, ToolExecutionResult, ToolRegistration } from '@earendil-works/pi-durable';
import type { InnerContext } from './types.js';

export const CODEMODE_READ_MAX_BYTES = 256 * 1024;

export async function completeCodemodeRead(
  path: string, api: ToolExecutionApi, context: InnerContext, native: () => ReturnType<ToolRegistration['execute']>,
): Promise<ToolExecutionResult> {
  if (!api.env) return native();
  const opened = await api.env.openBinaryReader(path, undefined, context);
  if (!opened.ok) throw opened.error;
  const reader = opened.value;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const info = await reader.info(context);
      if (!info.ok) throw info.error;
      if (info.value.size > CODEMODE_READ_MAX_BYTES) return {
        isError: true, output: [{ type: 'text', text: `File exceeds the codemode read limit of ${CODEMODE_READ_MAX_BYTES} bytes. Use offset/limit to read selected lines.` }],
        diagnostics: [{ severity: 'error', code: 'limit', message: 'Complete file read exceeds the byte limit.' }],
      };
      const bytes = new Uint8Array(info.value.size);
      let position = 0;
      while (position < bytes.length) {
        const chunk = await reader.read(position, Math.min(64 * 1024, bytes.length - position), context);
        if (!chunk.ok) throw chunk.error;
        if (!chunk.value.length) break;
        bytes.set(chunk.value, position);
        position += chunk.value.length;
      }
      const after = await reader.info(context);
      if (!after.ok) throw after.error;
      if (position !== bytes.length || after.value.size !== info.value.size || after.value.mtimeMs !== info.value.mtimeMs) continue;
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { return native(); }
      if (text.includes('\0')) return native();
      return { output: [{ type: 'text', text }], details: { complete: true, bytes: bytes.length } };
    }
    throw new Error(`${path} changed while it was read`);
  } finally { await reader.close(context); }
}
