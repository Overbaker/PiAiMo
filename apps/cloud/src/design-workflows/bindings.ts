// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { DesignDocumentRole, DesignLiveBinding, DesignBindingFreeze, DesignBindingSnapshot, DiscoveryResult, TargetAddress, WorkingSetEntry } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { AiMoSessionService } from '../sessions.js';
import type { ConversationRecord } from '../records.js';
import { targetIdentity } from '../working-set.js';
import { fail, id, now } from '../store.js';
import { recordKey, stableIdentity } from './inputs.js';
import type { CompiledWorkflow } from './compile.js';

export type RoleSelection = DesignBindingFreeze['selections'][number];
export type FrozenBindings = DesignBindingSnapshot;
const roleKey = (path: string[], roleId: string): string => JSON.stringify([path, roleId]);
const metadata = (target: TargetAddress) => target.kind === 'router_local' ? undefined : target.kind === 'host_handle' ? target.metadata : target;
const permits = (entry: WorkingSetEntry, role: DesignDocumentRole): boolean => !!entry.target && entry.role !== 'reference' && (role.use === 'read' || entry.role === 'edit' || entry.role === 'output');

/** Binding preparation is an authorized snapshot, never an extra source of execution permission. */
export class WorkflowBindings {
  constructor(private readonly service: AiMoSessionService) {}

