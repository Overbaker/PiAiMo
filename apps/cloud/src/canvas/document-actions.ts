// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ifcSuggestions } from '../ifc/suggestions.js';
import { tagObjectsText } from '../ifc/tag-objects.text.js';
import { requireTagEdit, validateTagPatches, tagRead, tagWrite, previousTags, currentTags, tagConflicts, refuseTagConflicts, isIfcTag, type TagWriteGuard } from '../ifc/tag-objects.js';
import { readFileSync } from 'node:fs';
import { assertContract, assertSchema, canonicalJson, executionDigest, parseJson } from '@aimo/contracts';
import type {
  ArtifactRef,
  CapabilityCatalog,
  CanvasDocumentAction,
  CanvasDocumentActionReceipt,
  DesignLiveDocumentIdentity,
  ExecutionResult,
  ExecutionSubmit,
  InputBinding,
  ManagedOutput,
  OperationCall,
  OperationCapability,
  Run,
  TargetAddress,
  TargetList,
  SequenceCall,
  ViewCaptureRecord,
} from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { verifyGhSnapshot } from '../design-workflows/gh-snapshot-proof.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import type { AiMoSessionService } from '../sessions.js';
import { findExecutionOperation } from '../execution-tools.js';
import { CloudError, digest, fail, id, now } from '../store.js';
import { targetIdentity } from '../working-set.js';
import { mutatingGeneration } from '../host-scope-generation.js';
import type { NativeModuleOpens } from '../design-workflows/native-open.js';
import type { ProjectResource } from '../design-workflows/model.js';
import { DesignResourceGraph } from '../design-workflows/resource-graph.js';
import { associateWorkingCopy, observedDocument } from '../design-workflows/document-lineage.js';
import { documentActionAdapter, prepareExactOpen, RHINO_SNAPSHOT, type DocumentSelector, type PreparedExactOpen, viewCaptureRead, viewCaptureCall, viewRestoreQuery, viewRestoreCall } from './document-action-adapters.js';

import { assertViewCapture, captureContext, captureObjectGeometry, captureFingerprint, hostArray, hostField, hostObject, readViewCapture, sequencePayloads, VIEW_CAPTURE_MAX_BYTES, VIEW_CAPTURE_MEDIA_TYPE } from './view-capture.js';

interface StoredViewAction { tagAtomic?: boolean; requestHash: string; actionId: string; runId: string; generation: number; target: TargetAddress; executions: string[]; observations?: Record<number, TargetList>; record?: ViewCaptureRecord; receipt?: CanvasDocumentActionReceipt; failure?: { code: string; message: string }; }

interface StoredAction {
  requestHash: string;
  executionId: string;
  runId: string;
  receipt?: CanvasDocumentActionReceipt;
}

const metadata = (target: TargetAddress) => target.kind === 'host_selector' ? target : undefined;
const documentId = (target: TargetAddress): string | undefined => {
  const value = metadata(target);
  return value && 'documentId' in value ? value.documentId : undefined;
};
const exactDocument = (list: TargetList, target: TargetAddress): TargetAddress | undefined =>
  list.targets.find(entry => entry.availability === 'Ready' && targetIdentity(entry.target) === targetIdentity(target))?.target;

/** Deterministic user document commands. No model, focus guess or filename matching participates. */
export class CanvasDocumentActions {
  private readonly addedPending = new Map<string, Promise<void>>();
  private readonly viewPending = new Map<string, { requestHash: string; promise: Promise<CanvasDocumentActionReceipt> }>();
  /** `nativeOpens` enables `open_exact` (design-workflow 3.5); without it that action is truthfully unavailable. */
  constructor(private readonly service: AiMoSessionService, private readonly nativeOpens?: NativeModuleOpens) {}

