// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { canonicalJson } from '@aimo/contracts';
import {
  AimoCompleteInputSchema, AimoCheckpointInputSchema, DeliverableSchema, validateHostInput,
  type ArtifactRef, type ArtifactService, type CompleteInput, type CompleteResult, type Deliverable, type CheckpointInput, type CheckpointResult,
  type DeliveryService, type ExecutionReceipt, type HostContext, type HostResult, type LocalDocumentDelivery,
} from '@aimo/host-api';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ExecutionRecord } from '../records.js';
import type { CloudServices } from '../services/index.js';
import type { Store } from '../store.js';
import type { HostAuthority } from './authorization.js';
import { captureCommitFence, commitAfterAwait } from './commit-after-await.js';
import { ConversationGate, conversationKey, refusal, success } from './conversation-gate.js';
import { executionReceipt } from './execution-receipt.js';
import type { ExecutionIdentityRecord } from './execution-identity.js';
import { targetIncarnation, targetReference } from './target-refs.js';

export const deliveryArtifactKey = (ref: ArtifactRef): string => `${ref.artifactId}:${ref.version}`;
type LocalDeliverable = Extract<Deliverable, { targetRef: string }>;
type ArtifactDeliverable = Exclude<Deliverable, LocalDeliverable>;
const isLocal = (deliverable: Deliverable): deliverable is LocalDeliverable => 'targetRef' in deliverable;
const deliverableKey = (deliverable: Deliverable): string => isLocal(deliverable) ? deliverable.targetRef : deliveryArtifactKey(deliverable.artifactRef);
/** Operations that leave the open document saved at a path the device reports in discovery. */
const documentSaves: Record<LocalDeliverable['kind'], { targetKind: string; operations: string[] }> = {
  rhino_document: { targetKind: 'Rhino', operations: ['save_document', 'save_document_as'] },
  gh_document: { targetKind: 'Grasshopper', operations: ['gh_save_document', 'gh_save_document_as'] },
};
/** The selector form of a document target, so a handle, a generation or a selector of the same document compare equal. */
type DocumentAddress = Extract<TargetAddress, { kind: 'host_selector' }> & { documentId: string };
export function documentAddress(target: TargetAddress): DocumentAddress | undefined {
  if (target.kind === 'router_local') return undefined;
  const metadata = target.kind === 'host_handle' ? target.metadata : target;
  if (!('documentId' in metadata) || !metadata.documentId || !['RhinoDocument', 'GhDocument'].includes(metadata.scope)) return undefined;
  return { kind: 'host_selector', deviceId: target.deviceId, hostInstanceId: metadata.hostInstanceId, targetKind: metadata.targetKind, scope: metadata.scope, documentId: metadata.documentId } as DocumentAddress;
}
export interface DeliveryExecution {
  executionId: string;
  receipt?: ExecutionReceipt;
  target?: TargetAddress;
  operation?: string;
  /** Every step is read-only, so the document content is unchanged by this execution. */
  readOnly?: boolean;
  /** A step that may write follows a read-only step, so an image of this execution can predate its own write. */
  writesAfterRead?: boolean;
  /** Documents this execution was admitted to write besides or through its target. */
  writes?: string[];
  cancelRequested?: boolean;
  complete: boolean;
  managedOutputs: { artifactRef?: ArtifactRef; complete: boolean }[];
}
export interface DeliveryArtifact {
  artifactRef: ArtifactRef;
  sourceExecutionId?: string;
  complete: boolean;
  sha256: string;
  size: number;
  parentReadExecutionId?: string;
}
export interface DeliverySource {
  /** Server-generated static canvas artifacts have their own immutable publication proof, never a fabricated host receipt. */
  cloudPublished?(context: HostContext, ref: ArtifactRef): boolean;
  executions(context: HostContext): Promise<HostResult<DeliveryExecution[]>>;
  artifact(context: HostContext, ref: ArtifactRef): Promise<HostResult<DeliveryArtifact>>;
  evidence(context: HostContext, execution: DeliveryExecution, deliverable: ArtifactDeliverable): Promise<unknown>;
  /** The saved path of this document in its device's current discovery; undefined while unsaved, modified or unobserved. */
  savedPath(context: HostContext, target: TargetAddress): string | undefined;
  /** The number of result cards this run declared, when it declared cards. */
  declaredCards?(context: HostContext): number | undefined;
  /** Whether this run was already told about this card shortfall. */
  shortfallNoticed?(context: HostContext, key: string): boolean;
  /** Records that this run was told about this card shortfall; called inside the commit fence. */
  noteShortfall?(context: HostContext, key: string): void;
}
const imagePath = /\.(?:png|jpe?g|webp)$/i;
const saveOperations = Object.values(documentSaves).flatMap(save => save.operations);
const isSave = (execution: DeliveryExecution): boolean => saveOperations.includes(execution.operation ?? '');