  async freeze(actor: Actor, snapshotId: string, conversationId: string, expectedRevision: number, selections: RoleSelection[], clientRequestId: string): Promise<FrozenBindings> {
    assertContract('DesignBindingFreeze', { conversationId, expectedWorkingSetRevision: expectedRevision, selections, clientRequestId });
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user session is required.');
    [snapshotId, conversationId, clientRequestId].forEach(stableIdentity);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !Array.isArray(selections) || selections.length > 128) fail(400, 'workflow_binding_invalid', 'validation', 'Invalid binding revision or selection count.');
    const stored = this.service.store.require<{ projectId: string; snapshotHash: string; compiled: CompiledWorkflow }>('design_workflow_compiled', snapshotId);
    this.service.project(actor, stored.projectId);
    const conversation = this.service.store.require<ConversationRecord>('conversation', conversationId);
    if (conversation.summary.projectId !== stored.projectId) fail(403, 'workflow_binding_forbidden', 'auth', 'Discussion and workflow belong to different projects.');
    const requestKey = recordKey(snapshotId, conversationId, actor.principalId, clientRequestId);
    const identity = canonicalJson({ expectedRevision, selections, snapshotHash: stored.snapshotHash });
    const receipt = this.service.store.get<{ identity: string; value: FrozenBindings }>('design_binding_receipt', requestKey);
    if (receipt) {
      if (receipt.identity !== identity) fail(409, 'workflow_binding_conflict', 'conflict', 'Request identity already froze different bindings.');
      return structuredClone(receipt.value);
    }
    const roles = stored.compiled.documentRoles ?? [];
    if (roles.length > 128) fail(400, 'workflow_binding_limit', 'validation', 'This execution exceeds the supported document-role limit.');
    const choices = new Map<string, string>();
    for (const choice of selections) {
      if (!Array.isArray(choice.instancePath) || choice.instancePath.length > 16) fail(400, 'workflow_binding_invalid', 'validation', 'Invalid workflow instance path.');
      [...choice.instancePath, choice.roleId, choice.entryId].forEach(stableIdentity);
      const key = roleKey(choice.instancePath, choice.roleId);
      if (choices.has(key) || !roles.some(value => roleKey(value.instancePath, value.role.roleId) === key)) fail(400, 'workflow_binding_invalid', 'validation', 'Duplicate or unknown document role.');
      choices.set(key, choice.entryId);
    }
    const scope = this.service.getWorkingSet(actor, conversationId);
    if (scope.revision !== expectedRevision) fail(409, 'working_set_stale', 'conflict', 'Working set changed before binding.');
    const devices = this.service.devices.list(actor.principalId, stored.projectId);
    const pending = new Map<string, Promise<DiscoveryResult>>();
    const bindings: DesignLiveBinding[] = [];
    for (const { instancePath, role } of roles) {
      const entryId = choices.get(roleKey(instancePath, role.roleId));
      const candidates = scope.entries.filter(entry => {
        if (!permits(entry, role) || entryId && entry.entryId !== entryId) return false;
        const target = metadata(entry.target!);
        return target?.targetKind === role.targetKind && target.scope === role.scope;
      });
      // Structured location: the role and the workflow scope (subworkflow instance path) that declares it.
      const at = { roleId: role.roleId, scopePath: [...instancePath] };
      if (candidates.length !== 1) fail(409, candidates.length ? 'workflow_binding_ambiguous' : 'workflow_binding_required', 'conflict', 'Select one authorized document for role ' + role.title + '.', at);
      const entry = candidates[0]!, target = entry.target!;
      if (target.kind === 'host_handle') fail(409, 'workflow_handle_refresh_required', 'conflict', 'Refresh this document selection before freezing its native handle.', at);
      const device = devices.find(value => value.deviceId === target.deviceId);
      if (!device || device.connectionState !== 'online' || !device.connectionEpoch) fail(409, 'workflow_device_unavailable', 'transport', 'The selected document device is not connected and authorized.', at);
      const key = targetIdentity(target);
      if (!pending.has(key)) pending.set(key, this.service.devices.discover(target.deviceId, target));
      const discovered = assertContract<DiscoveryResult>('DiscoveryResult', await pending.get(key)!);
      if (discovered.targets.deviceId !== target.deviceId || discovered.capabilities.deviceId !== target.deviceId) fail(409, 'workflow_observation_mismatch', 'conflict', 'Discovery belongs to another device.');
      const observedAt = discovered.targets.observedAt, time = observedAt ? Date.parse(observedAt) : NaN;
      if (!Number.isFinite(time) || Date.now() - time > 120000 || time > Date.now() + 5000) fail(409, 'workflow_observation_stale', 'conflict', 'Document observation is not current.');
      const matches = discovered.targets.targets.filter(value => value.availability === 'Ready' && targetIdentity(value.target) === key);
      if (matches.length !== 1) fail(409, 'workflow_document_unavailable', 'conflict', 'Exact document identity is unavailable or ambiguous.');
      const current = matches[0]!.target, selectedGeneration = metadata(target)?.targetGeneration;
      if (selectedGeneration !== undefined && selectedGeneration !== metadata(current)?.targetGeneration) fail(409, 'workflow_target_stale', 'conflict', 'Document generation changed; refresh the selection.');
      if (role.requiredOperations.length) {
        const catalogTime = discovered.capabilities.observedAt ? Date.parse(discovered.capabilities.observedAt) : NaN;
        if (!Number.isFinite(catalogTime) || Date.now() - catalogTime > 120000 || catalogTime > Date.now() + 5000 || discovered.capabilities.hostStatus !== 'Ready' || discovered.capabilities.routerStatus !== 'Ready') fail(409, 'workflow_capability_unavailable', 'capability', 'Required capabilities have no current ready observation.');
      }
      for (const required of role.requiredOperations) {
        const found = discovered.capabilities.operations.find(value => value.name === required.name && value.version === required.version && value.source === 'host' && value.scope === role.scope && (value.targetKind === role.targetKind || value.targetKind === 'Any'));
        if (!found || role.use === 'read' && found.mutability !== 'read_only') fail(409, 'workflow_capability_unavailable', 'capability', 'Document does not advertise the required exact operation and effects.');
      }
      bindings.push(assertContract<DesignLiveBinding>('DesignLiveBinding', { instancePath, roleId: role.roleId, entryId: entry.entryId, target: current, workingSetRevision: expectedRevision, connectionEpoch: device.connectionEpoch, observedAt, catalogHash: discovered.capabilities.catalogHash }));
    }
    const value: FrozenBindings = { bindingId: id(), snapshotId, projectId: stored.projectId, conversationId, principalId: actor.principalId, workingSetRevision: expectedRevision, bindings, createdAt: now() };
    return this.service.store.transaction(() => {
      this.assertCurrent(actor, value);
      const old = this.service.store.get<{ identity: string; value: FrozenBindings }>('design_binding_receipt', requestKey);
      if (old) { if (old.identity !== identity) fail(409, 'workflow_binding_conflict', 'conflict', 'Concurrent request used different bindings.'); return structuredClone(old.value); }
      this.service.store.admit();
      this.service.store.put('design_binding_snapshot', value.bindingId, value);
      this.service.store.put('design_binding_receipt', requestKey, { identity, value });
      return structuredClone(value);
    });
  }

  assertCurrent(actor: Actor, value: FrozenBindings): void {
    if (actor.kind !== 'user' || value.principalId !== actor.principalId) fail(403, 'workflow_binding_forbidden', 'auth', 'Binding belongs to another user.');
    this.service.project(actor, value.projectId);
    const scope = this.service.getWorkingSet(actor, value.conversationId);
    if (scope.revision !== value.workingSetRevision) fail(409, 'working_set_stale', 'conflict', 'The frozen working set is no longer current.');
    const devices = this.service.devices.list(actor.principalId, value.projectId);
    for (const binding of value.bindings) {
      const entry = scope.entries.find(candidate => candidate.entryId === binding.entryId);
      if (!entry?.target || entry.role === 'reference' || targetIdentity(entry.target) !== targetIdentity(binding.target)) fail(409, 'workflow_binding_stale', 'conflict', 'Document authorization changed.');
      const device = devices.find(candidate => candidate.deviceId === binding.target.deviceId);
      if (!device || device.connectionState !== 'online' || device.connectionEpoch !== binding.connectionEpoch) fail(409, 'workflow_connection_changed', 'conflict', 'Device disconnected, reconnected or lost authorization during binding.');
    }
  }
}
