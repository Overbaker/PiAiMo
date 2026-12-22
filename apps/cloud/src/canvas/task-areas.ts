// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { projectFolders } from '../project-folders/service.js';
import type { ConversationModelPort } from '../conversation-model-port.js';
import { DurableVisualActions } from './durable-visual-actions.js';
import type { Artifact, ArtifactRef, Board, CanvasPlacement, CanvasResourceRef, CanvasTaskArea, CanvasTaskAreaCreate, CanvasTaskAreaUpdate, CanvasVisualAction, CanvasVisualActionReceipt, ProductEvent, RunLineage } from '@aimo/contracts';
import { rmSync } from 'node:fs';
import { readBoundary } from '../transcript-boundaries.js';
import { assertContract, canonicalJson } from '@aimo/contracts';
import { VIEW_CAPTURE_MEDIA_TYPE } from './view-capture.js';
import type { Actor } from '../auth.js';
import type { AiMoSessionService } from '../sessions.js';
import type { ConversationRecord, RunRecord } from '../records.js';
import { fail, id, now, digest } from '../store.js';
import { checked, recordKey, stableIdentity } from '../design-workflows/inputs.js';
import { targetIdentity } from '../working-set.js';
import { validateModelViewGeometry } from './model-view-validation.js';
import { workflowAdoptionSource } from '../design-workflows/run-controls.js';
import type { WorkflowRuns } from '../design-workflows/runs.js';
import { AnchorSeeding, REDRAFT_BRIEF_ANCHORS } from '../anchor-seeding.js';
import { REARRANGE_ROW, type RowComposition } from '../row-composition.js';
import { nextRowColumn } from './row-layout.js';
import { arrangementArea, groupRowPlacements, placementArtifact, recordAreaEdit } from './row-arrangement.js';
import type { AnchorAuthor } from '../anchor-entities.js';
import { approvalModeOf } from '../approval-mode.js';

const artifactKey = (ref: ArtifactRef): string => recordKey(ref.artifactId, ref.version);
const placementRefKey = (ref: CanvasResourceRef): string => recordKey(ref.kind, ref.resourceId, ref.version ?? '', ref.pageId ?? '');

export class CanvasTaskAreas {
  private readonly rearrangements = new Map<string, { hash: string; promise: Promise<CanvasVisualActionReceipt> }>();
  private readonly subscribed = new Set<string>();
  private readonly durableActions?: DurableVisualActions;
  private readonly anchorSeeding: AnchorSeeding;
  /** Workflow runs, when mounted, gate adoption of workflow outputs on verified evidence; other artifacts keep canvas rules. */
  constructor(private readonly service: AiMoSessionService, private readonly runs?: WorkflowRuns, private readonly model?: ConversationModelPort) {
    this.anchorSeeding = new AnchorSeeding(service, area => { this.watch(area); for (const runId of area.runRefs) this.projectRun(runId); }, model);
    if (model) this.durableActions = new DurableVisualActions(service, model, (actor, areaId) => this.stored(actor, areaId), (actor, area, action) => this.prepareAction(actor, area, action));
    for (const area of service.store.all<CanvasTaskArea>('canvas_task_area')) this.watch(area);
  }

