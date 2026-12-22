// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, workerModelRoles, ScopeEntrySchema, ArtifactRefSchema, type HostApi } from '@aimo/host-api';
import { defineExtension, defineTool, section, type Extension } from '@earendil-works/pi-durable';
import { Delegations, IdentityDoc, StatusDoc, WorkerResults, type WorkPackage } from './documents.js';
import { narrowedScope, orderedPackages } from './authority.js';
import { defaultLimits } from './limits.js';
import { createWorkerTasks, type WorkerServices } from './tasks.js';

export const manifest = { name: 'workers', version: '0.1.0', order: 30, dependsOn: ['aimo-core'] } as const;
const id = Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9._-]+$' });
const parameters = Type.Object({ packages: Type.Array(Type.Object({ id, purpose: Type.String({ minLength: 1, maxLength: 16384 }),
  scope: Type.Array(ScopeEntrySchema, { maxItems: 64 }), inputRefs: Type.Optional(Type.Array(ArtifactRefSchema, { maxItems: 64 })),
  dependsOn: Type.Optional(Type.Array(id, { maxItems: 64 })), role: Type.Optional(Type.Union(workerModelRoles.map(role => Type.Literal(role)))) }, { additionalProperties: false }), { minItems: 1, maxItems: 64 }) }, { additionalProperties: false });

export function createExtension(host: HostApi, options?: WorkerServices): Extension {
  const services: WorkerServices = options ?? {
    get waitForCapacity() { return host.workers?.waitForCapacity; },
    get limits() { return host.workers?.limits ?? defaultLimits; },
    resolve: (role, identity) => host.workers?.resolve(role, identity), runKey: identity => host.workers?.runKey(identity) ?? '',
    authorize: identity => host.workers?.authorize(identity) ?? Promise.resolve(false),
    stopDecision: (identity, state) => host.workers?.stopDecision?.(identity, state) ?? Promise.resolve('report_to_parent' as const),
    authorizeReferences: (identity, packages) => host.workers?.authorizeReferences?.(identity, packages) ?? Promise.resolve(),
  };
  const tasks = createWorkerTasks(host, services);
  const delegate = defineTool({ name: 'aimo_delegate', parameters, replay: 'safe',
    description: 'Delegate independent work packages and return the durable supervisor id immediately. Explicit dependencies fail fast. Model roles are configured; usage is recorded, never limited.',
    async execute(args, api, context) {
      const identity = await api.snapshot(IdentityDoc, api.conversationId, context);
      if (!identity?.principalId || identity.workerTaskId) throw new Error('worker_delegation_unauthorized');
      const packages: WorkPackage[] = args.packages.map(value => ({ ...value, inputRefs: value.inputRefs ?? [], dependsOn: value.dependsOn ?? [], role: value.role ?? 'workerFast' }));
      orderedPackages(packages);
      const digest = JSON.stringify(packages);
      const result = await api.commit(async tx => {
        const calls = (await tx.doc(Delegations, api.conversationId)).calls, previous = calls[api.callId];
        if (previous) { if (previous.digest !== digest) throw new Error('worker_request_conflict'); return previous.supervisorId; }
        if (!await services.authorize(identity)) throw new Error('worker_authorization_revoked');
        const scope = await host.scope.read(identity);
        if (!scope.ok) throw new Error(scope.error.message);
        for (const pack of packages) { pack.scope = narrowedScope(pack.scope, scope.value.entries); for (const ref of pack.inputRefs) { const result = await host.artifacts.authorize(identity, ref); if (!result.ok) throw new Error(result.error.message); } }
        await services.authorizeReferences?.(identity, packages);
        const models = [...new Set(packages.map(value => value.role))].map(role => { const model = services.resolve(role, identity); if (!model) throw new Error('worker_model_role_unavailable:' + role); return model; });
        const status = await tx.doc(StatusDoc, api.conversationId);
        if (['stopping', 'stopped', 'delivered'].includes(status.state)) throw new Error('worker_parent_stopped');
        const supervisorId = Number(await tx.createTask(tasks.supervisor, { identity, run: services.runKey(identity), packages, models, stopRevision: status.stopRevision }, { ownership: { kind: 'conversation' }, conversationId: api.conversationId }));
        calls[api.callId] = { supervisorId, digest };
        return supervisorId;
      }, context);
      return { output: [{ type: 'text', text: JSON.stringify({ supervisorId: String(result) }) }], details: { supervisorId: String(result) } };
    },
  });
  return defineExtension({ name: manifest.name, tools: [delegate], tasks: [tasks.worker, tasks.supervisor, tasks.dependencies], sections: [section('worker_results', async (input, context) => {
    const results = await input.read.snapshot(WorkerResults, input.conversationId, context);
    const tasks = Object.entries(results?.tasks ?? {}).slice(-16).map(([id, result]) => ({ taskId: id, supervisorId: result.supervisorId, packageId: result.packageId, state: result.state, text: result.text.slice(0, 8000), reason: result.reason, usage: result.usage }));
    // Always present, so the first worker result updates this section instead of re-sending every section.
    return JSON.stringify(tasks);
  })] });
}
export * from './documents.js';
export * from './limits.js';
export * from './authority.js';
export * from './tasks.js';

export function createSupervisorPort(host: HostApi): NonNullable<NonNullable<HostApi['workers']>['supervise']> {
  return async (transaction, input, ownerTaskId) => {
    const services: WorkerServices = { get waitForCapacity() { return host.workers?.waitForCapacity; }, get limits() { return host.workers!.limits; }, resolve: (role, identity) => host.workers!.resolve(role, identity),
      runKey: identity => host.workers!.runKey(identity), authorize: identity => host.workers!.authorize(identity),
      stopDecision: (identity, state) => host.workers!.stopDecision?.(identity, state) ?? Promise.resolve('report_to_parent'),
      authorizeReferences: (identity, packages) => host.workers!.authorizeReferences?.(identity, packages) ?? Promise.resolve() };
    if (!await services.authorize(input.identity)) throw new Error('worker_authorization_revoked');
    const scope = await host.scope.read(input.identity);
    if (!scope.ok) throw new Error(scope.error.message);
    for (const pack of input.packages) {
      pack.scope = narrowedScope(pack.scope, scope.value.entries);
      for (const ref of pack.inputRefs) { const result = await host.artifacts.authorize(input.identity, ref); if (!result.ok) throw new Error(result.error.message); }
    }
    await services.authorizeReferences?.(input.identity, input.packages);
    // Resolve against the parent run again; callers cannot supply a model outside its frozen selection.
    const models = [...new Set(input.packages.map(pack => pack.role))].map(role => {
      const model = services.resolve(role, input.identity);
      if (!model) throw new Error('worker_model_role_unavailable:' + role);
      return model;
    });
    const tx = transaction as import('@earendil-works/pi-durable').Tx;
    return Number(await tx.createTask(createWorkerTasks(host, services).supervisor, { ...input, models }, { ownership: { kind: 'task', taskId: ownerTaskId as import('@earendil-works/pi-durable').TaskId } }));
  };
}

export * from './worker-batch.js';
