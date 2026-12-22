// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Actor, Auth } from '../auth.js';
import type { ConversationRecord } from '../records.js';
import { CloudError, fail, type Store } from '../store.js';
import type { HostContext } from '@aimo/host-api';

export class DurableAuthorization {
  constructor(readonly store: Store, readonly auth: Auth, readonly tenant: (projectId: string) => string = projectId => projectId) {}

  project(actor: Actor, projectId: string, administrator = false): HostContext {
    const session = this.auth.session(actor);
    if (actor.kind !== 'user' || this.store.get<{ principalId: string }>('auth', actor.sessionId)?.principalId !== actor.principalId) fail(401, 'session_revoked', 'auth', 'Browser session does not match its principal.');
    this.auth.authorize(actor, projectId);
    if (!this.store.get('project', projectId)) fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
    if (administrator) {
      // Historical grants carry no role and keep full project rights, as in the legacy project settings check.
      const membership = this.store.get<{ role?: string }>('membership', session.principal.principalId + ':' + projectId);
      if (membership?.role !== undefined && !['owner', 'admin'].includes(membership.role)) fail(403, 'project_admin_required', 'auth', 'Only project administrators may change extension settings.');
    }
    return { tenant: this.tenant(projectId), principalId: session.principal.principalId, projectId, conversationId: '' };
  }

  conversation(actor: Actor, conversationId: string, administrator = false): HostContext {
    this.auth.session(actor);
    const record = this.store.get<ConversationRecord>('conversation', conversationId);
    if (!record) fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
    try {
      return { ...this.project(actor, record.summary.projectId, administrator), conversationId };
    } catch (error) {
      if (error instanceof CloudError && error.status === 403 && error.error.code !== 'project_admin_required') fail(403, 'conversation_forbidden', 'auth', 'Conversation access is not granted.');
      throw error;
    }
  }
}
