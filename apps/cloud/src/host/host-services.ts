// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi, HostContext, HostEnvironment, HostResult } from '@aimo/host-api';
import type { HostAuthority } from './authorization.js';
import { cloudRefusal } from './cloud-refusal.js';
import { ConversationGate, refusal } from './conversation-gate.js';

export function createHostServices<TEnvironment extends HostEnvironment>(
  delegates: HostApi<TEnvironment>, authority: HostAuthority, gate: ConversationGate,
): HostApi<TEnvironment> {
  const call = async <T>(context: HostContext, resourceKind: string, work: () => Promise<HostResult<T>>): Promise<HostResult<T>> => {
    const invoke = async (): Promise<HostResult<T>> => {
      const allowed = authority.authorize(context);
      if (!allowed.ok) return allowed;
      if (context.signal?.aborted) return refusal<T>('aborted', 'The call was aborted.');
      return work();
    };
    try { return await (authority.request ? authority.request(invoke) : invoke()); }
    catch (error) {
      const result = cloudRefusal(error, resourceKind);
      if (result) return result;
      throw error;
    }
  };
  return {
    ...(delegates.localAgents ? {localAgents: {
      action: (context:HostContext, identity:import('@aimo/host-api').CallIdentity, input:Parameters<NonNullable<HostApi['localAgents']>['action']>[2]) => call(context,'local-agent',()=>delegates.localAgents!.action(context,identity,input)),
      mcp: (context:HostContext, identity:import('@aimo/host-api').CallIdentity, input:Parameters<NonNullable<HostApi['localAgents']>['mcp']>[2]) => call(context,'mcp',()=>delegates.localAgents!.mcp(context,identity,input)),
    }} : {}),
    admission: {
      prepare: (context, identity, input) => call(context, 'admission', () => delegates.admission.prepare(context, identity, input)),
      admit: (context, intent) => call(context, 'admission', () => delegates.admission.admit(context, intent)),
    },
    executions: {
      status: (context, ids) => call(context, 'executions', () => delegates.executions.status(context, ids)),
      wait: (context, ids, mode) => call(context, 'executions', () => delegates.executions.wait(context, ids, mode)),
      reconcile: (context, ids) => call(context, 'executions', () => delegates.executions.reconcile(context, ids)),
      cancel: (context, ids) => call(context, 'executions', () => delegates.executions.cancel(context, ids)),
      get: (context, id) => call(context, 'executions', () => delegates.executions.get(context, id)),
      byIdentity: (context, key) => call(context, 'executions', () => delegates.executions.byIdentity(context, key)),
      unresolved: (context, refs) => call(context, 'executions', () => delegates.executions.unresolved(context, refs)),
      pendingLinks: context => call(context, 'executions', () => delegates.executions.pendingLinks(context)),
      markLinked: (context, id) => call(context, 'executions', () => delegates.executions.markLinked(context, id)),
      acknowledgeReceipt: (context, id, revision) => call(context, 'executions', () => delegates.executions.acknowledgeReceipt(context, id, revision)),
    },
    artifacts: {
      read: (context, input) => call(context, 'artifacts', () => delegates.artifacts.read(context, input)),
      authorize: (context, ref) => call(context, 'artifacts', () => delegates.artifacts.authorize(context, ref)),
      store: (context, input) => call(context, 'artifacts', () => delegates.artifacts.store(context, input)),
    },
    snapshot: {
      build: context => call(context, 'snapshot', () => delegates.snapshot.build(context)),
      read: context => call(context, 'snapshot', () => delegates.snapshot.read(context)),
      refresh: (context, input) => call(context, 'snapshot', () => delegates.snapshot.refresh(context, input)),
      pages: (context, snapshotId) => call(context, 'snapshot', () => delegates.snapshot.pages(context, snapshotId)),
    },
    scope: {
      read: context => call(context, 'scope', () => delegates.scope.read(context)),
      propose: (context, input) => call(context, 'scope', () => delegates.scope.propose(context, input)),
      apply: (context, input) => call(context, 'scope', () => delegates.scope.apply(context, input)),
    },
    questions: {
      ask: (context, input, bindings) => call(context, 'questions', () => delegates.questions.ask(context, input, bindings)),
      answer: (context, input) => gate.run(context, () => call(context, 'questions', () => delegates.questions.answer(context, input))),
    },
    delivery: {
      ...(delegates.delivery.checkpoint ? { checkpoint: (context: HostContext, input: import('@aimo/host-api').CheckpointInput, commit: Parameters<NonNullable<HostApi['delivery']['checkpoint']>>[2]) => gate.withAdmissionLock(context,
        () => call(context, 'delivery', () => delegates.delivery.checkpoint!(context, input, commit))) } : {}),
      complete: (context, input, commit) => gate.withAdmissionLock(context,
        () => call(context, 'delivery', () => delegates.delivery.complete(context, input, commit))),
    },
    environment: context => call(context, 'environment', () => delegates.environment(context)),
    progress: {
      subscribe: (context, ids, callback) => call(context, 'progress', () => delegates.progress.subscribe(context, ids, callback)),
    },
  };
}
