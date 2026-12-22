// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ExecutionRecord } from '../records.js';
import { Store, fail, now } from '../store.js';
import { targetIdentity } from '../working-set.js';
import { verifyGhSnapshot } from './gh-snapshot-proof.js';
import { verifyRhinoSnapshotProof } from './rhino-snapshot-proof.js';
import { recordKey } from './inputs.js';

/**
 * A verified content observation of one native document. Only an authoritative, byte-verified
 * snapshot export counts (GH `gh_export_snapshot` or Rhino `export_snapshot`); lifecycle generation,
 * names and handles are never content evidence.
 */
export interface ContentObservation {
  observationId: string; projectId: string; identity: string; target: TargetAddress; generation: number;
  contentHash: string; byteLength: number; snapshotRef: ArtifactRef; executionId: string; sequence: number; observedAt: string;
  previousContentHash?: string; changed: boolean;
  /** Content changed while no ledgered write happened since the previous observation: a proven native edit. */
  externalEdit: boolean;
  /** Host writes to this document already ledgered when the observation was recorded. */
  knownWrites: string[];
}
export interface ObservationReceipt { observation: ContentObservation; affectedRuns: Array<{ workflowRunId: string; instancePaths: string[][] }> }
export type ApplyResolution = 'publish_native_as_new_version' | 'rebase_cloud_revision' | 'save_cloud_revision_as_copy';

const identityOf = (target: TargetAddress): string => targetIdentity(target);
const steps = (execution: ExecutionRecord): number => execution.submit.operationOrCode.kind === 'sequence' ? execution.submit.operationOrCode.steps.length : 1;

export class ContentBaselines {
  constructor(private readonly store: Store, private readonly artifacts: Artifacts) {}

  /** Sent executions against the document that were not proven read-only; unknown outcomes count as writes. */
  writes(projectId: string, identity: string): string[] {
    return this.store.all<ExecutionRecord>('execution').filter(value => value.sent && value.submit.projectId === projectId && identityOf(value.submit.target) === identity
      && (value.mutatesGh || value.mutatesRhino || (value.readOnlySteps?.length ?? 0) < steps(value))).map(value => value.submit.executionId);
  }

  head(projectId: string, target: TargetAddress): ContentObservation | undefined {
    const head = this.store.get<{ observationId: string }>('design_content_head', recordKey(projectId, identityOf(target)));
    return head ? this.store.require<ContentObservation>('design_content_observation', head.observationId) : undefined;
  }

  /** Current means no host write was ledgered after the observation; it is still only as recent as `observedAt`. */
  current(projectId: string, target: TargetAddress): ContentObservation | undefined {
    const head = this.head(projectId, target);
    if (!head) return undefined;
    const known = new Set([...head.knownWrites, head.executionId]);
    return this.writes(projectId, head.identity).every(value => known.has(value)) ? head : undefined;
  }

  /** Records a proven observation. Idempotent per export execution; an observation never rewrites an older one. */
  observe(actor: Actor, projectId: string, executionId: string, snapshotRef: ArtifactRef): ObservationReceipt {
    return this.store.transaction(() => {
      const prior = this.store.get<ContentObservation>('design_content_observation', executionId);
      // GH definitions and Rhino documents each have their own exact snapshot export; either is content evidence.
      const source = this.store.get<ExecutionRecord>('execution', executionId)?.submit.target;
      const rhino = (source?.kind === 'host_selector' ? source : source?.kind === 'host_handle' ? source.metadata : undefined)?.targetKind === 'Rhino';
      const proof = rhino ? verifyRhinoSnapshotProof(this.store, this.artifacts, actor, projectId, executionId, snapshotRef) : verifyGhSnapshot(this.store, this.artifacts, actor, projectId, executionId, snapshotRef);
      if (prior) {
        if (prior.projectId !== projectId || prior.snapshotRef.artifactId !== snapshotRef.artifactId || prior.snapshotRef.version !== snapshotRef.version) fail(409, 'native_observation_conflict', 'conflict', 'This export already recorded another observation.');
        return { observation: structuredClone(prior), affectedRuns: this.dependents(projectId, prior.identity) };
      }
      const identity = identityOf(proof.target), headKey = recordKey(projectId, identity);
      const head = this.head(projectId, proof.target);
      const counter = this.sequence(projectId) + 1;
      const knownWrites = this.writes(projectId, identity).filter(value => value !== executionId);
      const changed = !!head && head.contentHash !== proof.artifact.contentHash;
      const observation: ContentObservation = {
        observationId: executionId, projectId, identity, target: structuredClone(proof.target), generation: proof.generation,
        contentHash: proof.artifact.contentHash, byteLength: proof.artifact.size, snapshotRef: structuredClone(snapshotRef), executionId,
        sequence: counter, observedAt: now(), changed, ...(head ? { previousContentHash: head.contentHash } : {}),
        // Mixed intervals (our write plus a possible manual edit) cannot be attributed and are not called external.
        externalEdit: changed && knownWrites.every(value => head!.knownWrites.includes(value) || value === head!.executionId),
        knownWrites,
      };
      this.store.admit();
      this.store.put('design_content_observation', executionId, observation);
      this.store.put('design_content_sequence', projectId, { sequence: counter });
      this.store.put('design_content_head', headKey, { observationId: executionId });
      return { observation: structuredClone(observation), affectedRuns: observation.changed ? this.dependents(projectId, identity) : [] };
    });
  }

