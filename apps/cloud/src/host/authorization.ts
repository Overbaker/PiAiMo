// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult } from '@aimo/host-api';
import type { Actor, Auth } from '../auth.js';
import type { CloudServices } from '../services/index.js';
import type { ExecutionRecord } from '../records.js';
import { refusal, success } from './conversation-gate.js';
import { sessionCommitState, type CommitState } from './commit-after-await.js';

export interface HostAuthority {
  request?<T>(work: () => Promise<T>): Promise<T>;
  authorize(context: HostContext): HostResult<void>;
  device(context: HostContext, deviceId: string): HostResult<void>;
  execution(context: HostContext, record: ExecutionRecord): HostResult<void>;
  commitState?(context: HostContext): HostResult<CommitState>;
}

export class SessionHostAuthority implements HostAuthority {
  request<T>(work: () => Promise<T>): Promise<T> { return work(); }
  constructor(
    private readonly sessions: Pick<CloudServices, 'conversationRecord'> & Partial<Pick<CloudServices, 'store' | 'getWorkingSet'>>,
    private readonly auth: Pick<Auth, 'authorize' | 'useDevice'>,
    private readonly actor: (context: HostContext) => Actor,
    private readonly tenantOfProject: (projectId: string) => string | undefined,
  ) {}

  authorize(context: HostContext): HostResult<void> {
    try {
      const actor = this.actor(context);
      if (actor.kind !== 'user' || actor.principalId !== context.principalId
        || this.tenantOfProject(context.projectId) !== context.tenant) return this.denied();
      this.auth.authorize(actor, context.projectId);
      const record = this.sessions.conversationRecord(actor, context.conversationId);
      if (record.summary.projectId !== context.projectId) return this.denied();
      return success(undefined);
    } catch { return this.denied(); }
  }

  commitState(context: HostContext): HostResult<CommitState> {
    return sessionCommitState(this.sessions, context, this.actor(context), () => {
      const allowed = this.authorize(context);
      return allowed.ok ? success({ ...context, tenant: this.tenantOfProject(context.projectId)! }) : allowed;
    });
  }

  device(context: HostContext, deviceId: string): HostResult<void> {
    const allowed = this.authorize(context);
    if (!allowed.ok) return allowed;
    try { this.auth.useDevice(context.principalId, deviceId, context.projectId); return success(undefined); }
    catch { return this.denied(); }
  }

  execution(context: HostContext, record: ExecutionRecord): HostResult<void> {
    const allowed = this.authorize(context);
    if (!allowed.ok) return allowed;
    if (record.submit.projectId !== context.projectId || record.submit.conversationId !== context.conversationId) return this.denied();
    return this.device(context, record.submit.target.deviceId);
  }

  private denied(): HostResult<void> { return refusal('unauthorized', 'Access to this conversation or resource is not granted.'); }
}
