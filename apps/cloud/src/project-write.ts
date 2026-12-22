// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Actor, Auth } from './auth.js';
import { fail } from './store.js';

/** The project settings write rule, shared by capture writes. */
export function authorizeProjectWrite(auth: Auth, actor: Extract<Actor, { kind: 'user' }>, projectId: string, code = 'project_write_forbidden', message = 'Only project owners and editors may write to this project.'): void {
  auth.authorize(actor, projectId);
  // Historical grants (including configured account projectIds) already grant project editing.
  const membership = auth.store.get<{ role?: string }>('membership', actor.principalId + ':' + projectId);
  if (membership?.role !== undefined && !['owner', 'editor'].includes(membership.role)) fail(403, code, 'auth', message);
}
