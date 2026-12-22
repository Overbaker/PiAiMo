// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult, ScopeResult, JsonValue } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { HostAuthority } from '../host/authorization.js';
import { ConversationSnapshotService, snapshotConversationKey, type SnapshotPersistence } from '../host/snapshot-service.js';
import type { BuiltSnapshot } from '../host/snapshot.js';
import type { SnapshotDocument } from '@aimo/host-api';
import { canonicalJson } from '@aimo/contracts';
import { targetIncarnation, targetReference } from '../host/target-refs.js';
import { capabilityProfileKey, catalogHash } from '../host/catalog.js';
import { instanceCapabilityProfile, legacyInstanceCapabilityProfile } from '../host/instance-catalog.js';
import { discoverHostInstances } from '../host/instance-discovery.js';
import type { ExecutionRecord } from '../records.js';
import type { HostApi } from '@aimo/host-api';
import type { RuntimeConversations } from '@aimo/durable-host';
import { captureSessionCommitFence, commitAfterAwait, withCommitFence } from '../host/commit-after-await.js';

export const serviceActor = (context: HostContext) => ({ kind: 'user' as const, principalId: context.principalId, sessionId: '', csrfToken: '' });
export function scopeView(sessions: CloudServices, context: HostContext): ScopeResult {
  const set = sessions.getWorkingSet(serviceActor(context), context.conversationId);
  return { revision: set.revision, ...(set.decisionSource ? { decisionSource: set.decisionSource } : {}), entries: set.entries.flatMap(entry => entry.target ? [{
    targetRef: targetReference(entry.target.deviceId, targetIncarnation(entry.target)),
    role: entry.role === 'edit' ? 'editable' as const : entry.role === 'output' ? 'output' as const : 'reference' as const,
  }] : []) };
}

export function createCloudSnapshot(sessions: CloudServices, authority: HostAuthority, host: () => HostApi | undefined,
  persistence?: SnapshotPersistence) {
  const snapshot: ConversationSnapshotService = new ConversationSnapshotService(sessions.store, {
    async authorize(context, _action, target) { return target ? authority.device(context, target.deviceId) : authority.authorize(context); },
    authorizeCommit: context => authority.authorize(context),
    commitState: context => authority.commitState!(context),
    async discover(context) {
      const devices = sessions.devices.list(context.principalId, context.projectId).filter(device => authority.device(context, device.deviceId).ok);
      return discoverHostInstances(devices, sessions.devices, context.tenant);
    },
    async scope(context) { return scopeView(sessions, context); },
    async deviceOnline(context, deviceId) {
      return sessions.devices.list(context.principalId, context.projectId).some(device => device.deviceId === deviceId && device.connectionState === 'online');
    },
    async installed(_context, target) {
      const observed = sessions.devices.observed(target.deviceId);
      const exact = observed.targets.targets.find(entry => targetIncarnation(entry.target) === target.incarnation);
      if (!exact) return undefined;
      const catalog = sessions.devices.observed(target.deviceId, exact.target).capabilities;
      const device = sessions.store.get<{ device: { connectorVersion?: string } }>('device', target.deviceId)?.device;
      return { incarnation: target.incarnation, available: exact.availability === 'Ready',
        profileKey: capabilityProfileKey(instanceCapabilityProfile(exact.target, catalog, device?.connectorVersion ?? 'unknown')),
        catalogHash: catalogHash(catalog), catalogHashes: { 1: catalogHash(catalog, 1), 2: catalogHash(catalog) },
        legacyProfileKey: capabilityProfileKey(legacyInstanceCapabilityProfile(exact.target, catalog, device?.connectorVersion ?? 'unknown')) };
    },
    async receipt(context, executionId, receiptId) {
      const access = await host()?.executions.get(context, executionId);
      if (!access?.ok) return undefined;
      const item = sessions.store.get<import('../host/execution-identity.js').OutboxItem>('notification_outbox', receiptId);
      const receipt = item?.payload as import('@aimo/host-api').ExecutionReceipt | undefined;
      return item?.executionId === executionId && receipt?.receiptId === receiptId ? receipt : undefined;
    },
    async unresolved(context, refs) { const result = await host()?.executions.unresolved(context, refs); return result?.ok ? result.value : []; },
    async visible(context, execution) {
      const record = sessions.store.get<ExecutionRecord>('execution', execution.executionId);
      if (record) return record.submit.projectId === context.projectId && authority.device(context, record.submit.target.deviceId).ok;
      const observed = await snapshot.observedTargets(context);
      const target = observed.ok ? observed.value.find(target => target.targetRef === execution.targetRef) : undefined;
      return !!target && authority.device(context, target.deviceId).ok;
    },
  }, persistence);
  return snapshot;
}

/**
 * Conversations started before Durable owned the host snapshot keep it in the service store. Moves that snapshot into
 * Durable storage once, when Durable has none yet; afterwards Durable is the only copy read. Returns whether it moved one.
 */
export async function migrateLegacySnapshot(store: Pick<CloudServices['store'], 'get'>, conversations: Pick<RuntimeConversations, 'snapshot' | 'replaceSnapshot'>,
  context: HostContext): Promise<boolean> {
  if (await conversations.snapshot(context)) return false;
  const key = snapshotConversationKey(context), document = store.get<SnapshotDocument>('aimo.snapshot', key);
  const legacy = document && store.get<BuiltSnapshot>('host_snapshot_blob', canonicalJson([key, document.snapshotId]));
  if (!legacy) return false;
  await conversations.replaceSnapshot(context, legacy);
  return true;
}

export async function syncSnapshotDocuments(snapshot: ConversationSnapshotService, conversations: RuntimeConversations,
  sessions: CloudServices, context: HostContext): Promise<HostResult<void>> {
  const fence = captureSessionCommitFence(sessions, context);
  const data = await snapshot.contextData(context);
  if (!data.ok) return data;
  // The unresolved document is written only by SnapshotService.updateUnresolved, in order (contextData ran it above).
  const synced = commitAfterAwait(fence, () => withCommitFence(fence, () => conversations.sync(context, { scope: scopeView(sessions, context),
    createdTargets: JSON.parse(JSON.stringify(data.value.createdTargets)) as JsonValue })));
  if (!synced.ok) return synced;
  await synced.value;
  return { ok: true, value: undefined };
}