export class HostDeliveryService implements DeliveryService {
  constructor(private readonly authority: HostAuthority, private readonly gate: ConversationGate, private readonly source: DeliverySource,
    private readonly writeContext?: (check: () => void) => unknown,
    private readonly verification?: (context: HostContext) => HostResult<void>) {}

  complete(context: HostContext, input: CompleteInput, commit: (delivery: CompleteResult, commitContext?: unknown) => Promise<void>): Promise<HostResult<CompleteResult>> {
    return this.gate.withAdmissionLock(context, () => this.completeInGate(context, input, commit));
  }

  async checkpointInGate(context: HostContext, raw: CheckpointInput, deliveryId: string, commit: (delivery: CheckpointResult, commitContext?: unknown) => Promise<void>): Promise<HostResult<CheckpointResult>> {
    let input: CheckpointInput;
    try { input = validateHostInput(AimoCheckpointInputSchema, raw); }
    catch { return refusal('schema_invalid', 'A checkpoint requires a stable batch identity and nonempty deliverables.'); }
    const checked = await this.completeInGate(context, { summary: input.summary, deliverables: input.deliverables },
      (delivery, guard) => commit({ deliveryId: delivery.deliveryId, status: 'partial', ...(delivery.localDocuments ? { localDocuments: delivery.localDocuments } : {}) }, guard), { deliveryId });
    return checked.ok ? success({ deliveryId: checked.value.deliveryId, status: 'partial', ...(checked.value.localDocuments ? { localDocuments: checked.value.localDocuments } : {}) }) : checked;
  }

