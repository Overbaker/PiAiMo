// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { assertSchema, type CapabilityCatalog, type ConversationWorkingSet, type DiscoveryResult, type TargetAddress } from '@aimo/contracts';
import {
  AimoExecuteInputSchema, validateHostInput,
  type AdmissionService, type CallIdentity, type ExecuteInput, type ExecuteResult,
  type ExecutionIntent, type ExecutionReceipt, type HostContext, type HostResult,
  type ScopeResult, type OperationCatalogBinding,
} from '@aimo/host-api';
import { findExecutionOperation, closeOperationNames } from '../execution-tools.js';
import { cloudRefusal } from './cloud-refusal.js';
import { CloudError } from '../store.js';
import type { HostAuthority } from './authorization.js';
import { ConversationGate, refusal, success } from './conversation-gate.js';
import { commandDigest, identityKey, normalizeCommand, ExecutionIdentityLedger, type ExecutionCommand } from './execution-identity.js';
import { affectedScopePermits, affectedTargetMatches, opaqueInstanceTargetsMatch, requiresInstanceAuthority, resolveAffectedTargets, type AffectedTarget } from './affected-targets.js';
import { ExecutionLinkReconciler, type AdmissionBoundary } from './link-reconciler.js';
import { saveDestinationsMatch, type SaveDestination } from './save-destinations.js';
import { bindManagedOutput } from './managed-output.js';
import { codeTargetError } from './code-target.js';
import { requiresSnapshotGeneration } from './operation-guidance.js';
import { catalogHash } from './catalog.js';
import { captureCommitFence, commitAfterAwait, withCommitFence } from './commit-after-await.js';

export interface ResolvedHostTarget { target: TargetAddress; incarnation: string; catalog: CapabilityCatalog; generation?: number | null }
function matchesCatalog(binding: OperationCatalogBinding, input: ExecuteInput, target: ResolvedHostTarget): boolean {
  if (input.call.kind !== 'operation' || ![1, 2].includes(binding.hashSchemaVersion ?? 1) || catalogHash(target.catalog, binding.hashSchemaVersion ?? 1) !== binding.catalogHash) return false;
  const operation = findExecutionOperation(target.catalog, target.target, input.call.name, input.call.version);
  return !!operation && `${operation.source}/${operation.targetKind}/${operation.scope}/${operation.name}@${operation.version}` === binding.operationId;
}
const catalogReload = (message: string): HostResult<never> => ({ ok: false, error: { code: 'catalog_reload_required', message } });
export interface AdmissionDependencies {
  admissionOpen?(context: HostContext): Promise<boolean>;
  target(context: HostContext, targetRef: string, write: boolean): Promise<HostResult<ResolvedHostTarget>>;
  discovery?(target: TargetAddress): DiscoveryResult;
  workingSet?(context: HostContext): ConversationWorkingSet;
  commitIntent(context: HostContext, intent: ExecutionIntent): Promise<void>;
  scope(context: HostContext): Promise<HostResult<ScopeResult>>;
  scopeCurrent?(context: HostContext): HostResult<ScopeResult>;
  receipt(context: HostContext, receiptId: string, targetRef: string, incarnation: string): Promise<ExecutionReceipt | undefined>;
  code(context: HostContext, path: string): Promise<string>;
  createExecution(context: HostContext, intent: ExecutionIntent, target: ResolvedHostTarget, source?: string): string;
  crash?: (boundary: AdmissionBoundary) => void;
}

export class HostAdmissionService implements AdmissionService {
  constructor(
    private readonly authority: HostAuthority,
    private readonly gate: ConversationGate,
    private readonly ledger: ExecutionIdentityLedger,
    private readonly links: ExecutionLinkReconciler,
    private readonly dependencies: AdmissionDependencies,
  ) {}

