// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult, ScopeResult } from '@aimo/host-api';
import type { Actor } from '../auth.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fail } from '../store.js';
import type { CloudServices } from '../services/index.js';
import type { HostAuthority } from './authorization.js';
import { ConversationGate, refusal, success } from './conversation-gate.js';
import { targetIncarnation, targetReference } from './target-refs.js';

export interface CommitState {
  context: HostContext;
  scope: ScopeResult;
  frozen: boolean;
  epoch: number;
  locked: boolean;
}
export interface CommitFence {
  context: HostContext;
  before: HostResult<CommitState>;
  read(): HostResult<CommitState>;
}
const requests = new WeakMap<HostContext, () => HostResult<CommitState>>();
const gates = new WeakMap<object, ConversationGate>();
const authorities = new WeakMap<object, HostAuthority>();
const active = new AsyncLocalStorage<CommitFence>();
export function withCommitFence<T>(fence: CommitFence, work: () => T): T { return active.run(fence, work); }
export function activeCommitCheck(options: Parameters<typeof commitAfterAwait>[2] = { allowLocked: true }): () => void {
  const fence = active.getStore();
  return () => {
    if (!fence) return;
    const checked = commitAfterAwait(fence, () => undefined, options);
    if (!checked.ok) fail(checked.error.code === 'unauthorized' ? 403 : 409, checked.error.code, 'auth', checked.error.message);
  };
}

export function sharedConversationGate(store: object): ConversationGate {
  let gate = gates.get(store);
  if (!gate) { gate = new ConversationGate(); gates.set(store, gate); }
  return gate;
}
export function registerConversationGate(store: object, gate: ConversationGate): void { gates.set(store, gate); }
export function registerCommitAuthority(store: object, authority: HostAuthority): void { authorities.set(store, authority); }
export function bindRequestCommitState(context: HostContext, read: () => HostResult<CommitState>): void { requests.set(context, read); }

export function sessionCommitState(sessions: Pick<CloudServices, 'conversationRecord'> & Partial<Pick<CloudServices, 'store' | 'getWorkingSet'>>,
  context: HostContext, actor: Actor, authorize: () => HostResult<HostContext>): HostResult<CommitState> {
  const access = authorize();
  if (!access.ok) return access;
  const db = sessions.store?.db;
  const table = db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='durable_conversations'").get();
  const frozen = !!(table && db!.prepare('SELECT frozen FROM durable_conversations WHERE conversation_id=?').get(context.conversationId)?.frozen);
  const set = frozen ? undefined : sessions.getWorkingSet?.(actor, context.conversationId);
  const scope: ScopeResult = { revision: set?.revision ?? 0, entries: (set?.entries ?? []).flatMap(entry => entry.target ? [{
    targetRef: targetReference(entry.target.deviceId, targetIncarnation(entry.target)),
    role: entry.role === 'edit' ? 'editable' as const : entry.role === 'output' ? 'output' as const : 'reference' as const,
  }] : []) };
  const gate = sessions.store && sharedConversationGate(sessions.store);
  return success({ context: access.value, scope, frozen, epoch: gate?.admissionEpoch(context) ?? 0, locked: gate?.isAdmissionLocked(context) ?? false });
}

export function captureCommitFence(context: HostContext, authority?: Pick<HostAuthority, 'authorize' | 'commitState'>, gate?: ConversationGate,
  scope?: () => HostResult<ScopeResult>): CommitFence {
  const read = (): HostResult<CommitState> => {
    let state = requests.get(context)?.() ?? authority?.commitState?.(context);
    if (!state) {
      const access = authority?.authorize(context) ?? success(undefined);
      if (!access.ok) return access;
      state = success({ context, scope: { revision: 0, entries: [] }, frozen: false, epoch: 0, locked: false });
    }
    if (!state.ok) return state;
    const currentScope = scope?.();
    if (currentScope && !currentScope.ok) return currentScope;
    return success({ ...state.value, ...(currentScope?.ok ? { scope: currentScope.value } : {}),
      ...(gate ? { epoch: gate.admissionEpoch(context), locked: gate.isAdmissionLocked(context) } : {}) });
  };
  return { context, before: read(), read };
}

export function captureSessionCommitFence(sessions: CloudServices, context: HostContext): CommitFence {
  const authority = authorities.get(sessions.store);
  if (!authority && !requests.has(context)) bindRequestCommitState(context, () => sessionCommitState(sessions, context,
    { kind: 'user', principalId: context.principalId, sessionId: '', csrfToken: '' }, () => {
      const actor = { kind: 'user' as const, principalId: context.principalId, sessionId: '', csrfToken: '' };
      sessions.auth.authorize(actor, context.projectId);
      const record = sessions.conversationRecord(actor, context.conversationId);
      return success({ ...context, projectId: record.summary.projectId });
    }));
  return captureCommitFence(context, authority, sharedConversationGate(sessions.store));
}

export function commitAfterAwait<T>(fence: CommitFence, write: () => T,
  options: { affected?: readonly { targetRef: string; write: boolean }[]; allowLocked?: boolean; scopeRevision?: number } = {}): HostResult<T> {
  if (!fence.before.ok) return fence.before;
  const current = fence.read();
  if (!current.ok) return current;
  const before = fence.before.value, state = current.value;
  for (const key of ['tenant', 'projectId', 'conversationId', 'principalId'] as const) {
    if (state.context[key] !== fence.context[key]) return refusal('unauthorized', 'Request identity or tenancy changed before commit.');
  }
  if (fence.context.signal?.aborted) return refusal('aborted', 'Request was aborted before commit.');
  if (state.frozen) return refusal('scope_forbidden', 'Conversation is frozen; the commit was refused.');
  if (state.epoch !== before.epoch || state.locked && !options.allowLocked) return refusal('scope_forbidden', 'Conversation admission epoch changed before commit.');
  if (state.scope.revision !== (options.scopeRevision ?? before.scope.revision)) return refusal('scope_forbidden', 'Accepted scope revision changed before commit.');
  const affected = options.affected ?? before.scope.entries.map(entry => ({ targetRef: entry.targetRef, write: entry.role !== 'reference' }));
  if (affected.some(effect => !state.scope.entries.some(entry => entry.targetRef === effect.targetRef && (!effect.write || entry.role !== 'reference')))) {
    return refusal('scope_forbidden', 'Current scope does not permit every affected target with its required role.');
  }
  return success(write());
}
