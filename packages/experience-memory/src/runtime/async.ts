// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { MemoryError } from '../contracts/index.js';

/** Logical timeout does not imply that a provider's physical request has stopped. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new MemoryError('cancelled_or_timeout'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new MemoryError('cancelled_or_timeout'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
