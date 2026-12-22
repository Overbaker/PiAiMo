// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostResult } from '@aimo/host-api';
import { CloudError, type Store } from '../store.js';

export function cloudRefusal(error: unknown, resourceKind: string): HostResult<never> | undefined {
  if (!(error instanceof CloudError)) return undefined;
  // Legacy service codes are preserved even when they are outside the core tool's declared codes.
  return { ok: false, error: { code: error.error.code, message: `${resourceKind} resource: ${error.error.message}` } } as HostResult<never>;
}

export function requireHostRecord<T>(store: Pick<Store, 'get'>, kind: string, id: string): T {
  const record = store.get<T>(kind, id);
  if (record === undefined || record === null) throw new CloudError(404, 'not_found', 'validation', `Missing ${kind} resource.`);
  return record;
}
