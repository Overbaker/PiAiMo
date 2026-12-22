// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {
  AimoReloadHostInputSchema, validateHostInput,
  type HostContext, type HostResult, type ReloadHostInput, type ReloadHostResult, type SnapshotService,
} from '@aimo/host-api';

export class SnapshotRefreshQueue {
  readonly #tails = new Map<string, Promise<void>>();

  run<T>(conversationKey: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(conversationKey) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(() => {}, () => {});
    this.#tails.set(conversationKey, tail);
    void tail.then(() => {
      if (this.#tails.get(conversationKey) === tail) this.#tails.delete(conversationKey);
    });
    return result;
  }
}

export type SnapshotReloadCommandResult = { handled: false } | {
  handled: true;
  result: HostResult<ReloadHostResult>;
};

export async function handleSnapshotReloadCommand(
  snapshot: Pick<SnapshotService, 'refresh'>, context: HostContext, content: string,
): Promise<SnapshotReloadCommandResult> {
  const command = /^\/reload(?:[ \t]+([^\r\n]*))?$/.exec(content.trim());
  if (!command) return { handled: false };
  return { handled: true, result: await snapshot.refresh(context, { reason: command[1]?.trim() || '/reload' }) };
}

export interface SnapshotRefreshHttpResult {
  statusCode: 200 | 400 | 403 | 409 | 503;
  body: HostResult<ReloadHostResult>;
}

export async function handleSnapshotRefreshHttp(
  snapshot: Pick<SnapshotService, 'refresh'>, context: HostContext, body: unknown,
): Promise<SnapshotRefreshHttpResult> {
  let input: ReloadHostInput;
  try {
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !('reason' in body) || typeof body.reason !== 'string' || Object.keys(body).some(key => key !== 'reason')) {
      throw new Error('Invalid refresh input');
    }
    input = validateHostInput<ReloadHostInput>(AimoReloadHostInputSchema, body);
  }
  catch {
    return { statusCode: 400, body: { ok: false, error: { code: 'schema_invalid', message: 'Refresh host requires a reason string.' } } };
  }
  const result = await snapshot.refresh(context, input);
  return { statusCode: result.ok ? 200 : result.error.code === 'unauthorized' ? 403
    : result.error.code === 'refresh_failed' ? 503 : 409, body: result };
}
