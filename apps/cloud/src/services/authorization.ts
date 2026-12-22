// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CloudServices } from './index.js';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, ExecutionResult, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ExecutionRecord, InputAnswerRecord, RunRecord } from '../records.js';
import { fail } from '../store.js';
import { continuationChain } from '../continuation-evidence.js';
import { isWorkerCall } from '../subagents/worker-host-tools.js';

export class ResourceAuthorizationService {
  constructor(private readonly services: CloudServices) {}
  validateTarget(actor: Actor, projectId: string, target: TargetAddress): void {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'A user must select the device.');
    const device = this.services.auth.useDevice(actor.principalId, target.deviceId, projectId);
    if (target.kind === 'router_local') return;
    const output = target.kind === 'host_handle' ? target.metadata : target;
    if (output.targetKind === 'Grasshopper' && output.rhinoDocumentId) this.services.validateTarget(actor, projectId, this.services.observedDocumentTarget(target.deviceId, output.hostInstanceId, 'Rhino', output.rhinoDocumentId));
    const observations = this.services.devices.observed(target.deviceId).targets.targets;
    if (target.kind === 'host_selector') {
      const identity = (value: TargetAddress) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'displayName' && key !== 'rhinoDocumentId'));
      const known = device.connectionState === 'online' && observations.some(value => value.availability === 'Ready' && canonicalJson(identity(value.target)) === canonicalJson(identity(target)));
      if (!known) fail(409, 'target_not_observed', 'conflict', 'Select a target from current authenticated device discovery.');
      return;
    }
    if (device.connectionState !== 'online') fail(409, 'target_not_observed', 'conflict', 'A recorded handle requires a currently connected device and observed host.');
    const metadataOf = (address: TargetAddress) => address.kind === 'host_handle' ? address.metadata : address.kind === 'host_selector' ? address : undefined;
    const selectorKey = (address: TargetAddress): string | undefined => {
      const metadata = metadataOf(address); if (!metadata) return undefined;
      return canonicalJson({ hostInstanceId: metadata.hostInstanceId, targetKind: metadata.targetKind, scope: metadata.scope, ...('documentId' in metadata ? { documentId: metadata.documentId } : {}), ...('componentId' in metadata ? { componentId: metadata.componentId } : {}) });
    };
    const key = selectorKey(target);
    // Model parameters and chat text are not handle provenance: only accepted Router evidence is.
    const reportedHandles = this.services.store.all<ExecutionRecord>('execution').flatMap(execution => {
      const result = execution.result; const reported = result?.report?.target;
      if (execution.submit.projectId !== projectId || execution.submit.target.deviceId !== target.deviceId || !result || !['router_response', 'router_query'].includes(result.sourceEvidence) || !reported || reported.kind !== 'host_handle' || reported.deviceId !== target.deviceId || selectorKey(reported) !== key) return [];
      if (selectorKey(execution.submit.target) !== key) return [];
      return [reported];
    });
    if (!reportedHandles.some(reported => canonicalJson(reported) === canonicalJson(target))) fail(409, 'target_handle_untrusted', 'conflict', 'Handle and selector metadata must come from a real report for this project and device.');
    const current = observations.filter(entry => {
      if (entry.availability !== 'Ready') return false;
      if (selectorKey(entry.target) === key) return true;
      // GH discovery exposes documents, not components. Component identity remains proven by the
      // original report, while current host/document presence is checked without inventing a generation.
      const observed = metadataOf(entry.target); const selected = target.metadata;
      return selected.scope === 'GhComponent' && observed?.scope === 'GhDocument' && observed.targetKind === selected.targetKind && observed.hostInstanceId === selected.hostInstanceId && observed.documentId === selected.documentId;
    });
    if (!current.length) fail(409, 'target_not_observed', 'conflict', 'The handle host or document is no longer present in current device discovery.');
    const generation = target.metadata.targetGeneration;
    const observationChanged = current.some(entry => selectorKey(entry.target) === key && metadataOf(entry.target)?.targetGeneration !== undefined && metadataOf(entry.target)!.targetGeneration !== generation);
    const reportAdvanced = generation !== undefined && reportedHandles.some(reported => reported.metadata.targetGeneration !== undefined && reported.metadata.targetGeneration > generation);
    if (observationChanged || reportAdvanced) fail(409, 'target_stale', 'conflict', 'A newer target generation is known; select the current observed target or report handle.');
  }

  observedDocumentTarget(deviceId: string, hostInstanceId: string, targetKind: 'Rhino' | 'Grasshopper', documentId: string): TargetAddress {
    const scope = targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument';
    const parent = this.services.devices.observed(deviceId).targets.targets.find(entry => {
      const address = entry.target;
      return entry.availability === 'Ready' && address.kind === 'host_selector'
        && address.deviceId === deviceId && address.hostInstanceId === hostInstanceId
        && address.targetKind === targetKind && address.scope === scope && address.documentId === documentId;
    });
    if (!parent) fail(409, 'target_not_observed', 'conflict', 'The parent document is no longer observed.');
    return parent.target;
  }

  authorizedRunArtifact(record: RunRecord, ref: ArtifactRef, executor?: { toolCallId: string }): void {
    if (record.run.frozenDeviceFileRefs?.some(deviceRef => deviceRef.fileId === ref.artifactId && deviceRef.version === ref.version)) fail(409, 'device_file_cloud_sync_required', 'capability', 'Original bytes are stored only on the selected device. Explicitly synchronize or reselect the source before cloud analysis.');
    const artifact = this.services.artifacts.get(ref);
    const set = this.services.getWorkingSet({ kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.run.conversationId);
    // Results and accepted candidates of the earlier runs a continuation resumes remain readable without re-confirmation.
    const chain = continuationChain(this.services.store.byProject<RunRecord>('run', record.projectId), record);
    const workingRefs = set.entries.flatMap(entry => entry.role === 'reference' && entry.artifactRef ? [entry.artifactRef] : []);
    const same = (r: ArtifactRef) => r.artifactId === ref.artifactId && r.version === ref.version;
    const executorTask = executor && isWorkerCall(executor.toolCallId) ? executor.toolCallId.split(':')[1] : undefined;
    const candidate = (r: RunRecord) => executor ? this.services.workers?.authorizesCandidate(r.run.runId, ref, r.run.runId === record.run.runId ? executorTask : undefined) : this.services.workers?.readsCandidate(r.run.runId, ref);
    if (artifact.projectId !== record.projectId || artifact.availability !== 'available') fail(403, 'artifact_forbidden', 'auth', 'Artifact is not a frozen input, generated result, confirmed working-set reference or answer mark.');
    if ([...chain.flatMap(r => [...r.run.frozenInputRefs, ...r.run.artifactRefs]), ...workingRefs].some(same) || chain.some(candidate) || this.services.visual.authorizesPriorImage(record, artifact) || this.services.visual.authorizesPriorArtifact(record, artifact) || this.services.visual.authorizesPriorInput(record, artifact) || this.services.answerMarkRefs(record.run.runId).some(same)) return;
    // Partial evidence is readable but grants no execution authority (harness-orchestration review H-F2).
    if (executor && chain.some(r => this.services.workers?.readsCandidate(r.run.runId, ref))) fail(403, 'candidate_not_executable', 'auth', 'This worker candidate belongs to a task that did not succeed with a complete result (or was rejected/superseded). It stays readable as partial evidence but cannot be executed; delegate a repair or continuation with it in inputRefs, or write and save a corrected candidate.');
    fail(403, 'artifact_forbidden', 'auth', 'Artifact is not a frozen input, generated result, confirmed working-set reference or answer mark.');
  }

  authorizedRunArtifactId(record: RunRecord, artifactId: string): boolean {
    for (let version = 1; this.services.store.get('artifact', artifactId + ':' + version); version++) {
      try { this.services.authorizedRunArtifact(record, { artifactId, version }); return true; } catch { /* try the next version */ }
    }
    return false;
  }

  answerMarkRefs(runId: string): ArtifactRef[] {
    return this.services.store.all<InputAnswerRecord>('input_answer').filter(record => record.runId === runId)
      .flatMap(record => record.answers.flatMap(answer => answer.kind === 'text' && answer.mark ? [answer.mark.artifactRef, ...(answer.mark.sourceArtifactRef ? [answer.mark.sourceArtifactRef] : [])] : []));
  }

  validateExecutionResult(execution: ExecutionRecord, result: ExecutionResult): void {
    assertContract('ExecutionResult', result);
    if (execution.snapshot.routerRunId && result.snapshot.routerRunId && execution.snapshot.routerRunId !== result.snapshot.routerRunId) fail(409, 'router_run_conflict', 'conflict', 'Router execution identity changed.');
    for (const ref of [...result.snapshot.artifactRefs, ...(result.report?.dataArtifactRef ? [result.report.dataArtifactRef] : [])]) {
      const artifact = this.services.artifacts.get(ref);
      if (artifact.projectId !== execution.submit.projectId || artifact.sourceExecutionId !== execution.submit.executionId) fail(403, 'result_artifact_forbidden', 'auth', 'Result artifact belongs to another execution.');
    }
    if (result.report?.target && result.report.target.deviceId !== execution.submit.target.deviceId) fail(403, 'result_target_conflict', 'auth', 'Result target belongs to another device.');
    // 8.6: a device file read is accepted only for a saved path this execution itself bound into a file parameter.
    for (const read of result.deviceFileReads ?? []) {
      if (!execution.submit.deviceFileInputs?.some(input => input.path === read.path && input.slot.pointer === read.slot.pointer && input.slot.stepIndex === read.slot.stepIndex))
        fail(403, 'result_file_read_forbidden', 'auth', 'Result reports a device file this execution did not bind.');
    }
  }
}