  // Adapter for createHostServices, which already holds the shared gate and admission lock.
  async completeInGate(context: HostContext, raw: CompleteInput, commit: (delivery: CompleteResult, commitContext?: unknown) => Promise<void>, partial?: { deliveryId: string }): Promise<HostResult<CompleteResult>> {
    const fence = captureCommitFence(context, this.authority, this.gate);
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    if (!this.gate.isAdmissionLocked(context)) return refusal('scope_forbidden', 'Delivery requires the conversation admission lock.');
    let input: CompleteInput;
    try { input = validateHostInput(AimoCompleteInputSchema, raw); }
    catch { return refusal('schema_invalid', 'Invalid delivery request.'); }
    const executions = await this.source.executions(context);
    if (!executions.ok) return executions;
    const unresolved = executions.value.filter(execution => !execution.receipt || execution.receipt.outcome === 'unknown');
    if (!partial && unresolved.length) return { ok: false, error: { code: 'execution_unresolved', message: 'Resolve every execution before delivery.', executionIds: unresolved.map(execution => execution.executionId) } };
    if (!input.summary.trim()) return { ok: false, error: { code: 'output_incomplete', message: 'A delivery summary is required.' } };
    if (new Set(input.deliverables.map(deliverableKey)).size !== input.deliverables.length) return refusal('schema_invalid', 'List each deliverable once.');
    const localDocuments: LocalDocumentDelivery[] = [];
    const previews: ArtifactRef[] = [];
    for (const deliverable of input.deliverables.filter(isLocal)) {
      const save = documentSaves[deliverable.kind];
      const saved = executions.value.filter(execution => {
        const address = execution.target && documentAddress(execution.target);
        return execution.receipt?.outcome === 'succeeded' && !execution.cancelRequested && address && save.operations.includes(execution.operation ?? '')
          && address.targetKind === save.targetKind && targetReference(address.deviceId, targetIncarnation(address)) === deliverable.targetRef;
      });
      const producer = saved.at(-1);
      if (!producer) return { ok: false, error: { code: 'evidence_missing', message: 'Save the document in this conversation before delivering it; native models are not uploaded.' } };
      const address = documentAddress(producer.target!)!;
      const path = this.source.savedPath(context, address);
      if (!path) return { ok: false, error: { code: 'evidence_missing', message: 'The document must be saved and unmodified on its device at delivery.' } };
      const previewRef = await this.preview(context, executions.value, deliverable.targetRef);
      if (previewRef) previews.push(previewRef);
      localDocuments.push({ targetRef: deliverable.targetRef, deviceId: address.deviceId, documentId: address.documentId, path, receiptId: producer.receipt!.receiptId, ...(previewRef ? { previewRef } : {}) });
    }
    const artifactDeliverables = input.deliverables.filter((deliverable): deliverable is ArtifactDeliverable => !isLocal(deliverable));
    const required = new Map<string, ArtifactRef>();
    const producers = new Map<string, DeliveryExecution>();
    const cloud = new Map<string, ArtifactRef>();
    for (const deliverable of artifactDeliverables) {
      const key = deliveryArtifactKey(deliverable.artifactRef);
      const producer = executions.value.find(execution => execution.receipt?.outcome === 'succeeded'
        && execution.receipt.artifacts.some(ref => deliveryArtifactKey(ref) === key));
      if (!producer) {
        if (deliverable.kind === 'file' && this.source.cloudPublished?.(context, deliverable.artifactRef)) { cloud.set(key, deliverable.artifactRef); required.set(key, deliverable.artifactRef); continue; }
        return { ok: false, error: { code: 'artifact_unauthorized', message: 'Deliverables require a successful host receipt or a server-issued canvas publication in this run.' } };
      }
      if (!producer.complete) return { ok: false, error: { code: 'output_incomplete', message: `Execution ${producer.executionId} has incomplete outputs.` } };
      producers.set(key, producer); required.set(key, deliverable.artifactRef);
      for (const output of producer.managedOutputs) {
        if (!output.complete) return { ok: false, error: { code: 'output_incomplete', message: `Managed output of ${producer.executionId} is incomplete.` } };
        if (!output.artifactRef) continue;
        const outputKey = deliveryArtifactKey(output.artifactRef);
        if (!producer.receipt!.artifacts.some(ref => deliveryArtifactKey(ref) === outputKey)) return { ok: false, error: { code: 'artifact_unauthorized', message: 'Managed outputs must belong to the producing receipt.' } };
        producers.set(outputKey, producer); required.set(outputKey, output.artifactRef);
      }
    }
    const artifacts = new Map<string, DeliveryArtifact>();
    for (const [key, ref] of required) {
      const artifact = await this.source.artifact(context, ref);
      if (!artifact.ok) return artifact;
      if (!artifact.value.complete) return { ok: false, error: { code: 'output_incomplete', message: `Artifact ${key} is incomplete.` } };
      if (artifact.value.sourceExecutionId !== producers.get(key)?.executionId) return { ok: false, error: { code: 'artifact_unauthorized', message: 'Required output provenance differs from its receipt.' } };
      artifacts.set(key, artifact.value);
    }
    for (const deliverable of artifactDeliverables) {
      const key = deliveryArtifactKey(deliverable.artifactRef);
      const artifact = artifacts.get(key)!;
      if (cloud.has(key)) {
        if (deliverable.kind !== 'file' || deliverable.evidence.sha256 !== artifact.sha256 || deliverable.evidence.size !== artifact.size) return { ok: false, error: { code: 'evidence_missing', message: 'Canvas file evidence must match its immutable bytes.' } };
        continue;
      }
      const producer = producers.get(key)!;
      if (artifact.sourceExecutionId !== producer.executionId) return { ok: false, error: { code: 'artifact_unauthorized', message: 'Artifact provenance differs from its producing receipt.' } };
      if (deliverable.kind === 'image' || deliverable.kind === 'view') {
        if (artifact.parentReadExecutionId !== producer.executionId) return { ok: false, error: { code: 'visual_review_missing', message: 'The parent must read each visual artifact after its producing execution.' } };
        continue;
      }
      const evidence = deliverable.evidence;
      if (deliverable.kind === 'file') {
        if (evidence.sha256 !== artifact.sha256 || deliverable.evidence.size !== artifact.size) return { ok: false, error: { code: 'evidence_missing', message: 'File evidence must match its immutable bytes.' } };
      } else {
        const recorded = await this.source.evidence(context, producer, deliverable);
        try { validateHostInput(DeliverableSchema, { kind: deliverable.kind, artifactRef: deliverable.artifactRef, evidence: recorded }); }
        catch { return { ok: false, error: { code: 'evidence_missing', message: 'Structural evidence is missing from the producing receipt.' } }; }
        if (canonicalJson(recorded) !== canonicalJson(evidence) || 'sha256' in evidence && evidence.sha256 !== undefined && evidence.sha256 !== artifact.sha256) {
          return { ok: false, error: { code: 'evidence_missing', message: 'Structural evidence must match the saving receipt and artifact.' } };
        }
        if (deliverable.kind === 'gh_definition' && !producer.managedOutputs.some(output => output.artifactRef && deliveryArtifactKey(output.artifactRef) === key)) {
          return { ok: false, error: { code: 'output_incomplete', message: 'A Grasshopper definition requires its saved managed output.' } };
        }
      }
    }
    // Reauthorize the required set and the document previews immediately before handing off to the Durable commit.
    for (const ref of [...required.values(), ...previews]) {
      const current = await this.source.artifact(context, ref);
      if (!current.ok) return current;
      if (!current.value.complete) return { ok: false, error: { code: 'output_incomplete', message: 'A required artifact became unavailable.' } };
    }
    const current = this.authority.authorize(context);
    if (!current.ok) return current;
    if (context.signal?.aborted) return refusal('aborted', 'Delivery was aborted before its commit.');
    const verified = !partial ? this.verification?.(context) : undefined;
    if (verified && !verified.ok) return verified;
    // A shortfall is reported once; repeating the same delivery accepts it, so the agent decides rather than a hard gate.
    const cards = new Set([...artifactDeliverables.map(deliverable => deliverable.artifactRef), ...previews].map(deliveryArtifactKey)).size;
    const declared = this.source.declaredCards?.(context);
    const shortfall = `${cards}/${declared}`;
    if (!partial && declared !== undefined && cards < declared && this.source.shortfallNoticed && !this.source.shortfallNoticed(context, shortfall)) {
      const noted = commitAfterAwait(fence, () => this.source.noteShortfall?.(context, shortfall), { allowLocked: true });
      if (!noted.ok) return noted;
      return { ok: false, error: { code: 'output_incomplete', message: `This run declared ${declared} result card(s) but the delivery shows ${cards}. Add the artifactRef of each result capture you read (a delivered document shows its newest read capture after its last write), or repeat the same aimo_complete to deliver ${cards}.` } };
    }
    // Device access and the saved, unmodified document are rechecked here and again synchronously at the Durable commit.
    const localCurrent = () => localDocuments.every(local => {
      const producer = executions.value.find(execution => execution.receipt?.receiptId === local.receiptId)!;
      return this.source.savedPath(context, documentAddress(producer.target!)!) === local.path;
    });
    const cloudCurrent = () => [...cloud.values()].every(ref => this.source.cloudPublished?.(context, ref) === true);
    if (!cloudCurrent()) return { ok: false, error: { code: 'artifact_unauthorized', message: 'Canvas publication changed before delivery.' } };
    if (!localCurrent()) return { ok: false, error: { code: 'evidence_missing', message: 'The saved document changed before delivery.' } };
    const delivery: CompleteResult = { deliveryId: partial?.deliveryId ?? randomUUID(), status: 'delivered', ...(localDocuments.length ? { localDocuments } : {}) };
    const commitContext = this.writeContext?.(() => {
      const checked = commitAfterAwait(fence, () => undefined, { allowLocked: true });
      if (!checked.ok) throw new Error(checked.error.message);
      if (!localCurrent()) throw new Error('The saved document changed before delivery.');
      const reverified = !partial ? this.verification?.(context) : undefined;
      if (reverified && !reverified.ok) throw new Error(reverified.error.message);
      if (!cloudCurrent()) throw new Error('The canvas publication changed before delivery.');
    });
    const committed = commitAfterAwait(fence, () => commit(delivery, commitContext), { allowLocked: true });
    if (!committed.ok) return committed;
    await committed.value;
    return success(delivery);
  }