  async prepare(context: HostContext, identity: CallIdentity, input: ExecuteInput, catalogBinding?: OperationCatalogBinding): Promise<HostResult<ExecutionIntent>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    if (this.gate.isAdmissionLocked(context)) return refusal('scope_forbidden', 'Conversation admission is locked.');
    if (context.signal?.aborted) return refusal('aborted', 'The call was aborted before admission.');
    try {
      const prepared = await this.normalize(context, identity, input, catalogBinding);
      return prepared.ok ? success(prepared.value.intent) : prepared;
    } catch (error) { return cloudRefusal(error, 'execution admission') ?? refusal('schema_invalid', error instanceof Error ? error.message : 'Invalid command.'); }
  }

  async admit(context: HostContext, intent: ExecutionIntent): Promise<HostResult<ExecuteResult>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    if (this.gate.isAdmissionLocked(context)) return refusal('scope_forbidden', 'Conversation admission is locked.');
    const epoch = this.gate.admissionEpoch(context);
    const fence = captureCommitFence(context, this.authority, this.gate,
      this.dependencies.scopeCurrent && (() => this.dependencies.scopeCurrent!(context)));
    return this.gate.run(context, async () => {
      if (!this.gate.canAdmit(context, epoch)) return refusal('scope_forbidden', 'Conversation admission was fenced by delivery.');
      if (this.dependencies.admissionOpen && !await this.dependencies.admissionOpen(context)) return refusal('scope_forbidden', 'Conversation is stopped or delivered; submit a user input before admitting executions.');
      const current = this.authority.authorize(context);
      if (!current.ok) return current;
      if (context.signal?.aborted) return refusal('aborted', 'The call was aborted before admission.');
      let prepared: Awaited<ReturnType<HostAdmissionService['normalize']>>;
      try { prepared = await this.normalize(context, intent.identity, intent.input, intent.catalogBinding); }
      catch (error) { return cloudRefusal(error, 'execution admission') ?? refusal('schema_invalid', error instanceof Error ? error.message : 'Invalid command.'); }
      if (!prepared.ok) return prepared;
      const { intent: verified, target, source } = prepared.value;
      if (verified.identityKey !== intent.identityKey || verified.commandDigest !== intent.commandDigest
        || commandDigest(intent.normalizedCommand as unknown as ReturnType<typeof normalizeCommand>) !== verified.commandDigest) {
        return { ok: false, error: { code: 'identity_conflict', message: 'The prepared command or call identity has changed.' } };
      }
      const finalAuthorization = this.authority.device(context, target.target.deviceId);
      if (!finalAuthorization.ok) return finalAuthorization;
      const scope = await this.dependencies.scope(context);
      if (!scope.ok) return scope;
      if (!affectedScopePermits(scope.value, prepared.value.affectedTargets)) return refusal('scope_forbidden', 'The accepted scope does not permit every affected target.');
      const ready = this.authority.device(context, target.target.deviceId);
      if (!ready.ok) return ready;
      if (context.signal?.aborted) return refusal('aborted', 'The call was aborted before admission.');
      let ledgerAdmitted = false;
      try {
        await withCommitFence(fence, () => this.dependencies.commitIntent(context, verified));
        for (const effect of prepared.value.affectedTargets) {
          const installed = await this.dependencies.target(context, effect.targetRef, effect.write);
          if (installed.ok && effect.targetRef === verified.input.targetRef && verified.catalogBinding
            && !matchesCatalog(verified.catalogBinding, verified.input, installed.value)) return catalogReload('The selected catalog changed before execution allocation.');
          if (installed.ok && effect.targetRef === verified.input.targetRef && verified.input.call.kind === 'code') {
            const error = codeTargetError(verified.input.call, installed.value);
            if (error) return refusal('schema_invalid', error);
          }
          if (!installed.ok || !affectedTargetMatches(effect, installed.value)) return refusal('scope_forbidden', 'An affected target changed before execution allocation.');
        }
        const finalScope = await this.dependencies.scope(context);
        if (!finalScope.ok) return finalScope;
        if (!affectedScopePermits(finalScope.value, prepared.value.affectedTargets)
          || prepared.value.affectedTargets.some(effect => !this.authority.device(context, effect.target.deviceId).ok)) return refusal('scope_forbidden', 'Authority changed before execution allocation.');
        const stillAuthorized = this.authority.device(context, target.target.deviceId);
        if (!stillAuthorized.ok) return stillAuthorized;
        if (!saveDestinationsMatch(prepared.value.saveDestinations,
          target.target, this.dependencies.discovery?.(target.target), prepared.value.affectedTargets)) {
          return refusal('scope_forbidden', 'A save/export destination changed before execution allocation.');
        }
        if (!opaqueInstanceTargetsMatch(verified.input, target.target, this.dependencies.discovery?.(target.target), prepared.value.affectedTargets, target.catalog)) {
          return refusal('scope_forbidden', 'The host-instance document set changed before execution allocation. Re-admit with the current scope.');
        }
        if (context.signal?.aborted) return refusal('aborted', 'The call was aborted before admission.');
        const committed = commitAfterAwait(fence, () => this.ledger.admit({ tenant: context.tenant, projectId: context.projectId,
          conversationId: context.conversationId, taskId: verified.identity.taskId, callId: verified.identity.callId },
        verified.commandDigest, () => this.dependencies.createExecution(context, verified, target, source)), { affected: prepared.value.affectedTargets });
        if (!committed.ok) return committed;
        const admitted = committed.value;
        ledgerAdmitted = true;
        this.dependencies.crash?.('after_admission');
        await this.links.link(admitted.executionId, this.dependencies.crash);
        return success({ executionId: admitted.executionId, status: admitted.status === 'new' ? 'admitted' : 'existing',
          targetRef: verified.input.targetRef, identityKey: verified.identityKey });
      } catch (error) {
        if (error instanceof CloudError && ['identity_conflict', 'execution_orphaned'].includes(error.error.code) || (error as { code?: string })?.code === 'identity_conflict') {
          return { ok: false, error: { code: 'identity_conflict', message: error instanceof Error ? error.message : String(error) } };
        }
        if (ledgerAdmitted) this.ledger.blockAdmission();
        const result = cloudRefusal(error, 'execution admission');
        if (result) return result;
        throw error;
      }
    });
  }

  private async normalize(context: HostContext, identity: CallIdentity, raw: ExecuteInput, catalogBinding?: OperationCatalogBinding): Promise<HostResult<{
    intent: ExecutionIntent; target: ResolvedHostTarget; source?: string; affectedTargets: AffectedTarget[]; saveDestinations: SaveDestination[];
  }>> {
    if (!identity.taskId || !identity.callId || Object.keys(identity).some(key => !['taskId', 'callId'].includes(key))) {
      return refusal('schema_invalid', 'Call identity must contain only taskId and callId.');
    }
    const input = validateHostInput<ExecuteInput>(AimoExecuteInputSchema, raw);
    if (input.call.kind === 'operation') input.call.parameters ??= {};
    if (input.call.kind === 'sequence') for (const step of input.call.steps) step.parameters ??= {};
    let target = await this.dependencies.target(context, input.targetRef, false);
    if (!target.ok) return target;
    if (catalogBinding && !matchesCatalog(catalogBinding, input, target.value)) return catalogReload('The selected catalog changed; search the committed catalog again.');
    const output = bindManagedOutput(input, target.value.target);
    if (!output.ok) return output;
    const authorization = this.authority.device(context, target.value.target.deviceId);
    if (!authorization.ok) return authorization;
    const scope = await this.dependencies.scope(context);
    if (!scope.ok) return scope;
    const role = scope.value.entries.find(entry => entry.targetRef === input.targetRef)?.role;
    if (!role && !requiresInstanceAuthority(input, target.value)) return refusal('scope_forbidden', 'The target is outside the accepted scope.');
    const steps = input.call.kind === 'sequence' ? input.call.steps : [input.call];
    let write = false;
    let snapshotGeneration = false;
    for (const step of steps) {
      if (step.kind === 'code') {
        const error = codeTargetError(step, target.value);
        if (error) return refusal('schema_invalid', error);
        write = true;
      } else {
        const operation = findExecutionOperation(target.value.catalog, target.value.target, step.name, step.version);
        if (!operation) return { ok: false, error: { code: 'operation_unknown', message: `Operation ${step.name}@${step.version} is not installed for this target.`,
          closeNames: (closeOperationNames([step.name], target.value.catalog.operations.map(item => item.name))[step.name] ?? []) as [string?, string?, string?] } };
        assertSchema(operation.parameterSchema, step.parameters ?? {});
        write ||= operation.mutability !== 'read_only';
        snapshotGeneration ||= requiresSnapshotGeneration(operation);
      }
    }
    if (write && role === 'reference' && !requiresInstanceAuthority(input, target.value)) return refusal('scope_forbidden', 'The target is read-only in the accepted scope.');
    if (write || snapshotGeneration) {
      const call = input.call;
      target = await this.dependencies.target(context, input.targetRef, write);
      if (!target.ok) return target;
      if (catalogBinding && !matchesCatalog(catalogBinding, input, target.value)) return catalogReload('The selected catalog changed during target resolution.');
      if (call.kind === 'code') {
        const error = codeTargetError(call, target.value);
        if (error) return refusal('schema_invalid', error);
      }
      // Rhino runs one write per document at a time, so a write needs no caller-chosen generation. A cited predecessor
      // receipt still pins its generation; otherwise the execution takes the latest known one when it is created.
      if (call.afterReceipt !== undefined && call.expectedGeneration === undefined) {
        const receipt = await this.dependencies.receipt(context, call.afterReceipt, input.targetRef, target.value.incarnation);
        if (receipt?.outcome === 'succeeded' && receipt.generation !== undefined) call.expectedGeneration = receipt.generation;
      }
    }
    const bound = await resolveAffectedTargets(context, input, target.value, scope.value, this.authority, this.dependencies);
    if (!bound.ok) return bound;
    const boundTarget = { ...target.value, target: bound.value.target };
    const source = input.call.kind === 'code' ? ('source' in input.call ? input.call.source : await this.dependencies.code(context, input.call.path)) : undefined;
    const command: ExecutionCommand = input.call.kind === 'code' ? { targetRef: input.targetRef, call: {
      kind: 'code', lane: input.call.lane, description: input.call.description,
      codeSha256: 'sha256:' + createHash('sha256').update(source!).digest('hex'),
      ...(input.call.codeArtifactRef ? { codeArtifactRef: input.call.codeArtifactRef } : {}),
      ...(input.call.supportFiles?.length ? { supportFiles: input.call.supportFiles.map(file => ({ path: file.path, ...(file.artifactRef ? { artifactRef: file.artifactRef } : {}), sha256: 'sha256:' + createHash('sha256').update(file.source).digest('hex') })) } : {}),
      expectedGeneration: input.call.expectedGeneration, afterReceipt: input.call.afterReceipt,
    }, ...(input.inputBindings?.length ? { inputBindings: input.inputBindings } : {}) } : input as ExecutionCommand;
    const normalized = normalizeCommand({ ...command, affectedTargets: bound.value.affectedTargets, saveDestinations: bound.value.saveDestinations, ...(bound.value.rhinoOutput ? { rhinoOutput: bound.value.rhinoOutput } : {}) });
    const key = identityKey({ tenant: context.tenant, projectId: context.projectId, conversationId: context.conversationId,
      taskId: identity.taskId, callId: identity.callId });
    return success({ intent: { ...(catalogBinding ? { catalogBinding: structuredClone(catalogBinding) } : {}), input: structuredClone(raw), identity: { taskId: identity.taskId, callId: identity.callId },
      normalizedCommand: JSON.parse(JSON.stringify(normalized)), identityKey: key, commandDigest: commandDigest(normalized) }, target: boundTarget, source, affectedTargets: bound.value.affectedTargets, saveDestinations: bound.value.saveDestinations });
  }
}