  async execute(actor: Actor, projectId: string, request: CanvasDocumentAction, beforeWrite?: () => void, tagGuard?: TagWriteGuard): Promise<CanvasDocumentActionReceipt> {
    assertContract('CanvasDocumentAction', request);
    if (actor.kind !== 'user') fail(403, 'document_action_user_required', 'auth', 'A user must request a document action.');
    const project = this.service.project(actor, projectId);
    const source = metadata(request.target);
    if ((request.action === 'view_capture' || request.action === 'view_restore' || request.action === 'tag_objects') && (source?.targetKind !== 'Rhino' || source.scope !== 'RhinoDocument')) fail(400, 'view_action_target_invalid', 'validation', 'View capture and restore require a ready Rhino document.');
    // Exact open may start from the Grasshopper host itself: no definition needs to be open yet.
    // So may an open of a device-path resource: a Grasshopper with no open definition has only its Host target.
    const ghHost = source?.targetKind === 'Grasshopper' && source.scope === 'Host';
    const exactHost = ghHost && (request.action === 'open_exact' || request.action === 'open' && !!request.resourceId);
    if (!source || (!exactHost && !('documentId' in source)) || source.scope === 'GhComponent') fail(400, 'document_target_invalid', 'validation', 'Choose one observed Rhino or Grasshopper document.');
    this.service.auth.useDevice(actor.principalId, request.target.deviceId, projectId);

    if (request.action === 'view_capture' || request.action === 'view_restore' || request.action === 'tag_objects') return this.viewAction(actor, projectId, request, beforeWrite, tagGuard);

    const requestHash = digest(request), key = projectId + ':' + actor.principalId + ':' + request.clientRequestId;
    if (this.service.store.get('canvas_view_action', key)) fail(409, 'document_action_conflict', 'conflict', 'This action identity already names different inputs.');
    const prior = this.service.store.get<StoredAction>('canvas_document_action', key);
    if (prior) {
      if (prior.requestHash !== requestHash) fail(409, 'document_action_conflict', 'conflict', 'This action identity already names different inputs.');
      return prior.receipt ?? this.finish(actor, projectId, key, prior, request);
    }

    const before = await this.service.devices.discover(request.target.deviceId, request.target, true);
    if (!exactDocument(before.targets, request.target)) fail(409, 'document_target_stale', 'conflict', 'The selected document is no longer observed on this device.');
    const exact = request.action === 'open_exact' ? this.prepareExact(actor, projectId, request, before.targets) : undefined;
    const prepared = exact ?? this.prepare(request, before.targets, before.capabilities);
    const discovery = prepared.executionTarget === request.target ? before
      : await this.service.devices.discover(request.target.deviceId, prepared.executionTarget, true);
    if (request.action === 'snapshot') {
      const observedTarget = exactDocument(before.targets, request.target)!;
      const generation = metadata(observedTarget)?.targetGeneration;
      if (!Number.isSafeInteger(generation)) fail(409, 'document_generation_unavailable', 'capability', 'Snapshot export requires an observed document lifetime.');
      if (source.targetGeneration !== undefined && source.targetGeneration !== generation) fail(409, 'document_target_stale', 'conflict', 'The selected document lifetime changed.');
      prepared.executionTarget = observedTarget; prepared.call.expectedGeneration = generation;
    }
    const capability = this.capability(discovery.capabilities, prepared.executionTarget, prepared.call, request.action === 'snapshot' ? 'read_only' : 'mutating');
    // host-integration 9.6 / P7: the host rejects a mutating call without the exact generation. Host-scope GH calls
    // carry the constant Host generation; document calls carry the generation observed for their executor target.
    if (request.action !== 'snapshot' && prepared.call.expectedGeneration === undefined) {
      const generation = mutatingGeneration(prepared.executionTarget, before.targets);
      if (generation !== undefined) prepared.call.expectedGeneration = generation;
    }
    assertSchema(capability.parameterSchema, prepared.call.parameters);
    const bindings = exact ? this.exactBindings(actor, projectId, exact, capability) : this.bindings(actor, projectId, request, capability);
    const deviceFileInputs = this.deviceFileInputs(projectId, request, capability);
    const inputRefs = exact ? exact.inputBindings.map(binding => structuredClone(binding.artifactRef)) : request.artifactRef ? [request.artifactRef] : [];
    const managedOutput = this.managedOutput(request);
    const actionId = id(), runId = id(), conversationId = runId, acceptedAt = now();
    const frozenInput = assertContract('RunIntent', {
      clientRequestId: request.clientRequestId,
      intent: `document:${request.action}:${capability.name}`,
      boardId: project.defaultBoardId,
      expectedBoardRevision: this.service.board(actor, project.defaultBoardId).revision,
      inputArtifactRefs: inputRefs, ...(request.resourceId ? { inputResourceIds: [request.resourceId] } : {}),
      selectionRefs: [], annotations: [], selectedTarget: prepared.executionTarget, preference: 'operation',
    });
    const run = assertContract<Run>('Run', {
      runId, conversationId, phase: 'running', outcome: null, acceptedAt, revision: 0,
      eventCursor: this.service.store.cursor(conversationId), frozenInput,
      frozenInputRefs: inputRefs, executionSummaries: [], artifactRefs: [],
      cancelSummary: { requested: false, modelStopped: true, executions: [] },
      selectedTarget: prepared.executionTarget, skillBundleHash: this.service.bundle.manifest.contentHash,
    });
    const runRecord: RunRecord = {
      run, projectId, principalId: actor.principalId, bundle: this.service.bundle,
      modelState: 'running', metrics: { modelTurns: 0, invalidToolCalls: 0 },
    };
    const base = {
      executionId: id(), projectId, runId, conversationId, agentId: id(),
      deadlineUtc: new Date(Date.now() + 590_000).toISOString(), target: prepared.executionTarget,
      operationOrCode: prepared.call, inputBindings: bindings, ...(deviceFileInputs.length ? { deviceFileInputs } : {}), ...(managedOutput ? { managedOutput } : {}),
    };
    const submit = assertContract<ExecutionRecord['submit']>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    const execution: ExecutionRecord = {
      submit, snapshot: { executionId: submit.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] },
      toolCallId: actionId, toolDigest: requestHash, sent: false, cancelRequested: false,
      beforeDocumentIds: before.targets.targets.flatMap(entry => documentId(entry.target) ? [documentId(entry.target)!] : []),
    };
    const stored = this.service.store.transaction(() => {
      const raced = this.service.store.get<StoredAction>('canvas_document_action', key);
      if (raced) {
        if (raced.requestHash !== requestHash) fail(409, 'document_action_conflict', 'conflict', 'A concurrent action used this identity with different inputs.');
        return raced;
      }
      this.service.store.admit();
      this.service.store.put('run', runId, runRecord);
      this.service.store.put('execution', submit.executionId, execution);
      const value = { requestHash, executionId: submit.executionId, runId } satisfies StoredAction;
      this.service.store.put('canvas_document_action', key, value);
      return value;
    });
    if (stored.executionId === submit.executionId) this.service.devices.submit(execution);
    return this.finish(actor, projectId, key, stored, request);
  }

  async reconcileTags(actor: Actor, projectId: string, request: CanvasDocumentAction, expected: NonNullable<CanvasDocumentActionReceipt['previous']>): Promise<void> {
    if (!expected.length) return;
    requireTagEdit(this.service, actor, projectId, request.target);
    const originalKey = projectId + ':' + (actor.kind === 'user' ? actor.principalId : '') + ':' + request.clientRequestId;
    const original = this.service.store.require<StoredViewAction>('canvas_view_action', originalKey);
    const discovery = await this.service.devices.discover(request.target.deviceId, request.target, true), target = exactDocument(discovery.targets, request.target);
    const generation = target && mutatingGeneration(target, discovery.targets);
    if (!target || generation === undefined) fail(409, 'document_target_stale', 'conflict', 'Read the original document to reconcile its tag write.');
    const key = 'ifc-reconcile:' + id(), stored: StoredViewAction = { ...original, generation, target, executions: [], observations: {} };
    const read = await this.viewStep(actor, projectId, request, key, stored, 0, tagRead(expected.map(item => item.objectId)));
    refuseTagConflicts(tagConflicts(expected, currentTags(this.receiptBody(actor, projectId, read.execution, read.result, VIEW_CAPTURE_MAX_BYTES))));
  }

  /** Read only the receipt's Added IDs; unrelated scene objects never enter semantic inference. */
  async suggestAdded(execution: ExecutionRecord): Promise<void> {
    const prior = this.addedPending.get(execution.submit.executionId); if (prior) return prior;
    const work = (async () => {
    const ids = execution.result?.report?.effects?.createdIds ?? [];
    if (!ids.length || execution.result?.snapshot.outcome !== 'succeeded') return;
    const run = this.service.store.require<RunRecord>('run', execution.submit.runId);
    if (run.run.phase !== 'terminal') return;
    const actor: Actor = { kind: 'user', principalId: run.principalId, sessionId: '', csrfToken: '' };
    const source = metadata(execution.submit.target);
    if (!source || source.targetKind !== 'Rhino' || source.scope !== 'RhinoDocument') return;
    const areas = this.service.store.all<import('@aimo/contracts').CanvasTaskArea>('canvas_task_area').filter(area => area.projectId === run.projectId && area.runRefs.includes(run.run.runId));
    if (!areas.length) return;
    const discovery = await this.service.devices.discover(source.deviceId, source, true), target = exactDocument(discovery.targets, source);
    if (!target) return;
    const generation = mutatingGeneration(target, discovery.targets); if (generation === undefined) return;
    for (let offset = 0; offset < ids.length; offset += 200) {
      const key = 'ifc-added:' + execution.submit.executionId + ':' + offset;
      if (this.service.store.get('ifc_added_read', key)) continue;
      const request: CanvasDocumentAction = { action: 'view_capture', target, clientRequestId: key };
      const stored: StoredViewAction = this.service.store.get<StoredViewAction>('canvas_view_action', key) ?? { requestHash: digest(request), actionId: id(), runId: run.run.runId, generation, target, executions: [] };
      const query = viewRestoreQuery(ids.slice(offset, offset + 200)); query.parameters.IncludeUserStrings = true; query.parameters.IncludeGeometrySummary = true;
      const read = await this.viewStep(actor, run.projectId, request, key, stored, 0, query);
      const body = this.receiptBody(actor, run.projectId, read.execution, read.result, VIEW_CAPTURE_MAX_BYTES);
      const objects = hostArray(body, 'Objects').map(hostObject);
      if (hostField(body, 'Truncated') !== false || hostField(body, 'TotalCount') !== objects.length) fail(409, 'ifc_objects_incomplete', 'execution', 'Read the created objects again before suggesting tags.');
      const capture: import('../ifc/suggest-input.js').SuggestionRecord = {
        document: { deviceId: source.deviceId, hostInstanceId: source.hostInstanceId, targetKind: 'Rhino', documentId: source.documentId },
        selection: { total: objects.length, truncated: false, objects: objects.map(object => ({
          id: assertContract<string>('Uuid', hostField(object, 'Id')), type: String(hostField(object, 'ObjectType') ?? ''),
          name: String(hostField(object, 'Name') ?? ''), layer: String(hostField(object, 'Layer') ?? ''), ...captureObjectGeometry(object, {}),
        })) },
      };
      const ref = this.service.artifacts.createManaged(run.projectId, run.run.runId, 'added-objects.json', canonicalJson(capture), 'json', 'application/json', read.result.snapshot.artifactRefs);
      this.service.store.put('ifc_added_read', key, { ref });
      for (const area of areas) ifcSuggestions(this.service).enqueue({ actor, projectId: run.projectId, areaId: area.areaId, record: capture, parentRefs: [ref], trigger: 'added' });
    }
    })().finally(() => this.addedPending.delete(execution.submit.executionId));
    this.addedPending.set(execution.submit.executionId, work); return work;
  }

  private viewAction(actor: Actor, projectId: string, request: CanvasDocumentAction, beforeWrite?: () => void, tagGuard?: TagWriteGuard): Promise<CanvasDocumentActionReceipt> {
    const key = projectId + ':' + (actor.kind === 'user' ? actor.principalId : '') + ':' + request.clientRequestId, requestHash = digest(tagGuard ? { request, tagGuard } : request);
    const pending = this.viewPending.get(key);
    if (pending) { if (pending.requestHash !== requestHash) fail(409, 'document_action_conflict', 'conflict', 'This action identity already names different inputs.'); return pending.promise; }
    const promise = this.executeView(actor, projectId, request, key, requestHash, beforeWrite, tagGuard).finally(() => this.viewPending.delete(key));
    this.viewPending.set(key, { requestHash, promise }); return promise;
  }

  private async executeView(actor: Actor, projectId: string, request: CanvasDocumentAction, key: string, requestHash: string, beforeWrite?: () => void, tagGuard?: TagWriteGuard): Promise<CanvasDocumentActionReceipt> {
    const source = metadata(request.target)!;
    if (source.targetKind !== 'Rhino' || source.scope !== 'RhinoDocument') fail(400, 'view_action_target_invalid', 'validation', 'View capture and restore require a ready Rhino document.');
    if (request.resourceId || request.moduleRef || request.name || request.action === 'view_capture' && request.artifactRef || request.action === 'view_restore' && !request.artifactRef) fail(400, 'document_action_shape', 'validation', 'Capture needs only a Rhino document; restore needs a view-capture record.');
    if (request.action === 'tag_objects') { validateTagPatches(request); requireTagEdit(this.service, actor, projectId, request.target); }
    let stored = this.service.store.get<StoredViewAction>('canvas_view_action', key);
    const legacy = this.service.store.get<StoredAction>('canvas_document_action', key);
    if (legacy || stored && stored.requestHash !== requestHash) fail(409, 'document_action_conflict', 'conflict', 'This action identity already names different inputs.');
    if (stored?.receipt) return structuredClone(stored.receipt);
    if (stored?.failure) fail(409, stored.failure.code, 'execution', stored.failure.message);
    const document: DesignLiveDocumentIdentity = { deviceId: source.deviceId, hostInstanceId: source.hostInstanceId, targetKind: 'Rhino', documentId: source.documentId };
    if (!stored) {
      const record = request.action === 'view_restore' ? readViewCapture(this.service.artifacts, actor, projectId, request.artifactRef!) : undefined;
      if (record?.restoreUnavailable) fail(409, 'view_restore_unavailable', 'conflict', '未找到此捕捉的本人设备，无法恢复 / The capture source device could not be resolved; host restore is unavailable.');
      if (record && canonicalJson(record.document) !== canonicalJson(document)) fail(409, 'view_restore_document_mismatch', 'conflict', 'Restore this capture on its exact source Rhino document.');
      if (record && request.objectIds?.some(id => !record.selection.objects.some(object => object.id.toLowerCase() === id.toLowerCase()))) fail(400, 'view_restore_objects_invalid', 'validation', 'Choose only objects present in the capture record.');
      const discovery = await this.service.devices.discover(source.deviceId, source, true), target = exactDocument(discovery.targets, source);
      if (!target) fail(409, 'document_target_stale', 'conflict', 'The selected Rhino document is no longer ready.');
      const generation = mutatingGeneration(target, discovery.targets);
      if (generation === undefined) fail(409, 'document_generation_unavailable', 'capability', 'View actions require an observed document lifetime.');
      if (source.targetGeneration !== undefined && source.targetGeneration !== generation) fail(409, 'document_target_stale', 'conflict', 'The selected document lifetime changed.');
      const project = this.service.project(actor, projectId), runId = id(), refs = request.artifactRef ? [request.artifactRef] : [];
      const run = assertContract<Run>('Run', { runId, conversationId: runId, phase: 'running', outcome: null, acceptedAt: now(), revision: 0, eventCursor: this.service.store.cursor(runId),
        frozenInput: { clientRequestId: request.clientRequestId, intent: `document:${request.action}`, boardId: project.defaultBoardId, expectedBoardRevision: this.service.board(actor, project.defaultBoardId).revision, inputArtifactRefs: refs, selectionRefs: [], annotations: [], selectedTarget: target, preference: 'operation' },
        frozenInputRefs: refs, executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] }, selectedTarget: target, skillBundleHash: this.service.bundle.manifest.contentHash });
      stored = { requestHash, actionId: id(), runId, generation, target, executions: [], tagAtomic: discovery.capabilities.operations.some(op => op.name === 'set_object_user_strings' && op.version === '1.0.0' && op.scope === 'RhinoDocument' && op.targetKind === 'Rhino' && op.mutability === 'mutating'), ...(record ? { record } : {}) };
      this.service.store.transaction(() => { this.service.store.admit(); this.service.store.put('run', runId, { run, projectId, principalId: actor.kind === 'user' ? actor.principalId : '', bundle: this.service.bundle, modelState: 'running', metrics: { modelTurns: 0, invalidToolCalls: 0 } } satisfies RunRecord); this.service.store.put('canvas_view_action', key, stored!); });
    }
    try {
      let tags: Pick<CanvasDocumentActionReceipt, 'written' | 'missing' | 'previous'> | undefined;
      let artifactRefs: ArtifactRef[] = [], viewCaptureRef: ArtifactRef | undefined, restore: CanvasDocumentActionReceipt['restore'];
      let final: ExecutionRecord, observation: TargetList, capturedRecord: ViewCaptureRecord | undefined;
      if (request.action === 'view_capture') {
        const read = await this.viewStep(actor, projectId, request, key, stored, 0, viewCaptureRead());
        const context = captureContext(this.receiptBody(actor, projectId, read.execution, read.result, VIEW_CAPTURE_MAX_BYTES), document);
        const labels = request.labelSelection === false ? [] : context.selection.objects.slice(0, 50).map(object => object.id);
        const captured = await this.viewStep(actor, projectId, request, key, stored, 1, viewCaptureCall(context.viewportName, labels));
        final = captured.execution; observation = captured.observation;
        const images = captured.result.snapshot.artifactRefs.filter(ref => { const artifact = this.service.artifacts.authorize(actor, ref); return artifact.projectId === projectId && artifact.sourceExecutionId === final.submit.executionId && artifact.availability === 'available' && artifact.mediaType === 'image/png' && artifact.size > 0; });
        if (images.length !== 1) fail(409, 'view_capture_image_missing', 'execution', 'The viewport capture must return exactly one PNG image.');
        const capturedBody = this.receiptBody(actor, projectId, final, captured.result, VIEW_CAPTURE_MAX_BYTES), payloads = sequencePayloads(capturedBody, 3);
        const after = captureContext(capturedBody, document, 1);
        // A failed capture's PNG remains execution evidence; withhold the record and card when view state drifts.
        if (captureFingerprint(context) !== captureFingerprint(after)) fail(409, 'view_capture_view_changed', 'conflict', 'The Rhino camera or selection changed during capture.');
        const body = payloads[0]!, labelled = hostField(body, 'AnnotatedCount');
        if (!Number.isSafeInteger(labelled) || Number(labelled) < 0 || Number(labelled) > labels.length) fail(409, 'view_capture_result_invalid', 'execution', 'The image label count is inconsistent with the capture request.');
        let record: ViewCaptureRecord;
        try { record = assertViewCapture({ ...context, imageRef: images[0], size: { width: hostField(body, 'Width'), height: hostField(body, 'Height') }, labelled, capturedAt: this.service.artifacts.get(images[0]!).createdAt }); }
        catch { fail(409, 'view_capture_result_invalid', 'execution', 'The captured image metadata is invalid.'); }
        artifactRefs = images;
        // No derived artifact is published until both executions and their fresh observations agree.
        capturedRecord = record;
      } else if (request.action === 'tag_objects') {
        const patches = request.tags!, ids = patches.map(patch => patch.objectId);
        const queried = await this.viewStep(actor, projectId, request, key, stored, 0, viewRestoreQuery(ids));
        const body = this.receiptBody(actor, projectId, queried.execution, queried.result, VIEW_CAPTURE_MAX_BYTES);
        const objects = hostArray(body, 'Objects').map(hostObject);
        if (hostField(body, 'Truncated') !== false || hostField(body, 'TotalCount') !== objects.length) fail(409, 'tag_objects_read_incomplete', 'execution', 'Read the document again before writing tags.');
        const found = new Set(objects.map(object => String(hostField(object, 'Id')).toLowerCase()));
        let present = patches.filter(patch => found.has(patch.objectId.toLowerCase()));
        if (!stored.tagAtomic && (patches.length > 1 || tagGuard)) fail(409, 'tag_objects_atomic_unavailable', 'capability', '需要更新 AiMo 插件后才能一次写入多个对象 / Update the AiMo plug-in to tag several objects at once');
        if (tagGuard?.expected) refuseTagConflicts(tagGuard.expected.filter(item => !found.has(item.objectId.toLowerCase())).map(item => item.objectId));
        if (stored.tagAtomic && present.length !== patches.length) fail(409, 'tag_objects_missing', 'conflict', 'Object metadata changed; read the document again.');
        let previous: NonNullable<CanvasDocumentActionReceipt['previous']> = [];
        final = queried.execution; observation = queried.observation;
        if (present.length) {
          const read = await this.viewStep(actor, projectId, request, key, stored, 1, tagRead(present.map(patch => patch.objectId)));
          const readBody = this.receiptBody(actor, projectId, read.execution, read.result, VIEW_CAPTURE_MAX_BYTES);
          const current = currentTags(readBody);
          if (tagGuard?.expected) refuseTagConflicts(tagConflicts(tagGuard.expected, current));
          if (tagGuard?.snapshot) present = present.filter(patch => {
            const snapshot = Object.fromEntries(Object.entries(tagGuard.snapshot![patch.objectId.toLowerCase()] ?? {}).filter(([key, value]) => isIfcTag(key) && value !== ''));
            return !current[patch.objectId.toLowerCase()]?.['IFC.Class'] && canonicalJson(snapshot) === canonicalJson(current[patch.objectId.toLowerCase()] ?? null);
          });
          previous = previousTags(readBody, present);
          final = read.execution; observation = read.observation;
          if (present.length) {
            requireTagEdit(this.service, actor, projectId, request.target);
            const expected = tagGuard?.expected ?? (tagGuard?.snapshot ? previous.map(item => ({ ...item, values: {
              ...Object.fromEntries(['IFC.Class', 'IFC.PredefinedType', 'IFC.Name', 'AiMo.Function', 'AiMo.Tag.Source', 'AiMo.Tag.Fingerprint'].map(key => [key, null])),
              ...current[item.objectId.toLowerCase()], ...item.values,
            } })) : undefined);
            const written = await this.viewStep(actor, projectId, request, key, stored, 2, tagWrite(present, !!stored.tagAtomic, expected, !!tagGuard?.snapshot), beforeWrite);
            const writeBody = this.receiptBody(actor, projectId, written.execution, written.result, VIEW_CAPTURE_MAX_BYTES);
            if (stored.tagAtomic) {
              const prior = hostArray(writeBody, 'Previous').map(hostObject);
              const fromHost = prior.map(item => ({ objectId: String(hostField(item, 'ObjectId')), values: hostObject(hostField(item, 'Values')) }));
              if (hostField(writeBody, 'Written') !== present.length || canonicalJson(fromHost.map(item => ({ ...item, objectId: item.objectId.toLowerCase() }))) !== canonicalJson(previous.map(item => ({ ...item, objectId: item.objectId.toLowerCase() })))) fail(409, 'tag_objects_write_failed', 'execution', 'The host did not confirm the atomic write and previous values.');
            }
            const reports = stored.tagAtomic ? [] : sequencePayloads(writeBody, present.length);
            if (reports.some(report => hostField(report, 'Updated') !== true)) fail(409, 'tag_objects_write_failed', 'execution', 'The host did not confirm every tag update.');
            final = written.execution; observation = written.observation;
          }
        }
        tags = { written: present.length, missing: ids.filter(id => !present.some(patch => patch.objectId.toLowerCase() === id.toLowerCase())), previous };
      } else {
        const record = stored.record!, ids = [...new Set(request.objectIds ?? record.selection.objects.map(object => object.id))];
        let existing: string[] = [];
        if (ids.length) {
          const queried = await this.viewStep(actor, projectId, request, key, stored, 0, viewRestoreQuery(ids)), body = this.receiptBody(actor, projectId, queried.execution, queried.result, VIEW_CAPTURE_MAX_BYTES);
          const objects = hostArray(body, 'Objects').map(hostObject);
          if (hostField(body, 'Truncated') !== false || hostField(body, 'TotalCount') !== objects.length) fail(409, 'view_restore_query_incomplete', 'execution', 'The host could not completely check the captured selection.');
          const found = new Set(objects.map(object => String(hostField(object, 'Id')).toLowerCase()));
          existing = ids.filter(value => found.has(value.toLowerCase()));
        }
        const restored = await this.viewStep(actor, projectId, request, key, stored, ids.length ? 1 : 0, viewRestoreCall(record, existing, request.selectionOnly));
        final = restored.execution; observation = restored.observation;
        const payloads = sequencePayloads(this.receiptBody(actor, projectId, final, restored.result), request.selectionOnly ? 1 : 2);
        const selected = hostField(payloads[request.selectionOnly ? 0 : 1]!, 'SelectedCount');
        if (!Number.isSafeInteger(selected) || Number(selected) < 0 || Number(selected) > existing.length) fail(409, 'view_restore_result_invalid', 'execution', 'The restored selection count is invalid.');
        restore = { selected: Number(selected), missing: ids.filter(value => !existing.includes(value)) };
      }
      return this.service.store.transaction(() => {
        if (capturedRecord) viewCaptureRef = this.service.artifacts.createManaged(projectId, stored.runId, 'view-capture.json', canonicalJson(capturedRecord), 'json', VIEW_CAPTURE_MEDIA_TYPE, artifactRefs);
        const receipt = assertContract<CanvasDocumentActionReceipt>('CanvasDocumentActionReceipt', { ...(tags ?? {}), actionId: stored.actionId, executionId: final.submit.executionId, action: request.action,
          operation: request.action === 'tag_objects' ? { name: stored.tagAtomic ? 'set_object_user_strings' : 'update_object_attributes', version: '1.0.0' } : request.selectionOnly ? { name: 'select_objects', version: '1.1.0' } : request.action === 'view_capture' ? { name: 'capture_viewport', version: '1.1.0' } : { name: 'prepare_viewport', version: '1.0.0' }, sourceTarget: request.target, target: stored.target, observation, artifactRefs,
          ...(viewCaptureRef ? { viewCaptureRef } : {}), ...(restore ? { restore, messageCode: 'view_restore_completed', restoreCounts: { selected: restore.selected, missing: restore.missing.length } } : {}), message: tags ? tagObjectsText.en.written(tags.written ?? 0) : request.action === 'view_capture' ? 'Rhino view captured with camera and selection.' : `Rhino view restored; selected ${restore!.selected}, missing ${restore!.missing.length}.` });
        this.service.store.transaction(() => { const run = this.service.store.require<RunRecord>('run', stored!.runId); run.run.phase = 'terminal'; run.run.outcome = 'succeeded'; run.modelState = 'stopped'; run.run.artifactRefs = [...artifactRefs, ...(viewCaptureRef ? [viewCaptureRef] : [])]; this.service.store.put('run', stored!.runId, run); this.service.store.put('canvas_view_action', key, { ...stored, receipt }); });
        if (tags?.written) queueMicrotask(() => {
          try { ifcSuggestions(this.service).acceptedTags(actor, projectId, request.target, request.tags!); }
          catch { /* Optional suggestion projection cannot erase a verified host write receipt. */ }
        });
        return structuredClone(receipt);
      });
    } catch (error) {
      if (error instanceof CloudError && error.error.code !== 'document_action_unresolved' && error.error.category !== 'transport' && error.error.category !== 'busy' && error.error.category !== 'storage') {
        const run = this.service.store.require<RunRecord>('run', stored.runId); run.run.phase = 'terminal'; run.run.outcome = 'failed'; run.modelState = 'stopped';
        this.service.store.transaction(() => { this.service.store.put('run', stored!.runId, run); this.service.store.put('canvas_view_action', key, { ...stored, failure: { code: error.error.code, message: error.message } }); });
      }
      throw error;
    }
  }

  private async viewStep(actor: Actor, projectId: string, request: CanvasDocumentAction, key: string, stored: StoredViewAction, index: number, call: OperationCall | SequenceCall, beforeWrite?: () => void): Promise<{ execution: ExecutionRecord; result: ExecutionResult; observation: TargetList }> {
    const changed = () => fail(409, request.action === 'view_capture' ? 'view_capture_document_changed' : request.action === 'tag_objects' ? 'tag_objects_document_changed' : 'view_restore_document_changed', 'conflict', 'The Rhino document changed during the view action.');
    let execution = stored.executions[index] ? this.service.store.require<ExecutionRecord>('execution', stored.executions[index]!) : undefined;
    const observationFor = (result: ExecutionResult): TargetList => stored.observations?.[index] ?? { deviceId: stored.target.deviceId, observedAt: result.snapshot.targetObservation.observedAt, completeness: 'unknown', targets: [] };
    // A completed stage is durable evidence, not a new request against today's document state.
    if (execution?.result?.snapshot.outcome === 'succeeded' && execution.result.snapshot.resultCompleteness === 'complete' && execution.result.report?.success)
      return { execution, result: execution.result, observation: observationFor(execution.result) };
    let result: ExecutionResult, dispatchedNow = false;
    try {
      if (execution?.sent && (!execution.result || execution.result.snapshot.outcome === 'unknown' || execution.result.snapshot.resultCompleteness !== 'complete')) {
        result = await this.service.devices.reconcile(execution.submit.executionId);
      } else if (execution?.result) result = execution.result;
      else {
        const discovery = await this.service.devices.discover(stored.target.deviceId, stored.target, true);
        if (!exactDocument(discovery.targets, stored.target) || mutatingGeneration(stored.target, discovery.targets) !== stored.generation) changed();
        // Version selection belongs to the existing fresh dispatch check. Replays/reconciliation never rediscover a catalog.
        if (!execution && call.kind === 'sequence') {
          const selected = viewCaptureRead(discovery.capabilities).steps[1] as OperationCall;
          for (const step of call.steps) if (step.kind === 'operation' && step.name === 'get_selected_objects_info') {
            step.version = selected.version; step.parameters = structuredClone(selected.parameters);
          }
        }
        const steps = call.kind === 'sequence' ? call.steps as OperationCall[] : [call];
        for (const step of steps) { step.expectedGeneration = stored.generation; const capability = this.capability(discovery.capabilities, stored.target, step, ['prepare_viewport', 'update_object_attributes', 'set_object_user_strings'].includes(step.name) ? 'mutating' : 'read_only'); assertSchema(capability.parameterSchema, step.parameters); }
        if (!execution) {
          const base = { executionId: id(), projectId, runId: stored.runId, conversationId: stored.runId, agentId: id(), deadlineUtc: new Date(Date.now() + 590_000).toISOString(), target: stored.target, operationOrCode: call, inputBindings: [] };
          const submit = assertContract<ExecutionRecord['submit']>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
          execution = { submit, snapshot: { executionId: submit.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, toolCallId: stored.actionId, toolDigest: stored.requestHash, sent: false, cancelRequested: false, readOnlySteps: steps.flatMap((step, i) => ['prepare_viewport', 'update_object_attributes', 'set_object_user_strings'].includes(step.name) ? [] : [i]) };
          stored.executions[index] = submit.executionId;
          this.service.store.transaction(() => { this.service.store.put('execution', submit.executionId, execution!); this.service.store.put('canvas_view_action', key, stored); });
        }
        if (request.action === 'tag_objects') { requireTagEdit(this.service, actor, projectId, request.target); beforeWrite?.(); }
        this.service.devices.submit(execution); dispatchedNow = true;
        result = await this.service.devices.wait(execution.submit.executionId);
      }
    } catch (error) {
      if (error instanceof CloudError && ['execution_unresolved', 'reconciliation_pending'].includes(error.error.code)) throw new CloudError(409, 'document_action_unresolved', 'execution', 'The original view action is unresolved; reconcile it before retrying.', { executionId: execution?.submit.executionId ?? '' }, 'reconcile_first');
      throw error;
    }
    execution = this.service.store.require<ExecutionRecord>('execution', execution!.submit.executionId);
    if (result.snapshot.outcome === 'unknown' || result.snapshot.resultCompleteness !== 'complete') throw new CloudError(409, 'document_action_unresolved', 'execution', 'The original view action is unresolved; reconcile it before retrying.', { executionId: execution.submit.executionId }, 'reconcile_first');
    if (result.snapshot.outcome !== 'succeeded' || !result.report?.success) {
      const error = result.snapshot.error;
      // Only durable non-dispatch evidence permits replacing an execution identity after a transient refusal.
      if (!execution.sent && !result.snapshot.routerRunId && (result.sourceEvidence === 'not_dispatched' || String(result.snapshot.dispatchState) === 'not_dispatched') && error && ['transport', 'busy', 'storage'].includes(error.category)) {
        stored.executions.length = index; if (stored.observations) delete stored.observations[index];
        this.service.store.put('canvas_view_action', key, stored);
        throw new CloudError(error.category === 'busy' ? 409 : 503, error.code, error.category, error.message, error.details, 'retry_same_request');
      }
      if (/generation/i.test(result.report?.code ?? error?.code ?? '')) changed();
      fail(409, result.report?.code || error?.code || 'document_action_failed', 'execution', result.report?.summary || error?.message || 'The host refused the view action.');
    }
    if (!dispatchedNow) return { execution, result, observation: observationFor(result) };
    const observation = (await this.service.devices.discover(stored.target.deviceId, stored.target, true)).targets;
    if (!exactDocument(observation, stored.target) || request.action !== 'tag_objects' && mutatingGeneration(stored.target, observation) !== stored.generation) changed();
    (stored.observations ??= {})[index] = observation; this.service.store.put('canvas_view_action', key, stored);
    return { execution, result, observation };
  }

  private prepare(request: CanvasDocumentAction, observed: TargetList, catalog: CapabilityCatalog): { executionTarget: TargetAddress; call: OperationCall } {
    const source = metadata(request.target)! as DocumentSelector;
    if (request.action === 'new' && (request.artifactRef || request.name)) fail(400, 'document_action_shape', 'validation', 'New does not accept a file or output name.');
    if (request.action === 'open') {
      if (!request.artifactRef === !request.resourceId || request.name) fail(400, 'document_action_shape', 'validation', 'Open requires one project file (uploaded or device path) and no output name.');
    }
    if (request.action === 'save_as' || request.action === 'snapshot') {
      if (!request.name || request.artifactRef) fail(400, 'document_action_shape', 'validation', 'Save as requires one output name and no input file.');
    }
    if (request.action === 'close' && (request.artifactRef || request.name)) fail(400, 'document_action_shape', 'validation', 'Close does not accept a file or output name.');
    return documentActionAdapter(source).prepare(request.action, request, source, observed, catalog);
  }

  /** Binding and call come verbatim from the Cloud plan of the pinned module version, never from the request. */
  private prepareExact(actor: Actor, projectId: string, request: CanvasDocumentAction, observed: TargetList): PreparedExactOpen {
    if (!request.moduleRef || request.artifactRef || request.name) fail(400, 'document_action_shape', 'validation', 'Exact open requires one module version and no file or output name.');
    if (!this.nativeOpens) fail(409, 'document_exact_open_unavailable', 'capability', 'Exact native open is not available on this server.');
    const source = metadata(request.target)!;
    if (source.targetKind !== 'Grasshopper') fail(409, 'document_exact_open_unavailable', 'capability', 'Only a Grasshopper host can open an exact definition version.');
    return prepareExactOpen(this.nativeOpens.plan(actor, request.moduleRef, projectId), source, observed);
  }

  private exactBindings(actor: Actor, projectId: string, exact: PreparedExactOpen, capability: OperationCapability): InputBinding[] {
    if (!capability.fileParameterPointers.includes('/Path')) fail(409, 'document_open_unavailable', 'capability', 'This operation cannot receive a managed project file.');
    for (const binding of exact.inputBindings) {
      const artifact = this.service.artifacts.authorize(actor, binding.artifactRef);
      if (artifact.projectId !== projectId || artifact.availability !== 'available' || !/\.(?:gh|ghx)$/i.test(artifact.name)) fail(409, 'module_source_unavailable', 'conflict', 'The pinned module entry is not an available project definition.');
    }
    return structuredClone(exact.inputBindings);
  }

  private capability(catalog: CapabilityCatalog, target: TargetAddress, call: OperationCall, mutability: 'read_only' | 'mutating'): OperationCapability {
    let capability: OperationCapability | undefined;
    try { capability = findExecutionOperation(catalog, target, call.name, call.version); }
    catch { fail(409, 'document_capability_ambiguous', 'capability', 'The device reported conflicting document-operation identities.'); }
    if (!capability || capability.source !== 'host' || capability.mutability !== mutability) fail(409, 'document_capability_unavailable', 'capability', `The selected host does not currently support ${call.name}@${call.version}.`);
    return capability;
  }

  private bindings(actor: Actor, projectId: string, request: CanvasDocumentAction, capability: OperationCapability): InputBinding[] {
    if (!request.artifactRef) return [];
    if (!capability.fileParameterPointers.includes('/Path')) fail(409, 'document_open_unavailable', 'capability', 'This operation cannot receive a managed project file.');
    const artifact = this.service.artifacts.authorize(actor, request.artifactRef);
    const expected = documentActionAdapter(metadata(request.target)! as DocumentSelector).inputPattern;
    if (artifact.projectId !== projectId || artifact.availability !== 'available' || !expected.test(artifact.name)) fail(400, 'document_file_incompatible', 'validation', 'Choose an available project file compatible with the selected host.');
    return [{ artifactRef: request.artifactRef, slot: { kind: 'parameter', pointer: '/Path' } }];
  }

  /**
   * Open from a device-path file resource (design-workflow 8.4, path source option 1). The path is bound, never
   * written into parameters: the Connector accepts it only if its own host discovery reported it as a saved
   * document, and the host reports whether the file still exists. Nothing is uploaded; the Connector hashes the
   * bytes it hands to the host and reports that hash with the result (8.6, see recordRead).
   */
  private deviceFileInputs(projectId: string, request: CanvasDocumentAction, capability: OperationCapability): NonNullable<ExecutionSubmit['deviceFileInputs']> {
    if (!request.resourceId) return [];
    if (!capability.fileParameterPointers.includes('/Path')) fail(409, 'document_open_unavailable', 'capability', 'This operation cannot receive a project file.');
    const resource = this.service.store.get<ProjectResource>('design_resource', request.resourceId);
    if (!resource || resource.projectId !== projectId) fail(403, 'resource_forbidden', 'auth', 'The file resource does not belong to this project.');
    if (resource.trashedAt) fail(409, 'resource_trashed', 'conflict', 'Restore the file resource before opening it.');
    const location = resource.kind === 'file' ? resource.location : undefined;
    if (!location || !('deviceId' in location)) fail(400, 'document_file_incompatible', 'validation', 'Choose a file resource located by a device path, or open an uploaded project file.');
    if (location.deviceId !== request.target.deviceId) fail(409, 'document_path_device_mismatch', 'conflict', 'This file is on another device. Open it on the device that holds the path.');
    if (!documentActionAdapter(metadata(request.target)! as DocumentSelector).inputPattern.test(location.path)) fail(400, 'document_file_incompatible', 'validation', 'Choose a file compatible with the selected host.');
    if (!this.service.devices.supportsDevicePathInput(request.target.deviceId)) fail(409, 'connector_update_required', 'capability', 'Update AiMo on this device before opening a file from its path.');
    return [{ slot: { kind: 'parameter', pointer: '/Path' }, path: location.path }];
  }

  /**
   * 8.6: the bytes the host was given, as the Connector hashed them at dispatch. A device file whose hash differs
   * from its observed version gets that hash as its new version, so its intent links become stale. Without a
   * reported read (older Connector, file changed during the read) nothing is recorded and no version is guessed.
   */
  private recordRead(runId: string, resourceId: string, execution: ExecutionRecord, result: ExecutionResult): CanvasDocumentActionReceipt['fileRead'] {
    const input = execution.submit.deviceFileInputs?.find(value => value.slot.pointer === '/Path' && value.slot.stepIndex === undefined);
    const read = input && result.deviceFileReads?.find(value => value.path === input.path && value.slot.pointer === '/Path' && value.slot.stepIndex === undefined);
    if (!read) return undefined;
    const recorded = new DesignResourceGraph(this.service.store, (actor, projectId) => { this.service.project(actor, projectId); }).recordFileRead(runId, resourceId, read.version);
    return { resourceId, read: recorded.read, ...(recorded.prior ? { prior: recorded.prior } : {}), changed: recorded.changed };
  }

  /** After a verified open from a path resource, the resource points at the document that now holds it. */
  private associateOpened(projectId: string, resourceId: string, target: TargetAddress): void {
    const opened = metadata(target), document = documentId(target);
    if (!opened || !document || opened.scope === 'Host') return;
    const liveDocument: DesignLiveDocumentIdentity = { deviceId: target.deviceId, hostInstanceId: opened.hostInstanceId, targetKind: opened.targetKind, documentId: document };
    this.service.store.transaction(() => {
      const resource = this.service.store.get<ProjectResource>('design_resource', resourceId);
      if (!resource || resource.projectId !== projectId || canonicalJson(resource.liveDocument ?? null) === canonicalJson(liveDocument)) return;
      // The user's explicit open; a still-observed working copy is never displaced (document-lineage D3).
      if (resource.liveDocument && observedDocument(this.service.store, resource.liveDocument)) return;
      associateWorkingCopy(this.service.store, { ...resource, updatedAt: now() }, liveDocument);
    });
  }

  private managedOutput(request: CanvasDocumentAction): ManagedOutput | undefined {
    if (request.action !== 'save_as' && request.action !== 'snapshot') return undefined;
    const source = metadata(request.target)! as DocumentSelector;
    const suffix = documentActionAdapter(source).managedSuffix;
    if (!request.name!.toLowerCase().endsWith(suffix)) fail(400, 'document_output_incompatible', 'validation', 'The output name must match the selected document type.');
    return { name: request.name! };
  }

  private async finish(actor: Actor, projectId: string, key: string, stored: StoredAction, request: CanvasDocumentAction): Promise<CanvasDocumentActionReceipt> {
    if (stored.receipt) return structuredClone(stored.receipt);
    let execution = this.service.store.require<ExecutionRecord>('execution', stored.executionId);
    let result: ExecutionResult;
    if (execution.result) result = execution.result;
    else if (!execution.sent) { this.service.devices.submit(execution); result = await this.service.devices.wait(stored.executionId); }
    else {
      try { result = await this.service.devices.wait(stored.executionId); }
      catch (error) {
        if (!(error instanceof CloudError) || error.error.category !== 'execution') throw error;
        result = await this.service.devices.reconcile(stored.executionId);
      }
    }
    execution = this.service.store.require<ExecutionRecord>('execution', stored.executionId);
    if (result.snapshot.outcome === 'unknown' || result.snapshot.resultCompleteness !== 'complete') throw new CloudError(409, 'document_action_unresolved', 'execution', 'The original host action is unresolved. Reconcile this execution; do not repeat it.', { executionId: stored.executionId }, 'reconcile_first');
    if (result.snapshot.outcome !== 'succeeded' || !result.report?.success) {
      const run = this.service.store.require<RunRecord>('run', stored.runId);
      run.run.phase = 'terminal'; run.run.outcome = result.snapshot.outcome === 'cancelled' ? 'cancelled' : 'failed'; run.modelState = 'stopped';
      this.service.store.put('run', stored.runId, run);
      fail(409, result.report?.code || 'document_action_failed', 'execution', result.report?.summary || 'The host refused the document action.', { executionId: stored.executionId });
    }
    // A background poll can supersede the post-receipt observation. Retry only the
    // fresh read, once; the host effect remains bound to stored.executionId above.
    const observation = (await this.service.devices.discover(request.target.deviceId, undefined, true).catch(error => {
      if (!(error instanceof CloudError) || error.error.code !== 'discovery_superseded') throw error;
      return this.service.devices.discover(request.target.deviceId, undefined, true);
    })).targets;
    const source = metadata(request.target)!;
    let target: TargetAddress | undefined, fileRead: CanvasDocumentActionReceipt['fileRead'];
    if (request.action === 'open_exact') {
      let opened: ReturnType<NativeModuleOpens['verifyOpen']>;
      try {
        if (!this.nativeOpens) fail(409, 'document_exact_open_unavailable', 'capability', 'Exact native open is not available on this server.');
        opened = this.nativeOpens.verifyOpen(actor, request.moduleRef!, projectId, stored.executionId);
      } catch (error) {
        // Host success without a verifiable exact-open receipt is not success; the action stays failed.
        const run = this.service.store.require<RunRecord>('run', stored.runId);
        run.run.phase = 'terminal'; run.run.outcome = 'failed'; run.modelState = 'stopped';
        this.service.store.put('run', stored.runId, run);
        throw error;
      }
      if (execution.beforeDocumentIds?.some(value => value.toLowerCase() === opened.documentId)) fail(409, 'document_identity_reused', 'execution', 'The exact open returned an identity that was already open before dispatch.', { executionId: stored.executionId });
      target = observation.targets.find(entry => {
        const candidate = metadata(entry.target);
        return entry.availability === 'Ready' && candidate?.hostInstanceId === source.hostInstanceId && candidate.targetKind === 'Grasshopper'
          && candidate.scope === 'GhDocument' && documentId(entry.target)?.toLowerCase() === opened.documentId;
      })?.target;
      if (!target) throw new CloudError(409, 'document_identity_unconfirmed', 'execution', 'The exact open was verified, but the opened definition is not yet present in fresh discovery.', { executionId: stored.executionId }, 'retry_same_request');
    } else if (request.action === 'new' || request.action === 'open') {
      const returnedId = this.resultDocumentId(actor, projectId, execution, result);
      if (request.action === 'new' && execution.beforeDocumentIds?.includes(returnedId)) fail(409, 'document_identity_reused', 'execution', 'A new-document operation returned an identity that was already open before dispatch.', { executionId: stored.executionId });
      target = observation.targets.find(entry => {
        const candidate = metadata(entry.target);
        return entry.availability === 'Ready' && candidate?.hostInstanceId === source.hostInstanceId
          && candidate.targetKind === source.targetKind && documentId(entry.target) === returnedId;
      })?.target;
      if (!target) throw new CloudError(409, 'document_identity_unconfirmed', 'execution', 'The host succeeded, but the returned document identity is not yet present in fresh discovery.', { executionId: stored.executionId }, 'retry_same_request');
      if (request.action === 'open' && request.resourceId) { this.associateOpened(projectId, request.resourceId, target); fileRead = this.recordRead(stored.runId, request.resourceId, execution, result); }
    } else if (request.action === 'save_as' || request.action === 'snapshot') {
      target = observation.targets.find(entry => entry.availability === 'Ready' && targetIdentity(entry.target) === targetIdentity(request.target))?.target;
      if (!target) throw new CloudError(409, 'document_identity_unconfirmed', 'execution', 'The saved document is not present in fresh discovery.', { executionId: stored.executionId }, 'retry_same_request');
    } else if (observation.targets.some(entry => targetIdentity(entry.target) === targetIdentity(request.target))) {
      throw new CloudError(409, 'document_close_unconfirmed', 'execution', 'The host reported success, but the document is still observed as open.', { executionId: stored.executionId }, 'retry_same_request');
    }
    let artifactRefs = result.snapshot.artifactRefs.filter(ref => {
      try { return this.service.artifacts.authorize(actor, ref).name !== 'result.json'; } catch { return false; }
    });
    if (request.action === 'snapshot') {
      const outputs = artifactRefs.filter(ref => this.service.artifacts.authorize(actor, ref).name === request.name);
      if (outputs.length !== 1) fail(409, 'document_snapshot_missing', 'execution', 'Exactly one captured definition must be delivered.');
      if (source.targetKind === 'Rhino') this.verifyRhinoSnapshot(actor, projectId, execution, result, outputs[0]!);
      else verifyGhSnapshot(this.service.store, this.service.artifacts, actor, projectId, stored.executionId, outputs[0]!);
      artifactRefs = outputs;
    }
    const call = execution.submit.operationOrCode as OperationCall;
    const receipt = assertContract<CanvasDocumentActionReceipt>('CanvasDocumentActionReceipt', {
      actionId: execution.toolCallId, executionId: stored.executionId, action: request.action,
      operation: { name: call.name, version: call.version }, sourceTarget: request.target,
      ...(target ? { target } : {}), ...(fileRead ? { fileRead } : {}), observation, artifactRefs,
      message: request.action === 'open_exact' ? '宿主已按固定哈希精确打开该模块版本；未解算、未保存、未切换画布。' : request.action === 'snapshot' ? (source.targetKind === 'Rhino' ? '原生 Rhino 文档快照已保存到项目；原文档路径与保存状态保持不变。' : '原生定义快照已保存到项目；原文档路径与保存状态保持不变。') : request.action === 'close' ? '宿主已确认关闭；画布卡片仍保留为历史入口。'
        : request.action === 'save_as' ? '宿主已确认另存，项目副本已由 Connector 回传。'
          : '宿主已确认操作，并返回了新的精确文档身份。',
    });
    const run = this.service.store.require<RunRecord>('run', stored.runId);
    run.run.phase = 'terminal'; run.run.outcome = 'succeeded'; run.modelState = 'stopped';
    this.service.store.transaction(() => {
      this.service.store.put('run', stored.runId, run);
      this.service.store.put('canvas_document_action', key, { ...stored, receipt });
    });
    return structuredClone(receipt);
  }

  /**
   * The Rhino snapshot receipt must name the exact bytes delivered: the generation-bound `export_snapshot` call on
   * the admitted document, and a typed receipt whose document, digest, size and format match the one output.
   */
  private verifyRhinoSnapshot(actor: Actor, projectId: string, execution: ExecutionRecord, result: ExecutionResult, output: ArtifactRef): void {
    const call = execution.submit.operationOrCode, target = metadata(execution.submit.target);
    if (call.kind !== 'operation' || call.name !== RHINO_SNAPSHOT.name || call.version !== RHINO_SNAPSHOT.version || call.parameters.Path !== 'aimo-managed-output' || !Number.isSafeInteger(call.expectedGeneration)
      || target?.targetKind !== 'Rhino' || target.scope !== RHINO_SNAPSHOT.scope || !execution.submit.managedOutput)
      fail(409, 'native_snapshot_operation_invalid', 'execution', 'Expected an exact generation-bound native Rhino snapshot export.');
    const artifact = this.service.artifacts.authorize(actor, output);
    if (artifact.projectId !== projectId || artifact.sourceExecutionId !== execution.submit.executionId || artifact.availability !== 'available' || artifact.size < 1 || artifact.name !== execution.submit.managedOutput.name || !artifact.name.toLowerCase().endsWith('.3dm'))
      fail(409, 'native_snapshot_source_invalid', 'execution', 'Snapshot must be an available output of this project execution.');
    const body = this.receiptBody(actor, projectId, execution, result);
    const field = (name: string): unknown => body[name] ?? body[name[0]!.toLowerCase() + name.slice(1)];
    let documentId: string;
    try { documentId = assertContract<string>('Uuid', field('DocumentId')); }
    catch { fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot metadata has no valid document identity.'); }
    if (documentId.toLowerCase() !== target.documentId.toLowerCase() || field('ContentHash') !== artifact.contentHash || field('ByteLength') !== artifact.size || field('Format') !== '3dm' || typeof field('SourceModified') !== 'boolean')
      fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot identity, size, format or digest is inconsistent.');
  }

  private resultDocumentId(actor: Actor, projectId: string, execution: ExecutionRecord, result: ExecutionResult): string {
    const body = this.receiptBody(actor, projectId, execution, result);
    return assertContract<string>('Uuid', body.DocumentId ?? body.documentId);
  }

  private receiptBody(actor: Actor, projectId: string, execution: ExecutionRecord, result: ExecutionResult, maxBytes = 524_288): Record<string, unknown> {
    const ref = result.report?.dataArtifactRef;
    if (!ref) fail(409, 'document_result_missing', 'execution', 'The host success receipt did not include its typed document identity.', { executionId: execution.submit.executionId });
    const artifact = this.service.artifacts.authorize(actor, ref);
    if (artifact.projectId !== projectId || artifact.sourceExecutionId !== execution.submit.executionId || artifact.size > maxBytes) fail(409, 'document_result_invalid', 'execution', 'The typed document receipt is not bound to this execution.');
    const body = parseJson<unknown>(readFileSync(this.service.artifacts.path(ref), 'utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(409, 'document_result_invalid', 'execution', 'The typed document receipt is not a JSON object.');
    return body as Record<string, unknown>;
  }
}