  /** The newest capture of a delivered document that the parent read and that no later write outdated; saves and read-only executions keep it current. */
  private async preview(context: HostContext, executions: DeliveryExecution[], targetRef: string): Promise<ArtifactRef | undefined> {
    const onDocument = executions.filter(execution => {
      const address = execution.target && documentAddress(execution.target);
      return address && targetReference(address.deviceId, targetIncarnation(address)) === targetRef || execution.writes?.includes(targetRef);
    });
    for (const execution of onDocument.reverse()) {
      const captured = execution.target && documentAddress(execution.target);
      if (execution.receipt?.outcome === 'succeeded' && !execution.cancelRequested && !execution.writesAfterRead
        && captured && targetReference(captured.deviceId, targetIncarnation(captured)) === targetRef) {
        for (const { artifactId, version, readPath } of [...execution.receipt.artifacts].reverse()) {
          if (!imagePath.test(readPath ?? '')) continue;
          const artifact = await this.source.artifact(context, { artifactId, version });
          if (artifact.ok && artifact.value.complete && artifact.value.sourceExecutionId === execution.executionId
            && artifact.value.parentReadExecutionId === execution.executionId) return { artifactId, version };
        }
      }
      if (!execution.readOnly && !isSave(execution)) return undefined;
    }
    return undefined;
  }
}

