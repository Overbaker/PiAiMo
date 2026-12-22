// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult } from '@aimo/host-api';
import { canonicalJson } from '@aimo/contracts';

export const conversationKey = (context: HostContext): string =>
  canonicalJson([context.tenant, context.projectId, context.conversationId]);
export const success = <T>(value: T): HostResult<T> => ({ ok: true, value });
export const refusal = <T>(code: 'unauthorized' | 'scope_forbidden' | 'aborted' | 'schema_invalid', message: string): HostResult<T> =>
  ({ ok: false, error: { code, message } });

export class ConversationGate {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly locked = new Map<string, number>();
  private readonly epochs = new Map<string, number>();

  isAdmissionLocked(context: HostContext): boolean { return this.locked.has(conversationKey(context)); }

  admissionEpoch(context: HostContext): number { return this.epochs.get(conversationKey(context)) ?? 0; }
  canAdmit(context: HostContext, epoch: number): boolean {
    return !this.isAdmissionLocked(context) && this.admissionEpoch(context) === epoch;
  }

  async run<T>(context: HostContext, work: () => Promise<T>): Promise<T> {
    const key = conversationKey(context);
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    this.tails.set(key, tail);
    try {
      if (context.signal) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(context.signal!.reason ?? new Error('Conversation gate wait aborted.'));
          context.signal!.addEventListener('abort', abort, { once: true });
          void previous.then(() => { context.signal!.removeEventListener('abort', abort); resolve(); });
          if (context.signal!.aborted) abort();
        });
      } else await previous;
    } catch (error) {
      void previous.then(() => {
        release();
        if (this.tails.get(key) === tail) this.tails.delete(key);
      });
      throw error;
    }
    try { return await work(); }
    finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  async withAdmissionLock<T>(context: HostContext, work: () => Promise<T>): Promise<T> {
    const key = conversationKey(context);
    this.epochs.set(key, this.admissionEpoch(context) + 1);
    this.locked.set(key, (this.locked.get(key) ?? 0) + 1);
    try { return await this.run(context, work); }
    finally {
      const remaining = this.locked.get(key)! - 1;
      if (remaining) this.locked.set(key, remaining);
      else this.locked.delete(key);
    }
  }
}
