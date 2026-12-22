// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HostContext, HostResult } from '@aimo/host-api';
import { CloudError, Store } from '../src/store.js';
import { WorkingSets } from '../src/working-set.js';
import { ConversationGate, success, refusal } from '../src/host/conversation-gate.js';
import { SessionScopeService } from '../src/host/scope-service.js';
import type { ScopeReviewer } from '../src/host/scope-review.js';
import type { HostAuthority } from '../src/host/authorization.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';

export const context: HostContext = { tenant: 'tenant', projectId: 'project', principalId: 'user', conversationId: 'conversation' };
export const actor = { kind: 'user' as const, principalId: 'user', sessionId: '', csrfToken: '' };
export function value<T>(result: HostResult<T>): T { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; }
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}
export function interactionFixture(review?: ScopeReviewer) {
  const directory = mkdtempSync(join(import.meta.dirname, '.host-interaction-'));
  const store = new Store(directory, true);
  const gate = new ConversationGate();
  let granted = true;
  const authority: HostAuthority = {
    authorize: incoming => granted && Object.entries(context).every(([key, entry]) => incoming[key as keyof HostContext] === entry) ? success(undefined) : refusal('unauthorized', 'Access refused.'),
    device: incoming => authority.authorize(incoming), execution: incoming => authority.authorize(incoming),
  };
  const observed = new Set<string>(), created = new Set<string>();
  const targets = new Map<string, { kind: 'router_local'; deviceId: string }>();
  for (let i = 0; i < 8; i++) {
    const target = { kind: 'router_local' as const, deviceId: `device-${i}` };
    targets.set(targetReference(target.deviceId, targetIncarnation(target)), target);
  }
  const refs = [...targets.keys()];
  const working = new WorkingSets(store, context.conversationId, () => {});
  let reductionFailure = false;
  const sessions = {
    getWorkingSet: () => working.read(),
    updateWorkingSet: (_actor: unknown, _id: string, update: Parameters<WorkingSets['update']>[0]) => { if (reductionFailure) throw new CloudError(409, 'target_not_observed', 'conflict', 'Offline target'); return working.update(update); },
    proposeWorkingSet: (_actor: unknown, _id: string, update: Parameters<WorkingSets['propose']>[0], source?: 'user' | 'model') => working.propose(update, context.principalId, source ?? 'user'),
    decideWorkingSet: (_actor: unknown, _id: string, update: Parameters<WorkingSets['decide']>[0]) => working.decide(update, context.principalId),
  };
  let mode: 'ask' | 'yolo' = 'ask';
  const scope = new SessionScopeService(sessions as never, store, authority, gate, () => actor,
    async (_context, ref) => targets.has(ref) ? success(targets.get(ref)!) : { ok: false, error: { code: 'target_unknown', message: 'Unknown target' } },
    () => mode, (_context, ref) => created.has(ref), () => true, (_context, ref) => observed.has(ref), review);
  return { directory, store, gate, authority, working, scope, refs, observed, created, targets,
    setReductionFailure() { reductionFailure = true; },
    setMode(next: typeof mode) { mode = next; }, revoke() { granted = false; },
    close() { store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
