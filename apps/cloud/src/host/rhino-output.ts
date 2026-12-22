// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationWorkingSet, DiscoveryResult, OperationOrCode, TargetAddress } from '@aimo/contracts';
import type { ExecuteInput, HostContext, HostResult, ScopeResult } from '@aimo/host-api';
import { bindRhinoOutput, targetIdentity } from '../working-set.js';
import { CloudError } from '../store.js';
import { refusal, success } from './conversation-gate.js';
import type { ResolvedHostTarget } from './admission-service.js';

export interface RhinoOutputBinding { targetRef: string; incarnation: string; target: TargetAddress }

export async function bindScopedRhinoOutput(
  context: HostContext, resolved: ResolvedHostTarget, input: ExecuteInput, scope: ScopeResult,
  resolve: (context: HostContext, ref: string, write: boolean) => Promise<HostResult<ResolvedHostTarget>>,
  discovery?: DiscoveryResult, workingSet?: ConversationWorkingSet, write = false,
): Promise<HostResult<{ target: TargetAddress; rhinoOutput?: RhinoOutputBinding }>> {
  const metadata = resolved.target.kind === 'host_handle' ? resolved.target.metadata : resolved.target;
  if (!('targetKind' in metadata) || metadata.targetKind !== 'Grasshopper') return success({ target: resolved.target });
  const candidates = new Map<string, ResolvedHostTarget>([[input.targetRef, resolved]]);
  for (const entry of scope.entries) {
    if (candidates.has(entry.targetRef)) continue;
    const target = await resolve(context, entry.targetRef, false);
    if (target.ok) candidates.set(entry.targetRef, target.value);
  }
  const set: ConversationWorkingSet = { conversationId: context.conversationId, revision: scope.revision,
    routingMode: 'auto', updatedAt: new Date(0).toISOString(), entries: scope.entries.flatMap(entry => {
      const target = candidates.get(entry.targetRef);
      if (!target) return [];
      const original = workingSet?.entries.find(value => value.target && targetIdentity(value.target) === targetIdentity(target.target));
      return [{ entryId: entry.targetRef, target: target.target,
        role: entry.role === 'editable' ? 'edit' as const : entry.role, label: entry.targetRef,
        ...(original?.outputTarget ? { outputTarget: original.outputTarget } : {}) }];
    }) };
  const call = (input.call.kind === 'sequence'
    ? { ...input.call, steps: input.call.steps.map(step => ({ ...step, parameters: step.parameters ?? {} })), onFailure: 'Abort' }
    : input.call.kind === 'operation' ? { ...input.call, parameters: input.call.parameters ?? {} } : input.call) as OperationOrCode;
  const observed = discovery ?? { capabilities: resolved.catalog, targets: { deviceId: resolved.target.deviceId,
    completeness: 'complete', observedAt: null, targets: [...candidates.values()].map(value => ({ target: value.target, availability: 'Ready' as const, observation: { state: 'available' as const, observedAt: null }, displayName: '' })) } };
  let target: TargetAddress;
  try {
    target = bindRhinoOutput(set, resolved.target, call, observed);
    if (write) target = bindRhinoOutput(set, target, { kind: 'code', lane: 'GhCode' } as OperationOrCode, observed);
  }
  catch (error) {
    if (error instanceof CloudError) return refusal('scope_forbidden', error.error.message);
    throw error;
  }
  const bound = target.kind === 'host_handle' ? target.metadata : target;
  if (!('rhinoDocumentId' in bound) || !bound.rhinoDocumentId) return success({ target });
  const output = [...candidates].find(([, value]) => {
    const meta = value.target.kind === 'host_handle' ? value.target.metadata : value.target;
    return value.target.deviceId === target.deviceId && 'targetKind' in meta && meta.targetKind === 'Rhino'
      && meta.scope === 'RhinoDocument' && meta.hostInstanceId === bound.hostInstanceId && meta.documentId === bound.rhinoDocumentId;
  });
  if (!output) return refusal('scope_forbidden', 'The bound Rhino document is outside the accepted scope.');
  const [targetRef, candidate] = output;
  const role = scope.entries.find(entry => entry.targetRef === targetRef)?.role;
  if (!role || write && role === 'reference') return refusal('scope_forbidden', 'The accepted scope does not permit Rhino output writes.');
  const checked = await resolve(context, targetRef, write);
  if (!checked.ok) return checked;
  if (checked.value.incarnation !== candidate.incarnation || targetIdentity(checked.value.target) !== targetIdentity(candidate.target)) {
    return refusal('scope_forbidden', 'The Rhino output changed during admission.');
  }
  const address = structuredClone(candidate.target);
  if (address.kind !== 'router_local') {
    const metadata = address.kind === 'host_handle' ? address.metadata : address;
    delete metadata.displayName;
    delete metadata.targetGeneration;
  }
  return success({ target, rhinoOutput: { targetRef, incarnation: candidate.incarnation, target: address } });
}