  /**
   * Required before a cloud revision is applied to a live document. Missing or out-of-date observations
   * are not treated as matching; a mismatch keeps both the native edit and the cloud revision.
   */
  checkApply(projectId: string, target: TargetAddress, expectedContentHash: string): { status: 'current'; observation: ContentObservation } {
    const head = this.head(projectId, target);
    if (!head) fail(409, 'native_baseline_required', 'conflict', 'Observe the live document content before applying a cloud revision; document generation is not content evidence.');
    const current = this.current(projectId, target);
    if (!current) fail(409, 'native_baseline_unverified', 'conflict', 'The document was written after its last content observation; observe it again before applying.', { executionId: head.executionId });
    if (current.contentHash !== expectedContentHash) {
      const resolutions: ApplyResolution[] = ['publish_native_as_new_version', 'rebase_cloud_revision', 'save_cloud_revision_as_copy'];
      fail(409, 'native_baseline_conflict', 'conflict', `Native content ${current.contentHash} differs from the expected baseline ${expectedContentHash}. Both versions are kept; choose ${resolutions.join(', ')}.`, { executionId: current.executionId, expectedContentHash, observedContentHash: current.contentHash, resolutionOptions: resolutions });
    }
    return { status: 'current', observation: structuredClone(current) };
  }

  /** Project-wide observation counter; an admitted run remembers it to detect later native edits. */
  sequence(projectId: string): number { return this.store.get<{ sequence: number }>('design_content_sequence', projectId)?.sequence ?? 0; }

  /** First proven native edit of this document observed after `sequence`. */
  externalEditSince(projectId: string, target: TargetAddress, sequence: number): ContentObservation | undefined {
    const identity = identityOf(target);
    const edit = this.store.all<ContentObservation>('design_content_observation').filter(value => value.projectId === projectId && value.identity === identity && value.sequence > sequence && value.externalEdit).sort((left, right) => left.sequence - right.sequence)[0];
    return edit ? structuredClone(edit) : undefined;
  }

  /** A prior host effect may satisfy a new run only with a recent observation taken after that write and no later write. */
  verifiedAfterWrite(projectId: string, target: TargetAddress, writeExecutionId: string, maxAgeMs = 120_000): ContentObservation | undefined {
    const current = this.current(projectId, target);
    const age = current ? Date.now() - Date.parse(current.observedAt) : Infinity;
    return current && current.knownWrites.includes(writeExecutionId) && age >= 0 && age <= maxAgeMs ? structuredClone(current) : undefined;
  }

  private dependents(projectId: string, identity: string): ObservationReceipt['affectedRuns'] {
    const runs = this.store.all<{ view: { workflowRunId: string; projectId: string }; instances: Array<{ instancePath: string[]; target: TargetAddress }> }>('design_workflow_run');
    return runs.filter(run => run.view.projectId === projectId).flatMap(run => {
      const instancePaths = run.instances.filter(instance => identityOf(instance.target) === identity).map(instance => structuredClone(instance.instancePath));
      return instancePaths.length ? [{ workflowRunId: run.view.workflowRunId, instancePaths }] : [];
    });
  }
}