  private access(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'canvas_user_required', 'auth', 'A user project session is required.');
    stableIdentity(projectId); this.service.project(actor, projectId);
  }

  private stored(actor: Actor, areaId: string): CanvasTaskArea {
    stableIdentity(areaId);
    const area = this.service.store.require<CanvasTaskArea>('canvas_task_area', areaId);
    this.access(actor, area.projectId); return area;
  }

  private reference(actor: Actor, projectId: string, ref: CanvasResourceRef): void {
    checked('CanvasResourceRef', ref);
    if (ref.kind === 'document') {
      if (actor.kind !== 'user' || !ref.target || ref.target.kind !== 'host_selector' || !ref.label || ref.version !== undefined || ref.pageId !== undefined) fail(400, 'canvas_document_ref_invalid', 'validation', 'Live document cards require one exact observed selector and label.');
      const device = this.service.devices.list(actor.principalId, projectId).find(value => value.deviceId === ref.target!.deviceId);
      if (!device) fail(403, 'canvas_resource_forbidden', 'auth', 'Live document device is not authorized for this user and project.');
      const identity = targetIdentity(ref.target), key = recordKey(projectId, identity);
      const known = this.service.store.get<{ projectId: string; principalId: string; target: typeof ref.target }>('canvas_document_identity', key);
      const observed = this.service.devices.observed(ref.target.deviceId).targets.targets.find(value => targetIdentity(value.target) === identity);
      if (!known && !observed) fail(409, 'canvas_document_unobserved', 'conflict', 'Choose a document from the current authorized observation before placing it.');
      if (known && (known.projectId !== projectId || known.principalId !== actor.principalId)) fail(403, 'canvas_resource_forbidden', 'auth', 'Live document identity belongs to another scope.');
      if (!known) this.service.store.put('canvas_document_identity', key, { projectId, principalId: actor.principalId, target: structuredClone(ref.target), label: ref.label, observedAt: this.service.devices.observed(ref.target.deviceId).targets.observedAt });
      return;
    }
    if (ref.kind === 'group') {
      // An area-local group box: its id names nothing in the project, so there is nothing to look up or authorize.
      if (ref.target || ref.version !== undefined || ref.pageId !== undefined) fail(400, 'canvas_group_ref_invalid', 'validation', 'A group box carries only its area-local id and name.');
      return;
    }
    if (ref.target || ref.label) fail(400, 'canvas_document_ref_invalid', 'validation', 'Only live document cards carry native target identity.');
    if (ref.kind === 'artifact') {
      if (!ref.version) fail(400, 'canvas_version_required', 'validation', 'Artifact placements require an exact version.');
      const artifact = this.service.store.require<Artifact>('artifact', `${ref.resourceId}:${ref.version}`);
      if (artifact.projectId !== projectId) fail(403, 'canvas_resource_forbidden', 'auth', 'Artifact belongs to another project.');
      return;
    }
    if (ref.kind === 'task') {
      if (this.service.store.require<RunRecord>('run', ref.resourceId).projectId !== projectId) fail(403, 'canvas_resource_forbidden', 'auth', 'Task belongs to another project.');
      return;
    }
    const bucket = ref.kind === 'workflow' ? 'design_workflow' : ref.kind === 'module' ? 'design_module' : 'design_resource';
    const value = this.service.store.require<{ projectId: string }>(bucket, ref.resourceId);
    if (value.projectId !== projectId) fail(403, 'canvas_resource_forbidden', 'auth', 'Resource belongs to another project.');
    if (ref.version !== undefined && ref.kind === 'workflow') this.service.store.require('design_workflow_version', `${ref.resourceId}:${ref.version}`);
    if (ref.version !== undefined && ref.kind === 'module') this.service.store.require('design_module_version', recordKey(ref.resourceId, ref.version));
  }

  private validate(actor: Actor, area: CanvasTaskArea): void {
    checked('CanvasTaskArea', area);
    if (!area.title.trim()) fail(400, 'canvas_title_invalid', 'validation', 'Task area requires a readable title.');
    const ids = new Map<string, CanvasPlacement>(), groupIds = new Set<string>();
    for (const placement of area.placements) {
      if (ids.has(placement.placementId)) fail(400, 'canvas_placement_duplicate', 'validation', 'Placement identities must be unique.');
      if (placement.resourceRef.kind === 'group') {
        if (groupIds.has(placement.resourceRef.resourceId)) fail(400, 'canvas_group_duplicate', 'validation', 'Group identities must be unique within the area.');
        groupIds.add(placement.resourceRef.resourceId);
      }
      ids.set(placement.placementId, placement); this.reference(actor, area.projectId, placement.resourceRef);
      if (placement.modelView) {
        const ref = placement.resourceRef;
        const content = ref.kind === 'artifact' ? { artifactId: ref.resourceId, version: ref.version }
          : ref.kind === 'resource' ? this.service.store.require<{ artifactRef?: ArtifactRef }>('design_resource', ref.resourceId).artifactRef : undefined;
        if (!content || content.artifactId !== placement.modelView.artifactRef.artifactId || content.version !== placement.modelView.artifactRef.version) fail(400, 'canvas_model_view_mismatch', 'validation', 'Model view must identify the exact content version of its placement.');
        const artifact = this.service.artifacts.authorize(actor, placement.modelView.artifactRef);
        if (artifact.mediaType !== 'model/gltf-binary' && !/\.glb$/i.test(artifact.name)) fail(400, 'canvas_model_view_format', 'validation', 'Saved model views require GLB content.');
        validateModelViewGeometry(placement.modelView);
      }
    }
    for (const placement of area.placements) {
      const seen = new Set<string>([placement.placementId]); let parent = placement.parentPlacementId;
      while (parent) {
        if (seen.has(parent)) fail(400, 'canvas_containment_cycle', 'validation', 'Canvas groups cannot contain themselves.');
        const ancestor = ids.get(parent); if (!ancestor) fail(400, 'canvas_parent_missing', 'validation', 'Canvas parent does not exist.');
        seen.add(parent); parent = ancestor.parentPlacementId;
      }
    }
    const input = area.draft.taskInput;
    if (area.draft.selectedTarget) {
      if (actor.kind !== 'user') fail(403, 'canvas_user_required', 'auth', 'A user project session is required.');
      this.service.auth.useDevice(actor.principalId, area.draft.selectedTarget.deviceId, area.projectId);
    }
    const deviceRefs = new Set<string>();
    for (const input of area.draft.deviceFiles ?? []) {
      if (actor.kind !== 'user') fail(403, 'canvas_user_required', 'auth', 'A user project session is required.');
      const key = canonicalJson(input.fileRef);
      if (deviceRefs.has(key)) fail(400, 'canvas_device_input_duplicate', 'validation', 'Device input identities must be unique.');
      deviceRefs.add(key);
      const metadata = this.service.deviceInputs.describeInput(actor.principalId, area.projectId, input.fileRef.deviceId, input.fileRef);
      if (metadata.name !== input.name || metadata.mediaType !== input.mediaType) fail(409, 'canvas_device_input_changed', 'conflict', 'Device file metadata must match its verified registration.');
      if (area.draft.selectedTarget && area.draft.selectedTarget.deviceId !== input.fileRef.deviceId) fail(409, 'device_file_device_conflict', 'conflict', 'Draft device files must belong to the chosen execution device.');
    }
    if (input && !area.placements.some(value => value.placementId === input.placementId && value.resourceRef.kind === 'task' && value.resourceRef.resourceId === input.runId)) fail(409, 'canvas_task_source_unavailable', 'conflict', 'The task input must be a task card of this area.');
    for (const ref of area.workflowRefs) {
      this.reference(actor, area.projectId, { kind: 'workflow', resourceId: ref.workflowId, version: ref.version });
    }
    const layoutIds = new Set<string>();
    for (const layout of area.workflowLayouts ?? []) {
      this.reference(actor, area.projectId, { kind: 'workflow', resourceId: layout.workflowId, ...(layout.version !== undefined ? { version: layout.version } : {}) });
      const key = JSON.stringify([layout.workflowId, layout.version ?? null, layout.instancePath]);
      if (layoutIds.has(key) || new Set(layout.nodes.map(node => node.instanceId)).size !== layout.nodes.length) fail(400, 'canvas_layout_duplicate', 'validation', 'Workflow views and node positions must have unique identities.');
      layoutIds.add(key);
      // Groups are presentation only: their members must be nodes of this same view, never a run input.
      const nodeIds = new Set(layout.nodes.map(node => node.instanceId)), workflowGroups = new Set<string>();
      for (const group of layout.groups ?? []) {
        if (workflowGroups.has(group.groupId) || new Set(group.instanceIds).size !== group.instanceIds.length) fail(400, 'canvas_group_duplicate', 'validation', 'Workflow groups and their members must be unique.');
        if (!group.title.trim()) fail(400, 'canvas_group_title_invalid', 'validation', 'A group requires a readable name.');
        if (group.instanceIds.some(instanceId => !nodeIds.has(instanceId))) fail(400, 'canvas_group_member_invalid', 'validation', 'Workflow group members must be nodes of the same view.');
        workflowGroups.add(group.groupId);
      }
      // Layouts retain obsolete instance paths after graph edits; they never grant execution scope.
    }
    for (const conversationId of new Set([...area.discussionRefs, ...area.runRefs.flatMap(runId => this.service.store.get<RunRecord>('run', runId)?.run.conversationId ?? [])])) {
      const conversation = this.service.store.require<ConversationRecord>('conversation', conversationId);
      if (conversation.summary.projectId !== area.projectId) fail(403, 'canvas_discussion_forbidden', 'auth', 'Discussion belongs to another project.');
    }
    for (const runId of area.runRefs) {
      const run = this.service.store.require<RunRecord>('run', runId);
      if (run.projectId !== area.projectId || run.run.frozenInput.boardId !== area.boardId) fail(403, 'canvas_run_forbidden', 'auth', 'Task belongs to another project or board.');
    }
    for (const view of area.draft.modelViews ?? []) {
      validateModelViewGeometry(view);
      const artifact = this.service.artifacts.authorize(actor, view.artifactRef);
      if (artifact.projectId !== area.projectId || artifact.mediaType !== 'model/gltf-binary' && !/\.glb$/i.test(artifact.name)) fail(400, 'canvas_model_view_format', 'validation', 'Model input requires a GLB in this project.');
      if (!area.draft.references.some(card => artifactKey(card.artifactRef) === artifactKey(view.artifactRef))) fail(400, 'canvas_model_input_missing', 'validation', 'A model view requires the same exact model among explicit inputs.');
    }
    for (const ref of [...area.adoptedRefs, ...area.draft.references.map(card => card.artifactRef)]) this.reference(actor, area.projectId, { kind: 'artifact', resourceId: ref.artifactId, version: ref.version });
  }

  private watch(area: CanvasTaskArea): void {
    for (const conversationId of area.discussionRefs) {
      if (this.subscribed.has(conversationId)) continue;
      this.subscribed.add(conversationId);
      this.service.store.events.on(conversationId, (event: ProductEvent | undefined) => {
        // Settlement wakes carry no event.
        if (!event?.runId || !['run.stateChanged', 'run.finished', 'artifact.available'].includes(event.type)) return;
        // Projection failures cannot turn a confirmed host result into a failed run.
        try { this.projectRun(event.runId); }
        catch (error) {
          try { this.service.store.put('canvas_projection_error', event.runId, { occurredAt: now(), code: error instanceof Error ? error.name : 'projection_error' }); }
          catch { /* The original run outcome remains authoritative even if storage cannot record diagnostics. */ }
        }
      });
    }
  }

  create(actor: Actor, projectId: string, input: CanvasTaskAreaCreate): CanvasTaskArea {
    checked('CanvasTaskAreaCreate', input); this.access(actor, projectId);
    const created = this.service.store.transaction(() => {
      const board = this.service.board(actor, input.boardId);
      if (board.projectId !== projectId) fail(403, 'canvas_board_forbidden', 'auth', 'Board belongs to another project.');
      const defaultArea = input.defaultArea && this.service.store.get<string>('canvas_default_area', board.boardId);
      if (defaultArea) return this.stored(actor, defaultArea);
      const key = recordKey(projectId, actor.kind === 'user' ? actor.principalId : '', input.clientRequestId);
      const receipt = this.service.store.get<{ areaId: string; hash: string }>('canvas_area_create', key);
      if (receipt) {
        if (receipt.hash !== digest(input)) fail(409, 'canvas_request_conflict', 'conflict', 'Request identity was used for another task area.');
        return this.stored(actor, receipt.areaId);
      }
      if (board.revision !== input.expectedBoardRevision) fail(409, 'canvas_board_stale', 'conflict', 'Board changed before task area creation.');
      const timestamp = now(), areaId = id();
      const area: CanvasTaskArea = { areaId, projectId, boardId: board.boardId, revision: 0, boardRevision: board.revision + 1, title: input.title, workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements: input.defaultArea ? board.cards.map(card => ({ placementId: card.cardId, resourceRef: { kind: 'artifact', resourceId: card.artifactRef.artifactId, version: card.artifactRef.version, pageId: card.pageId }, position: card.position, width: card.width, height: card.height, collapsed: false, locked: false })) : [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: timestamp, updatedAt: timestamp };
      const folderContext = projectFolders(this.service).defaultContext(actor, projectId);
      if (folderContext) area.draft.executionContext = folderContext;
      this.validate(actor, area); this.service.store.admit();
      this.service.store.put('board', board.boardId, { ...board, revision: board.revision + 1, updatedAt: timestamp });
      this.service.store.put('canvas_task_area', areaId, area);
      this.service.store.put('canvas_area_create', key, { areaId, hash: digest(input) });
      if (input.defaultArea) this.service.store.put('canvas_default_area', board.boardId, areaId);
      return area;
    });
    this.watch(created); return structuredClone(created);
  }

  preflightCapture(actor: Actor, projectId: string, areaId: string, hasImage: boolean): void {
    const area = this.stored(actor, areaId);
    if (area.projectId !== projectId) fail(403, 'capture_destination_forbidden', 'auth', 'Capture belongs to another project.');
    if (hasImage && area.placements.length >= 2000) fail(409, 'capture_area_full', 'conflict', 'Remove a card or choose another task area, then resend.');
    this.validate(actor, area);
  }

  /** A capture commits placement, draft references and notifications with the same area/board revisions. */
  receiveCapture(actor: Actor, receipt: import('@aimo/contracts').CaptureStored, record: import('@aimo/contracts').ViewCaptureRecord, placeAt?: { x: number; y: number }, replacesRecord?: ArtifactRef): CanvasTaskArea {
    return this.service.store.transaction(() => {
      const area = this.stored(actor, receipt.areaId);
      if (area.projectId !== receipt.projectId) fail(403, 'capture_destination_forbidden', 'auth', 'Capture belongs to another project.');
      const board = this.service.board(actor, area.boardId), ref = receipt.imageRef ?? receipt.recordRef;
      const existing = area.placements.find(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === ref.artifactId && placement.resourceRef.version === ref.version);
      let changed = false;
      const position = existing?.position ?? placeAt ?? { x: nextRowColumn(area.placements.map(placement => ({ ...absolutePosition(area.placements, placement), width: placement.width, height: placement.height }))), y: 0 };
      const card = { cardId: existing?.placementId ?? id(), artifactRef: ref, pageId: 'page-1', position, width: 360, height: 260, rotation: 0, label: record.viewportName };
      if (receipt.imageRef && !existing) {
        if (area.placements.length >= 2000) fail(409, 'capture_area_full', 'conflict', 'Remove a card or choose another task area, then resend.');
        changed = true;
        area.placements.push({ placementId: card.cardId, resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, position, width: card.width, height: card.height, collapsed: false, locked: false });
      }
      const submitting = this.service.store.db.prepare("SELECT id, data FROM records WHERE bucket='canvas_durable_action' AND json_extract(data,'$.receipt') IS NULL").all().some(row => {
        const action = JSON.parse(String(row.data)) as { conversationId: string };
        let owner: unknown; try { owner = JSON.parse(String(row.id))[0]; } catch { /* Older action rows use a plain identity. */ }
        return owner === area.areaId || area.discussionRefs.includes(action.conversationId);
      });
      if (!submitting) {
        if (replacesRecord) {
          const references = area.draft.references.filter(value => value.artifactRef.artifactId !== replacesRecord.artifactId || value.artifactRef.version !== replacesRecord.version);
          changed = changed || references.length !== area.draft.references.length;
          area.draft.references = references;
        }
        const refs = receipt.imageRef && area.draft.references.length < 127 ? [receipt.imageRef, receipt.recordRef] : [receipt.recordRef];
        for (const reference of refs) if (area.draft.references.length < 128 && !area.draft.references.some(value => value.artifactRef.artifactId === reference.artifactId && value.artifactRef.version === reference.version)) {
          area.draft.references.push({ ...card, cardId: reference === receipt.imageRef ? card.cardId : id(), artifactRef: reference });
          changed = true;
        }
      }
      if (!changed && receipt.imageRef) return structuredClone(area);
      area.revision++; area.boardRevision = board.revision + 1; area.updatedAt = now();
      this.validate(actor, area);
      this.service.store.put('board', board.boardId, { ...board, revision: area.boardRevision, updatedAt: area.updatedAt });
      this.service.store.put('canvas_task_area', area.areaId, area);
      for (const conversationId of area.discussionRefs) this.service.store.append(conversationId, 'canvas.capture_received', { ...receipt, deviceId: record.document.deviceId });
      return structuredClone(area);
    });
  }

  read(actor: Actor, areaId: string): CanvasTaskArea {
    const area = this.stored(actor, areaId);
    this.anchorSeeding.open(actor, area);
    for (const runId of area.runRefs) this.projectRun(runId);
    const current = this.stored(actor, areaId);
    return { ...current, boardRevision: this.service.board(actor, current.boardId).revision };
  }

  list(actor: Actor, projectId: string): CanvasTaskArea[] {
    this.access(actor, projectId);
    return this.service.store.all<CanvasTaskArea>('canvas_task_area').filter(area => area.projectId === projectId).map(area => this.read(actor, area.areaId));
  }

  update(actor: Actor, areaId: string, input: CanvasTaskAreaUpdate, author?: Extract<AnchorAuthor, { kind: 'agent' }>): CanvasTaskArea {
    checked('CanvasTaskAreaUpdate', input);
    const result = this.service.store.transaction(() => {
      const current = this.stored(actor, areaId), board = this.service.board(actor, current.boardId);
      if (current.revision !== input.expectedRevision || board.revision !== input.expectedBoardRevision) fail(409, 'canvas_area_stale', 'conflict', 'Area or board changed; preserve the draft and reload the accepted state.');
      const { expectedRevision: _areaRevision, expectedBoardRevision: _boardRevision, ...changes } = input;
      const area: CanvasTaskArea = { ...current, ...structuredClone(changes), revision: current.revision + 1, boardRevision: board.revision + 1, updatedAt: now() };
      this.validate(actor, area); this.service.store.admit();
      this.service.store.put('board', board.boardId, { ...board, revision: area.boardRevision, updatedAt: area.updatedAt });
      if (canonicalJson(current.adoptedRefs) !== canonicalJson(area.adoptedRefs)) {
        // Newly adopted outputs of a workflow run must carry verified node evidence (409 otherwise); adoption never writes a host.
        const previous = new Set(current.adoptedRefs.map(artifactKey));
        const workflowSources = new Map(area.adoptedRefs.filter(ref => !previous.has(artifactKey(ref))).flatMap(ref => {
          const sourceRunId = this.service.store.require<Artifact>('artifact', `${ref.artifactId}:${ref.version}`).sourceRunId;
          const source = this.runs && sourceRunId && this.service.store.get('design_workflow_run', sourceRunId) ? workflowAdoptionSource(this.runs, actor, ref) : undefined;
          return source ? [[artifactKey(ref), source] as const] : [];
        }));
        this.service.store.put('canvas_adoption', recordKey(areaId, area.revision), {
          areaId, projectId: area.projectId, revision: area.revision,
          principalId: actor.kind === 'user' ? actor.principalId : '',
          previousRefs: structuredClone(current.adoptedRefs), adoptedRefs: structuredClone(area.adoptedRefs),
          sources: area.adoptedRefs.map(ref => {
            const artifact = this.service.store.require<Artifact>('artifact', `${ref.artifactId}:${ref.version}`);
            const workflow = workflowSources.get(artifactKey(ref));
            return { artifactRef: ref, parentRefs: artifact.parentRefs ?? [], ...(artifact.sourceRunId ? { sourceRunId: artifact.sourceRunId } : {}), ...(workflow ? { workflow } : {}) };
          }), adoptedAt: area.updatedAt,
        });
      }
      recordAreaEdit(this.service.store, current, area, author ?? { kind: 'human', principalId: actor.kind === 'user' ? actor.principalId : '', at: area.updatedAt });
      this.service.store.put('canvas_task_area', areaId, area); return area;
    });
    this.watch(result); return structuredClone(result);
  }

  async submitRouted(actor: Actor, areaId: string, action: CanvasVisualAction): Promise<CanvasVisualActionReceipt> {
    if (action.command) {
      checked('CanvasVisualAction', action);
      if (!this.model?.isDurable(action.conversationId)) fail(409, 'canvas_planner_unavailable', 'conflict', 'Canvas arrangement requires an available Durable conversation.');
      if ([REARRANGE_ROW, REDRAFT_BRIEF_ANCHORS].includes(action.intent.intent.trim())) fail(400, 'canvas_command_scope_invalid', 'validation', 'Canvas arrangement cannot execute other command shortcuts.');
    }
    if (action.intent.intent.trim() === REARRANGE_ROW) return this.rearrange(actor, areaId, action);
    if (action.intent.intent.trim() === REDRAFT_BRIEF_ANCHORS) {
      checked('CanvasVisualAction', action);
      const area = this.stored(actor, areaId);
      const prior = this.anchorSeeding.priorRedraft(actor, area, action);
      if (prior) return structuredClone(prior);
      this.prepareAction(actor, area, action);
      if (this.service.board(actor, area.boardId).revision !== action.intent.expectedBoardRevision) fail(409, 'canvas_board_stale', 'conflict', 'Board changed before redrafting.');
      return this.anchorSeeding.redraft(actor, area, action);
    }
    const accepted = this.model?.isDurable(action.conversationId)
      ? await this.durableActions!.submit(actor, areaId, action) : this.submit(actor, areaId, action);
    this.watch(accepted.area);
    this.projectRun(accepted.receipt.runId);
    return accepted;
  }

  /** previousRunId is the existing wire field identifying the row; rearranging never admits a new run. */
  private async rearrange(actor: Actor, areaId: string, action: CanvasVisualAction): Promise<CanvasVisualActionReceipt> {
    checked('CanvasVisualAction', action);
    const area = this.stored(actor, areaId), hash = digest(action);
    const key = recordKey(areaId, actor.kind === 'user' ? actor.principalId : '', action.clientRequestId);
    const prior = this.service.store.get<{ hash: string; value: CanvasVisualActionReceipt }>('canvas_row_rearrange', key);
    if (prior) { if (prior.hash !== hash) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.'); return structuredClone(prior.value); }
    const pending = this.rearrangements.get(key);
    if (pending) { if (pending.hash !== hash) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.'); return pending.promise; }
    const runId = action.intent.previousRunId;
    if (!runId) fail(400, 'canvas_row_run_required', 'validation', 'Identify the row with intent.previousRunId.');
    const record = this.service.getRun(actor, runId);
    if (actor.kind !== 'user' || record.principalId !== actor.principalId || record.projectId !== area.projectId || record.run.frozenInput.boardId !== area.boardId || record.run.conversationId !== action.conversationId || !area.runRefs.includes(runId) || action.intent.boardId !== area.boardId || action.intent.clientRequestId !== action.clientRequestId) fail(403, 'canvas_row_forbidden', 'auth', 'The row does not belong to this action scope.');
    if (record.run.phase !== 'terminal' || !record.completion) fail(409, 'canvas_row_unfinished', 'conflict', 'Only a verified finished row can be rearranged.');
    if (area.revision !== action.expectedAreaRevision || this.service.board(actor, area.boardId).revision !== action.intent.expectedBoardRevision || this.service.getWorkingSet(actor, action.conversationId).revision !== action.expectedWorkingSetRevision) fail(409, 'canvas_area_stale', 'conflict', 'The row changed before rearranging.');
    if (action.scope) fail(400, 'canvas_row_scope_rejected', 'validation', 'Rearranging cannot change the execution scope.');
    const promise = (async () => {
      await this.service.composition.compose(runId, true);
      this.projectRun(runId);
      const run = this.service.getRun(actor, runId).run;
      const value: CanvasVisualActionReceipt = { area: this.read(actor, areaId), receipt: { runId, conversationId: run.conversationId, phase: run.phase, outcome: run.outcome, acceptedAt: run.acceptedAt, revision: run.revision, eventCursor: this.service.store.cursor(run.conversationId) } };
      this.service.store.put('canvas_row_rearrange', key, { hash, value });
      return structuredClone(value);
    })().finally(() => { if (this.rearrangements.get(key)?.promise === promise) this.rearrangements.delete(key); });
    this.rearrangements.set(key, { hash, promise }); return promise;
  }

  private prepareAction(actor: Actor, area: CanvasTaskArea, action: CanvasVisualAction) {
    if (area.revision !== action.expectedAreaRevision) fail(409, 'canvas_area_stale', 'conflict', 'Area changed before submitting the visual action.');
    const conversation = this.service.store.require<ConversationRecord>('conversation', action.conversationId);
    if (conversation.summary.projectId !== area.projectId || action.intent.boardId !== area.boardId || action.intent.clientRequestId !== action.clientRequestId) fail(403, 'canvas_action_forbidden', 'auth', 'Visual action has a different project, board or request identity.');
    if (area.discussionRefs.length && !area.discussionRefs.includes(action.conversationId)) this.admitThread(actor, area, conversation, action.conversationId);
    const scope = this.service.getWorkingSet(actor, action.conversationId);
    if (scope.revision !== action.expectedWorkingSetRevision) fail(409, 'working_set_stale', 'conflict', 'Working scope changed before submission.');
    if (action.command?.kind === 'canvas-arrangement') {
      if (action.scope || action.intent.selectedTarget || action.intent.executionContext || action.intent.inputArtifactRefs.length || action.intent.selectionRefs.length || action.intent.annotations.length || action.intent.modelViews?.length || action.intent.inputResourceIds?.length || action.intent.inputDeviceFileRefs?.length || action.intent.deviceInputLeaseId || action.intent.programArtifactRef || action.intent.designVerification || action.intent.designBasis) fail(400, 'canvas_command_scope_invalid', 'validation', 'Canvas arrangement uses placement selection, not document inputs or host scope changes.');
      if (!area.placements.length || area.placements.length > 149 || area.runRefs.length >= 1000 || action.command.selectedPlacementIds.some(id => !area.placements.some(p => p.placementId === id))) fail(400, 'canvas_command_scope_invalid', 'validation', 'Choose existing cards in this canvas.');
      // The local arrangement editor never consumes or interprets the ordinary generation draft.
      return { scope, source: undefined, mode: 'continue' as const, position: this.followingPosition(area, action.conversationId) };
    }
    const references = new Set(area.draft.references.map(card => artifactKey(card.artifactRef)));
    if (canonicalJson(action.intent.modelViews ?? []) !== canonicalJson(area.draft.modelViews ?? [])) fail(409, 'canvas_model_inputs_changed', 'conflict', 'Model views differ from the explicitly saved inputs.');
    const submitted = new Set(action.intent.inputArtifactRefs.map(artifactKey));
    // Beyond the saved references, only their marked copies and view-capture records may ride along.
    const derived = (key: string) => { const ref = action.intent.inputArtifactRefs.find(value => artifactKey(value) === key)!, artifact = this.service.artifacts.get(ref); return artifact.projectId === area.projectId && artifact.availability === 'available' && (artifact.mediaType === 'image/png' || artifact.mediaType === VIEW_CAPTURE_MEDIA_TYPE) && artifact.parentRefs.some(parent => references.has(artifactKey(parent))); };
    if ([...references].some(key => !submitted.has(key)) || [...submitted].some(key => !references.has(key) && !derived(key))) fail(409, 'canvas_inputs_changed', 'conflict', 'Visual action inputs differ from the saved area draft.');
    const pages = new Set(area.draft.references.map(card => recordKey(artifactKey(card.artifactRef), card.pageId)));
    if ([...action.intent.selectionRefs, ...action.intent.annotations].some(value => !pages.has(recordKey(artifactKey(value.artifactRef), value.pageId)))) fail(409, 'canvas_inputs_changed', 'conflict', 'Visual action page references differ from the saved draft.');
    const deviceFiles = (area.draft.deviceFiles ?? []).map(input => canonicalJson(input.fileRef)).sort();
    if (canonicalJson(deviceFiles) !== canonicalJson((action.intent.inputDeviceFileRefs ?? []).map(ref => canonicalJson(ref)).sort())) fail(409, 'canvas_inputs_changed', 'conflict', 'Visual action device inputs differ from the saved area draft.');
    if (deviceFiles.length && canonicalJson(action.intent.selectedTarget ?? null) !== canonicalJson(area.draft.selectedTarget ?? null)) fail(409, 'canvas_inputs_changed', 'conflict', 'Choose and save the exact execution target for device-only inputs before submitting.');
    const source = this.taskSource(actor, area, action);
    const mode: RunLineage['mode'] = source && (source.run.run.phase !== 'terminal' || this.service.store.all<RunRecord>('run').filter(run => run.run.conversationId === source.run.run.conversationId).at(-1)?.run.runId !== source.run.run.runId) ? 'fork' : 'continue';
    if (area.runRefs.length >= 1000) fail(409, 'canvas_run_limit', 'conflict', 'This task area already contains 1000 tasks.');
    if (area.placements.length >= 2000) fail(409, 'canvas_placement_limit', 'conflict', 'There is no room for another visual task; organize this area before submitting.');
    if (source && mode === 'fork') {
      if (action.scope) fail(400, 'fork_scope_rejected', 'validation', 'A branch starts from a copy of the source scope; change it on the branch after it is created.');
      if (area.discussionRefs.length >= 128) fail(409, 'canvas_discussion_limit', 'conflict', 'This task area already has the maximum number of discussion threads.');
    }
    return { scope, source, mode, position: source ? taskPosition(area.placements, source.placement, mode, this.runPlacements(area, source.run.run.runId)) : this.followingPosition(area, action.conversationId) };
  }

  /**
   * A turn without an address continues its conversation's latest turn in this area, by the same rule the canvas
   * projects it with (row-collision D3); only a conversation's first turn here opens a new column. A seed, not a
   * no-overlap promise: the canvas projection owns collision.
   */
  private followingPosition(area: CanvasTaskArea, conversationId: string): { x: number; y: number } | undefined {
    for (const runId of [...area.runRefs].reverse()) {
      if (this.service.store.get<RunRecord>('run', runId)?.run.conversationId !== conversationId) continue;
      const task = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
      if (task) return taskPosition(area.placements, task, 'continue', this.runPlacements(area, runId));
    }
    return undefined;
  }

  submit(actor: Actor, areaId: string, action: CanvasVisualAction): CanvasVisualActionReceipt {
    checked('CanvasVisualAction', action);
    this.model?.requireLegacy(actor, action.conversationId);
    let installed: { conversationId: string; transcriptPath: string } | undefined;
    const accept = () => this.service.store.transaction(() => {
      const area = this.stored(actor, areaId);
      const key = recordKey(areaId, actor.kind === 'user' ? actor.principalId : '', action.clientRequestId);
      const old = this.service.store.get<{ hash: string; value: CanvasVisualActionReceipt }>('canvas_visual_action', key);
      if (old) { if (old.hash !== digest(action)) fail(409, 'canvas_request_conflict', 'conflict', 'Action identity was reused with different input.'); return old.value; }
      if (area.revision !== action.expectedAreaRevision) fail(409, 'canvas_area_stale', 'conflict', 'Area changed before submitting the visual action.');
      const { scope, source, mode, position } = this.prepareAction(actor, area, action);
      if (action.scope) {
        if (action.scope.expectedRevision !== scope.revision) fail(409, 'working_set_stale', 'conflict', 'Scope change has an obsolete revision.');
        this.service.updateWorkingSet(actor, action.conversationId, action.scope);
      }
      const fork = source && mode === 'fork' ? this.service.forkConversation(actor, source.run) : undefined;
      if (fork) installed = fork;
      // A branch joins the area as another discussion thread; the canvas follows it from the receipt.
      const conversationId = fork?.conversationId ?? action.conversationId;
      const discussionRefs = [...new Set([...area.discussionRefs, conversationId])];
      checked('CanvasTaskArea', { ...area, discussionRefs, runRefs: [...area.runRefs, 'pending-run'] });
      const frozenIntent = structuredClone(action.intent);
      frozenIntent.inputArtifactRefs = [...new Map([...frozenIntent.inputArtifactRefs, ...area.adoptedRefs].map(ref => [artifactKey(ref), ref])).values()];
      const lineage: RunLineage | undefined = source && { sourceRunId: source.run.run.runId, sourceConversationId: source.run.run.conversationId, mode, boundaryEntryId: fork?.boundaryEntryId ?? source.run.run.transcriptBoundary?.endEntryId ?? readBoundary(this.service.store.require<ConversationRecord>('conversation', source.run.run.conversationId).transcriptPath, source.run.run.runId)?.endEntryId ?? null };
      const receipt = this.service.submit(actor, conversationId, frozenIntent, lineage);
      const { taskInput: _consumed, ...draft } = area.draft;
      const next: CanvasTaskArea = { ...area, draft, revision: area.revision + 1, discussionRefs, runRefs: [...new Set([...area.runRefs, receipt.runId])], updatedAt: now() };
      const x = nextRowColumn(next.placements.map(placement => ({ ...absolutePosition(next.placements, placement), width: placement.width, height: placement.height })));
      next.placements = [...next.placements, { placementId: id(), resourceRef: { kind: 'task', resourceId: receipt.runId }, position: position ?? { x, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }];
      checked('CanvasTaskArea', next); this.service.store.put('canvas_task_area', areaId, next);
      const value = { area: next, receipt };
      this.service.store.put('canvas_visual_action', key, { hash: digest(action), value }); return value;
    });
    let accepted: CanvasVisualActionReceipt;
    try { accepted = accept(); }
    catch (error) {
      // Events are emitted after COMMIT; a failing listener must not delete a committed branch's transcript.
      if (installed && !this.service.store.get('conversation', installed.conversationId)) rmSync(installed.transcriptPath, { force: true });
      throw error;
    }
    this.watch(accepted.area); return structuredClone(accepted);
  }

  /** The saved task input names one exact task card of this area; the request must name that task and its conversation. */
  private taskSource(actor: Actor, area: CanvasTaskArea, action: CanvasVisualAction): { run: RunRecord; placement: CanvasPlacement } | undefined {
    const input = area.draft.taskInput;
    if (!input) return;
    if (action.intent.previousRunId !== input.runId) fail(409, 'canvas_task_input_changed', 'conflict', 'The task input differs from the saved area draft.');
    const run = this.service.store.get<RunRecord>('run', input.runId), placement = area.placements.find(value => value.placementId === input.placementId);
    if (!run || !placement || placement.resourceRef.kind !== 'task' || placement.resourceRef.resourceId !== input.runId) fail(409, 'canvas_task_source_unavailable', 'conflict', 'The selected task is no longer available in this area.');
    if (actor.kind !== 'user' || run.principalId !== actor.principalId || run.projectId !== area.projectId || run.run.frozenInput.boardId !== area.boardId || !area.runRefs.includes(input.runId) || !area.discussionRefs.includes(run.run.conversationId)) fail(403, 'canvas_task_source_forbidden', 'auth', 'The selected task is outside this user, project or task area.');
    if (action.conversationId !== run.run.conversationId) fail(409, 'canvas_task_input_changed', 'conflict', 'The request must address the selected task\'s conversation.');
    return { run, placement };
  }

  /**
   * A concurrent thread on the same canvas: a conversation this user just created in this project, with no
   * task yet and no other area, joins the area's discussions when its first visual action is accepted.
   */
  private admitThread(actor: Actor, area: CanvasTaskArea, conversation: ConversationRecord, conversationId: string): void {
    if (actor.kind !== 'user' || conversation.principalId !== actor.principalId) fail(403, 'canvas_action_forbidden', 'auth', 'Visual action must use a discussion associated with this area or a new one of your own.');
    if (this.service.store.all<CanvasTaskArea>('canvas_task_area').some(other => other.areaId !== area.areaId && other.discussionRefs.includes(conversationId))) fail(403, 'canvas_action_forbidden', 'auth', 'This discussion belongs to another task area.');
    if (this.service.store.all<RunRecord>('run').some(run => run.run.conversationId === conversationId)) fail(409, 'canvas_discussion_not_new', 'conflict', 'Only a new discussion can join a task area as another thread.');
    if (area.discussionRefs.length >= 128) fail(409, 'canvas_discussion_limit', 'conflict', 'This task area already has the maximum number of discussion threads.');
  }

  /** Source run identities, not current browser focus, determine delivery placement. */
  private runPlacements(area: CanvasTaskArea, runId: string): CanvasPlacement[] {
    const run = this.service.store.get<RunRecord>('run', runId)?.run;
    const delivered = new Set((run?.deliverableRefs ?? []).map(artifactKey));
    return area.placements.filter(placement => {
      const ref = placement.resourceRef;
      if (ref.kind === 'artifact') return delivered.has(artifactKey({ artifactId: ref.resourceId, version: ref.version! }));
      const artifact = ref.kind === 'resource' ? this.service.store.get<{ artifactRef?: ArtifactRef }>('design_resource', ref.resourceId)?.artifactRef : undefined;
      return artifact !== undefined && delivered.has(artifactKey(artifact));
    });
  }

  private projectRun(runId: string): void {
    const record = this.service.store.get<RunRecord>('run', runId); if (!record) return;
    if (record.run.phase === 'terminal' && this.service.devices.captureEffects) {
      for (const execution of this.service.store.all<import('../records.js').ExecutionRecord>('execution')) {
        if (execution.submit.runId === runId && execution.result?.report?.effects?.createdIds.length) this.service.devices.captureEffects(execution);
      }
    }
    const composition = this.service.composition.state(runId);
    if (composition?.status === 'pending') return;
    const spec = composition?.status === 'ready' ? composition.composition : undefined;
    const refs = spec ? [...spec.primary, ...spec.supporting] : record.run.deliverableRefs ?? [];
    const primary = new Set(spec?.primary.map(artifactKey) ?? []);
    if (!record.run.deliverableRefs?.length && !spec?.collapse && !spec?.areaOverview) return;
    this.service.store.transaction(() => {
      for (const area of this.service.store.all<CanvasTaskArea>('canvas_task_area').filter(value => value.projectId === record.projectId && value.runRefs.includes(runId))) {
        const layoutKey = recordKey(area.areaId, runId), layoutRevision = composition?.revision ?? 0;
        const reusable = new Map<string, CanvasPlacement>();
        const previousLayout = this.service.store.get<{ revision: number }>('canvas_row_layout', layoutKey);
        let changed = false;
        if (previousLayout && previousLayout.revision !== layoutRevision && !composition?.arrangementAbandoned) {
          // Only a byte-identical server placement is eligible for reflow; a user edit takes ownership permanently.
          area.placements = area.placements.filter(placement => {
            const key = recordKey(area.areaId, placement.placementId);
            const automatic = this.service.store.get<{ runId: string; placement: CanvasPlacement }>('canvas_row_placement', key);
            if (automatic?.runId !== runId) return true;
            this.service.store.delete('canvas_row_placement', key);
            if (canonicalJson(automatic.placement) !== canonicalJson(placement)) return true;
            reusable.set(placementRefKey(placement.resourceRef), placement);
            changed = true; return false;
          });
        }
        const known = new Set(area.placements.map(placement => placementRefKey(placement.resourceRef)));
        for (const removed of this.service.store.all<{ areaId: string; artifactRef: ArtifactRef; pageId: string }>('canvas_row_removed')) {
          if (removed.areaId === area.areaId) known.add(placementRefKey({ kind: 'artifact', resourceId: removed.artifactRef.artifactId, version: removed.artifactRef.version, pageId: removed.pageId }));
        }
        for (const placement of area.placements) {
          if (placement.resourceRef.kind !== 'resource') continue;
          const resource = this.service.store.get<{ projectId: string; artifactRef?: ArtifactRef }>('design_resource', placement.resourceRef.resourceId);
          if (resource?.projectId === area.projectId && resource.artifactRef) known.add(placementRefKey({ kind: 'artifact', resourceId: resource.artifactRef.artifactId, version: resource.artifactRef.version, pageId: placement.resourceRef.pageId ?? 'page-1' }));
        }
        const task = area.placements.find(placement => placement.resourceRef.kind === 'task' && placement.resourceRef.resourceId === runId);
        const origin = task ? absolutePosition(area.placements, task) : { x: 0, y: 0 };
        let nextX = origin.x + (task?.width ?? -30) + 30;
        for (const ref of refs) {
          const width = primary.has(artifactKey(ref)) ? 750 : 360;
          const artifact = this.service.store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`);
          if (!artifact || artifact.projectId !== area.projectId || artifact.availability !== 'available' || area.placements.length >= 2000) continue;
          const resourceRef: CanvasResourceRef = { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' };
          if (known.has(placementRefKey(resourceRef))) {
            const existing = this.runPlacements(area, runId).find(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === ref.artifactId && placement.resourceRef.version === ref.version);
            if (existing) nextX = Math.max(nextX, absolutePosition(area.placements, existing).x + existing.width + 30);
            continue;
          }
          // Stay on this run's row; skip occupied boxes without moving any saved placement.
          for (const other of area.placements.filter(other => other !== task).sort((a, b) => absolutePosition(area.placements, a).x - absolutePosition(area.placements, b).x)) {
            if (other.resourceRef.kind === 'group') continue;
            const box = absolutePosition(area.placements, other);
            if (nextX < box.x + other.width && nextX + width > box.x && origin.y < box.y + other.height && origin.y + 260 > box.y) nextX = box.x + other.width + 30;
          }
          const position = boundedPosition({ x: nextX, y: origin.y });
          const placement = { placementId: reusable.get(placementRefKey(resourceRef))?.placementId ?? id(), resourceRef, position, width, height: 260, collapsed: false, locked: false };
          area.placements.push(placement);
          this.service.store.put('canvas_row_placement', recordKey(area.areaId, placement.placementId), { runId, placement });
          nextX += width + 30;
          known.add(placementRefKey(resourceRef)); changed = true;
        }
        if (changed) { area.revision++; area.updatedAt = now(); assertContract('CanvasTaskArea', area); this.service.store.admit(); this.service.store.put('canvas_task_area', area.areaId, area); }
        if (spec && previousLayout?.revision !== layoutRevision) this.applyArrangement(record, area, spec, layoutRevision);
        this.service.store.put('canvas_row_layout', layoutKey, { revision: layoutRevision });
      }
    });
  }

  /** Agent and browser edits share validation, optimistic revisions, board persistence and the author ledger. */
  private applyArrangement(record: RunRecord, original: CanvasTaskArea, spec: RowComposition, revision: number): void {
    const context = arrangementArea(this.service.store, record);
    if (context?.areaId !== original.areaId) return;
    const area = structuredClone(original), runId = record.run.runId;
    const author = { kind: 'agent' as const, runId, toolCallId: `composition:${runId}`, at: now() };
    const groupable = new Set(context.groupable.map(artifactKey));
    const automatic: CanvasPlacement[] = [];
    for (const [index, group] of (spec.groups ?? []).entries()) {
      if (group.members.some(ref => !groupable.has(artifactKey(ref))) || area.placements.length >= 2000) continue;
      const members = group.members.map(ref => area.placements.find(p => { const placed = placementArtifact(this.service.store, p); return placed && artifactKey(placed) === artifactKey(ref); }));
      if (members.some(p => !p || p.parentPlacementId || p.locked)) continue;
      const placed = members as CanvasPlacement[];
      const container = groupRowPlacements(area.placements, placed, group.title, `group:${digest({ runId, index })}`, group.collapsed);
      automatic.push(container, ...placed);
    }
    for (const rowId of spec.collapse?.rows ?? []) {
      if (rowId === runId || !context.rows.some(row => row.runId === rowId && row.terminal && !row.humanEdited)) continue;
      for (const p of area.placements) if (p.resourceRef.kind === 'task' && p.resourceRef.resourceId === rowId && !p.locked) p.collapsed = true;
    }
    const overview = spec.areaOverview;
    const applyOverview = overview && approvalModeOf(record.run.frozenInput) === 'yolo' && !context.humanExpanded && context.rows.every(row => row.terminal) && overview.turns === context.rows.length && canonicalJson(overview.adopted) === canonicalJson(context.adopted);
    if (applyOverview) { area.title = overview.title; area.collapsed = true; }
    if (canonicalJson(area) === canonicalJson(original) && !applyOverview) return;
    const { areaId, projectId: _project, boardId, revision: expectedRevision, boardRevision: _boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
    const actor: Actor = { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' };
    const updated = this.update(actor, areaId, { ...fields, expectedRevision, expectedBoardRevision: this.service.board(actor, boardId).revision }, author);
    for (const placement of automatic) this.service.store.put('canvas_row_placement', recordKey(areaId, placement.placementId), { runId, placement });
    if (applyOverview) this.service.store.put('canvas_area_overview', areaId, { areaId, runId, revision, areaRevision: updated.revision, overview, author });
  }
}

/** Resolve group-relative saved positions without changing the user's placements. */
export function absolutePosition(placements: readonly CanvasPlacement[], source: CanvasPlacement): { x: number; y: number } {
  const byId = new Map(placements.map(placement => [placement.placementId, placement]));
  let x = 0, y = 0;
  for (let current: CanvasPlacement | undefined = source, depth = 0; current; current = current.parentPlacementId ? byId.get(current.parentPlacementId) : undefined, depth++) {
    if (depth > placements.length) fail(400, 'canvas_containment_cycle', 'validation', 'Canvas containment cannot form a cycle.');
    x += current.position.x; y += current.position.y;
  }
  return { x, y };
}

function boundedPosition(position: { x: number; y: number }): { x: number; y: number } {
  if (Math.abs(position.x) > 10_000_000 || Math.abs(position.y) > 10_000_000) fail(409, 'canvas_task_position_limit', 'conflict', 'The new task would be placed outside the canvas.');
  return position;
}

/** Continue below the whole source row; fork at the next intention column. Outputs remain on the row. */
export function taskPosition(placements: readonly CanvasPlacement[], source: CanvasPlacement, mode: RunLineage['mode'], outputs: readonly CanvasPlacement[] = []): { x: number; y: number } {
  const origin = absolutePosition(placements, source);
  if (mode === 'fork') {
    return boundedPosition({ x: nextRowColumn(placements.map(placement => ({ ...absolutePosition(placements, placement), width: placement.width, height: placement.height })), origin.x + source.width + 30), y: origin.y });
  }
  const bottom = outputs.reduce((edge, placement) => Math.max(edge, absolutePosition(placements, placement).y + placement.height), origin.y + source.height);
  return boundedPosition({ x: origin.x, y: bottom + 60 });
}