export function createSessionDeliverySource(options: {
  store: Pick<Store, 'get' | 'all' | 'put'>;
  authority: HostAuthority;
  sessions: Pick<CloudServices, 'getExecutionResult'> & { devices: { observed(deviceId: string): DiscoveryResult } };
  artifacts: Pick<Artifacts, 'authorize'>;
  artifactService: Pick<ArtifactService, 'authorize'>;
  actor(context: HostContext): Actor;
  structuralEvidence?: DeliverySource['evidence'];
}): DeliverySource {
  const artifact: DeliverySource['artifact'] = async (context, ref) => {
    const allowed = await options.artifactService.authorize(context, ref);
    if (!allowed.ok) return allowed;
    try {
      const metadata = options.artifacts.authorize(options.actor(context), ref);
      const read = options.store.get<{ executionId?: string }>('host_artifact_parent_read', `${conversationKey(context)}:${ref.artifactId}:${ref.version}`);
      return success({ artifactRef: ref, sourceExecutionId: metadata.sourceExecutionId, complete: metadata.availability === 'available',
        sha256: metadata.contentHash, size: metadata.size, parentReadExecutionId: read?.executionId });
    } catch { return { ok: false, error: { code: 'artifact_unauthorized', message: 'Artifact access is not granted.' } }; }
  };
  const savedPath: DeliverySource['savedPath'] = (context, target) => {
    const address = documentAddress(target);
    if (!address || !options.authority.device(context, address.deviceId).ok) return undefined;
    const incarnation = targetIncarnation(address);
    const entry = options.sessions.devices.observed(address.deviceId).targets.targets.find(entry => {
      const observed = entry.availability === 'Ready' && documentAddress(entry.target);
      return observed && targetIncarnation(observed) === incarnation;
    });
    return entry?.filePath && entry.modified === false ? entry.filePath : undefined;
  };
  return {
    artifact,
    cloudPublished(context, ref) {
      const proof = options.store.get<{ runId: string; conversationId: string; projectId: string; principalId: string; toolCallId: string; sha256: string; size: number }>('cloud_visual_publication', deliveryArtifactKey(ref));
      if (!proof || proof.projectId !== context.projectId || proof.principalId !== context.principalId || proof.conversationId !== context.conversationId || proof.runId !== options.store.get('durable_active_run', context.conversationId)) return false;
      try {
        const metadata = options.artifacts.authorize(options.actor(context), ref);
        return metadata.availability === 'available' && metadata.sourceRunId === proof.runId && !metadata.sourceExecutionId && metadata.projectId === proof.projectId && metadata.contentHash === proof.sha256 && metadata.size === proof.size;
      } catch { return false; }
    },
    async executions(context) {
      const allowed = options.authority.authorize(context);
      if (!allowed.ok) return allowed;
      const executions: DeliveryExecution[] = [];
      const links = options.store.all<ExecutionIdentityRecord>('execution_identity').filter(link => link.identity.tenant === context.tenant
        && link.identity.projectId === context.projectId && link.identity.conversationId === context.conversationId);
      const orphaned = new Set(links.filter(link => link.linkState === 'orphaned' || !options.store.get('execution', link.executionId)).map(link => link.executionId));
      for (const record of options.store.all<ExecutionRecord>('execution').filter(record => record.submit.projectId === context.projectId && record.submit.conversationId === context.conversationId)) {
        const access = options.authority.execution(context, record);
        if (!access.ok) return access;
        const result = options.sessions.getExecutionResult(options.actor(context), record.submit.executionId);
        const receipt = orphaned.has(record.submit.executionId) ? undefined : executionReceipt(record.submit.executionId, targetIncarnation(record.submit.target), result, undefined,
          ref => options.store.get<{ name: string }>('artifact', `${ref.artifactId}:${ref.version}`)?.name);
        const outputs: DeliveryExecution['managedOutputs'] = [];
        if (record.submit.managedOutput) {
          let output: ArtifactRef | undefined;
          for (const ref of receipt?.artifacts ?? []) {
            try {
              const metadata = options.artifacts.authorize(options.actor(context), ref);
              if (metadata.name === record.submit.managedOutput.name && metadata.sourceExecutionId === record.submit.executionId) { output = ref; break; }
            } catch { /* The required output remains incomplete or revoked. */ }
          }
          // Native models stay on the device: complete once its path is known — reported for a snapshot, discovered after a save-as.
          // An uploaded model from an older Connector keeps its artifact provenance; it never falls back to a local path.
          const uploaded = (receipt?.artifacts ?? []).some(ref => options.store.get<{ name: string }>('artifact', `${ref.artifactId}:${ref.version}`)?.name === record.submit.managedOutput!.name);
          const call = record.submit.operationOrCode;
          const snapshot = call?.kind === 'operation' && /export_snapshot$/.test(call.name);
          const local = !output && !uploaded && /\.(?:3dm|gh|ghx)$/i.test(record.submit.managedOutput.name) && receipt?.outcome === 'succeeded'
            && (snapshot ? typeof receipt.report.localOutputPath === 'string' && receipt.report.localOutputPath.length > 0 : !!savedPath(context, record.submit.target));
          outputs.push({ artifactRef: output, complete: (!!output || local) && result.snapshot.resultCompleteness === 'complete' });
        }
        const call = record.submit.operationOrCode;
        const steps = call?.kind === 'sequence' ? call.steps.length : 1;
        const readOnlySteps = new Set(record.readOnlySteps ?? []);
        // Images carry no step provenance: any step after the first read-only capture that may write (saves excepted) makes every image of the sequence ambiguous.
        const stepCalls = call?.kind === 'sequence' ? call.steps : [];
        const reads = stepCalls.flatMap((step, index) => readOnlySteps.has(index) ? [index] : []);
        const captureStep = reads.find(index => /capture/i.test(stepCalls[index]!.kind === 'operation' ? stepCalls[index]!.name : '')) ?? reads[0] ?? Infinity;
        const writesAfterRead = stepCalls.some((step, index) => index > captureStep && !readOnlySteps.has(index) && !(step.kind === 'operation' && saveOperations.includes(step.name)));
        // Affected documents compare by their selector form, as the delivered targetRef does.
        const writes = (options.store.get<{ affectedTargets?: { targetRef: string; target?: TargetAddress; write: boolean }[] }>('host_execution_target', record.submit.executionId)?.affectedTargets ?? [])
          .filter(target => target.write).map(target => {
            const address = target.target && documentAddress(target.target);
            return address ? targetReference(address.deviceId, targetIncarnation(address)) : target.targetRef;
          });
        executions.push({ executionId: record.submit.executionId, receipt, complete: result.snapshot.resultCompleteness === 'complete', managedOutputs: outputs,
          target: record.submit.target, ...(call?.kind === 'operation' ? { operation: call.name } : {}), ...(record.cancelRequested ? { cancelRequested: true } : {}),
          ...(readOnlySteps.size === steps ? { readOnly: true } : {}),
          ...(writesAfterRead ? { writesAfterRead: true } : {}),
          ...(writes.length ? { writes } : {}) });
      }
      for (const executionId of orphaned) if (!executions.some(execution => execution.executionId === executionId)) executions.push({ executionId, complete: false, managedOutputs: [] });
      return success(executions);
    },
    savedPath,
    declaredCards(context) {
      const runId = options.store.get<string>('durable_active_run', context.conversationId);
      const declaration = runId ? options.store.get<{ deliverable?: string; expected?: number }>('run_delivery_declaration', runId) : undefined;
      return declaration?.deliverable === 'cards' ? declaration.expected ?? 1 : undefined;
    },
    shortfallNoticed(context, key) {
      const runId = options.store.get<string>('durable_active_run', context.conversationId);
      return !runId || (options.store.get<string[]>('delivery_shortfall_notice', runId) ?? []).includes(key);
    },
    noteShortfall(context, key) {
      const runId = options.store.get<string>('durable_active_run', context.conversationId);
      if (runId) options.store.put('delivery_shortfall_notice', runId, [...new Set([...(options.store.get<string[]>('delivery_shortfall_notice', runId) ?? []), key])]);
    },
    evidence: options.structuralEvidence ?? (async (_context, execution, deliverable) => {
      const evidence = execution.receipt?.report.deliveryEvidence;
      if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return undefined;
      return (evidence as Record<string, unknown>)[deliveryArtifactKey(deliverable.artifactRef)];
    }),
  };
}
