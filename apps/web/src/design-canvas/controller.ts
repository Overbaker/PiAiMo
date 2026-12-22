// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canvasArrangementText } from './canvas-arrangement.text.js';
import type { CanvasCaptureReceived, CapturePasteResponse, ViewCaptureRecord } from '@aimo/contracts/web';
import { hostCaptureText } from './host-capture.text.js';
import { captureRecordOf, readRecord, VIEW_CAPTURE_MEDIA_TYPE } from './view-capture.js';
import { resolveMarkObjects } from './object-marks.js';
import { deriveArrangementAuthor, validArrangementOverview, type ArrangementComposition } from './arrangement-author.js';
import { recordCanvasEdit } from './canvas-history.js';
import { groupCards, ungroupPlacement, type LocalMember } from './group-model.js';
import { rowsText } from './rows.text.js';
import { canvasEditMessage, canvasEditMessages, patchApplies, type CanvasEditMessage } from './canvas-edit-messages.js';
import { annotationAuthors, canvasAuthor, type AnnotationAuthor, type CanvasAuthorKind } from './annotation-layer.js';
import { projectRowPlacements, projectRows, absoluteBoxes } from './layout.js';
import { clearSpotInView, type RowBox } from './row-layout.js';
import { canvasDecisions, rowComposition, latestCompositionMessage, projectTaskOutputs, type RowComposition, type CanvasDecision } from './task-outputs.js';
import { cardOwnership, hiddenByFolds, type CardOwnership } from './ownership.js';
import { threadRunOf, turnSendKind } from './run-status.js';
import { areaDraftKey, TurnReferenceDrafts } from './reference-selection.js';
import type { Message } from '@aimo/contracts/web';
import { isAnchorArtifact, resolveAnchorPlacement } from './anchor-model.js';
import { controllerFeatureText } from './controller-feature.text.js';
import { pick } from '../i18n.js';
import { targetKey } from '../target-presentation.js';
import { errorMessage } from './error-copy.js';
import { controllerText as controllerBaseText } from './controller.text.js';
import { LocalDraftStore, draftDependencyClosure, type DraftScope, type LocalDraftRecord, type PreparationJournal, type SketchReference } from '../local-drafts/store.js';
import { workerHashDraft } from '../local-drafts/hash.js';
import { boundedDraftQueue, reconcileDraftUpload } from '../local-drafts/transfer.js';
import type { LocalDraftPreviews } from '../local-drafts/previews.js';
import { transferDraftToDevice } from '../local-drafts/device-transfer.js';
import type { CanvasPlacement, DeviceFileRef, LocalTransferDescriptor, DeviceInputLease } from '@aimo/contracts/web';
import { ANNOTATION_COLOR } from '../annotation-color.js';
import { canvasReferenceMetadata, uploadArtifact, uploadCanvasReference } from './upload-reference.js';
import { uploadPdfTextSibling } from './pdf-text-sibling.js';
import { pdfTextSiblingText } from './pdf-text-sibling.text.js';
import type { ErrorDetails, DesignIntentPurpose, DesignRelationPurposeSuggestion, Annotation, Artifact, ArtifactList, ArtifactRef, Board, BoardCard, CanvasModelGenerationJob, CanvasModelGenerationList, CanvasDocumentAction, CanvasDocumentActionReceipt, DesignModuleView, ExecutionResult, CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, CanvasVisualActionReceipt, CapabilityCatalog, Conversation, ConversationWorkingSet, DesignResource, DesignResourceGraph, DesignGraphRelation, DesignResourceCopy, DesignResourceMutation, DesignWorkflowDraftUpdate, DesignWorkflowRecord, DesignWorkflowView, DesignWorkflowVersion, Device, DeviceList, PairingTicket, InputAnswer, Point2D, Run, RunReceipt, TargetAddress, TargetList, TaskAction, TaskActionDecision, WorkerModelCatalog } from '@aimo/contracts/web';
import { ApiClient, ApiFailure, safeTicketUrl } from '../api.js';
import { assertContract, canonicalJson, PROGRAM_MEDIA_TYPE, validateProgram } from '@aimo/contracts/web';
import { deferredAnswerIntent } from './approval-mode.js';
import type { ApprovalMode, Project, ParameterProgram } from '@aimo/contracts/web';
import { freezeRunIntent } from '../board-model.js';
import type { JsonObject, ExecutionNotice, ExecutionNoticeAction } from '@aimo/contracts/web';
import { NativeCreateJournal } from './native-create-journal.js';
import { publishNativeChanges } from './native-return-flow.js';
import { DocumentActionJournal, type ConfirmedExactOpen } from './document-action-journal.js';
import { removeDraftReferences, retargetDraftReference } from './remove-reference.js';
import { expandGroupReferences, expandReferenceSelection, groupMembers, inputKey, liveReferenceGroups, orderReferenceCards, removeGroupReferences, uniqueReferences, type ReferenceGroup } from './reference-selection.js';
import { replaceArtifactVersion, showsArtifactVersion, sourceVersionFile } from './code-source-model.js';
import { programTargetCandidates, type ProgramTargetCandidate } from './program-targets.js';
import { workerRunConfig } from './worker-model.js';
import { inputResourceIds, isIntentLink } from './intent-links.js';
import { EventStreamEnded, subscribeEvents } from '../events.js';
import { optionalCanvasAdvice, type CanvasIntentAdvisor, type CanvasIntentSuggestion, type CanvasSuggestionKind } from './intent-advisor.js';
import { WorkflowRunStore } from './workflow-run-store.js';
import { settlePatch } from './state-patch.js';
import { eventChange, fullChange, mergeChange, type RunChange } from './run-events.js';
import { mergeNotice } from './execution-notices.js';
import { applyMarkEdit, createMark, MARK_TEXT_REQUIRED, MarkSavedNotInput, type MarkCreation } from './annotation-edits.js';
import { markText, MARK_POINTS_LIMIT, newMarkId } from './annotation-layer.js';
import { localAnnotation } from '../local-drafts/marks.js';
import { applyCanvasEdit, historyFor, type CanvasEdit, type AnnotationEdit, type HistoryDirection, type LocalEdit, type LocalMarks, type LocalMarksEdit, type RelationEdit } from './canvas-history.js';
import { relationContents } from './group-relations.js';
import { addAnnotatedInputs } from './marked-inputs.js';
import { placeViewCapture } from './view-capture.js';
import { applyConversationEvent, conversationView, executionSettled, featureSelected, type ConversationView, type OptionalFeature } from './conversation-view.js';
import type { ExecutionCancellation, ProductEvent, SnapshotRefreshResult } from '@aimo/contracts/web';

export const controllerScopeTextByLocale = {
  zh: { threadChanged: '当前任务已切换；请回到原任务后重试。' }, // han-allow: Scope lane copy table stays in its allowed controller file.
  en: { threadChanged: 'The task changed. Return to the original task to retry.' },
};
const scopeText = pick<{ threadChanged: string }>(controllerScopeTextByLocale);

export interface DesignCanvasState {
  rowEpoch?: number;
  /** A one-shot UI request; never included in an area draft or stored locally. */
  openLogRunId?: string;
  /** The intent card copy the request targets, when the opener knows it. */
  openLogPlacementId?: string;
  rearrangingRows?: readonly string[];
  hostCapture?: CanvasCaptureReceived;
  hostCaptureMessage?: string;
  captureRecords?: Record<string, ViewCaptureRecord>;
  ifcEpoch?: number;
  projectId: string; boardId: string; areas: CanvasTaskArea[]; activeAreaId?: string;
  artifacts: Artifact[]; resources: DesignResource[]; graphRelations: DesignGraphRelation[]; workflows: DesignWorkflowRecord[]; runs: Run[];
  devices: Device[]; targetLists: TargetList[]; capabilityCatalogs: CapabilityCatalog[]; scopeEpoch: number;
  board?: Board;
  project?: Project;
  projectSettings?: Project['settings'];
  projectExtensionProfile?: Project['extensionProfile'];
  conversationViews?: Record<string, ConversationView>;
  advisorEnabled: boolean; advice?: CanvasIntentSuggestion; adviceStatus?: string;
  workerModels?: WorkerModelCatalog; workerModel?: string;
  /** The decision whose text answer the dock is currently collecting. */
  answering?: { runId: string; action: TaskAction; questionId: string; prompt: string; contextLabel?: string };
  followedTurn?: { areaId: string; runId: string; requestId: string };
  busy: boolean; saving: boolean; error?: string;
  /** The status-bar device popover is open; other canvas entries open it instead of a separate settings view. */
  devicesOpen?: boolean;
  localDrafts: LocalDraftRecord[];
  localStorageError?: string;
  localUsage?: { bytes: number; quota?: number; persistent?: boolean };
  localPreviewEpoch?: number;
  /** Session-only extraction notices, one per immutable PDF version; never saved with drafts. */
  pdfTextNotices?: Record<string, string>;
  preparing?: { completed: number; total: number };
  /** An explicit target the service no longer observes, per area; shown inline in the dock instead of the banner. */
  targetError?: Record<string, { details: ErrorDetails; intent: string; inputs: DraftInputs; mode: 'submit' | 'parallel'; target?: TargetAddress }>;
}
/** The draft inputs a send freezes; a target-error resend reuses them so only the target and revisions change. */
export type DraftInputs = Pick<CanvasTaskArea['draft'], 'references' | 'taskInput' | 'modelViews' | 'preference' | 'deviceFiles' | 'executionContext' | 'deliveryProfile'> & { resourceIds?: string[] };
export interface CanvasIntegration {
  changedBoard?(board: Board): void;
  inspectArtifact?(artifact: Artifact): void;
  intentAdvisor?: CanvasIntentAdvisor;
  onBackToProjects?(): void;
  projectName?: string;
  /** Submitted once as the first task after the canvas loads, e.g. from the landing prompt. */
  initialIntent?: string;
  draftStore?: LocalDraftStore;
}
export type CanvasFlowView = DesignWorkflowView & { publishedVersion?: number };
const WORKER_MODEL_KEY = 'aimo.canvas.workerModel';
const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise(resolve => { const timer = setTimeout(resolve, ms); signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
const refKey = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;

/** A task input whose card left the area is dropped, so removing a card never makes the area unsavable. */
export function withLiveTaskInput(area: CanvasTaskArea): CanvasTaskArea {
  const input = area.draft.taskInput;
  if (!input || area.placements.some(value => value.placementId === input.placementId && value.resourceRef.kind === 'task' && value.resourceRef.resourceId === input.runId)) return area;
  const { taskInput: _dropped, ...draft } = area.draft;
  return { ...area, draft };
}

const controllerText = { ...controllerBaseText, ...rowsText.controllerReferences };

interface PendingRowSubmission {
  areaId: string; action: CanvasVisualAction; parallel?: boolean; inputs?: DraftInputs; interjectionRunId?: string;
  phase?: 'dispatch' | 'register'; uncertain?: boolean; receipt?: RunReceipt; resultArea?: CanvasTaskArea;
  snapshot?: CanvasTaskArea['draft']; originalDraft?: CanvasTaskArea['draft']; owner?: { conversationId: string; runId?: string };
}

export class DesignCanvasController {
  state: DesignCanvasState;
  private readonly seenCaptures = new Set<string>();
  private readonly knownCaptureRecords = new Set<string>();
  private readonly pendingCaptureRefs = new Map<string, Set<string>>();
  private readonly captureReads = new Map<string, Promise<ViewCaptureRecord>>();
  async loadCaptureRecord(ref: ArtifactRef): Promise<ViewCaptureRecord> {
    const key = refKey(ref), cached = this.state.captureRecords?.[key];
    if (cached) return cached;
    let reading = this.captureReads.get(key);
    if (!reading) {
      reading = readRecord(this, ref).then(record => { if (this.current()) this.publish({ captureRecords: { ...this.state.captureRecords, [key]: record } }); return record; }).finally(() => this.captureReads.delete(key));
      this.captureReads.set(key, reading);
    }
    return reading;
  }
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private disposed = false;
  private readonly principalId: string | undefined;
  private submitting = false;
  private readonly draftStore: LocalDraftStore;
  private readonly localBytes = new Map<string, Blob>();
  private readonly localMutations = new Set<Promise<unknown>>();
  private localPreviews?: LocalDraftPreviews;
  private preparationAbort?: AbortController;
  private preparationEditDepth = 0;
  private readonly localLifetime = new AbortController();
  private readonly draftJobs = new Map<string, Promise<Artifact>>();
  private readonly localEndpointRequests = new Map<string, Promise<LocalTransferDescriptor | undefined>>();
  private documentJournal?: DocumentActionJournal;
  private readonly unsaved = new Map<string, CanvasTaskArea>();
  private readonly queuedAreaEdits = new Map<string, number>();
  private readonly parameterDraftCache = new Map<string, Map<string, JsonObject>>();
  private readonly discussionPromises = new Map<string, Promise<string>>();
  private readonly actionPromises = new Map<string, { signature: string; promise: Promise<void> }>();
  private readonly recoveryPromises = new Map<string, Promise<void>>();
  private readonly scopeByArea = new Map<string, ConversationWorkingSet>();
  private readonly referenceGroupByArea = new Map<string, ReferenceGroup[]>();
  private readonly referenceOrderByArea = new Map<string, string[]>();
  private groupRegistrations?: Set<string>;
  /** The discussion thread the dock follows in each area; absent means the area's first discussion. */
  private readonly roundByArea = new Map<string, string>();
  private readonly threadByArea = new Map<string, string>();
  /** A thread created for a parallel send that the service has not associated with its area yet. */
  private readonly preparedTurnDefaults = new Set<string>();
  private readonly turnDrafts: TurnReferenceDrafts;
  private readonly automaticRowMoves = new Map<string, Point2D>();
  private readonly manualRowIds = new Set<string>();
  private readonly autoRowIds = new Set<string>();
  private readonly canvasDecisionPromises = new Map<string, Promise<void>>();
  private readonly canvasEditPromises = new Map<string, Promise<void>>();
  private readonly dismissedCanvasEdits = new Set<string>();
  private readonly seenAgentEdits = new Set<string>();
  private readonly pendingAgentEdits = new Map<string, { proposal: CanvasEditMessage; conversationId: string }>();
  private readonly rowRearrangements = new Map<string, Promise<void>>();
  private markAuthors?: { epoch: number; boardId: string; authors: Map<string, AnnotationAuthor> };
  private readonly rowMessageCursors = new Map<string, number>();
  private readonly rowMessages = new Map<string, Message[]>();
  private readonly interjectionRows = new Map<string, Array<{ text: string; createdAt: string; requestId?: string }>>();
  private readonly freshThreads = new Map<string, string>();
  private readonly acceptedRowRequests = new Set<string>();
  private pending?: PendingRowSubmission;
  private readonly programActions = new Map<string, { identity: string; areaId: string; action: CanvasVisualAction }>();
  private readonly programSaves = new Map<string, Artifact>();
  private readonly sourceSaves = new Map<string, Artifact>();
  private readonly pdfTextJobs = new Map<string, Promise<void>>();
  /** Advanced by every graph change so a graph read that started earlier cannot overwrite it. */
  private graphEpoch = 0;
  private readonly programRequests = new Map<string, string>();
  private runRefresh: { timer?: ReturnType<typeof setTimeout>; last: number; running?: boolean; again?: boolean; change?: RunChange } = { last: 0 };
  /** Workflow-run facts (availability, stale projection, controls) for the runs this controller follows. */
  readonly workflowRuns: WorkflowRunStore;
  constructor(readonly api: ApiClient, projectId: string, boardId: string, readonly integration: CanvasIntegration = {}) {
    this.principalId = api.session?.principal.principalId;
    this.draftStore = integration.draftStore ?? new LocalDraftStore();
    const controller = this;
    this.workflowRuns = new WorkflowRunStore({ api, get state() { return controller.state; }, edit: (areaId, mutate) => this.edit(areaId, mutate), requestRunRefresh: () => this.requestRunRefresh(), principalId: this.principalId,
      workflow: id => this.workflow(id), ensureDiscussion: id => this.ensureDiscussion(id), threadOf: id => this.threadOf(id), acceptScope: (areaId, scope) => this.acceptScope(areaId, scope), autoRow: id => { this.autoRowIds.add(id); } });
    let advisorEnabled = false; try { advisorEnabled = localStorage.getItem(`aimo.canvas.advisor.${this.principalId}.${projectId}`) === '1'; } catch { /* optional preference */ }
    this.state = { projectId, boardId, areas: [], artifacts: [], resources: [], graphRelations: [], workflows: [], runs: [], devices: [], targetLists: [], capabilityCatalogs: [], scopeEpoch: 0, advisorEnabled, busy: false, saving: false, localDrafts: [] };
    this.turnDrafts = new TurnReferenceDrafts(this.pendingKey() + '.turnDrafts.' + boardId);
    for (const [areaId, address] of this.turnDrafts.addresses()) { this.threadByArea.set(areaId, address.conversationId); if (address.runId) this.roundByArea.set(areaId, address.runId); }
    try {
      const raw = localStorage.getItem(this.pendingKey());
      if (raw) {
        const value = JSON.parse(raw);
        if (typeof value.areaId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value.areaId)) {
          const action = assertContract<CanvasVisualAction>('CanvasVisualAction', value.action);
          const snapshot = value.snapshot ? assertContract<CanvasTaskArea['draft']>('CanvasAreaDraft', value.snapshot) : undefined;
          this.pending = { areaId: value.areaId, action, phase: value.receipt ? 'register' : 'dispatch', uncertain: value.uncertain === true,
            ...(typeof value.interjectionRunId === 'string' ? { interjectionRunId: value.interjectionRunId } : {}), ...(value.parallel ? { parallel: true } : {}),
            ...(snapshot ? { snapshot, inputs: { ...snapshot, resourceIds: action.intent.inputResourceIds } } : {}),
            ...(value.originalDraft ? { originalDraft: assertContract<CanvasTaskArea['draft']>('CanvasAreaDraft', value.originalDraft) } : {}),
            ...(typeof value.owner?.conversationId === 'string' && (value.owner.runId === undefined || typeof value.owner.runId === 'string') ? { owner: value.owner } : {}),
            ...(value.receipt ? { receipt: assertContract<RunReceipt>('RunReceipt', value.receipt) } : {}),
            ...(value.resultArea ? { resultArea: assertContract<CanvasTaskArea>('CanvasTaskArea', value.resultArea) } : {}),
          };
          if (this.pending.receipt && snapshot) { const owner = this.pending.owner ?? { conversationId: action.conversationId, runId: this.pending.interjectionRunId ?? action.intent.previousRunId }; this.turnDrafts.consume(this.pending.areaId, owner.conversationId, owner.runId, action.clientRequestId, snapshot); }
        }
      }
    } catch { /* recoverable input is also preserved by the service receipt */ }
    try { this.state.activeAreaId = localStorage.getItem(this.pendingKey() + '.area') ?? undefined; } catch { /* view preferences are optional */ }
    try { this.state.workerModel = localStorage.getItem(WORKER_MODEL_KEY) ?? undefined; } catch { /* view preferences are optional */ }
    try {
      const values: unknown = JSON.parse(localStorage.getItem(this.pendingKey() + '.programs') ?? '[]');
      if (Array.isArray(values)) for (const item of values.slice(0, 32)) {
        if (!item || typeof item !== 'object' || typeof item.identity !== 'string' || typeof item.areaId !== 'string') continue;
        const action = assertContract<CanvasVisualAction>('CanvasVisualAction', item.action);
        this.programActions.set(action.clientRequestId, { identity: item.identity, areaId: item.areaId, action });
      }
    } catch { /* Invalid pending data cannot grant execution authority. */ }
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): DesignCanvasState => this.state;
  openLogFor(runId: string, placementId?: string): void { this.publish({ openLogRunId: runId, openLogPlacementId: placementId }); }
  /** Takes the one-shot log request; true for exactly one mounted drawer (the targeted copy when one is named). */
  consumeOpenLog(runId: string, placementId?: string): boolean {
    const { openLogRunId, openLogPlacementId } = this.state;
    if (openLogRunId !== runId || (openLogPlacementId !== undefined && openLogPlacementId !== placementId)) return false;
    const before = this.state;
    this.publish({ openLogRunId: undefined, openLogPlacementId: undefined });
    return this.state !== before;
  }
  private publish(patch: Partial<DesignCanvasState>): void {
    if (!this.current()) return;
    const settled = settlePatch(this.state, patch); if (!settled) return;
    this.state = { ...this.state, ...settled }; for (const listener of this.listeners) listener();
  }
  conversationFor(areaId = this.active?.areaId): ConversationView | undefined {
    const id = areaId && this.threadOf(areaId); return id ? this.state.conversationViews?.[id] : undefined;
  }
  featureEnabled(feature: OptionalFeature, areaId = this.active?.areaId): boolean {
    const project = this.state.project;
    return featureSelected(this.conversationFor(areaId), feature, this.state.projectExtensionProfile, project && (project.defaultRuntime ?? 'legacy-0.85'));
  }
  assertMutable(areaId = this.active?.areaId, conversationId?: string): void {
    this.assertCurrent();
    const view = conversationId ? this.state.conversationViews?.[conversationId] : this.conversationFor(areaId);
    if (view?.unavailable) throw new Error(view.unavailable);
    if (view?.frozen) throw new Error(controllerText.thisConversationIsFrozenAndCanOnly);
  }
  private assertRunMutable(runId: string): void {
    this.assertMutable(undefined, this.state.runs.find(run => run.runId === runId)?.conversationId);
  }
  assertFeature(feature: OptionalFeature): void {
    this.assertMutable();
    if (!this.featureEnabled(feature)) throw new Error(controllerFeatureText.extensionNotSelected(feature));
  }
  acceptConversation(conversation: Conversation): void {
    if (!this.current() || conversation.projectId !== this.state.projectId) return;
    if (conversation.messages && (conversation.eventCursor ?? 0) >= (this.rowMessageCursors.get(conversation.conversationId) ?? -1)) {
      this.rowMessages.set(conversation.conversationId, conversation.messages);
      this.rowMessageCursors.set(conversation.conversationId, conversation.eventCursor ?? 0);
      this.publish({ rowEpoch: (this.state.rowEpoch ?? 0) + 1 });
    }
    this.publish({ conversationViews: { ...this.state.conversationViews, [conversation.conversationId]: conversationView(conversation, this.state.conversationViews?.[conversation.conversationId]) } });
  }
  private acceptCapture(capture: CanvasCaptureReceived): void {
    if (!this.current() || capture.projectId !== this.state.projectId || this.seenCaptures.has(capture.captureId)) return;
    this.seenCaptures.add(capture.captureId);
    const refs = this.pendingCaptureRefs.get(capture.areaId) ?? new Set<string>();
    for (const ref of [capture.recordRef, ...(capture.imageRef ? [capture.imageRef] : [])]) refs.add(refKey(ref));
    this.pendingCaptureRefs.set(capture.areaId, refs);
    this.publish({ hostCapture: capture, hostCaptureMessage: undefined });
  }
  notifyPastedCapture(capture: CanvasCaptureReceived, message: string): void {
    if (!this.currentProjectArea(capture.areaId) || capture.projectId !== this.state.projectId) return;
    this.seenCaptures.delete(capture.captureId);
    this.acceptCapture(capture);
    this.publish({ hostCaptureMessage: message });
  }
  /** Only the affected area is reconciled; metadata reads share one network round trip. */
  acceptPastedCapture(receipt: CapturePasteResponse, record: ViewCaptureRecord, message: string): Promise<void> {
    const operation = async () => {
      this.assertMutable(receipt.areaId);
      if (!this.currentProjectArea(receipt.areaId) || receipt.projectId !== this.state.projectId) throw new Error(hostCaptureText.pasteAreaUnavailable);
      if (this.unsaved.has(receipt.areaId)) throw new Error(this.state.error ?? hostCaptureText.pasteSaveFailed);
      const refs = [receipt.recordRef, ...(receipt.imageRef ? [receipt.imageRef] : [])];
      const [area, artifacts] = await Promise.all([
        this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: receipt.areaId } }),
        Promise.all(refs.map(ref => this.api.request<Artifact>('getArtifact', { params: { id: ref.artifactId }, query: { version: ref.version } }))),
      ]);
      this.assertCurrent();
      if (!this.currentProjectArea(receipt.areaId) || area.projectId !== receipt.projectId || area.boardId !== this.state.boardId || area.areaId !== receipt.areaId) throw new Error(hostCaptureText.pasteAreaUnavailable);
      const { restoreUnavailable: _untrusted, imageRef: _image, ...source } = record;
      const saved = { ...source, document: { ...source.document, deviceId: receipt.deviceId }, ...(receipt.imageRef ? { imageRef: receipt.imageRef } : {}), ...(receipt.restoreUnavailable ? { restoreUnavailable: true } : {}) };
      // Seed before publishing artifacts so CaptureRecordLoader never downloads this record again.
      this.knownCaptureRecords.add(refKey(receipt.recordRef));
      this.publish({ captureRecords: { ...this.state.captureRecords, [refKey(receipt.recordRef)]: saved } });
      for (const artifact of artifacts) this.acceptArtifact(artifact);
      this.notifyPastedCapture(receipt, message);
      this.accept(area);
      if (this.state.board && this.state.board.revision < area.boardRevision) this.acceptBoard({ ...this.state.board, revision: area.boardRevision });
    };
    const promise = this.queue.then(operation); this.queue = promise.catch(() => {}); return promise;
  }
  hasUnsavedAreaChanges(areaId: string): boolean { return this.unsaved.has(areaId) || (this.queuedAreaEdits.get(areaId) ?? 0) > 0; }
  /** Optional host integrations must belong to this live account, project and board. */
  currentProjectArea(areaId = this.state.activeAreaId): CanvasTaskArea | undefined {
    return this.current() ? this.state.areas.find(area => area.areaId === areaId && area.projectId === this.state.projectId && area.boardId === this.state.boardId) : undefined;
  }
  acceptConversationEvent(event: ProductEvent, live = true): void {
    if (live && event.type === 'canvas.capture_received') this.acceptCapture(event.payload);
    if (event.type === 'canvas.ifc_suggestions_changed' && event.payload.projectId === this.state.projectId) this.publish({ ifcEpoch: (this.state.ifcEpoch ?? 0) + 1 });
    if (event.type === 'message.completed' && event.sequence > (this.rowMessageCursors.get(event.conversationId) ?? -1)) {
      this.rowMessageCursors.set(event.conversationId, event.sequence);
      const messages = this.rowMessages.get(event.conversationId) ?? [];
      this.rowMessages.set(event.conversationId, [...messages.filter(message => message.messageId !== event.payload.messageId), event.payload]);
      const proposal = canvasEditMessage(event.payload);
      if (proposal?.status === 'applied' && !this.seenAgentEdits.has(proposal.messageId)) {
        this.pendingAgentEdits.set(proposal.messageId, { proposal, conversationId: event.conversationId });
        for (const area of this.state.areas) this.acceptAgentCanvasEdits(area);
      }
      this.publish({ rowEpoch: (this.state.rowEpoch ?? 0) + 1 });
      if (['aimo_annotation', 'aimo_decision', 'aimo_composition', 'aimo_canvas_edit'].includes(event.payload.tool?.name ?? '')) this.requestRunRefresh();
    }
    if (!['conversation.runtime', 'snapshot.refreshed', 'execution.progress', 'execution.cancel_requested', 'execution.updated'].includes(event.type)) return;
    const current = this.state.conversationViews?.[event.conversationId]; if (!current || current.runtime !== 'durable-1' && event.type !== 'conversation.runtime') return;
    const next = applyConversationEvent(current, event);
    if (next !== current) this.patchConversation(event.conversationId, next);
  }
  private patchConversation(id: string, patch: Partial<ConversationView>): void {
    const current = this.state.conversationViews?.[id]; if (!current) return;
    this.publish({ conversationViews: { ...this.state.conversationViews, [id]: { ...current, ...patch } } });
  }
  async refreshHost(conversationId: string): Promise<void> {
    this.assertMutable(undefined, conversationId);
    const view = this.state.conversationViews?.[conversationId];
    if (view?.runtime !== 'durable-1' || view.refreshing) return;
    this.patchConversation(conversationId, { refreshing: true, refreshError: undefined });
    try {
      const result = await this.api.request<SnapshotRefreshResult>('refreshConversationSnapshot', { params: { conversationId }, body: { reason: 'User requested Refresh host' } });
      this.assertCurrent();
      const snapshot = this.state.conversationViews?.[conversationId]?.snapshot;
      if (snapshot?.result.snapshotId !== result.snapshotId && snapshot === view.snapshot) this.patchConversation(conversationId, { snapshot: { result } });
    } catch (error) { this.patchConversation(conversationId, { refreshError: error instanceof Error ? errorMessage(error) : controllerText.hostRefreshFailedThePreviousSnapshotIs }); }
    finally { this.patchConversation(conversationId, { refreshing: false }); }
  }
  async cancelHostExecution(conversationId: string, executionId: string): Promise<void> {
    this.assertMutable(undefined, conversationId);
    const view = this.state.conversationViews?.[conversationId], execution = view?.executions[executionId];
    if (view?.runtime !== 'durable-1' || !execution || execution.cancelling || execution.cancelState || execution.progress && executionSettled(execution.progress)) return;
    const patch = (value: Partial<typeof execution>) => {
      const executions = this.state.conversationViews?.[conversationId]?.executions;
      if (executions) this.patchConversation(conversationId, { executions: { ...executions, [executionId]: { ...executions[executionId]!, ...value } } });
    };
    patch({ cancelling: true, error: undefined });
    try {
      const result = await this.api.request<ExecutionCancellation>('cancelExecution', { params: { executionId }, body: { clientRequestId: crypto.randomUUID() } });
      this.assertCurrent();
      if (result.executionId !== executionId) throw new Error(controllerText.theCancellationRequestReturnedAResultFor);
      patch({ cancelState: result.cancelState });
    } catch (error) { patch({ error: error instanceof Error ? errorMessage(error) : controllerText.couldNotRequestExecutionCancellation }); }
    finally { patch({ cancelling: false }); }
  }
  private pendingKey(): string { return `aimo.canvas.action.${this.principalId}.${this.state.projectId}`; }
  pendingRowSubmission(areaId: string): { intent: string; phase: 'dispatch' | 'register' } | undefined {
    return this.pending?.areaId === areaId ? { intent: this.pending.action.intent.intent, phase: this.pending.receipt ? 'register' : 'dispatch' } : undefined;
  }
  async retryRowSubmission(): Promise<void> {
    if (!this.pending || this.submitting) return;
    this.assertMutable(this.pending.areaId); this.submitting = true;
    try { await this.sendPending(); } finally { this.submitting = false; }
  }
  private persistPending(): void {
    if (this.pending) localStorage.setItem(this.pendingKey(), JSON.stringify(this.pending)); else localStorage.removeItem(this.pendingKey());
  }
  private cacheTurnDraft(areaId: string): void {
    const area = this.state.areas.find(value => value.areaId === areaId), conversationId = this.threadOf(areaId);
    if (!area) return;
    // An area with no turn yet has no conversation to key its draft by; it keeps one local draft per area (never the area API).
    if (!conversationId) { this.turnDrafts.save(areaDraftKey(areaId), area.draft.references, this.referenceGroups(areaId), this.referenceOrder(areaId), '', area.draft); return; }
    const runId = this.roundByArea.get(areaId) || this.selectedRunOf(areaId)?.runId;
    this.turnDrafts.save(conversationId, area.draft.references, this.referenceGroups(areaId), this.referenceOrder(areaId), runId, area.draft);
    this.turnDrafts.select(areaId, conversationId, runId);
  }
  private restoredAreaDraft(area: CanvasTaskArea): CanvasTaskArea['draft'] {
    const current = this.state.areas.find(value => value.areaId === area.areaId); if (current) return current.draft;
    const conversationId = this.threadByArea.get(area.areaId), runId = this.roundByArea.get(area.areaId);
    if (conversationId && area.discussionRefs.includes(conversationId) && (!runId || area.runRefs.includes(runId))) {
      const saved = this.turnDrafts.restore(conversationId, runId);
      if (saved.draft) { if (saved.consumed) this.preparedTurnDefaults.add(`${conversationId}:${runId ?? ''}`); this.storeReferenceGroups(area.areaId, saved.groups); this.storeReferenceOrder(area.areaId, saved.order); return { ...area.draft, ...saved.draft, taskInput: saved.draft.taskInput }; }
    }
    if (!area.runRefs.length && this.turnDrafts.has(areaDraftKey(area.areaId))) {
      const saved = this.turnDrafts.restore(areaDraftKey(area.areaId));
      if (saved.draft) { this.storeReferenceGroups(area.areaId, saved.groups); this.storeReferenceOrder(area.areaId, saved.order); return this.turnDrafts.sanitize(area.areaId, { ...area.draft, ...saved.draft, taskInput: saved.draft.taskInput }); }
    }
    return this.turnDrafts.sanitize(area.areaId, area.draft);
  }
  private ownsPendingDraft(pending: PendingRowSubmission): boolean {
    return this.active?.areaId === pending.areaId && (!pending.owner || this.threadOf(pending.areaId) === pending.owner.conversationId && (this.roundByArea.has(pending.areaId) ? this.roundByArea.get(pending.areaId) || undefined : this.selectedRunOf(pending.areaId)?.runId) === pending.owner.runId);
  }
  private current(): boolean { return !this.disposed && this.principalId !== undefined && this.api.session?.principal.principalId === this.principalId; }
  private assertCurrent(): void { if (!this.current()) throw new Error(controllerText.theWorkspaceOrAccountHasChangedNothing); }
  dispose(): void { this.disposed = true; this.generation++; this.listeners.clear(); clearTimeout(this.runRefresh.timer); this.workflowRuns.dispose(); this.localLifetime.abort(); this.preparationAbort?.abort(); this.localPreviews?.dispose(); this.localBytes.clear(); this.state = { ...this.state, localDrafts: [], preparing: undefined }; void this.draftStore.close(); }
  async flush(): Promise<void> { await this.queue; }
  get active(): CanvasTaskArea | undefined { return this.state.areas.find(area => area.areaId === this.state.activeAreaId); }
  get hasUnsavedChanges(): boolean { return !!this.state.activeAreaId && this.unsaved.has(this.state.activeAreaId); }
  parameterDraftsFor(contextKey: string): Map<string, JsonObject> {
    let drafts = this.parameterDraftCache.get(contextKey);
    if (!drafts) { drafts = new Map(); this.parameterDraftCache.set(contextKey, drafts); }
    return drafts;
  }
  setAdvisorEnabled(enabled: boolean): void { this.assertFeature('advisory-sidecar');
    this.publish({ advisorEnabled: enabled, advice: undefined, adviceStatus: enabled ? controllerText.actionSuggestionsEnabledSuggestionsWillNotRun : undefined });
    try { localStorage.setItem(`aimo.canvas.advisor.${this.principalId}.${this.state.projectId}`, enabled ? '1' : '0'); } catch { /* optional preference */ }
  }
  projectApprovalMode(): ApprovalMode { return this.state.projectSettings?.approvalMode ?? 'ask'; }
  async setProjectApprovalMode(mode: ApprovalMode): Promise<void> { this.assertMutable();
    this.assertCurrent();
    try {
      if (!this.state.projectSettings) {
        const project = await this.api.request<Project>('getProject', { params: { id: this.state.projectId } });
        this.assertCurrent(); this.publish({ projectSettings: project.settings ?? { approvalMode: 'ask', revision: 0 } });
      }
      const project = await this.api.request<Project>('updateProjectSettings', { params: { id: this.state.projectId }, body: { approvalMode: mode, expectedRevision: this.state.projectSettings!.revision } });
      this.assertCurrent();
      if (project.settings && project.settings.revision >= this.state.projectSettings!.revision) this.publish({ projectSettings: project.settings });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 409 && this.current()) {
        try {
          const project = await this.api.request<Project>('getProject', { params: { id: this.state.projectId } });
          this.assertCurrent();
          if (project.settings && project.settings.revision >= (this.state.projectSettings?.revision ?? 0)) this.publish({ projectSettings: project.settings });
        } catch { /* Keep the last confirmed setting if refresh fails. */ }
      }
      this.report(error); throw error;
    }
  }
  async suggestIntent(intent: string): Promise<void> {
    this.assertFeature('advisory-sidecar');
    const area = this.active; if (!area) return;
    const resources = area.placements.map(placement => {
      const ref = placement.resourceRef, resource = ref.kind === 'resource' ? this.state.resources.find(value => value.resourceId === ref.resourceId) : undefined;
      const artifact = ref.kind === 'artifact' ? this.state.artifacts.find(value => value.artifactId === ref.resourceId && value.version === ref.version) : this.artifactForResource(resource);
      const workflow = ref.kind === 'workflow' ? this.state.workflows.find(value => value.workflowId === ref.resourceId) : undefined;
      const actions: CanvasSuggestionKind[] = ['inspect'];
      if (artifact) actions.push('use_as_reference');
      if (ref.kind === 'document') actions.push('request_edit', 'open_native');
      return { resourceId: placement.placementId, label: resource?.title ?? artifact?.name ?? ref.label ?? workflow?.title ?? ref.resourceId, actions };
    });
    this.publish({ advice: undefined, adviceStatus: controllerText.gettingOptionalActionSuggestions });
    const result = await optionalCanvasAdvice(this.integration.intentAdvisor, { intent, resources }, { enabled: this.state.advisorEnabled, threshold: .85, timeoutMs: 800 });
    this.assertCurrent();
    const reasons = { disabled: controllerText.actionSuggestionsDisabledDirectActionsRemainAvailable, unavailable: controllerText.theSuggestionServiceIsUnavailableContinueUsing, timeout: controllerText.suggestionsTimedOutContinueUsingDirectCanvas, low_confidence: controllerText.suggestionConfidenceIsTooLowSelectionsAnd, invalid_candidate: controllerText.ignoredASuggestionForAnObjectOutside };
    this.publish({ advice: result.suggestion, adviceStatus: result.suggestion ? controllerText.suggestion(result.suggestion.label ?? result.suggestion.resourceLabel, Math.round(result.suggestion.confidence * 100)) : reasons[result.fallback ?? 'unavailable'] });
  }
  observeDocuments(devices: Device[], targetLists: TargetList[]): void {
    if (canonicalJson(this.state.devices) === canonicalJson(devices) && canonicalJson(this.state.targetLists) === canonicalJson(targetLists)) return;
    this.publish({ devices: structuredClone(devices), targetLists: structuredClone(targetLists) });
  }
  async refreshDocumentDevice(deviceId: string): Promise<void> {
    this.assertCurrent();
    const [listing, targets, capabilities] = await Promise.all([
      this.api.request<DeviceList>('listDevices', { query: { projectId: this.state.projectId } }),
      this.api.request<TargetList>('listTargets', { params: { id: deviceId }, query: { projectId: this.state.projectId } }),
      this.api.request<CapabilityCatalog>('getCapabilities', { params: { id: deviceId }, query: { projectId: this.state.projectId } }),
    ]);
    this.assertCurrent();
    this.publish({
      devices: listing.devices,
      targetLists: [...this.state.targetLists.filter(value => value.deviceId !== deviceId), targets],
      capabilityCatalogs: [...this.state.capabilityCatalogs.filter(value => value.deviceId !== deviceId), capabilities],
    });
    await this.refreshDocumentStatuses();
  }
  /** Document states are server projections of the latest discovery; merge only them so local graph edits survive. */
  private async refreshDocumentStatuses(): Promise<void> {
    const graphEpoch = this.graphEpoch;
    const graph = await this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } }).catch(() => undefined);
    if (!graph || !this.current() || graphEpoch !== this.graphEpoch) return;
    const fresh = new Map(graph.resources.filter(value => value.documentStatus).map(value => [value.resourceId, value]));
    if (!fresh.size) return;
    this.publish({ resources: this.state.resources.map(resource => {
      const value = fresh.get(resource.resourceId);
      if (!value) return resource;
      const { liveDocument: _live, documentStatus: _status, ...rest } = resource;
      return { ...rest, ...(value.liveDocument ? { liveDocument: value.liveDocument } : {}), documentStatus: value.documentStatus! };
    }) });
  }
  /** Re-reads the documents open on online devices; discovery is live on the device, so this is how opened or closed files appear. */
  async refreshDocuments(): Promise<void> {
    this.assertCurrent();
    const listing = await this.api.request<DeviceList>('listDevices', { query: { projectId: this.state.projectId } });
    const online = listing.devices.filter(device => device.connectionState === 'online').slice(0, 64);
    const lists = await Promise.allSettled(online.map(device => this.api.request<TargetList>('listTargets', { params: { id: device.deviceId }, query: { projectId: this.state.projectId } })));
    if (!this.current()) return;
    const fresh = lists.flatMap(value => value.status === 'fulfilled' ? [value.value] : []);
    this.publish({ devices: listing.devices, targetLists: [...this.state.targetLists.filter(list => !fresh.some(value => value.deviceId === list.deviceId)), ...fresh] });
    await this.refreshDocumentStatuses();
  }
  async refreshDevices(): Promise<void> {
    this.assertCurrent();
    const listing = await this.api.request<DeviceList>('listDevices', { query: { projectId: this.state.projectId } });
    if (!this.current() || canonicalJson(listing.devices) === canonicalJson(this.state.devices)) return;
    const connectivity = (devices: DeviceList['devices']) => canonicalJson(devices.map(device => [device.deviceId, device.connectionState]));
    const changed = connectivity(listing.devices) !== connectivity(this.state.devices);
    this.publish({ devices: listing.devices });
    if (changed) await this.refreshDocumentStatuses();
  }
  /** Coalesces event-triggered run refreshes to at most two per second. */
  /** Refreshes never overlap, so an older response cannot overwrite a newer one; a request during one runs once after it. */
  /** Without a change, every run and the project graph are re-read; changes that arrive together are merged. */
  requestRunRefresh(change: RunChange = fullChange()): void {
    if (this.disposed) return;
    this.runRefresh.change = mergeChange(this.runRefresh.change, change);
    this.scheduleRunRefresh();
  }
  private scheduleRunRefresh(): void {
    const state = this.runRefresh;
    if (state.running) { state.again = true; return; }
    if (state.timer !== undefined) return;
    state.timer = setTimeout(() => {
      state.timer = undefined; state.running = true; state.again = false; state.last = Date.now();
      const change = state.change; state.change = undefined;
      void (!change || change.full ? this.refreshRuns() : this.refreshChangedRuns(change)).catch(error => this.report(error)).finally(() => { state.running = false; if (state.again && state.change) this.scheduleRunRefresh(); });
    }, Math.max(0, state.last + 500 - Date.now()));
  }
  /**
   * Follows one conversation's event stream and refreshes runs when it changes. Resolves only when
   * aborted or unavailable; a dropped stream resumes from the last seen cursor, an expired cursor from the snapshot.
   */
  async watchConversation(conversationId: string, signal: AbortSignal, onLive: (live: boolean) => void): Promise<void> {
    let cursor: number | undefined, snapshotCursor = 0, resync = false;
    while (!signal.aborted && this.current()) {
      try {
        if (cursor === undefined) {
          const conversation = await this.api.request<Conversation>('getConversation', { params: { id: conversationId }, signal });
          if (signal.aborted || !this.current()) return;
          this.acceptConversation(conversation); snapshotCursor = conversation.eventCursor;
          cursor = conversation.runtime === 'durable-1' && !resync ? this.state.conversationViews?.[conversationId]?.cursor ?? 0 : conversation.eventCursor;
          if (resync) this.patchConversation(conversationId, { cursor });
          resync = false;
        }
        await subscribeEvents(conversationId, cursor, {
          signal,
          onConnected: () => onLive(true),
          onEvent: event => {
            if (event.sequence <= (cursor ?? 0)) return;
            if (event.sequence !== (cursor ?? 0) + 1) throw new Error(controllerText.conversationEventsHaveAGapReloadThe);
            cursor = event.sequence; this.acceptConversationEvent(event, event.sequence > snapshotCursor); if (event.type === 'execution.notice' && event.sequence > snapshotCursor) this.acceptNotice(event.payload); const change = event.sequence <= snapshotCursor || ['execution.progress', 'execution.cancel_requested', 'snapshot.refreshed', 'conversation.runtime'].includes(event.type) ? undefined : eventChange(event); if (change) this.requestRunRefresh(change); },
          onSnapshot: snapshot => { this.acceptConversation(snapshot); this.patchConversation(conversationId, { cursor: snapshot.eventCursor }); snapshotCursor = snapshot.eventCursor; cursor = snapshot.eventCursor; this.requestRunRefresh(); },
        });
        await pause(500, signal);
      } catch (error) {
        if (signal.aborted) return;
        onLive(false);
        if (error instanceof ApiFailure && (error.status === 410 && error.detail.code === 'runtime_unsupported' || error.status === 404 && error.detail.code === 'conversation_not_found')) {
          const previous = this.state.conversationViews?.[conversationId];
          this.publish({ conversationViews: { ...this.state.conversationViews, [conversationId]: { conversationId, cursor: 0, metadataCursor: 0, executions: {}, ...previous, unavailable: controllerFeatureText.conversationUnavailable } } });
          return;
        }
        // A stream that failed for any reason other than a clean end resumes from a fresh snapshot, so an unreadable event is not replayed forever.
        if (!(error instanceof EventStreamEnded)) { resync = true; cursor = undefined; this.requestRunRefresh(); }
        await pause(error instanceof EventStreamEnded ? 500 : 3000, signal);
      }
    }
  }
  /** Collects a text answer in the dock; the context label names the card it was asked from and travels with the answer. */
  answerInDock(runId: string, action: TaskAction, contextLabel?: string): void {
    const current = this.state.answering?.runId === runId && this.state.answering.action.actionId === action.actionId ? this.state.answering : undefined;
    const question = action.questions.find(value => value.kind === 'text' && value.questionId === current?.questionId) ?? action.questions.find(value => value.kind === 'text');
    const label = (contextLabel ?? current?.contextLabel)?.trim().slice(0, 256);
    if (question) this.publish({ answering: { runId, action, questionId: question.questionId, prompt: question.prompt, ...(label ? { contextLabel: label } : {}) } });
  }
  clearAnswering(): void { if (this.state.answering) this.publish({ answering: undefined }); }
  async submitAnswer(text: string): Promise<void> { this.assertMutable();
    const answering = this.state.answering; if (!answering) return;
    await this.decideTaskAction(answering.runId, answering.action, [{ questionId: answering.questionId, kind: 'text', text, ...(answering.contextLabel ? { contextLabel: answering.contextLabel } : {}) }]);
    if (this.state.answering === answering) this.publish({ answering: undefined });
  }
  acceptScope(areaId: string, scope: ConversationWorkingSet): void {
    const current = this.scopeByArea.get(areaId);
    if (current?.conversationId === scope.conversationId && current.revision > scope.revision) return;
    if (current && canonicalJson(current) === canonicalJson(scope)) return;
    this.scopeByArea.set(areaId, structuredClone(scope)); this.publish({ scopeEpoch: this.state.scopeEpoch + 1 });
  }
  scopeFor(areaId: string): ConversationWorkingSet | undefined { const value = this.scopeByArea.get(areaId); return value && structuredClone(value); }
  async programTargets(areaId: string, program: import('@aimo/contracts/web').ParameterProgram): Promise<ProgramTargetCandidate[]> {
    this.assertCurrent();
    const conversationId = this.threadOf(areaId);
    if (!conversationId) return [];
    const scope = await this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } });
    this.assertCurrent();
    const deviceIds = [...new Set(scope.entries.flatMap(value => value.target ? [value.target.deviceId] : []))];
    const observations = await Promise.allSettled(deviceIds.map(value => this.refreshDocumentDevice(value)));
    this.assertCurrent(); this.acceptScope(areaId, scope);
    const available = new Set(deviceIds.filter((_value, index) => observations[index]?.status === 'fulfilled'));
    return programTargetCandidates(program, scope, this.state.devices.filter(value => available.has(value.deviceId)), this.state.targetLists, this.state.capabilityCatalogs);
  }
  /**
   * The discussion thread the dock follows in an area: the one chosen with "Continue this task" or opened by a
   * parallel send, otherwise the area's first discussion. Working-set edits and sends go to this thread.
   */
  threadOf(areaId: string): string | undefined {
    const area = this.state.areas.find(value => value.areaId === areaId), chosen = this.threadByArea.get(areaId);
    if (chosen && (area?.discussionRefs.includes(chosen) || this.freshThreads.get(areaId) === chosen)) return chosen;
    return area?.discussionRefs?.[0];
  }
  selectedRunOf(areaId: string): Run | undefined {
    const area = this.state.areas.find(value => value.areaId === areaId);
    if (!area) return;
    return this.state.runs.find(run => run.runId === this.roundByArea.get(areaId) && area.runRefs.includes(run.runId)) ?? threadRunOf(area, this.state.runs, this.threadOf(areaId));
  }
  /** Switch both the addressed round and its complete local draft. */
  selectThread(areaId: string, conversationId: string, runId?: string): void {
    const area = this.state.areas.find(value => value.areaId === areaId);
    if (!area?.discussionRefs.includes(conversationId)) return;
    const target = runId ?? threadRunOf(area, this.state.runs, conversationId)?.runId;
    if (this.threadOf(areaId) !== conversationId || this.selectedRunOf(areaId)?.runId !== target) {
      this.switchTurnDraft(areaId, conversationId, target);
      this.publish({ scopeEpoch: this.state.scopeEpoch + 1 });
    }
    this.roundByArea.set(areaId, target ?? '');
    const selected = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === target);
    if (selected?.collapsed) void this.setPlacementCollapsed(areaId, selected.placementId, false).catch(error => this.report(error));
  }
  private continuationReference(area: CanvasTaskArea, source?: Run): BoardCard | undefined {
    if (source?.phase !== 'terminal') return;
    const delivered = source.deliverableRefs ?? [];
    const ref = [...area.adoptedRefs].reverse().find(ref => delivered.some(value => value.artifactId === ref.artifactId && value.version === ref.version)) ?? delivered.at(-1);
    return ref && area.placements.map(value => this.placementReference(value)).find(card => card?.artifactRef.artifactId === ref.artifactId && card.artifactRef.version === ref.version);
  }
  private switchTurnDraft(areaId: string, conversationId: string, runId?: string): void {
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return;
    const previous = this.threadOf(areaId), previousRun = this.selectedRunOf(areaId)?.runId;
    if (previous) this.turnDrafts.save(previous, area.draft.references, this.referenceGroups(areaId), this.referenceOrder(areaId), previousRun, area.draft);
    const restored = this.turnDrafts.restore(conversationId, runId);
    const reference = !restored.consumed && !restored.references.length && !this.preparedTurnDefaults.has(`${conversationId}:${runId ?? ''}`) && this.continuationReference(area, this.state.runs.find(run => run.runId === runId));
    if (reference) { restored.references.push(reference); this.preparedTurnDefaults.add(`${conversationId}:${runId ?? ''}`); }
    this.storeReferenceGroups(areaId, restored.groups); this.storeReferenceOrder(areaId, restored.order);
    this.threadByArea.set(areaId, conversationId);
    this.roundByArea.set(areaId, runId ?? '');
    this.turnDrafts.select(areaId, conversationId, runId);
    const draft = { ...area.draft, intent: '', taskInput: undefined, ...restored.draft, references: restored.references };
    this.publish({ areas: this.state.areas.map(value => value.areaId === areaId ? { ...value, draft } : value), answering: undefined });
  }
  prepareTurnDraft(areaId: string): void {
    const area = this.state.areas.find(value => value.areaId === areaId), run = this.selectedRunOf(areaId);
    if (!area || !run || run.phase !== 'terminal' || this.preparedTurnDefaults.has(`${run.conversationId}:${run.runId}`)) return;
    const ref = !area.draft.references.length && this.continuationReference(area, run);
    const draft = ref ? { ...area.draft, references: [ref] } : area.draft;
    if (draft.references.length) this.preparedTurnDefaults.add(`${run.conversationId}:${run.runId}`);
    this.turnDrafts.save(run.conversationId, draft.references, this.referenceGroups(areaId), this.referenceOrder(areaId), run.runId, draft);
    if (ref) this.publish({ areas: this.state.areas.map(value => value.areaId === areaId ? { ...value, draft } : value) });
  }
  /** Typing stays local until submission; a refresh cannot replace it. */
  setTurnIntent(areaId: string, intent: string): void {
    this.publish({ areas: this.state.areas.map(area => area.areaId === areaId ? { ...area, draft: { ...area.draft, intent } } : area) });
    this.cacheTurnDraft(areaId);
  }
  interjectionsFor(run: Run): Array<{ text: string; createdAt: string }> {
    const messages = (this.rowMessages.get(run.conversationId) ?? []).filter(message => message.runId === run.runId && message.role === 'user' && message.text !== run.frozenInput.intent);
    const local = this.interjectionRows.get(run.runId) ?? [];
    return [...messages, ...local.filter(row => !messages.some(value => value.text === row.text && Math.abs(Date.parse(value.createdAt) - Date.parse(row.createdAt)) < 10000))];
  }
  messagesFor(run: Run): readonly Message[] { return (this.rowMessages.get(run.conversationId) ?? []).filter(message => message.runId === run.runId); }
  annotationAuthor(mark: Annotation): CanvasAuthorKind {
    if ((mark as Annotation & { author?: unknown }).author) return canvasAuthor(mark);
    const epoch = this.state.rowEpoch ?? 0;
    if (this.markAuthors?.epoch !== epoch || this.markAuthors.boardId !== this.state.boardId) this.markAuthors = { epoch, boardId: this.state.boardId,
      authors: annotationAuthors(this.state.boardId, [...this.rowMessages.values()].flat()) };
    return this.markAuthors.authors.get(mark.annotationId)?.kind ?? 'human';
  }
  annotationRunId(mark: Annotation): string | undefined {
    const explicit = (mark as Annotation & { author?: AnnotationAuthor }).author;
    if (explicit?.kind === 'agent') return explicit.runId;
    this.annotationAuthor(mark);
    return this.markAuthors?.authors.get(mark.annotationId)?.runId;
  }

  private clearSubmittedReferences(pending: PendingRowSubmission): void {
    const owner = pending.owner ?? { conversationId: pending.action.conversationId, runId: pending.interjectionRunId ?? pending.action.intent.previousRunId };
    const sameTurn = this.ownsPendingDraft(pending);
    if (sameTurn) this.cacheTurnDraft(pending.areaId);
    const snapshot = pending.snapshot ?? { intent: pending.action.intent.intent, references: pending.inputs?.references ?? [], ...(pending.inputs?.taskInput ? { taskInput: pending.inputs.taskInput } : {}), ...(pending.inputs?.modelViews ? { modelViews: pending.inputs.modelViews } : {}) };
    try { this.turnDrafts.consume(pending.areaId, owner.conversationId, owner.runId, pending.action.clientRequestId, snapshot); this.turnDrafts.discard(areaDraftKey(pending.areaId)); }
    finally {
      this.preparedTurnDefaults.add(`${owner.conversationId}:${owner.runId ?? ''}`);
      if (sameTurn) {
        const consumed = this.turnDrafts.restore(owner.conversationId, owner.runId);
        this.storeReferenceGroups(pending.areaId, consumed.groups); this.storeReferenceOrder(pending.areaId, consumed.order);
        this.publish({ areas: this.state.areas.map(area => area.areaId === pending.areaId ? { ...area, draft: { ...area.draft, ...consumed.draft, taskInput: consumed.draft?.taskInput, references: consumed.references } } : area) });
      }
    }
  }
  /**
   * Sends in a new discussion thread of the same area while the current one is busy. The new thread starts
   * with the current thread's documents; the service associates it with the area when it accepts the send.
   */
  async submitParallel(intent: string, options: { selectedTarget?: TargetAddress; inputs?: DraftInputs } = {}): Promise<void> { this.assertMutable();
    this.assertCurrent();
    if (this.submitting) return;
    const areaId = this.active?.areaId, area = this.active; if (!areaId || !area || !intent.trim()) return;
    if (area.discussionRefs.length >= 128) throw new Error(controllerText.thisTaskAreaHasReachedItsParallel);
    this.submitting = true; this.publish({ busy: true });
    try {
      await this.flushLocalMutations();
      if (this.pending) { const retried = this.pending.action.intent.intent; await this.sendPending(); if (retried === intent) return; }
      let conversationId = this.freshThreads.get(areaId);
      if (!conversationId) {
        const conversation = await this.api.request<Conversation>('createConversation', { params: { id: this.state.projectId }, body: { title: area.title } });
        this.assertCurrent(); this.acceptConversation(conversation); conversationId = conversation.conversationId;
        this.freshThreads.set(areaId, conversationId);
      }
      this.switchTurnDraft(areaId, conversationId);
      await this.submitDraft(intent, conversationId, options.selectedTarget, options.inputs);
      if (this.state.areas.find(value => value.areaId === areaId)?.discussionRefs.includes(conversationId)) this.freshThreads.delete(areaId);
    } finally { this.submitting = false; this.publish({ busy: false }); }
  }
  async ensureDiscussion(areaId: string, preparing = false): Promise<string> {
    this.assertCurrent();
    const existing = this.threadOf(areaId);
    if (existing) return existing;
    const running = this.discussionPromises.get(areaId); if (running) return running;
    const promise = (async () => {
      await this.flush(); this.assertCurrent();
      const area = this.state.areas.find(value => value.areaId === areaId);
      if (!area) throw new Error(controllerText.theTaskAreaHasChangedOrIs);
      if (area.discussionRefs[0]) return area.discussionRefs[0];
      const conversation = await this.api.request<Conversation>('createConversation', { params: { id: this.state.projectId }, body: { title: area.title } });
      this.assertCurrent(); this.acceptConversation(conversation);
      await (preparing ? this.editPrepared(areaId, current => ({ ...current, discussionRefs: [conversation.conversationId, ...current.discussionRefs] })) : this.edit(areaId, current => ({ ...current, discussionRefs: [conversation.conversationId, ...current.discussionRefs] })));
      return conversation.conversationId;
    })().finally(() => this.discussionPromises.delete(areaId));
    this.discussionPromises.set(areaId, promise); return promise;
  }
  async confirmCanvasDecision(proposal: CanvasDecision): Promise<void> {
    this.assertRunMutable(proposal.sourceRunId);
    const key = `${proposal.sourceRunId}:${proposal.messageId}`, existing = this.canvasDecisionPromises.get(key); if (existing) return existing;
    const source = this.state.runs.find(run => run.runId === proposal.sourceRunId);
    const current = source && canvasDecisions(source, this.messagesFor(source)).find(value => value.messageId === proposal.messageId);
    if (!source || !current || current.status !== 'suggested' || canonicalJson(current) !== canonicalJson(proposal)) throw new Error(rowsText.suggestionChanged);
    const work = (async () => {
      if (proposal.kind === 'decide' && proposal.decision) {
        await this.decideTaskAction(proposal.runId, { actionId: proposal.actionId, revision: proposal.decision.expectedRevision }, proposal.decision.answers);
      } else if (proposal.kind === 'confirm_anchor') {
        const artifact = this.state.artifacts.find(value => refKey(value) === refKey(proposal.artifactRef))
          ?? await this.api.request<Artifact>('getArtifact', { params: { id: proposal.artifactRef.artifactId }, query: { version: proposal.artifactRef.version } });
        const { readAnchorWithRetry } = await import('./anchor-model.js');
        const parsed = await readAnchorWithRetry(artifact, ref => this.previewUrl(ref));
        if ('error' in parsed) throw new Error(parsed.error);
        this.assertRunMutable(source.runId);
        const { publishAnchorVersion } = await import('./anchor-selection-panel.js');
        await publishAnchorVersion(this, proposal.artifactRef, parsed.anchor);
      }
      const conversation = await this.api.request<Conversation>('getConversation', { params: { id: source.conversationId } });
      this.assertCurrent(); this.acceptConversation(conversation);
    })().finally(() => { this.canvasDecisionPromises.delete(key); });
    this.canvasDecisionPromises.set(key, work); return work;
  }
  /** Suggestions are derived from run messages; only dismissal is a browser preference. */
  canvasEditProposals(areaId: string): CanvasEditMessage[] {
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return [];
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(this.pendingKey() + '.canvasEditDismissed.' + this.state.boardId) ?? '[]');
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') this.dismissedCanvasEdits.add(id);
    } catch { /* optional view preference */ }
    return area.runRefs.flatMap(id => {
      const run = this.state.runs.find(value => value.runId === id);
      return run && area.discussionRefs.includes(run.conversationId) ? canvasEditMessages(run, this.messagesFor(run)).filter(proposal => proposal.areaId === areaId && proposal.status === 'suggested' && !this.dismissedCanvasEdits.has(proposal.messageId)) : [];
    });
  }
  async applyCanvasEditProposal(areaId: string, proposal: CanvasEditMessage): Promise<void> {
    this.assertMutable(areaId);
    const existing = this.canvasEditPromises.get(proposal.messageId); if (existing) return existing;
    const validate = (): void => {
      this.assertRunMutable(proposal.author.runId);
      const area = this.state.areas.find(value => value.areaId === areaId);
      const current = this.canvasEditProposals(areaId).find(value => value.messageId === proposal.messageId);
      if (!area || !current || canonicalJson(current) !== canonicalJson(proposal) || !patchApplies(area, proposal.patch)) throw new Error(rowsText.layoutChanged);
    };
    validate();
    const work = recordCanvasEdit(this, areaId, rowsText.aiEditProposalHistory(proposal.reason), structuredClone(proposal.patch), next => { validate(); return next; })
      .then(() => this.dismissCanvasEditProposal(proposal.messageId))
      .finally(() => { this.canvasEditPromises.delete(proposal.messageId); });
    this.canvasEditPromises.set(proposal.messageId, work); return work;
  }
  dismissCanvasEditProposal(messageId: string): void {
    this.assertCurrent(); this.dismissedCanvasEdits.add(messageId);
    try { localStorage.setItem(this.pendingKey() + '.canvasEditDismissed.' + this.state.boardId, JSON.stringify([...this.dismissedCanvasEdits])); } catch { /* optional view preference */ }
    this.publish({ rowEpoch: (this.state.rowEpoch ?? 0) + 1 });
  }
  /** Live applied messages wait for their saved area. Historical reads never rebuild the undo stack. */
  private acceptAgentCanvasEdits(area: CanvasTaskArea): void {
    if (this.unsaved.has(area.areaId)) return;
    for (const [messageId, { proposal, conversationId }] of this.pendingAgentEdits) {
      if (proposal.areaId !== area.areaId || area.revision < proposal.areaRevision) continue;
      const run = this.state.runs.find(value => value.runId === proposal.author.runId);
      if (!run) continue;
      this.pendingAgentEdits.delete(messageId); this.seenAgentEdits.add(messageId);
      if (!area.runRefs.includes(run.runId) || !area.discussionRefs.includes(conversationId) || run.conversationId !== conversationId || !patchApplies(area, proposal.patch, 'after')) continue;
      for (const operation of proposal.operations) if (operation.op === 'move') for (const id of operation.targets) {
        if (proposal.patch.changes.some(change => change.placementId === id && change.after)) this.rememberManualRow(id);
      }
      historyFor(this).push(area.areaId, rowsText.aiEditHistory(proposal.reason), proposal.patch);
    }
  }
  /** Only saved state is rendered. Messages supply presentation provenance, never edits. */
  private areaCompositions(area: CanvasTaskArea): ArrangementComposition[] {
    return area.runRefs.flatMap(id => {
      const run = this.state.runs.find(value => value.runId === id); if (!run) return [];
      const messages = this.messagesFor(run), message = latestCompositionMessage(run, messages);
      return [{ run, message, composition: rowComposition(run, messages) }];
    });
  }
  private validAreaOverview(area: CanvasTaskArea) {
    return validArrangementOverview(area, this.areaCompositions(area));
  }
  arrangementAuthor(areaId: string, id: string): CanvasAuthorKind {
    const area = this.state.areas.find(value => value.areaId === areaId);
    const placement = area?.placements.find(value => value.placementId === id);
    if (area && placement) for (const run of this.state.runs) {
      if (!area.runRefs.includes(run.runId) || !area.discussionRefs.includes(run.conversationId)) continue;
      for (const edit of canvasEditMessages(run, this.messagesFor(run))) {
        // Suggestions applied by a person retain human authorship. An applied AI patch
        // supplies provenance only while this exact saved placement still matches it.
        if (edit.status === 'applied' && edit.areaId === areaId && area.revision >= edit.areaRevision &&
          edit.patch.changes.some(change => change.placementId === id && change.after && canonicalJson(change.after) === canonicalJson(placement))) return 'agent';
      }
    }
    return area ? deriveArrangementAuthor(area, id, this.areaCompositions(area), this.state.resources) : 'human';
  }
  /** A live/unknown run must stay visible even while the saved area is still collapsed. No write is needed. */
  areaCollapsed(areaId: string): boolean {
    const area = this.state.areas.find(value => value.areaId === areaId);
    return !!area?.collapsed && area.runRefs.every(id => this.state.runs.find(run => run.runId === id)?.phase === 'terminal');
  }
  /** Which turns own each card of the area (card-ownership D1); derived on every call, never stored. */
  cardOwnership(area: CanvasTaskArea): CardOwnership {
    const boxes = new Set(area.placements.filter(value => value.resourceRef.kind === 'group').map(value => value.placementId));
    const locals = this.state.localDrafts.filter(record => record.areaId === area.areaId && !record.promoted).map(record => ({ id: `local-${record.draftId}`,
      ...(record.groupPlacementId && boxes.has(record.groupPlacementId) ? { parentId: record.groupPlacementId } : {}),
      ...(record.artifact ? { artifactRef: { artifactId: record.artifact.artifactId, version: record.artifact.version } } : {}), ...(record.deviceFileRef ? { deviceFileRef: record.deviceFileRef } : {}) }));
    return cardOwnership(area, this.state.runs, this.state.resources, [], locals);
  }
  /** Human grouping keeps the existing placement patch and undo/edit queue. */
  async groupRowCards(areaId: string, ids: readonly string[], title: string, locals: readonly LocalMember[] = [], options: { id?: string; collapsed?: boolean; guard?: () => boolean } = {}): Promise<string> {
    this.assertMutable(areaId);
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) throw new Error(rowsText.layoutChanged);
    const id = options.id ?? `group-${crypto.randomUUID()}`;
    const oldGroup = area.placements.find(value => value.placementId === id && value.resourceRef.kind === 'group');
    const affected = [...new Set([...ids, ...(oldGroup ? [id, ...groupMembers(area.placements, id).map(value => value.placementId)] : [])])];
    const snapshot = canonicalJson(affected.map(id => area.placements.find(value => value.placementId === id) ?? null));
    const release = oldGroup ? ungroupPlacement(area, id) : undefined;
    const base = release ? applyCanvasEdit(area, release, 'redo') : area;
    const projected = { ...base, placements: projectRowPlacements(base, this.state.runs, this.state.resources, this.rowUserPlaced(area), new Map(), run => this.messagesFor(run), this.state.artifacts) };
    const grouping = groupCards(projected, ids, title, locals, id);
    const edit: CanvasEdit = release ? { kind: 'batch', edits: [release, grouping] } : grouping;
    const parts = grouping.kind === 'batch' ? grouping.edits : [grouping];
    for (const part of parts) if (part.kind === 'patch') for (const change of part.changes) {
      if (change.before) change.before = structuredClone(base.placements.find(value => value.placementId === change.placementId)!);
      if (change.placementId === id && change.after) change.after.collapsed = options.collapsed ?? true;
    }
    await recordCanvasEdit(this, areaId, rowsText.groupRow, edit, next => {
      const live = this.state.areas.find(value => value.areaId === areaId);
      if (!live || canonicalJson(affected.map(id => live.placements.find(value => value.placementId === id) ?? null)) !== snapshot || options.guard && !options.guard()) throw new Error(rowsText.layoutChanged);
      return next;
    });
    return id;
  }
  async setPlacementCollapsed(areaId: string, placementId: string, collapsed: boolean, guard?: () => boolean): Promise<void> {
    this.assertMutable(areaId);
    const area = this.state.areas.find(value => value.areaId === areaId), before = area?.placements.find(value => value.placementId === placementId);
    if (!area || !before) return;
    if (before.collapsed === collapsed) return;
    await recordCanvasEdit(this, areaId, before.resourceRef.kind === 'group' ? (collapsed ? rowsText.foldGroup : rowsText.expandGroup) : (collapsed ? rowsText.foldRow : rowsText.expandRow), { kind: 'patch', changes: [{ placementId, index: area.placements.indexOf(before), before, after: { ...before, collapsed } }] }, next => {
      const live = this.state.areas.find(value => value.areaId === areaId)?.placements.find(value => value.placementId === placementId);
      if (canonicalJson(live ?? null) !== canonicalJson(before) || guard && !guard()) throw new Error(rowsText.layoutChanged);
      return next;
    });
  }
  async setRowCollapsed(areaId: string, runId: string, collapsed: boolean): Promise<void> {
    const allowed = () => {
      const area = this.state.areas.find(value => value.areaId === areaId), run = this.state.runs.find(value => value.runId === runId);
      const task = area?.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
      // A turn still running folds too: its results so far and the ones still to come go into the strip (D3).
      return !!area && !!task && (!!run || !collapsed);
    };
    if (!allowed()) return;
    const task = this.state.areas.find(value => value.areaId === areaId)!.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId)!;
    await this.setPlacementCollapsed(areaId, task.placementId, collapsed, allowed);
  }
  /** Folded turns, finished or not, each with the cards its fold hides: owned cards whose owners are all folded. */
  foldedRows(areaId: string): Array<{ run: Run; members: string[]; task: CanvasPlacement; author: CanvasAuthorKind }> {
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return [];
    const rows = area.runRefs.flatMap(id => {
      const run = this.state.runs.find(value => value.runId === id), task = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === id);
      return run && task?.collapsed ? [{ run, task }] : [];
    });
    if (!rows.length) return [];
    const ownership = this.cardOwnership(area), hidden = [...hiddenByFolds(ownership, rows.map(row => row.run.runId))];
    // A card several folded turns share is listed under each; cards inside a hidden box go with the first fold.
    const loose = hidden.filter(id => !ownership.owners.get(id)?.length);
    return rows.map(({ run, task }, index) => ({ run, task, author: this.arrangementAuthor(areaId, task.placementId),
      members: [...hidden.filter(id => ownership.owners.get(id)?.includes(run.runId)), ...index === 0 ? loose : []] }));
  }
  areaOverview(areaId: string): (NonNullable<RowComposition['areaOverview']> & { key: string; author: CanvasAuthorKind; suggested: boolean }) | undefined {
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return;
    const proposal = this.validAreaOverview(area);
    if (this.areaCollapsed(areaId)) return { title: area.title, turns: area.runRefs.length, adopted: area.adoptedRefs, key: proposal?.key ?? `saved:${area.revision}`, author: proposal?.mode === 'yolo' ? 'agent' : 'human', suggested: false };
    if (area.collapsed || !proposal || proposal.mode !== 'ask') return;
    return { title: proposal.title, turns: proposal.turns, adopted: proposal.adopted, key: proposal.key, author: 'agent', suggested: true };
  }
  async setAreaCollapsed(areaId: string, collapsed: boolean, proposalKey?: string): Promise<void> {
    this.assertMutable(areaId);
    const proposal = proposalKey ? this.areaOverview(areaId) : undefined;
    if (proposalKey && (!collapsed || !proposal?.suggested || proposal.key !== proposalKey)) throw new Error(rowsText.layoutChanged);
    await this.edit(areaId, area => {
      if (proposalKey) {
        const current = this.areaOverview(areaId);
        if (!current?.suggested || current.key !== proposalKey) throw new Error(rowsText.layoutChanged);
      }
      return { ...area, collapsed, ...(proposal ? { title: proposal.title } : {}) };
    });
  }
  async rearrangeRow(run: Run): Promise<void> {
    this.assertRunMutable(run.runId);
    const pending = this.rowRearrangements.get(run.runId); if (pending) return pending;
    const area = this.state.areas.find(value => value.runRefs.includes(run.runId)); if (!area) return;
    const work = this.requestRowRearrangement(run, area.areaId).finally(() => {
      this.rowRearrangements.delete(run.runId);
      if (this.current()) this.publish({ rearrangingRows: [...this.rowRearrangements.keys()] });
    });
    this.rowRearrangements.set(run.runId, work);
    this.publish({ rearrangingRows: [...this.rowRearrangements.keys()] });
    return work;
  }
  private async requestRowRearrangement(run: Run, areaId: string): Promise<void> {
    await this.flush(); this.assertRunMutable(run.runId);
    const [board, scope] = await Promise.all([
      this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
      this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: run.conversationId } }),
    ]);
    this.assertRunMutable(run.runId);
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area?.runRefs.includes(run.runId)) return;
    const clientRequestId = crypto.randomUUID();
    // previousRunId is the existing wire field for the command's target run; it does not consume the draft.
    const action: CanvasVisualAction = { clientRequestId, conversationId: run.conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision,
      intent: freezeRunIntent({ clientRequestId, intent: '/aimo/rearrange-row', board, selectedCardIds: new Set(), referenceCards: [], previousRunId: run.runId, preference: 'auto', approvalMode: this.projectApprovalMode() }) };
    let result: CanvasVisualActionReceipt;
    try { result = await this.api.request<CanvasVisualActionReceipt>('submitCanvasVisualAction', { params: { id: areaId }, body: action }); }
    catch (error) {
      const unavailable = error instanceof ApiFailure && (error.status === 405 || error.status === 501
        || error.status === 404 && error.detail.code === 'route_not_found'
        || ['operation_unsupported', 'unsupported_operation', 'row_composition_unavailable'].includes(error.detail.code));
      if (!unavailable) throw error;
      this.assertRunMutable(run.runId); await this.rearrangeRowLocally(run); return;
    }
    this.assertCurrent();
    const current = this.state.areas.find(value => value.areaId === areaId);
    if (current && result.area.areaId === areaId && result.area.revision >= current.revision && !this.unsaved.has(areaId)) this.accept({ ...result.area, draft: current.draft });
    // Also read the durable snapshot: the result is visible when SSE is disconnected or the event preceded the receipt.
    const conversation = await this.api.request<Conversation>('getConversation', { params: { id: run.conversationId } });
    this.assertCurrent(); this.acceptConversation(conversation);
  }
  private async rearrangeRowLocally(run: Run): Promise<void> {
    const area = this.state.areas.find(value => value.runRefs.includes(run.runId)); if (!area) return;
    const snapshot = area.revision, task = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === run.runId); if (!task) return;
    // Row grammar gives the complete coordinates without a worker round trip.
    const current = this.state.areas.find(value => value.areaId === area.areaId); if (!current || current.revision !== snapshot) return;
    const projected = projectRowPlacements(current, this.state.runs, this.state.resources, this.rowUserPlaced(current), new Map(), value => this.messagesFor(value), this.state.artifacts);
    const rowIds = new Set([task.placementId, ...projectTaskOutputs(current.placements, this.state.runs, this.state.resources).find(value => value.runId === run.runId)?.placed.map(value => value.placementId) ?? []]);
    const manual = this.rowUserPlaced(current);
    const moving = new Map(projected.filter(value => rowIds.has(value.placementId) && !manual.has(value.placementId)).map(value => [value.placementId, value.position]));
    for (const [id, position] of moving) this.automaticRowMoves.set(id, position);
    try { await this.edit(area.areaId, value => ({ ...value, placements: value.placements.map(placement => moving.has(placement.placementId) ? { ...placement, position: moving.get(placement.placementId)! } : placement) })); }
    finally { this.automaticRowMoves.clear(); }
  }
  /**
   * Hand placement is a fact, not a guess from geometry (row-collision D4): moved here by a person (this session or
   * remembered on this device), sized by hand, inside a group, or locked. Everything else is automatic.
   */
  rowUserPlaced(area: CanvasTaskArea): ReadonlySet<string> {
    let saved: string[] = []; try { const raw: unknown = JSON.parse(localStorage.getItem(this.pendingKey() + '.rowPositions') ?? '[]'); if (Array.isArray(raw)) saved = raw.filter(value => typeof value === 'string'); } catch { /* optional position provenance */ }
    for (const id of saved) this.manualRowIds.add(id);
    return new Set(area.placements.filter(placement => this.manualRowIds.has(placement.placementId) || placement.sizing === 'manual' || placement.parentPlacementId || placement.locked).map(placement => placement.placementId));
  }
  /** The boxes the canvas last showed per area (shown sizes, folds, local cards); derived view state, never saved. */
  private readonly shownBoxes = new Map<string, readonly RowBox[]>();
  noteShownBoxes(areaId: string, boxes: readonly RowBox[]): void { this.shownBoxes.set(areaId, boxes); }
  /**
   * Where new cards without a position go: from the top left, below whatever the canvas shows there (D5). Each spot
   * is reserved for the next one, so a batch never stacks; `reserved` adds cards already on their way (uploads).
   */
  clearSpots(areaId: string, sizes: ReadonlyArray<{ width: number; height: number }>, reserved: readonly RowBox[] = []): Point2D[] {
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return sizes.map(() => ({ x: 0, y: 0 }));
    let shown = this.shownBoxes.get(areaId);
    if (!shown) {
      const projected = projectRows(area, this.state.runs, this.state.resources, this.rowUserPlaced(area), { messagesFor: run => this.messagesFor(run), artifacts: this.state.artifacts });
      shown = [...absoluteBoxes(projected.placements), ...projected.slots.map(slot => ({ ...slot.position, width: slot.width, height: slot.height })),
        ...this.state.localDrafts.filter(record => record.areaId === areaId && !record.promoted && !record.groupPlacementId).map(record => ({ ...record.position, width: record.width, height: record.height }))];
    }
    const obstacles: RowBox[] = [...shown, ...reserved], view = this.view?.areaId === areaId ? this.view : undefined, regions = view?.visible() ?? [];
    // The first region with room wins (clear of the details panel, then the whole visible canvas).
    const spots = sizes.map(size => {
      let spot = clearSpotInView(size, regions[0], obstacles);
      for (const region of regions.slice(1)) { if (spot.inView) break; const wider = clearSpotInView(size, region, obstacles); if (wider.inView) spot = wider; }
      obstacles.push({ x: spot.x, y: spot.y, ...size }); return spot;
    });
    // A new card must appear where the person can see it: when the view had no room, bring the first one in.
    const outside = spots.findIndex(spot => !spot.inView);
    if (view && regions.length && outside >= 0) view.reveal({ x: spots[outside]!.x, y: spots[outside]!.y, ...sizes[outside]! });
    return spots.map(({ x, y }) => ({ x, y }));
  }
  /**
   * Set by the canvas while it shows an area: the visible regions new cards may take, in canvas coordinates and in
   * order of preference, and how to bring a box into view.
   */
  view?: { areaId: string; visible(): Array<RowBox & { rightToLeft?: boolean }>; reveal(box: RowBox): void };
  clearSpot(areaId: string, size: { width: number; height: number }): Point2D { return this.clearSpots(areaId, [size])[0]!; }
  private rememberManualRow(id: string): void {
    this.autoRowIds.delete(id); this.manualRowIds.add(id);
    try { const raw: unknown = JSON.parse(localStorage.getItem(this.pendingKey() + '.rowPositions') ?? '[]'); const ids = Array.isArray(raw) ? raw.filter(value => typeof value === 'string') : []; localStorage.setItem(this.pendingKey() + '.rowPositions', JSON.stringify([...new Set([...ids, id])])); } catch { /* view preferences are optional */ }
  }
  private accept(area: CanvasTaskArea, remote = true): void {
    const previous = this.state.areas.find(value => value.areaId === area.areaId);
    if (previous && previous.revision > area.revision) return;
    if (previous) for (const placement of area.placements) {
      const old = previous.placements.find(value => value.placementId === placement.placementId);
      // Remote moves (Cloud rearrangement, rearrange receipts, agent layout) stay automatic; hand moves are recorded in edit.
      if (!old) this.autoRowIds.add(placement.placementId);
    }
    if (!previous) area = { ...area, draft: this.restoredAreaDraft(area) };
    let captureAdded = false;
    if (remote && previous) {
      const pending = this.pendingCaptureRefs.get(area.areaId), receivedRefs = area.draft.references;
      const additions = this.pending?.areaId === area.areaId && !this.pending.receipt ? [] : area.draft.references.filter(ref =>
        pending?.has(refKey(ref.artifactRef)) && !previous.draft.references.some(old => refKey(old.artifactRef) === refKey(ref.artifactRef)));
      const references = [...previous.draft.references, ...additions].slice(0, 128);
      captureAdded = additions.length > 0;
      area = { ...area, draft: captureAdded ? { ...previous.draft, references } : previous.draft };
      // A list read started before this event may not contain the capture yet. Keep those keys
      // for the next refresh; only observed references (or a submission in progress) consume them.
      if (pending) {
        if (this.pending?.areaId === area.areaId && !this.pending.receipt) pending.clear();
        else for (const ref of receivedRefs) pending.delete(refKey(ref.artifactRef));
        if (!pending.size) this.pendingCaptureRefs.delete(area.areaId);
      }
    }
    if (remote) this.acceptAgentCanvasEdits(area);
    this.publish({ areas: [...this.state.areas.filter(value => value.areaId !== area.areaId), area].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.areaId.localeCompare(b.areaId)) });
    if (captureAdded) this.cacheTurnDraft(area.areaId);
  }
  report(error: unknown): void { this.publish({ error: error instanceof Error ? errorMessage(error) : controllerText.theActionDidNotCompletePleaseRetry }); }
  async load(): Promise<void> {
    if (!this.current()) return;
    const generation = ++this.generation;
    this.publish({ busy: true, error: undefined });
    try {
      const [board, listing, artifacts, resources, workflows, project] = await Promise.all([
        this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
        this.api.request<{ areas: CanvasTaskArea[] }>('listCanvasTaskAreas', { params: { id: this.state.projectId } }),
        this.api.request<ArtifactList>('listArtifacts', { params: { id: this.state.projectId } }),
        this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } }),
        this.api.request<{ workflows: DesignWorkflowRecord[] }>('listDesignWorkflows', { params: { id: this.state.projectId } }),
        this.api.request<Project>('getProject', { params: { id: this.state.projectId } }),
      ]);
      if (generation !== this.generation || !this.current()) return;
      const areas = listing.areas.filter(area => area.boardId === board.boardId);
      if (!areas.length) areas.push(await this.api.request<CanvasTaskArea>('createCanvasTaskArea', { params: { id: this.state.projectId }, body: { boardId: board.boardId, expectedBoardRevision: board.revision, title: controllerText.designWorkspace, clientRequestId: `default-${board.boardId}`, defaultArea: true } }));
      if (generation !== this.generation || !this.current()) return;
      void this.api.request<WorkerModelCatalog>('getWorkerModels').then(workerModels => { if (generation === this.generation) this.publish({ workerModels }); }, () => undefined);
      const projectSettings = project.settings ?? { approvalMode: 'ask' as const, revision: 0 };
      const conversationIds = [...new Set(areas.flatMap(area => area.discussionRefs))];
      const conversations = await Promise.allSettled(conversationIds.map(id => this.api.request<Conversation>('getConversation', { params: { id } })));
      if (generation !== this.generation || !this.current()) return;
      for (const [index, result] of conversations.entries()) {
        if (result.status === 'fulfilled') this.acceptConversation(result.value);
        else {
          const conversationId = conversationIds[index]!;
          const previous = this.state.conversationViews?.[conversationId];
          this.publish({ conversationViews: { ...this.state.conversationViews, [conversationId]: { conversationId, cursor: 0, metadataCursor: 0, executions: {}, ...previous, unavailable: controllerFeatureText.conversationUnavailable } } });
        }
      }
      this.publish({ project, projectExtensionProfile: project.extensionProfile, projectSettings: projectSettings.revision >= (this.state.projectSettings?.revision ?? 0) ? projectSettings : this.state.projectSettings, board, areas: areas.map(area => this.unsaved.get(area.areaId) ?? { ...area, draft: this.restoredAreaDraft(area) }), activeAreaId: areas.some(area => area.areaId === this.state.activeAreaId) ? this.state.activeAreaId : areas[0]!.areaId, artifacts: artifacts.artifacts, resources: resources.resources, graphRelations: resources.relations ?? [], workflows: workflows.workflows });
      // Existing captures are history; reopening a project must not re-reference an undone capture.
      for (const artifact of artifacts.artifacts) this.knownCaptureRecords.add(refKey(artifact));
      await this.restoreLocalDrafts();
      await this.refreshRuns();
      await this.submitInitialIntent();
    } catch (error) { if (generation === this.generation) this.report(error); }
    finally { if (generation === this.generation) this.publish({ busy: false }); }
  }
  async refreshRuns(): Promise<void> {
    if (!this.current()) return;
    const generation = this.generation, ids = [...new Set(this.state.areas.flatMap(area => area.runRefs))].slice(-100);
    const runs: Run[] = [];
    let unavailable = false;
    for (let index = 0; index < ids.length; index += 4) {
      const values = await Promise.allSettled(ids.slice(index, index + 4).map(id => this.api.request<Run>('getRun', { params: { id } })));
      for (const [offset, value] of values.entries()) {
        if (value.status === 'fulfilled') runs.push(this.newerRun(value.value));
        else { unavailable = true; const old = this.state.runs.find(run => run.runId === ids[index + offset]); if (old) runs.push(old); }
      }
    }
    if (!this.disposed && generation === this.generation) this.publish({ runs, ...(unavailable ? { error: controllerText.taskStatusCouldNotBeUpdatedThe } : {}) });
    if (this.disposed || generation !== this.generation) return;
    // Workflow facts follow the same refresh; their reads never delay or fail the run refresh.
    if (this.featureEnabled('design-workflows')) void this.workflowRuns.sync(runs);
    await this.refreshProject(generation, { areas: true, graph: true });
  }
  /** A read that started before a newer run state arrived never replaces it. */
  private newerRun(run: Run): Run {
    const current = this.state.runs.find(value => value.runId === run.runId);
    return current && current.revision > run.revision ? current : run;
  }
  /** Reads only the runs, artifacts and project parts that the conversation events named. */
  private async refreshChangedRuns(change: RunChange): Promise<void> {
    if (!this.current()) return;
    const generation = this.generation;
    const ids = [...change.runs].filter(([runId, revision]) => { const known = this.state.runs.find(run => run.runId === runId); return !known || !revision || known.revision < revision; }).map(([runId]) => runId);
    const [runs, artifacts] = await Promise.all([
      Promise.allSettled(ids.map(id => this.api.request<Run>('getRun', { params: { id } }))),
      Promise.allSettled(change.artifacts.map(ref => this.api.request<Artifact>('getArtifact', { params: { id: ref.artifactId }, query: { version: ref.version } }))),
    ]);
    if (this.disposed || generation !== this.generation) return;
    const fetched = runs.flatMap(value => value.status === 'fulfilled' ? [this.newerRun(value.value)] : []);
    if (fetched.length) { this.publish({ runs: [...this.state.runs.filter(run => !fetched.some(value => value.runId === run.runId)), ...fetched] }); if (this.featureEnabled('design-workflows')) void this.workflowRuns.sync(this.state.runs); }
    if (runs.some(value => value.status === 'rejected')) this.publish({ error: controllerText.taskStatusCouldNotBeUpdatedThe });
    const found = artifacts.flatMap(value => value.status === 'fulfilled' ? [value.value] : []);
    if (found.length) this.publish({ artifacts: [...this.state.artifacts.filter(value => !found.some(artifact => artifact.artifactId === value.artifactId && artifact.version === value.version)), ...found] });
    if (change.areas || change.graph) await this.refreshProject(generation, { areas: change.areas, graph: change.graph });
  }
  /** Re-reads areas, artifacts and the resource graph (e.g. after the service placed a finished 3D generation). */
  async refreshCanvas(): Promise<void> {
    if (!this.current()) return;
    await this.refreshProject(this.generation, { areas: true, graph: true });
  }
  private async refreshProject(generation: number, parts: { areas: boolean; graph: boolean }): Promise<void> {
    const graphEpoch = this.graphEpoch, skip = Promise.resolve(undefined);
    const [listing, artifacts, resources, board] = await Promise.allSettled([
      parts.areas ? this.api.request<{ areas: CanvasTaskArea[] }>('listCanvasTaskAreas', { params: { id: this.state.projectId } }) : skip,
      parts.graph ? this.api.request<ArtifactList>('listArtifacts', { params: { id: this.state.projectId } }) : skip,
      parts.graph ? this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } }) : skip,
      parts.graph ? this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }) : skip,
    ]);
    if (this.disposed || generation !== this.generation) return;
    if (listing.status === 'fulfilled' && listing.value && artifacts.status === 'fulfilled' && artifacts.value) {
      await this.discoverCaptures(listing.value.areas, artifacts.value.artifacts, generation);
      if (!this.current() || generation !== this.generation) return;
    }
    if (listing.status === 'fulfilled' && listing.value) {
      for (const remote of listing.value.areas.filter(value => value.boardId === this.state.boardId)) if (!this.unsaved.has(remote.areaId)) this.accept(remote);
    }
    if (artifacts.status === 'fulfilled' && artifacts.value) this.publish({ artifacts: artifacts.value.artifacts });
    if (resources.status === 'fulfilled' && resources.value && graphEpoch === this.graphEpoch) this.publish({ resources: resources.value.resources, graphRelations: resources.value.relations ?? [] });
    if (board.status === 'fulfilled' && board.value && (!this.state.board || this.state.board.boardId !== board.value.boardId || this.state.board.revision < board.value.revision)) this.publish({ board: board.value });
  }
  /** The existing canvas poll also receives captures in areas that have never had a discussion. */
  private async discoverCaptures(areas: CanvasTaskArea[], artifacts: Artifact[], generation: number): Promise<void> {
    const records = artifacts.filter(artifact => artifact.source === 'host_capture' && artifact.mediaType === VIEW_CAPTURE_MEDIA_TYPE
      && artifact.availability === 'available' && !this.knownCaptureRecords.has(refKey(artifact)));
    for (let index = 0; index < records.length; index += 4) {
      await Promise.all(records.slice(index, index + 4).map(async artifact => {
        const recordRef = { artifactId: artifact.artifactId, version: artifact.version };
        const area = areas.find(area => area.boardId === this.state.boardId && area.projectId === this.state.projectId
          && (area.draft.references.some(ref => refKey(ref.artifactRef) === refKey(recordRef))
            || area.placements.some(placement => artifact.parentRefs.some(ref => ref.artifactId === placement.resourceRef.resourceId && ref.version === placement.resourceRef.version))));
        if (!area) return; // An area list can predate the artifact list. Retry on the next poll.
        try {
          const record = await this.loadCaptureRecord(recordRef);
          if (!this.current() || generation !== this.generation) return;
          if (record.schemaVersion === 'aimo/view-capture/v2' && record.captureId) this.acceptCapture({ projectId: area.projectId, areaId: area.areaId,
            captureId: record.captureId, deviceId: record.document.deviceId, recordRef, ...(record.imageRef ? { imageRef: record.imageRef } : {}) });
          this.knownCaptureRecords.add(refKey(recordRef));
        } catch { /* An unavailable immutable record is retried by the next canvas poll. */ }
      }));
      if (!this.current() || generation !== this.generation) return;
    }
  }
  selectArea(areaId: string): void {
    if (this.state.areas.some(area => area.areaId === areaId)) {
      if (areaId !== this.state.activeAreaId) this.cancelLocalPreparation();
      this.publish({ activeAreaId: areaId, error: undefined });
      try { localStorage.setItem(this.pendingKey() + '.area', areaId); } catch { /* view preferences are optional */ }
    }
  }
  /** Creates and selects a new task area; resolves to its id. */
  async createArea(title: string): Promise<string> { this.assertMutable();
    await this.queue;
    this.assertCurrent();
    const board = await this.api.request<Board>('getBoard', { params: { id: this.state.boardId } });
    this.assertCurrent();
    const area = await this.api.request<CanvasTaskArea>('createCanvasTaskArea', { params: { id: this.state.projectId }, body: { boardId: board.boardId, title, expectedBoardRevision: board.revision, clientRequestId: crypto.randomUUID() } });
    this.accept(area); this.selectArea(area.areaId);
    return area.areaId;
  }
  edit(areaId: string, mutate: (value: CanvasTaskArea) => CanvasTaskArea): Promise<void> { this.assertMutable(areaId);
    if (this.preparationAbort && this.preparationEditDepth === 0) this.cancelLocalPreparation();
    const operation = async (): Promise<void> => {
      this.assertCurrent();
      if (this.pending?.areaId === areaId && !this.pending.receipt) throw new Error(rowsText.checkPendingFirst);
      this.publish({ saving: true, error: undefined });
      try {
        const previous = this.state.areas.find(area => area.areaId === areaId);
        if (!previous) throw new Error(controllerText.theTaskAreaHasChangedOrIs);
        const hadUnsaved = this.unsaved.has(areaId);
        const next = withLiveTaskInput(JSON.parse(JSON.stringify(mutate(structuredClone(previous)))) as CanvasTaskArea);
        const withoutViewport = ({ viewport: _viewport, ...fields }: CanvasTaskArea) => fields;
        // Match the JSON-normalized save payload: local drafts can contain optional undefined fields.
        const viewportOnly = !hadUnsaved && canonicalJson(withoutViewport(JSON.parse(JSON.stringify(previous)) as CanvasTaskArea)) === canonicalJson(withoutViewport(next));
        for (const placement of next.placements) {
          const old = previous.placements.find(value => value.placementId === placement.placementId);
          const automatic = this.automaticRowMoves.get(placement.placementId);
          // A card the row layout places (e.g. a workflow run joining its source's row) is not a hand placement.
          if (!old && this.autoRowIds.has(placement.placementId)) continue;
          if ((!automatic || automatic.x !== placement.position?.x || automatic.y !== placement.position?.y) && (!old || old.position && placement.position && (old.position?.x !== placement.position?.x || old.position?.y !== placement.position?.y || old.parentPlacementId !== placement.parentPlacementId))) this.rememberManualRow(placement.placementId);
        }
        delete next.draft.approvalMode;
        this.unsaved.set(areaId, next); this.accept(next, false); this.cacheTurnDraft(areaId);
        let board = await this.api.request<Board>('getBoard', { params: { id: this.state.boardId } });
        this.assertCurrent();
        const { areaId: _id, projectId: _project, boardId: _board, revision: _revision, boardRevision: _boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = next;
        const body: CanvasTaskAreaUpdate = { ...fields, expectedRevision: previous.revision, expectedBoardRevision: board.revision };
        let saved: CanvasTaskArea;
        try { saved = await this.api.request<CanvasTaskArea>('updateCanvasTaskArea', { params: { id: areaId }, body }); }
        catch (error) {
          if (!(error instanceof ApiFailure) || error.status !== 409 || error.detail.code !== 'canvas_area_stale') throw error;
          const [latestBoard, remoteArea] = await Promise.all([
            this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
            this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: areaId } }),
          ]);
          this.assertCurrent();
          if (remoteArea.revision === previous.revision && latestBoard.revision > board.revision) {
            // A concurrent annotation save changed only the board: keep this area's exact edit and retry once.
            board = latestBoard;
            saved = await this.api.request<CanvasTaskArea>('updateCanvasTaskArea', { params: { id: areaId }, body: { ...body, expectedBoardRevision: board.revision } });
          } else {
            // A view preference can be applied to the latest area without replacing any of its content. In
            // particular, brief seeding may append a private run and its anchors while a fit/pan is saving.
            const rebased = viewportOnly ? { ...remoteArea, viewport: next.viewport, boardRevision: latestBoard.revision }
              : await this.rebaseProjectedArea(previous, next, board.revision);
            if (!rebased) throw error;
            if (viewportOnly) board = latestBoard;
            delete rebased.draft.approvalMode;
            this.unsaved.set(areaId, rebased); this.accept(rebased, false);
            const { areaId: _rebasedId, projectId: _rebasedProject, boardId: _rebasedBoard, revision, boardRevision, createdAt: _rebasedCreated, updatedAt: _rebasedUpdated, ...rebasedFields } = rebased;
            // Exactly one CAS retry; a further change remains a visible conflict with the draft retained.
            saved = await this.api.request<CanvasTaskArea>('updateCanvasTaskArea', { params: { id: areaId }, body: { ...rebasedFields, expectedRevision: revision, expectedBoardRevision: boardRevision } });
          }
        }
        this.unsaved.delete(areaId);
        this.accept({ ...saved, draft: this.state.areas.find(value => value.areaId === areaId)?.draft ?? saved.draft }, false);
        this.acceptBoard({ ...board, revision: saved.boardRevision });
      } catch (error) { this.report(error); throw error; }
      finally { this.publish({ saving: false }); }
    };
    this.queuedAreaEdits.set(areaId, (this.queuedAreaEdits.get(areaId) ?? 0) + 1);
    const promise = this.queue.then(operation).finally(() => {
      const remaining = (this.queuedAreaEdits.get(areaId) ?? 1) - 1;
      if (remaining) this.queuedAreaEdits.set(areaId, remaining); else this.queuedAreaEdits.delete(areaId);
    });
    this.queue = promise.catch(() => {}); return promise;
  }
  /**
   * Re-reads an area whose local copy holds an unsaved change, e.g. after a save whose response was lost. When the
   * service already holds exactly that change, the service copy is accepted and the change counts as saved; any other
   * unsaved change is kept as it is. Resolves to the service copy, or undefined when nothing local was unsaved.
   */
  reconcileUnsavedArea(areaId: string): Promise<CanvasTaskArea | undefined> {
    const operation = async (): Promise<CanvasTaskArea | undefined> => {
      this.assertCurrent();
      const local = this.unsaved.get(areaId); if (!local) return undefined;
      const remote = await this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: areaId } });
      this.assertCurrent();
      const authored = ({ revision: _revision, boardRevision: _boardRevision, updatedAt: _updated, draft: { approvalMode: _approval, ...draft }, ...fields }: CanvasTaskArea) => ({ ...fields, draft });
      if (this.unsaved.get(areaId) === local && canonicalJson(authored(local)) === canonicalJson(authored(remote))) { this.unsaved.delete(areaId); this.accept(remote); }
      return remote;
    };
    const promise = this.queue.then(operation); this.queue = promise.catch(() => {}); return promise;
  }
  /**
   * Only append-only, service-proven projection can rebase a failed local CAS: run outputs proven by the run ledger, and
   * finished canvas 3D generations the service placed beside their source card (canvas 11.8).
   */
  private async rebaseProjectedArea(previous: CanvasTaskArea, local: CanvasTaskArea, boardRevision: number): Promise<CanvasTaskArea | undefined> {
    // Authored area/board mutations advance board.revision; output projection does not.
    if (previous.boardRevision !== boardRevision) return undefined;
    const remote = await this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: previous.areaId } });
    this.assertCurrent();
    if (remote.revision <= previous.revision || remote.boardRevision !== boardRevision) return undefined;
    const authored = ({ revision: _revision, updatedAt: _updated, placements: _placements, ...fields }: CanvasTaskArea) => fields;
    if (canonicalJson(authored(previous)) !== canonicalJson(authored(remote))) return undefined;
    if (remote.placements.length <= previous.placements.length || canonicalJson(remote.placements.slice(0, previous.placements.length)) !== canonicalJson(previous.placements)) return undefined;
    const added = remote.placements.slice(previous.placements.length), runs = new Map<string, Run>();
    let generations: CanvasModelGenerationJob[] | undefined;
    for (const placement of added) {
      const ref = placement.resourceRef;
      if (ref.kind !== 'artifact' || ref.version === undefined || local.placements.some(value => value.placementId === placement.placementId)) return undefined;
      if (placement.placementId.startsWith('generation-')) {
        generations ??= await this.api.request<CanvasModelGenerationList>('listCanvasModelGenerations', { params: { id: previous.projectId } }).then(list => list?.jobs ?? [], () => []);
        this.assertCurrent();
        if (generations.some(job => job.placement?.state === 'placed' && job.placement.areaId === previous.areaId && job.placement.placementId === placement.placementId && job.resultRef?.artifactId === ref.resourceId && job.resultRef.version === ref.version)) continue;
      }
      if (!previous.runRefs.length) return undefined;
      const artifact = await this.api.request<Artifact>('getArtifact', { params: { id: ref.resourceId }, query: { version: ref.version } });
      this.assertCurrent();
      if (artifact.artifactId !== ref.resourceId || artifact.version !== ref.version || artifact.projectId !== previous.projectId || artifact.origin !== 'generated' || artifact.availability !== 'available' || !artifact.sourceRunId || !previous.runRefs.includes(artifact.sourceRunId)) return undefined;
      let run = runs.get(artifact.sourceRunId);
      if (!run) { run = await this.api.request<Run>('getRun', { params: { id: artifact.sourceRunId } }); this.assertCurrent(); runs.set(artifact.sourceRunId, run); }
      if (run.runId !== artifact.sourceRunId || run.frozenInput.boardId !== previous.boardId || !run.deliverableRefs?.some(value => value.artifactId === ref.resourceId && value.version === ref.version)) return undefined;
    }
    return { ...local, revision: remote.revision, boardRevision: remote.boardRevision, updatedAt: remote.updatedAt, placements: [...local.placements, ...added] };
  }
  get localStagingEnabled(): boolean {
    if (typeof window === 'undefined') return false;
    try { return localStorage.getItem('aimo.localDraftAttachments') !== '0'; } catch { return true; }
  }
  private localScope(): DraftScope { this.assertCurrent(); return { principalId: this.principalId!, projectId: this.state.projectId }; }
  localDraft(draftId: string): LocalDraftRecord | undefined { return this.state.localDrafts.find(value => value.draftId === draftId); }
  private async restoreLocalDrafts(): Promise<void> {
    if (typeof window === 'undefined' && !this.integration.draftStore) return;
    try {
      const records = await this.draftStore.list(this.localScope()); this.assertCurrent();
      this.publish({ localDrafts: records.filter(value => value.boardId === this.state.boardId), localStorageError: undefined });
      await this.updateLocalUsage();
    } catch (error) { if (this.current()) this.publish({ localStorageError: error instanceof Error ? errorMessage(error) : controllerText.couldNotRestoreLocalFiles }); }
  }
  private publishLocal(record: LocalDraftRecord): void { this.publish({ localDrafts: [...this.state.localDrafts.filter(value => value.draftId !== record.draftId), record] }); }
  /**
   * Draft writes run one at a time. Where and in which group box a draft is drawn changes only through
   * `updateLocalDraft`, which reads the latest record when its turn comes; every other write keeps those fields
   * as they are by then, so neither kind of write undoes the other. A write for a draft removed meanwhile is dropped;
   * only staging creates a draft.
   */
  private persistLocal(record: LocalDraftRecord, bytes?: Blob): Promise<LocalDraftRecord> {
    return this.queueLocal(async () => { const live = this.localDraft(record.draftId); return live ? this.putLocal({ ...record, position: live.position, width: live.width, height: live.height, groupPlacementId: live.groupPlacementId, groupOrigin: live.groupOrigin }, bytes) : record; });
  }
  private localPuts: Promise<unknown> = Promise.resolve();
  private queueLocal<T>(write: () => Promise<T>): Promise<T> { const run = this.localPuts.then(write); this.localPuts = run.catch(() => undefined); return run; }
  private async putLocal(record: LocalDraftRecord, bytes?: Blob): Promise<LocalDraftRecord> {
    this.assertCurrent();
    const original = bytes ?? (record.state === 'unsaved' ? this.localBytes.get(record.draftId) : undefined);
    const durable = original && record.state === 'unsaved' && !record.artifact ? { ...record, state: 'local' as const, error: undefined } : record;
    try { await this.draftStore.put(durable, original); this.assertCurrent(); this.publishLocal(durable); return durable; }
    catch (error) {
      this.assertCurrent();
      const message = error instanceof Error && error.name === 'QuotaExceededError' ? controllerText.localStorageIsFullTheOriginalHas : error instanceof Error ? errorMessage(error) : controllerText.couldNotSaveLocally;
      const unsaved = { ...record, state: (record.artifact ? 'synced' : 'unsaved') as LocalDraftRecord['state'], error: message };
      this.publishLocal(unsaved); this.publish({ localStorageError: message }); return unsaved;
    }
  }
  async stageLocalFile(file: File, areaId: string, options: { position?: { x: number; y: number }; parentRefs?: ArtifactRef[]; parents?: LocalDraftRecord['parents']; relationId?: string; selected?: boolean } = {}): Promise<LocalDraftRecord> { this.assertMutable(areaId);
    this.assertCurrent(); if (!this.state.areas.some(value => value.areaId === areaId)) throw new Error(controllerText.theTargetTaskAreaIsUnavailable);
    if (file.size < 1 || file.size > 128 * 1024 * 1024) throw new Error(controllerText.fileSizeMustBeBetween1Byte);
    if ((this.state.localUsage?.bytes ?? 0) + file.size > 512 * 1024 * 1024) { await this.cleanupLocalCopies(); if ((this.state.localUsage?.bytes ?? 0) + file.size > 512 * 1024 * 1024) throw new Error(controllerText.localFilesHaveReachedThe512Mb); }
    const metadata = await canvasReferenceMetadata(file); this.assertCurrent();
    let record: LocalDraftRecord = { schemaVersion: 1, ...this.localScope(), boardId: this.state.boardId, areaId, draftId: crypto.randomUUID(), revision: 1, name: file.name, mediaType: metadata.mediaType, kind: metadata.kind, size: file.size, state: 'local', uploadIntentId: crypto.randomUUID(), position: options.position ?? this.clearSpot(areaId, { width: 340, height: metadata.kind === 'pdf' ? 380 : 250 }), width: 340, height: metadata.kind === 'pdf' ? 380 : 250, page: 1, rotation: 0, selected: options.selected ?? false, parents: options.parents ?? [], parentRefs: options.parentRefs ?? metadata.parentRefs, ...(options.relationId ? { relationId: options.relationId } : {}), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    this.localBytes.set(record.draftId, file);
    const staged = record; record = await this.queueLocal(() => this.putLocal(staged, file));
    await this.updateLocalUsage();
    // First card and durable bytes are visible while a bounded worker checks the original.
    const contentHash = await workerHashDraft(file, this.localLifetime.signal); this.assertCurrent();
    const current = this.localDraft(record.draftId); if (!current) return record;
    // Only the hash is new; everything else comes from the record as it is when the write runs.
    record = await this.queueLocal(async () => { const latest = this.localDraft(current.draftId); return latest ? this.putLocal({ ...latest, contentHash }) : current; });
    if (typeof navigator !== 'undefined') void navigator.storage?.persist?.().then(() => this.updateLocalUsage(), () => undefined);
    return record;
  }
  updateLocalDraft(draftId: string, patch: Partial<Pick<LocalDraftRecord, 'position' | 'page' | 'rotation' | 'selected' | 'annotations' | 'inputSource' | 'selectedTarget' | 'width' | 'height' | 'groupPlacementId' | 'groupOrigin'>>): Promise<void> {
    return this.trackLocalMutation(async () => {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theLocalFileHasBeenRemoved);
    if (patch.selected !== undefined || patch.page !== undefined || patch.rotation !== undefined || patch.annotations !== undefined) this.cancelLocalPreparation();
    if (record.deviceFileRef && (patch.selected === false || patch.inputSource === 'cloud' || patch.selectedTarget && canonicalJson(patch.selectedTarget) !== canonicalJson(this.state.areas.find(value => value.areaId === record.areaId)?.draft.selectedTarget ?? null))) await this.removeDeviceDraftInput(record);
    await this.queueLocal(() => { const latest = this.localDraft(draftId); if (!latest) throw new Error(controllerText.theLocalFileHasBeenRemoved); return this.putLocal({ ...latest, ...patch, updatedAt: new Date().toISOString() }); });
    });
  }
  /**
   * Changes the marks of a local draft in one queued read-and-write (so quick strokes all stay) and records it as one
   * undo step of the area. `select` also makes the draft an input, as drawing on a placed card does.
   */
  private changeLocalMarks(draftId: string, areaId: string | undefined, label: string, change: (marks: LocalMarks) => LocalMarks, select: boolean): Promise<void> {
    return this.trackLocalMutation(async () => {
      this.assertCurrent(); this.cancelLocalPreparation();
      let before: LocalMarks = [], after: LocalMarks = [];
      await this.queueLocal(() => {
        const latest = this.localDraft(draftId); if (!latest) throw new Error(controllerText.theLocalFileHasBeenRemoved);
        // Marks saved before ids existed get the id the card shows them under, so they can be edited, deleted and undone.
        before = (latest.annotations ?? []).map((mark, index) => mark.annotationId ? mark : { ...mark, annotationId: `draft-${draftId}-${index}` }); after = change(before);
        return this.putLocal({ ...latest, ...(select ? { selected: true } : {}), annotations: after, updatedAt: new Date().toISOString() });
      });
      // The step names only the marks it changed, so undoing it never touches marks drawn meanwhile.
      const ids = new Set([...before, ...after].map(mark => mark.annotationId).filter((id): id is string => !!id));
      const changes = [...ids].flatMap(annotationId => { const was = before.find(mark => mark.annotationId === annotationId), now = after.find(mark => mark.annotationId === annotationId); return canonicalJson(was ?? null) === canonicalJson(now ?? null) ? [] : [{ annotationId, ...(was ? { before: was } : {}), ...(now ? { after: now } : {}) }]; });
      if (areaId && changes.length) historyFor(this).push(areaId, label, { kind: 'localMarks', draftId, changes });
    });
  }
  appendLocalMark(draftId: string, mark: LocalMarks[number], areaId = this.active?.areaId): Promise<void> {
    return this.changeLocalMarks(draftId, areaId, controllerText.addAnnotation, marks => [...marks, mark], true);
  }
  /** Sets (or clears, with an empty text) the note of a mark on a local draft. */
  setLocalMarkText(draftId: string, annotationId: string, text: string, areaId = this.active?.areaId): Promise<void> {
    return this.changeLocalMarks(draftId, areaId, controllerText.editAnnotation, marks => marks.map(value => value.annotationId !== annotationId ? value : (({ text: _text, ...rest }) => text ? { ...rest, text } : rest)(value)), false);
  }
  /** Deletes a mark of a local draft. */
  removeLocalMark(draftId: string, annotationId: string, areaId = this.active?.areaId): Promise<void> {
    return this.changeLocalMarks(draftId, areaId, controllerText.deleteAnnotation, marks => marks.filter(value => value.annotationId !== annotationId), false);
  }
  /**
   * Undo/redo of local draft marks, mark by mark. A draft synchronized since has its marks on the board, so the step is
   * replayed there (same mark ids); a draft removed meanwhile is skipped.
   */
  async applyLocalMarks(edit: LocalMarksEdit, direction: HistoryDirection): Promise<void> {
    const record = this.localDraft(edit.draftId);
    // While the draft is being synchronized its marks are moving to the board; the step waits (it stays to retry).
    if (record && !record.promoted && (record.state === 'syncing' || this.state.preparing)) throw new Error(controllerText.localFilesAreSyncingWaitBeforeUndoing);
    if (record?.promoted && record.artifact) {
      const ref = { artifactId: record.artifact.artifactId, version: record.artifact.version }, board = (mark: LocalMarks[number] | undefined) => mark && localAnnotation(mark, 0, record, ref);
      return applyMarkEdit(this, { kind: 'annotations', changes: edit.changes.map(change => ({ annotationId: change.annotationId, ...(change.before ? { before: board(change.before)! } : {}), ...(change.after ? { after: board(change.after)! } : {}) })) }, direction);
    }
    return this.trackLocalMutation(async () => {
      await this.queueLocal(async () => {
        const latest = this.localDraft(edit.draftId); if (!latest) return;
        let marks = [...latest.annotations ?? []];
        for (const change of edit.changes) {
          const target = direction === 'undo' ? change.before : change.after, index = marks.findIndex(mark => mark.annotationId === change.annotationId);
          if (!target) { if (index >= 0) marks.splice(index, 1); continue; }
          if (index >= 0) marks[index] = structuredClone(target); else marks = [...marks, structuredClone(target)];
        }
        await this.putLocal({ ...latest, annotations: marks, updatedAt: new Date().toISOString() });
      });
    });
  }
  removeLocalDraft(draftId: string): Promise<void> {
    return this.trackLocalMutation(async () => {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record) return;
    this.cancelLocalPreparation();
    await this.removeDeviceDraftInput(record);
    try { await this.draftStore.remove(this.localScope(), draftId); } catch (error) { if (record.state !== 'unsaved') throw error; }
    this.assertCurrent(); this.localBytes.delete(draftId); this.localPreviews?.remove(draftId);
    this.publish({ localDrafts: this.state.localDrafts.filter(value => value.draftId !== draftId) }); await this.updateLocalUsage();
    });
  }
  private trackLocalMutation<T>(operation: () => Promise<T>): Promise<T> {
    const pending = operation(); this.localMutations.add(pending);
    void pending.finally(() => this.localMutations.delete(pending)).catch(() => undefined); return pending;
  }
  private async flushLocalMutations(): Promise<void> {
    while (this.localMutations.size) await Promise.all([...this.localMutations]);
    this.assertCurrent();
  }
  async reselectLocalDraft(draftId: string, file: File): Promise<void> {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theLocalFileHasBeenRemoved);
    const hash = await workerHashDraft(file, this.localLifetime.signal); this.assertCurrent();
    if (file.size !== record.size || record.contentHash && hash !== record.contentHash) throw new Error(controllerText.theSelectedFileDiffersFromTheOriginal);
    this.localBytes.set(draftId, file); await this.persistLocal({ ...record, contentHash: hash, state: record.artifact ? 'synced' : 'local', error: undefined }, file); await this.updateLocalUsage();
  }
  private async localBlob(record: LocalDraftRecord): Promise<Blob> {
    const blob = this.localBytes.get(record.draftId) ?? await this.draftStore.blob(this.localScope(), record.draftId);
    this.assertCurrent(); if (!blob) { await this.persistLocal({ ...record, state: 'missing', error: controllerText.theLocalOriginalIsUnavailableSelectIt }); throw new Error(controllerText.selectTheOriginalAgain(record.name)); }
    return blob;
  }
  async localPreview(draftId: string): Promise<{ url: string; pageCount: number } | undefined> {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record || record.state === 'missing') return;
    const bytes = await this.localBlob(record);
    this.assertCurrent(); if (!this.localPreviews) this.localPreviews = new (await import('../local-drafts/previews.js')).LocalDraftPreviews();
    this.assertCurrent(); return this.localPreviews.preview(record, bytes);
  }
  async exportLocalDraft(draftId: string): Promise<void> {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theLocalFileHasBeenRemoved);
    const bytes = await this.localBlob(record); this.assertCurrent(); const url = URL.createObjectURL(bytes), link = document.createElement('a'); link.href = url; link.download = record.name; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  async associateLocalSketch(draftId: string, sourcePlacementId: string, sourceNote: string): Promise<void> { const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theSketchHasBeenRemoved); const parent = sourcePlacementId.startsWith('local-') ? this.localDraft(sourcePlacementId.slice(6)) : undefined; await this.persistLocal({ ...record, sourcePlacementId, sourceNote, parents: parent ? [...record.parents, { draftId: parent.draftId, revision: parent.revision }] : record.parents }); }
  async readLocalDraftBytes(draftId: string): Promise<Blob> { this.assertCurrent(); const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theLocalFileHasBeenRemoved); return this.localBlob(record); }
  async localTransferCandidate(deviceId: string): Promise<LocalTransferDescriptor | undefined> {
    this.assertCurrent(); const prior = this.localEndpointRequests.get(deviceId); if (prior) return prior;
    const promise = this.api.request<LocalTransferDescriptor>('getLocalTransferEndpoint', { params: { id: this.state.projectId }, query: { deviceId }, signal: this.localLifetime.signal }).then(async value => { this.assertCurrent(); await this.refreshDocumentDevice(deviceId).catch(() => undefined); return value; }, () => undefined);
    this.localEndpointRequests.set(deviceId, promise); setTimeout(() => { if (this.localEndpointRequests.get(deviceId) === promise) this.localEndpointRequests.delete(deviceId); }, 10_000); return promise;
  }
  deviceFileTargets(deviceId: string): Array<{ target: TargetAddress; label: string }> {
    return this.state.targetLists.filter(value => value.deviceId === deviceId).flatMap(value => value.targets.filter(target => target.availability === 'Ready' && target.observation.state === 'available').map(target => ({ target: target.target, label: target.displayName ?? ('scope' in target.target ? String(target.target.scope) : controllerText.designComputerDocument) })));
  }
  async sendLocalDraftToDevice(draftId: string, descriptor: LocalTransferDescriptor, signal = this.localLifetime.signal): Promise<DeviceFileRef> {
    this.assertCurrent(); let record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theLocalFileHasBeenRemoved);
    const known = record.deviceTransfers?.[descriptor.deviceId]?.transferId ?? (record.deviceFileRef?.deviceId === descriptor.deviceId ? record.deviceFileRef.fileId : undefined);
    if (known) {
      const status = await this.api.request<import('@aimo/contracts/web').LocalTransferStatus>('getLocalTransfer', { params: { id: known }, signal });
      this.assertCurrent(); signal.throwIfAborted();
      if (status.state === 'completed' && status.fileRef) {
        const ref = status.fileRef;
        if (ref.deviceId !== descriptor.deviceId || ref.fileId !== known || ref.version !== 1 || ref.contentHash !== record.contentHash || ref.size !== record.size) throw new Error(controllerText.theOriginalOnTheDesignComputerFailed);
        const live = this.localDraft(draftId); if (!live || live.revision !== record.revision) throw new Error(controllerText.theLocalFileHasBeenRemovedOr);
        await this.persistLocal({ ...live, deviceFileRef: ref, deviceName: this.state.devices.find(value => value.deviceId === descriptor.deviceId)?.displayName ?? live.deviceName ?? controllerText.designComputer, state: live.state === 'missing' ? 'missing' : live.artifact ? 'synced' : 'device' }); return ref;
      }
    }
    const bytes = await this.localBlob(record), contentHash = record.contentHash ?? await workerHashDraft(bytes, signal);
    const prior = record.deviceTransfers?.[descriptor.deviceId] ?? { clientRequestId: crypto.randomUUID() };
    record = await this.persistLocal({ ...record, contentHash, deviceTransfers: { ...record.deviceTransfers, [descriptor.deviceId]: prior } });
    const originalRevision = record.revision, scopeRecord = record;
    const fileRef = await this.withLocalLease(`device:${prior.clientRequestId}`, signal, () => transferDraftToDevice(this.api, scopeRecord, bytes, descriptor, prior.clientRequestId, signal, () => this.assertCurrent(), async transferId => {
      const live = this.localDraft(draftId); if (!live || live.revision !== originalRevision) throw new Error(controllerText.theFileHasBeenRemovedOrChanged);
      await this.persistLocal({ ...live, deviceTransfers: { ...live.deviceTransfers, [descriptor.deviceId]: { ...prior, transferId } } });
    }));
    this.assertCurrent(); signal.throwIfAborted(); const latest = this.localDraft(draftId); if (!latest || latest.revision !== originalRevision) throw new Error(controllerText.theFileHasBeenRemovedOrChanged2);
    await this.persistLocal({ ...latest, deviceFileRef: fileRef, deviceName: this.state.devices.find(value => value.deviceId === descriptor.deviceId)?.displayName ?? controllerText.designComputer, state: latest.artifact ? 'synced' : 'device', error: undefined, deviceTransfers: { ...latest.deviceTransfers, [descriptor.deviceId]: { ...prior, transferId: fileRef.fileId, fileRef } } });
    await this.refreshDocumentDevice(descriptor.deviceId).catch(error => this.report(error)); return fileRef;
  }
  async selectDeviceDraftInput(draftId: string, target: TargetAddress): Promise<void> {
    this.assertCurrent(); const record = this.localDraft(draftId); if (!record?.deviceFileRef || record.deviceFileRef.deviceId !== target.deviceId || !this.deviceFileTargets(target.deviceId).some(value => canonicalJson(value.target) === canonicalJson(target))) throw new Error(controllerText.chooseAnAvailableDocumentOnTheDesign);
    await this.updateLocalDraft(draftId, { selected: true, inputSource: 'device', selectedTarget: target });
  }
  private async removeDeviceDraftInput(record: LocalDraftRecord): Promise<void> {
    const area = this.state.areas.find(value => value.areaId === record.areaId);
    if (!record.deviceFileRef || !area?.draft.deviceFiles?.some(value => canonicalJson(value.fileRef) === canonicalJson(record.deviceFileRef))) return;
    await this.edit(record.areaId, current => { const deviceFiles = current.draft.deviceFiles?.filter(value => canonicalJson(value.fileRef) !== canonicalJson(record.deviceFileRef)) ?? []; const { selectedTarget: _target, ...draft } = current.draft; return { ...current, draft: { ...draft, ...(deviceFiles.length ? { deviceFiles, selectedTarget: current.draft.selectedTarget } : { deviceFiles: [] }) } }; });
  }
  private async promoteDeviceDraft(record: LocalDraftRecord, fileRef: DeviceFileRef, signal: AbortSignal): Promise<void> {
    this.assertCurrent(); signal.throwIfAborted();
    const latest = this.localDraft(record.draftId), target = latest?.selectedTarget;
    if (!latest || latest.revision !== record.revision || !target || target.deviceId !== fileRef.deviceId || latest.annotations?.length) throw new Error(controllerText.deviceFilesRequireADocumentOnThe);
    await this.editPrepared(record.areaId, current => {
      this.assertCurrent(); signal.throwIfAborted();
      const files = current.draft.deviceFiles ?? [];
      if (files.some(value => value.fileRef.deviceId !== target.deviceId) || current.draft.selectedTarget && canonicalJson(current.draft.selectedTarget) !== canonicalJson(target)) throw new Error(controllerText.theseDeviceFilesMustUseTheSame);
      if (!files.some(value => canonicalJson(value.fileRef) === canonicalJson(fileRef))) files.push({ fileRef, name: latest.name, mediaType: latest.mediaType });
      return { ...current, draft: { ...current.draft, deviceFiles: files, selectedTarget: target } };
    });
  }
  async cleanupLocalCopies(): Promise<void> {
    this.assertCurrent(); const keep = new Set(this.state.localDrafts.filter(value => !value.promoted || value.selected).map(value => value.draftId));
    this.localPreviews?.dispose(); this.localPreviews = undefined;
    this.publish({ localPreviewEpoch: (this.state.localPreviewEpoch ?? 0) + 1 });
    await this.draftStore.cleanup(this.localScope(), keep); this.assertCurrent();
    for (const record of this.state.localDrafts) if (record.artifact && record.promoted && !keep.has(record.draftId)) this.localBytes.delete(record.draftId);
    await this.updateLocalUsage();
  }
  private async updateLocalUsage(): Promise<void> {
    if (!this.current()) return;
    let bytes = 0; for (const record of this.state.localDrafts) { const blob = this.localBytes.get(record.draftId) ?? await this.draftStore.blob(this.localScope(), record.draftId).catch(() => undefined); bytes += blob?.size ?? 0; }
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    const estimate = await storage?.estimate?.().catch(() => undefined), persistent = await storage?.persisted?.().catch(() => undefined);
    this.publish({ localUsage: { bytes, ...(estimate?.quota ? { quota: estimate.quota } : {}), ...(persistent !== undefined ? { persistent } : {}) } });
  }
  cancelLocalPreparation(): void { this.preparationAbort?.abort(new DOMException(controllerText.filePreparationCancelled, 'AbortError')); }
  private async withLocalLease<T>(id: string, signal: AbortSignal, operation: () => Promise<T>, allowTransient = false): Promise<T> {
    const scope = this.localScope(), owner = crypto.randomUUID(), started = Date.now();
    while (true) {
      let claimed: boolean;
      try { claimed = await this.draftStore.claim(scope, id, owner); }
      catch (error) { if (!allowTransient) throw error; this.assertCurrent(); signal.throwIfAborted(); return operation(); }
      if (claimed) break;
      this.assertCurrent(); signal.throwIfAborted(); if (Date.now() - started > 30_000) throw new Error(controllerText.anotherTabIsProcessingTheseFilesTry); await pause(100, signal);
    }
    const heartbeat = setInterval(() => { void this.draftStore.claim(scope, id, owner).catch(() => undefined); }, 5000);
    try { this.assertCurrent(); signal.throwIfAborted(); return await operation(); }
    finally { clearInterval(heartbeat); await this.draftStore.release(scope, id, owner).catch(() => undefined); }
  }
  private async uploadLocalDraft(record: LocalDraftRecord, signal: AbortSignal): Promise<Artifact> {
    const existing = this.draftJobs.get(record.draftId); if (existing) return existing;
    const promise = this.withLocalLease(`upload:${record.uploadIntentId}`, signal, async () => {
      this.assertCurrent(); signal.throwIfAborted();
      const current = this.localDraft(record.draftId); if (!current || current.revision !== record.revision) throw new Error(controllerText.theFileVersionHasChangedPrepareIt);
      if (current.artifact) return current.artifact;
      const bytes = await this.localBlob(current), hash = current.contentHash ?? await workerHashDraft(bytes, signal);
      let uploading = await this.persistLocal({ ...current, contentHash: hash, state: 'syncing', error: undefined });
      const parentRefs = [...current.parentRefs];
      for (const dependency of current.parents) { const parent = this.localDraft(dependency.draftId); if (!parent || parent.revision !== dependency.revision) throw new Error(controllerText.theOriginalVersionOfADerivedFile); const artifact = await this.uploadLocalDraft(parent, signal); parentRefs.push({ artifactId: artifact.artifactId, version: artifact.version }); }
      try {
        const artifact = await reconcileDraftUpload(this.api, uploading, bytes, parentRefs, signal, () => this.assertCurrent());
        this.assertCurrent(); signal.throwIfAborted();
        const latest = this.localDraft(current.draftId); if (!latest || latest.revision !== current.revision) throw new Error(controllerText.theFileHasBeenRemovedOrChanged3);
        uploading = await this.persistLocal({ ...latest, contentHash: hash, artifact, state: 'synced', error: undefined });
        this.publish({ artifacts: [...this.state.artifacts.filter(value => value.artifactId !== artifact.artifactId || value.version !== artifact.version), artifact] });
        return artifact;
      } catch (error) {
        const latest = this.localDraft(current.draftId); if (latest && this.current()) await this.persistLocal({ ...latest, state: latest.artifact ? 'synced' : signal.aborted ? 'local' : 'failed', error: error instanceof Error ? errorMessage(error) : controllerText.syncFailedPleaseRetry });
        throw error;
      }
    }, record.state === 'unsaved').finally(() => { if (this.draftJobs.get(record.draftId) === promise) this.draftJobs.delete(record.draftId); });
    this.draftJobs.set(record.draftId, promise); return promise;
  }
  private async promoteLocalDraft(record: LocalDraftRecord, artifact: Artifact, signal: AbortSignal): Promise<void> {
    this.assertCurrent(); signal.throwIfAborted(); const latest = this.localDraft(record.draftId); if (!latest || latest.revision !== record.revision) throw new Error(controllerText.theFileHasBeenRemovedOrChanged2);
    const pdfSource = artifact.kind === 'pdf' ? await this.localBlob(latest) : undefined;
    const placementId = `local-${record.draftId}`, ref = { artifactId: artifact.artifactId, version: artifact.version };
    const selected = latest.selected || this.selectedLocalInputs(record.areaId).some(value => value.draftId === record.draftId);
    if (latest.annotations?.length) {
      const board = await this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }); this.assertCurrent(); signal.throwIfAborted();
      const annotations: Annotation[] = latest.annotations.map((value, index) => localAnnotation(value, index, latest, ref));
      const saved = await this.api.request<Board>('patchBoard', { params: { id: board.boardId }, body: { expectedRevision: board.revision, operations: annotations.map(annotation => ({ kind: 'upsert_annotation', annotation })) } }); this.assertCurrent(); signal.throwIfAborted(); this.publish({ board: saved }); this.integration.changedBoard?.(saved);
    }
    await this.editPrepared(record.areaId, area => {
      signal.throwIfAborted(); this.assertCurrent();
      // A draft grouped on this browser joins its group box on the service, at the same place in the box.
      const group = latest.groupPlacementId ? area.placements.find(value => value.placementId === latest.groupPlacementId && value.resourceRef.kind === 'group') : undefined;
      const position = group || !latest.groupPlacementId ? latest.position : { x: (latest.groupOrigin?.x ?? 0) + latest.position.x, y: (latest.groupOrigin?.y ?? 0) + latest.position.y };
      if (!area.placements.some(value => value.placementId === placementId)) area.placements.push({ placementId, resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: `page-${latest.page}` }, ...(group ? { parentPlacementId: group.placementId } : {}), position, width: latest.width, height: latest.height, rotation: latest.rotation, collapsed: false, locked: false });
      if (selected && !area.draft.references.some(value => value.cardId === placementId)) area.draft.references.push({ cardId: placementId, artifactRef: ref, pageId: `page-${latest.page}`, position: latest.position, width: latest.width, height: latest.height, rotation: latest.rotation });
      if (latest.deviceFileRef) area.draft.deviceFiles = area.draft.deviceFiles?.filter(value => canonicalJson(value.fileRef) !== canonicalJson(latest.deviceFileRef));
      return area;
    });
    if (latest.sourcePlacementId) {
      const area = this.state.areas.find(value => value.areaId === latest.areaId), placement = area?.placements.find(value => value.placementId === latest.sourcePlacementId);
      let source = placement?.resourceRef.kind === 'resource' ? this.state.resources.find(value => value.resourceId === placement.resourceRef.resourceId) : undefined;
      if (!source && placement?.resourceRef.kind === 'artifact') { const original = this.state.artifacts.find(value => value.artifactId === placement.resourceRef.resourceId && value.version === placement.resourceRef.version); if (original) source = await this.ensureArtifactResource(original); }
      if (source) { const sketch = await this.ensureArtifactResource(artifact); await this.saveIntentLink({ relationId: `draft-link-${latest.draftId}`, sourceResourceId: sketch.resourceId, targetResourceId: source.resourceId, purpose: 'reference', note: latest.sourceNote, sketchAnnotationRef: ref }); }
    }
    if (latest.relationId) {
      const relation = this.state.graphRelations.find(value => value.relationId === latest.relationId);
      if (relation) { this.assertCurrent(); signal.throwIfAborted(); await this.saveIntentLink({ relationId: relation.relationId, expectedRevision: relation.revision, sourceResourceId: relation.sourceResourceId, targetResourceId: relation.targetResourceId, purpose: relation.purpose ?? 'reference', note: relation.note, sketchAnnotationRef: ref }); }
    }
    // Publishing text can seed a background run and advance the area's revision. Save the PDF placement first.
    if (pdfSource) await this.preparePdfText(artifact, pdfSource, record.areaId, signal);
    this.assertCurrent(); signal.throwIfAborted(); const after = this.localDraft(record.draftId); if (after) await this.persistLocal({ ...after, promoted: true, selected: false, state: 'synced', inputSource: 'cloud', selectedTarget: undefined });
  }
  private editPrepared(areaId: string, mutate: (value: CanvasTaskArea) => CanvasTaskArea): Promise<void> {
    this.preparationEditDepth++;
    try { return this.edit(areaId, mutate); } finally { this.preparationEditDepth--; }
  }
  /** A view preference changes no task inputs, so a pan/fit (including an automatic row reveal) keeps preparation alive. */
  saveViewport(areaId: string, viewport: CanvasTaskArea['viewport']): Promise<void> {
    return this.editPrepared(areaId, current => ({ ...current, viewport }));
  }
  async synchronizeLocalDrafts(ids: readonly string[]): Promise<void> {
    await this.flushLocalMutations();
    this.assertCurrent(); if (this.preparationAbort) throw new Error(controllerText.filesAreBeingPreparedWaitOrCancel);
    const selected = ids.map(draftId => { const record = this.localDraft(draftId); if (!record) throw new Error(controllerText.theFileHasBeenRemoved); return { draftId, revision: record.revision }; });
    const closure = draftDependencyClosure(this.state.localDrafts, selected), abort = new AbortController(); this.preparationAbort = abort;
    const signal = AbortSignal.any([abort.signal, this.localLifetime.signal]); this.publish({ preparing: { completed: 0, total: closure.length } });
    try { await boundedDraftQueue(closure, async record => { const artifact = await this.uploadLocalDraft(record, signal); await this.promoteLocalDraft(record, artifact, signal); this.publish({ preparing: { completed: (this.state.preparing?.completed ?? 0) + 1, total: closure.length } }); }, signal); }
    finally { if (this.preparationAbort === abort) this.preparationAbort = undefined; this.publish({ preparing: undefined }); await this.updateLocalUsage(); }
  }
  async uploadReference(file: File, areaId: string, position?: { x: number; y: number }): Promise<void> {
    this.assertCurrent();
    if (!this.state.areas.some(area => area.areaId === areaId)) throw Error(controllerText.theUploadSTargetTaskAreaIs);
    if (this.localStagingEnabled) { await this.stageLocalFile(file, areaId, { position }); return; }
    const artifact = await uploadCanvasReference(this.api, this.state.projectId, file);
    this.assertCurrent();
    this.publish({ artifacts: [...this.state.artifacts.filter(value => value.artifactId !== artifact.artifactId || value.version !== artifact.version), artifact] });
    await this.addArtifact({ artifactId: artifact.artifactId, version: artifact.version }, areaId, position);
    if (artifact.kind === 'pdf') await this.preparePdfText(artifact, file, areaId, this.localLifetime.signal);
  }
  private preparePdfText(pdf: Artifact, source: Blob, areaId: string, signal: AbortSignal): Promise<void> {
    const key = refKey(pdf), existing = this.pdfTextJobs.get(key); if (existing) return existing;
    const job = (async () => {
      try {
        const result = await uploadPdfTextSibling(this.api, pdf, source, signal, () => this.assertCurrent());
        this.assertCurrent(); signal.throwIfAborted();
        if ('artifact' in result) {
          const sibling = result.artifact;
          const notices = { ...this.state.pdfTextNotices }; delete notices[key];
          this.publish({ artifacts: [...this.state.artifacts.filter(value => refKey(value) !== refKey(sibling)), sibling], pdfTextNotices: notices });
          // Reading the area invokes the existing server-side brief seeder after the text is available.
          await this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: areaId }, signal });
        } else this.publish({ pdfTextNotices: { ...this.state.pdfTextNotices, [key]: pdfTextSiblingText[result.status] } });
      } catch (error) {
        this.pdfTextJobs.delete(key);
        if (!this.current() || signal.aborted) throw error;
        this.publish({ pdfTextNotices: { ...this.state.pdfTextNotices, [key]: pdfTextSiblingText.failed } });
      }
    })();
    this.pdfTextJobs.set(key, job); return job;
  }
  /** `automatic`: the row grammar owns this card's place (a run's result put back in its row), not a hand placement. */
  async addArtifact(ref: ArtifactRef, areaId = this.active?.areaId, position?: { x: number; y: number }, automatic = false): Promise<void> {
    if (!areaId) return;
    const artifact = this.state.artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version);
    const cardHeight = artifact?.kind === 'pdf' ? 380 : 250;
    await this.edit(areaId, area => {
      if (!area.placements.some(placement => placement.resourceRef.kind === 'artifact' && placement.resourceRef.resourceId === ref.artifactId && placement.resourceRef.version === ref.version)) {
        const placementId = crypto.randomUUID(); if (automatic) this.autoRowIds.add(placementId);
        area.placements.push({ placementId, resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, position: position ?? this.clearSpot(areaId, { width: 340, height: cardHeight }), width: 340, height: cardHeight, collapsed: false, locked: false });
      }
      return area;
    });
  }
  artifactForResource(resource: DesignResource | undefined): Artifact | undefined {
    return resource?.artifactRef && this.state.artifacts.find(value => value.artifactId === resource.artifactRef!.artifactId && value.version === resource.artifactRef!.version);
  }
  async ensureArtifactResource(artifact: Artifact, placementId?: string): Promise<DesignResource> {
    this.assertCurrent();
    const matches = (value: DesignResource): boolean => !value.sourceResourceId && value.artifactRef?.artifactId === artifact.artifactId && value.artifactRef.version === artifact.version;
    let resource = this.state.resources.find(matches);
    if (!resource) {
      const resourceId = `artifact:${artifact.artifactId}:v${artifact.version}`;
      try { resource = await this.api.request<DesignResource>('createDesignResource', { params: { id: this.state.projectId }, body: { resourceId, kind: 'artifact', title: artifact.name, artifactRef: { artifactId: artifact.artifactId, version: artifact.version } } }); }
      catch (error) {
        if (!(error instanceof ApiFailure) || error.detail.code !== 'resource_exists') throw error;
        const graph = await this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } }); resource = graph.resources.find(matches);
        if (!resource) throw error;
      }
      this.publish({ resources: [...this.state.resources.filter(value => value.resourceId !== resource!.resourceId), resource] });
    }
    if (placementId && this.active?.placements.some(value => value.placementId === placementId && value.resourceRef.kind === 'artifact')) await this.edit(this.active.areaId, area => ({ ...area, placements: area.placements.map(value => value.placementId === placementId ? { ...value, resourceRef: { kind: 'resource', resourceId: resource!.resourceId } } : value) }));
    return resource;
  }
  /** Records an artifact the service produced outside a run (e.g. a canvas 3D generation) in the canvas state. */
  acceptArtifact(artifact: Artifact): void {
    this.assertCurrent();
    this.publish({ artifacts: [...this.state.artifacts.filter(value => value.artifactId !== artifact.artifactId || value.version !== artifact.version), artifact] });
  }
  /** Records a resource the service returned (created or found again) in the canvas state. */
  acceptResource(resource: DesignResource): void {
    this.assertCurrent();
    this.publish({ resources: [...this.state.resources.filter(value => value.resourceId !== resource.resourceId), resource] });
  }
  async addResource(resource: DesignResource): Promise<void> {
    const areaId = this.active?.areaId; if (!areaId) return;
    const artifact = this.artifactForResource(resource);
    const cardHeight = artifact?.kind === 'pdf' ? 380 : 250;
    await this.edit(areaId, area => {
      if (!area.placements.some(value => value.resourceRef.kind === 'resource' && value.resourceRef.resourceId === resource.resourceId)) {
        const count = area.placements.length;
        area.placements.push({ placementId: crypto.randomUUID(), resourceRef: { kind: 'resource', resourceId: resource.resourceId }, position: { x: (count % 3) * 380, y: Math.floor(count / 3) * 300 }, width: 340, height: cardHeight, collapsed: false, locked: false });
      }
      return area;
    });
  }
  /** Use as input: places a library resource unless a card already shows it, then makes that card an input of the next message. */
  async addResourceAsInput(resource: DesignResource): Promise<string | undefined> {
    const areaId = this.active?.areaId; if (!areaId) return undefined;
    const artifact = this.artifactForResource(resource);
    const shown = () => this.state.areas.find(value => value.areaId === areaId)?.placements.find(({ resourceRef: ref }) => ref.kind === 'resource' && ref.resourceId === resource.resourceId
      || !resource.sourceResourceId && !!artifact && ref.kind === 'artifact' && ref.resourceId === artifact.artifactId && ref.version === artifact.version);
    if (!shown()) await this.addResource(resource);
    const placement = shown(); if (!placement) throw new Error(controllerText.couldNotPlaceItOnTheCanvas);
    await this.reference(placement.placementId, areaId);
    return placement.placementId;
  }
  async mutateResource(resource: DesignResource, action: DesignResourceMutation['action'], title?: string): Promise<DesignResource> { this.assertMutable();
    const body: DesignResourceMutation = { clientRequestId: crypto.randomUUID(), expectedRevision: resource.revision, action, ...(title !== undefined ? { title } : {}) };
    const saved = await this.api.request<DesignResource>('mutateDesignResource', { params: { id: resource.resourceId }, body }); this.assertCurrent();
    this.publish({ resources: [...this.state.resources.filter(value => value.resourceId !== saved.resourceId), saved] }); return saved;
  }
  async copyResource(resource: DesignResource, title: string): Promise<DesignResource> { this.assertMutable();
    const body: DesignResourceCopy = { clientRequestId: crypto.randomUUID(), expectedRevision: resource.revision, title };
    const copy = await this.api.request<DesignResource>('copyDesignResource', { params: { id: resource.resourceId }, body }); this.assertCurrent();
    this.publish({ resources: [...this.state.resources, copy] }); return copy;
  }
  async unreference(placementId: string, areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => {
      this.storeReferenceGroups(areaId, this.referenceGroups(areaId).filter(group => !group.memberIds.includes(placementId)));
      this.storeReferenceOrder(areaId, this.referenceOrder(areaId).filter(id => id !== placementId));
      const draft = removeDraftReferences(area.draft, value => value.cardId === placementId);
      if (draft.taskInput?.placementId === placementId) delete draft.taskInput;
      return { ...area, draft };
    });
  }
  referenceGroups(areaId: string): ReferenceGroup[] {
    let groups = this.referenceGroupByArea.get(areaId);
    if (!groups) {
      try {
        const raw: unknown = JSON.parse(localStorage.getItem(this.referenceGroupKey(areaId)) ?? '[]');
        groups = Array.isArray(raw) ? raw.filter((value): value is ReferenceGroup => value && typeof value.groupId === 'string' && Array.isArray(value.memberIds) && value.memberIds.every((id: unknown) => typeof id === 'string') && Array.isArray(value.referenceKeys) && value.referenceKeys.every((key: unknown) => typeof key === 'string') && (value.resourceIds === undefined || Array.isArray(value.resourceIds) && value.resourceIds.every((id: unknown) => typeof id === 'string')) && (value.label === undefined || typeof value.label === 'string')) : [];
      } catch { groups = []; }
      this.referenceGroupByArea.set(areaId, groups);
    }
    const area = this.state.areas.find(value => value.areaId === areaId);
    if (!area) return [];
    const current = groups.map(group => {
      if (group.loose || group.groupId.startsWith('workflow-group:')) return group;
      const members = groupMembers(area.placements, group.groupId), keys = members.flatMap(member => { const card = this.placementReference(member); return card ? [inputKey(card)] : []; });
      return { ...group, memberIds: members.map(member => member.placementId), referenceKeys: [...new Set([...group.referenceKeys, ...keys])] };
    });
    return liveReferenceGroups(area, current);
  }
  private referenceGroupKey(areaId: string): string { return `aimo.canvas.referenceGroups.${this.principalId}.${this.state.projectId}.${areaId}`; }
  private referenceOrder(areaId: string): string[] {
    let order = this.referenceOrderByArea.get(areaId);
    if (!order) {
      try { const value: unknown = JSON.parse(localStorage.getItem(this.referenceGroupKey(areaId) + '.order') ?? '[]'); order = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []; } catch { order = []; }
      this.referenceOrderByArea.set(areaId, order);
    }
    return order;
  }
  private storeReferenceOrder(areaId: string, ids: string[]): void {
    this.referenceOrderByArea.set(areaId, ids);
    try { localStorage.setItem(this.referenceGroupKey(areaId) + '.order', JSON.stringify(ids)); } catch { /* view preferences are optional */ }
  }
  recordReferenceSelection(areaId: string, ids: readonly string[]): void {
    this.assertMutable(areaId);
    const area = this.state.areas.find(value => value.areaId === areaId);
    const order = [...new Set([...this.referenceOrder(areaId), ...ids])].filter(id => {
      if (!area || area.draft.references.some(card => card.cardId === id)) return true;
      const placement = area.placements.find(value => value.placementId === id), shown = placement && this.placementReference(placement);
      return !shown || !area.draft.references.some(card => inputKey(card) === inputKey(shown));
    });
    this.storeReferenceOrder(areaId, order);
  }
  private storeReferenceGroups(areaId: string, groups: ReferenceGroup[]): void {
    this.referenceGroupByArea.set(areaId, groups);
    try { localStorage.setItem(this.referenceGroupKey(areaId), JSON.stringify(groups)); } catch { /* view preferences are optional */ }
  }
  rememberReferenceGroup(areaId: string, groupId: string, memberIds: readonly string[]): void {
    this.assertMutable(areaId);
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return;
    const groups = this.referenceGroups(areaId).filter(value => value.groupId !== groupId);
    groups.push({ groupId, memberIds: [...memberIds], referenceKeys: area.draft.references.filter(card => memberIds.includes(card.cardId)).map(inputKey) });
    this.storeReferenceGroups(areaId, groups); this.publish({});
  }
  async unreferenceGroup(groupId: string, areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => {
      const groups = this.referenceGroups(areaId), group = groups.find(value => value.groupId === groupId);
      if (!group) return area;
      const remaining = groups.filter(value => value.groupId !== groupId), kept = new Set(removeGroupReferences(area.draft.references, group, remaining).map(inputKey));
      this.storeReferenceGroups(areaId, remaining);
      this.storeReferenceOrder(areaId, this.referenceOrder(areaId).filter(id => id !== groupId && !group.memberIds.includes(id)));
      return { ...area, draft: removeDraftReferences(area.draft, card => !kept.has(inputKey(card))) };
    });
  }
  /** One task card is the ancestor of the next submission; choosing another replaces it. */
  async referenceTask(placementId: string, areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => {
      const ref = area.placements.find(value => value.placementId === placementId)?.resourceRef;
      if (ref?.kind !== 'task') throw new Error(controllerText.chooseATaskCard);
      return { ...area, draft: { ...area.draft, taskInput: { runId: ref.resourceId, placementId } } };
    });
  }
  async unreferenceTask(areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => { const { taskInput: _removed, ...draft } = area.draft; return { ...area, draft }; });
  }
  /** Paging moves the card, and its input when it is one, to the shown page; rotation stays presentation only. */
  async setPlacementPage(placementId: string, page: number, areaId = this.active?.areaId): Promise<void> {
    if (!areaId || !Number.isSafeInteger(page) || page < 1) return;
    const pageId = `page-${page}`;
    await this.edit(areaId, area => {
      const placement = area.placements.find(value => value.placementId === placementId), resourceRef = placement?.resourceRef;
      const resource = resourceRef?.kind === 'resource' ? this.state.resources.find(value => value.resourceId === resourceRef.resourceId) : undefined;
      const shown = resourceRef?.kind === 'artifact' && resourceRef.version ? { artifactId: resourceRef.resourceId, version: resourceRef.version } : resource?.artifactRef;
      return { ...area, placements: area.placements.map(value => value.placementId === placementId ? { ...value, resourceRef: { ...value.resourceRef, pageId } } : value), draft: shown ? retargetDraftReference(area.draft, placementId, shown, pageId) : area.draft };
    });
  }
  async rotatePlacement(placementId: string, areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => ({ ...area, placements: area.placements.map(value => value.placementId === placementId ? { ...value, rotation: (((value.rotation ?? 0) + 90) % 360) as 0 | 90 | 180 | 270 } : value) }));
  }
  async removeDocumentFromTask(areaId: string, target: TargetAddress): Promise<void> {
    await this.updateDocumentScope(areaId, entries => entries.filter(entry => !entry.target || targetKey(entry.target) !== targetKey(target)));
  }

  /** The project resource for a run's task card. The service derives its id from the run and returns the same resource on every call. */
  async ensureTaskResource(runId: string, title: string): Promise<DesignResource> {
    this.assertCurrent();
    const existing = this.state.resources.find(value => value.kind === 'task' && value.runId === runId && !value.trashedAt);
    if (existing) return existing;
    const resource = await this.api.request<DesignResource>('createDesignResource', { params: { id: this.state.projectId }, body: { kind: 'task', title: (title.trim() || controllerText.task).slice(0, 160), runId } });
    this.assertCurrent();
    this.publish({ resources: [...this.state.resources.filter(value => value.resourceId !== resource.resourceId), resource] });
    return resource;
  }
  async ensureGroupResource(placement: CanvasTaskArea['placements'][number]): Promise<DesignResource> {
    this.assertMutable();
    if (placement.resourceRef.kind !== 'group') throw new Error(controllerText.thisIsNotAGroup);
    const resourceId = placement.resourceRef.resourceId, title = (placement.resourceRef.label ?? controllerText.group).slice(0, 160);
    let resource = this.state.resources.find(value => value.resourceId === resourceId);
    if (!resource) {
      try {
        resource = await this.api.request<DesignResource>('createDesignResource', { params: { id: this.state.projectId }, body: { resourceId, kind: 'external', title } });
      } catch (error) {
        if (!(error instanceof ApiFailure) || error.detail.code !== 'resource_exists') throw error;
        const graph = await this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } });
        this.assertCurrent(); this.publish({ resources: graph.resources, graphRelations: graph.relations });
        resource = graph.resources.find(value => value.resourceId === resourceId);
      }
    }
    this.assertCurrent();
    if (!resource || resource.kind !== 'external' || resource.artifactRef || resource.location || resource.liveDocument || resource.runId) throw new Error(controllerText.theGroupIdConflictsWithAProject);
    this.isGroupResource(resourceId); this.groupRegistrations!.add(resourceId);
    try { localStorage.setItem(`aimo.canvas.groupResources.${this.principalId}.${this.state.projectId}`, JSON.stringify([...this.groupRegistrations!])); } catch { /* view preferences are optional */ }
    this.publish({ resources: [...this.state.resources.filter(value => value.resourceId !== resourceId), resource] });
    if (resource.trashedAt) resource = await this.mutateResource(resource, 'restore');
    return resource.title === title ? resource : this.mutateResource(resource, 'rename', title);
  }
  isGroupResource(resourceId: string): boolean {
    if (!this.groupRegistrations) {
      try { const value: unknown = JSON.parse(localStorage.getItem(`aimo.canvas.groupResources.${this.principalId}.${this.state.projectId}`) ?? '[]'); this.groupRegistrations = new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []); } catch { this.groupRegistrations = new Set(); }
    }
    return this.groupRegistrations.has(resourceId) || this.state.areas.some(area => area.placements.some(placement => placement.resourceRef.kind === 'group' && placement.resourceRef.resourceId === resourceId));
  }
  async applyRelationEdit(edit: RelationEdit, direction: HistoryDirection): Promise<void> {
    this.assertMutable();
    const changes = edit.changes.map(change => ({ relationId: change.relationId, expected: direction === 'undo' ? change.after : change.before, target: direction === 'undo' ? change.before : change.after }));
    for (const change of changes) {
      const present = this.state.graphRelations.find(value => value.relationId === change.relationId);
      if (relationContents(present) !== relationContents(change.expected)) throw new Error(controllerText.thisConnectionHasChangedRefreshBeforeUngrouping);
    }
    const completed: typeof changes = [];
    try {
      for (const change of changes) { await this.persistRelation(change.relationId, change.target); completed.push(change); }
    } catch (error) {
      const failures: unknown[] = [];
      for (const change of completed.reverse()) {
        try { await this.persistRelation(change.relationId, change.expected); } catch (failure) { failures.push(failure); }
      }
      if (failures.length) throw new AggregateError([error, ...failures], controllerText.theConnectionCouldNotBeFullyRestored);
      throw error;
    }
  }
  /**
   * Replays the group membership of local drafts. A draft synchronized since is a placement now, so the step moves
   * that placement instead; a draft removed meanwhile is skipped.
   */
  async applyLocalEdit(edit: LocalEdit, direction: HistoryDirection): Promise<void> {
    for (const change of edit.changes) {
      const target = direction === 'undo' ? change.before : change.after, record = this.localDraft(change.draftId), placementId = `local-${change.draftId}`;
      if (record && !record.promoted) { await this.updateLocalDraft(change.draftId, { position: { ...target.position }, groupPlacementId: target.groupPlacementId, groupOrigin: target.groupOrigin }); continue; }
      const area = this.state.areas.find(value => value.placements.some(placement => placement.placementId === placementId)); if (!area) continue;
      await this.edit(area.areaId, current => ({ ...current, placements: current.placements.map(placement => {
        if (placement.placementId !== placementId) return placement;
        const group = target.groupPlacementId && current.placements.some(value => value.placementId === target.groupPlacementId) ? target.groupPlacementId : undefined;
        const { parentPlacementId: _parent, ...rest } = placement;
        const position = group || !target.groupPlacementId ? target.position : { x: (target.groupOrigin?.x ?? 0) + target.position.x, y: (target.groupOrigin?.y ?? 0) + target.position.y };
        return { ...rest, ...(group ? { parentPlacementId: group } : {}), position: { ...position } };
      }) }));
    }
  }
  async recoverAreaEdit(areaId: string, edit: CanvasEdit, direction: HistoryDirection): Promise<void> {
    if (!this.unsaved.has(areaId)) return;
    await this.reconcileUnsavedArea(areaId);
    await this.edit(areaId, area => applyCanvasEdit(area, edit, direction === 'undo' ? 'redo' : 'undo'));
  }
  private async persistRelation(relationId: string, target: DesignGraphRelation | undefined): Promise<void> {
    if (!target) return this.removeResourceRelation(relationId);
    const current = this.state.graphRelations.find(value => value.relationId === relationId);
    const body = {
      relationId, kind: target.kind, sourceResourceId: target.sourceResourceId, targetResourceId: target.targetResourceId,
      ...(current ? { expectedRevision: current.revision } : {}),
      ...(target.purpose !== undefined ? { purpose: target.purpose, ...(target.provenance ? { provenance: target.provenance } : {}), ...(target.note ? { note: target.note } : {}), ...(target.sketchAnnotationRef ? { sketchAnnotationRef: target.sketchAnnotationRef } : {}), ...(target.sourceVersion ? { sourceVersion: target.sourceVersion } : {}), ...(target.targetVersion ? { targetVersion: target.targetVersion } : {}) } : {}),
    };
    this.graphEpoch++;
    const saved = await this.api.request<DesignGraphRelation>('updateDesignGraphRelation', { params: { id: this.state.projectId }, body });
    this.assertCurrent(); this.graphEpoch++;
    this.publish({ graphRelations: [...this.state.graphRelations.filter(value => value.relationId !== relationId), saved] });
  }
  /**
   * Creates or confirms an intent link under a relation id the caller keeps for the whole edit, so
   * a retry after an uncertain write finds its own link instead of creating another. The versions
   * are the ones the person saw; the service refuses them if either card changed meanwhile.
   */
  async saveIntentLink(link: { relationId: string; expectedRevision?: number; sourceResourceId: string; targetResourceId: string; purpose: DesignIntentPurpose; note?: string; /** undefined keeps the stored sketch; null removes it. */ sketchAnnotationRef?: SketchReference | null; sourceVersion?: string; targetVersion?: string }): Promise<DesignGraphRelation> { this.assertMutable();
    this.assertCurrent();
    const current = this.state.graphRelations.find(value => value.relationId === link.relationId), note = link.note?.trim();
    const body = {
      relationId: link.relationId, ...(link.expectedRevision !== undefined ? { expectedRevision: link.expectedRevision } : {}), kind: 'references' as const,
      sourceResourceId: link.sourceResourceId, targetResourceId: link.targetResourceId, purpose: link.purpose, provenance: 'user' as const, ...(note ? { note } : {}),
      ...(() => { const sketch = link.sketchAnnotationRef === undefined ? current?.sketchAnnotationRef : link.sketchAnnotationRef ?? undefined; return sketch && !('kind' in sketch) ? { sketchAnnotationRef: sketch } : {}; })(),
      ...(link.sourceVersion ? { sourceVersion: link.sourceVersion } : {}), ...(link.targetVersion ? { targetVersion: link.targetVersion } : {}),
    };
    this.graphEpoch++;
    let saved: DesignGraphRelation;
    try { saved = await this.api.request<DesignGraphRelation>('updateDesignGraphRelation', { params: { id: this.state.projectId }, body }); }
    catch (error) {
      const code = error instanceof ApiFailure ? error.detail.code : undefined;
      if (code === 'relation_stale' && link.expectedRevision === undefined) {
        const graph = await this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } });
        const landed = graph.relations?.find(value => value.relationId === link.relationId && value.purpose === link.purpose && value.provenance === 'user');
        if (landed) { this.assertCurrent(); this.publish({ resources: graph.resources, graphRelations: graph.relations ?? [] }); return landed; }
      }
      if (code === 'relation_version_stale') throw new Error(controllerText.theCardsAtBothEndsOfThe);
      if (code === 'relation_stale') throw new Error(controllerText.thisConnectionHasChangedCloseAndReopen);
      throw error;
    }
    this.assertCurrent(); this.graphEpoch++;
    if (link.sketchAnnotationRef && 'kind' in link.sketchAnnotationRef) {
      const local = this.localDraft(link.sketchAnnotationRef.draftId);
      if (!local || local.revision !== link.sketchAnnotationRef.revision) throw new Error(controllerText.theSketchHasChangedSelectItAgain);
      await this.persistLocal({ ...local, relationId: saved.relationId });
    }
    this.publish({ graphRelations: [...this.state.graphRelations.filter(value => value.relationId !== saved.relationId), saved] });
    // Staleness is projected by the service; a failed re-read leaves the saved link shown and the next refresh completes it.
    try {
      const graph = await this.api.request<DesignResourceGraph>('getDesignResourceGraph', { params: { id: this.state.projectId } });
      this.assertCurrent(); this.graphEpoch++; this.publish({ resources: graph.resources, graphRelations: graph.relations ?? [] });
    } catch { /* already saved */ }
    return saved;
  }
  /** Stores a drawn sketch as a project image so a link can reference it. */
  /** `areaId`: the area the picture is for, when it is not the shown one (a sketch finished as the person moved on). */
  async uploadSketch(image: Blob, name: string, basedOn?: ArtifactRef, { kind = 'image', areaId }: { kind?: 'image' | 'drawing2d'; areaId?: string } = {}): Promise<ArtifactRef> { this.assertMutable(areaId);
    this.assertCurrent();
    const artifact = await uploadArtifact(this.api, this.state.projectId, new File([image], name, { type: 'image/png' }), { kind, mediaType: 'image/png', parentRefs: basedOn ? [basedOn] : [] });
    this.assertCurrent();
    this.publish({ artifacts: [...this.state.artifacts, artifact] });
    return { artifactId: artifact.artifactId, version: artifact.version };
  }
  async stageSketch(image: Blob, name: string, basedOn?: ArtifactRef): Promise<SketchReference> { this.assertMutable();
    this.assertCurrent();
    if (this.localStagingEnabled && this.active) { const draft = await this.stageLocalFile(new File([image], name, { type: 'image/png' }), this.active.areaId, { parentRefs: basedOn ? [basedOn] : [] }); return { kind: 'local-draft', draftId: draft.draftId, revision: draft.revision }; }
    return this.uploadSketch(image, name, basedOn);
  }
  async sketchPreview(ref: SketchReference): Promise<string> {
    if (!('kind' in ref)) return this.previewUrl(ref);
    const record = this.localDraft(ref.draftId); if (!record || record.revision !== ref.revision) throw new Error(controllerText.theLocalSketchIsUnavailable);
    const preview = await this.localPreview(ref.draftId); if (!preview) throw new Error(controllerText.couldNotDisplayTheSketch); return preview.url;
  }
  /** A short-lived URL for showing an artifact image inside the page. */
  async previewUrl(ref: ArtifactRef): Promise<string> {
    const ticket = await this.api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: ref.artifactId }, body: { version: ref.version, purpose: 'preview' } });
    return safeTicketUrl(ticket.downloadUrl);
  }
  /**
   * Asks the service to suggest a purpose for a new link. The service stores the suggestion as an
   * unconfirmed link (or returns the link already joining the pair) and reports how it decided.
   */
  async suggestIntentLink(sourceResourceId: string, targetResourceId: string): Promise<DesignRelationPurposeSuggestion> {
    this.assertCurrent(); this.graphEpoch++;
    const result = await this.api.request<DesignRelationPurposeSuggestion>('suggestDesignRelationPurpose', { params: { id: this.state.projectId }, body: { sourceResourceId, targetResourceId } });
    this.assertCurrent(); this.graphEpoch++;
    this.publish({ graphRelations: [...this.state.graphRelations.filter(value => value.relationId !== result.relation.relationId), result.relation] });
    return result;
  }
  /** Read-only advice for the person's intent form; the caller chooses whether to publish or prefill the dock. */
  async suggestAnchorScope(request: import('./anchor-model.js').AnchorScopeSuggestionRequest, signal?: AbortSignal): Promise<import('./anchor-model.js').AnchorScopeSuggestion> {
    this.assertCurrent();
    // The Cloud lane owns the generated operation union; this cast can disappear after integration.
    const result = await this.api.request<import('./anchor-model.js').AnchorScopeSuggestion>('suggestAnchorScope' as Parameters<ApiClient['request']>[0], { params: { id: this.state.projectId }, body: request, signal });
    this.assertCurrent();
    return result;
  }
  async createResourceRelation(sourceResourceId: string, targetResourceId: string, kind: 'references' | 'navigates_to' | 'contains'): Promise<void> { this.assertMutable();
    this.assertCurrent();
    const relation = await this.api.request<DesignResourceGraph['relations'][number]>('updateDesignGraphRelation', { params: { id: this.state.projectId }, body: { relationId: crypto.randomUUID(), kind, sourceResourceId, targetResourceId } });
    this.assertCurrent();
    this.publish({ graphRelations: [...this.state.graphRelations.filter(value => value.relationId !== relation.relationId), relation] });
  }
  async updateResourceRelation(relationId: string, kind: 'references' | 'navigates_to' | 'contains'): Promise<void> { this.assertMutable();
    this.assertCurrent();
    const current = this.state.graphRelations.find(value => value.relationId === relationId);
    if (!current || current.owner !== 'user' || current.kind === 'derived_from') throw Error(controllerText.thisRelationIsReadOnlyOrUnavailable);
    // The update replaces the whole relation, so a type change would drop an intent link's purpose, note and sketch.
    if (isIntentLink(current)) throw Error(controllerText.intentConnectionTypesCannotBeChangedEdit);
    const saved = await this.api.request<DesignResourceGraph['relations'][number]>('updateDesignGraphRelation', { params: { id: this.state.projectId }, body: { relationId, expectedRevision: current.revision, sourceResourceId: current.sourceResourceId, targetResourceId: current.targetResourceId, kind } });
    this.assertCurrent(); this.publish({ graphRelations: this.state.graphRelations.map(value => value.relationId === relationId ? saved : value) });
  }
  async removeResourceRelation(relationId: string): Promise<void> { this.assertMutable();
    this.assertCurrent();
    const relation = this.state.graphRelations.find(value => value.relationId === relationId);
    if (!relation || relation.owner !== 'user' || relation.kind === 'derived_from') throw Error(controllerText.thisRelationIsReadOnlyOrUnavailable);
    this.graphEpoch++;
    const graph = await this.api.request<DesignResourceGraph>('removeDesignGraphRelation', { params: { id: this.state.projectId }, body: { relationId, expectedRevision: relation.revision } });
    this.assertCurrent(); this.graphEpoch++; this.publish({ resources: graph.resources, graphRelations: graph.relations });
  }
  async addDocument(target: TargetAddress, label: string, areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    await this.edit(areaId, area => {
      if (!area.placements.some(placement => placement.resourceRef.kind === 'document' && placement.resourceRef.target && canonicalJson(placement.resourceRef.target) === canonicalJson(target))) {
        const count = area.placements.length;
        area.placements.push({ placementId: crypto.randomUUID(), resourceRef: { kind: 'document', resourceId: `document:${crypto.randomUUID()}`, target, label }, position: { x: (count % 3) * 380, y: Math.floor(count / 3) * 300 }, width: 340, height: 220, collapsed: false, locked: false });
      }
      return area;
    });
  }
  private documentActions(): DocumentActionJournal {
    return this.documentJournal ??= new DocumentActionJournal(this.pendingKey() + '.documents', { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) });
  }
  pendingDocumentActions(areaId: string) { return this.documentActions().list().filter(value => value.areaId === areaId); }
  /** Exact opens confirmed by the open dialog or a task-panel retry, awaiting an explicit bind. */
  confirmedExactOpens(): ConfirmedExactOpen[] { return this.documentActions().exactOpens(); }
  forgetExactOpens(moduleRef: ConfirmedExactOpen['moduleRef']): void { this.documentActions().forgetExactOpens(moduleRef); this.publish({}); }
  /** Re-sends a pending action under its identity; the service returns the original receipt, which completes like the first attempt. */
  async retryDocumentAction(clientRequestId: string): Promise<CanvasDocumentActionReceipt> {
    this.assertCurrent();
    const entry = this.documentActions().list().find(value => value.request.clientRequestId === clientRequestId);
    if (!entry) throw Error(controllerText.couldNotFindTheDocumentActionTo);
    const { target, action, ...options } = entry.request;
    return this.documentAction(target, action, { ...options, ...(entry.areaId ? { originAreaId: entry.areaId } : {}), ...(entry.placement ? { placeAt: entry.placement } : {}) });
  }
  private async clearConfirmedDocumentFailure(requestId: string, error: unknown): Promise<void> {
    if (!this.current() || !(error instanceof ApiFailure)) return;
    const executionId = error.detail.details?.executionId;
    const attempts = this.documentActions().list().find(value => value.request.clientRequestId === requestId)?.attempts;
    const rejectedBeforeAdmission = ['document_target_invalid', 'document_target_stale', 'document_generation_unavailable', 'document_action_shape', 'document_capability_unavailable', 'document_capability_ambiguous', 'document_open_unavailable', 'document_file_incompatible', 'document_output_incompatible', 'document_close_executor_required', 'document_close_unavailable', 'document_snapshot_unavailable'];
    let confirmed = !executionId && attempts === 1 && rejectedBeforeAdmission.includes(error.detail.code);
    if (typeof executionId === 'string') {
      try {
        const result = await this.api.request<ExecutionResult>('getExecutionResult', { params: { id: executionId } });
        confirmed = result.snapshot.executionId === executionId && ['terminal', 'suppressed'].includes(result.snapshot.dispatchState)
          && ['failed', 'cancelled', 'timed_out', 'blocked'].includes(result.snapshot.outcome) && result.snapshot.resultCompleteness === 'complete'
          && ['router_response', 'router_query', 'not_dispatched'].includes(result.sourceEvidence);
      } catch { /* A failed query is not evidence that a new execution is safe. */ }
    }
    if (confirmed && this.current()) { this.documentActions().complete(requestId); this.publish({}); }
  }
  /** `placeAt`: where a view capture's image card goes; the action stays recoverable until the image is placed. */
  async documentAction(target: TargetAddress, action: CanvasDocumentAction['action'], options: { artifactRef?: ArtifactRef; objectIds?: string[]; selectionOnly?: boolean; tags?: CanvasDocumentAction['tags']; resourceId?: string; name?: string; moduleRef?: CanvasDocumentAction['moduleRef']; labelSelection?: boolean; clientRequestId?: string; originAreaId?: string; placeAt?: { x: number; y: number } } = {}): Promise<CanvasDocumentActionReceipt> { this.assertMutable();
    this.assertCurrent(); this.publish({ saving: true, error: undefined });
    let requestId: string | undefined, received = false;
    try {
      const { clientRequestId = crypto.randomUUID(), originAreaId = this.active?.areaId, placeAt, ...input } = options;
      const pending = this.documentActions().begin({ clientRequestId, action, target, ...input }, originAreaId, placeAt);
      const request = pending.request; requestId = request.clientRequestId; this.publish({});
      const receipt = await this.api.request<CanvasDocumentActionReceipt>('executeCanvasDocumentAction', { params: { id: this.state.projectId }, body: request });
      received = true; this.assertCurrent();
      this.publish({ targetLists: [...this.state.targetLists.filter(value => value.deviceId !== receipt.observation.deviceId), receipt.observation] });
      if (receipt.target && (action === 'new' || action === 'open' || action === 'open_exact')) {
        const observed = receipt.observation.targets.find(value => canonicalJson(value.target) === canonicalJson(receipt.target));
        const device = this.state.devices.find(value => value.deviceId === receipt.target!.deviceId);
        const label = `${observed?.displayName || controllerText.unsavedDocument} · ${device?.displayName ?? receipt.target.deviceId}`;
        if (pending.areaId) await this.addDocument(receipt.target, label, pending.areaId);
      }
      if (action === 'save_as' || action === 'snapshot') {
        const artifacts = await this.api.request<ArtifactList>('listArtifacts', { params: { id: this.state.projectId } });
        this.assertCurrent(); this.publish({ artifacts: artifacts.artifacts });
      }
      // A capture is complete only once its image is on the canvas; until then a retry replays the stored receipt.
      if (action === 'view_capture' && pending.areaId) await placeViewCapture(this, receipt, pending.areaId, pending.placement);
      this.documentActions().complete(request.clientRequestId, receipt); this.publish({});
      return receipt;
    } catch (error) { if (requestId && !received) { try { await this.clearConfirmedDocumentFailure(requestId, error); } catch { /* Retain recovery if clearing storage fails. */ } } this.report(error); throw error; }
    finally { this.publish({ saving: false }); }
  }
  private nativeCreates(): NativeCreateJournal {
    return new NativeCreateJournal(this.pendingKey() + '.native-creates', { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) });
  }
  pendingNativeCreates(areaId: string) {
    try { return this.nativeCreates().list().filter(value => value.areaId === areaId); } catch { return []; }
  }
  async createNativeModule(snapshot: CanvasDocumentActionReceipt, title: string): Promise<DesignModuleView> { this.assertFeature('design-workflows');
    this.assertCurrent();
    if (snapshot.action !== 'snapshot' || snapshot.artifactRefs.length !== 1) throw Error(controllerText.aSingleVerifiedNativeSnapshotIsRequired);
    const pending = this.nativeCreates().begin({ clientRequestId: crypto.randomUUID(), title, executionId: snapshot.executionId, snapshotRef: snapshot.artifactRefs[0]! }, this.active?.areaId);
    this.publish({});
    return this.retryNativeCreate(pending.request.clientRequestId);
  }
  async retryNativeCreate(requestId: string): Promise<DesignModuleView> { this.assertFeature('design-workflows');
    this.assertCurrent();
    const entry = this.nativeCreates().list().find(value => value.request.clientRequestId === requestId);
    if (!entry) throw Error(controllerText.couldNotFindThePendingModuleCreation);
    this.publish({ saving: true, error: undefined });
    try {
      const result = await this.api.request<DesignModuleView>('createDesignNativeModule', { params: { id: this.state.projectId }, body: entry.request });
      this.assertCurrent(); this.nativeCreates().complete(requestId); this.publish({}); return result;
    } catch (error) { this.report(error); throw error; }
    finally { this.publish({ saving: false }); }
  }
  async publishNativeModule(moduleId: string, version: number) { this.assertFeature('design-workflows');
    this.assertCurrent();
    return publishNativeChanges({ api: this.api, moduleId, version, areaId: this.active?.areaId,
      key: this.pendingKey() + '.native-return.' + JSON.stringify([moduleId, version]),
      check: () => this.assertCurrent(),
      capture: (target, clientRequestId, originAreaId) => this.documentAction(target, 'snapshot', { name: 'definition-snapshot.gh', clientRequestId, originAreaId }),
      storage: { getItem: key => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value), removeItem: key => localStorage.removeItem(key) },
    });
  }
  async setDocumentRole(areaId: string, target: TargetAddress, label: string, role: 'read' | 'edit' | 'output'): Promise<ConversationWorkingSet> {
    return this.updateDocumentScope(areaId, entries => {
      const index = entries.findIndex(entry => entry.target && targetKey(entry.target) === targetKey(target));
      const entry = { ...(index >= 0 ? entries[index]! : { entryId: crypto.randomUUID(), provenance: 'user' as const }), target, label, role };
      if (index >= 0) entries[index] = entry; else entries.push(entry);
      return entries;
    });
  }

  private async updateDocumentScope(areaId: string, change: (entries: ConversationWorkingSet['entries']) => ConversationWorkingSet['entries']): Promise<ConversationWorkingSet> {
    this.assertMutable(areaId);
    const conversationId = await this.ensureDiscussion(areaId);
    let current = this.scopeFor(areaId);
    if (!current || current.conversationId !== conversationId) current = await this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } });
    this.assertMutable(areaId, conversationId);
    if (this.threadOf(areaId) !== conversationId) throw new Error(scopeText.threadChanged);
    const saved = await this.api.request<ConversationWorkingSet>('updateWorkingSet', { params: { id: conversationId }, body: {
      expectedRevision: current.revision, routingMode: current.routingMode, entries: change(structuredClone(current.entries)),
      ...(current.deliveryMode ? { deliveryMode: current.deliveryMode } : {}),
    } });
    this.assertCurrent();
    if (this.threadOf(areaId) === conversationId) this.acceptScope(areaId, saved);
    return saved;
  }

  /** `shown`: the version and page the card must still show (a mark's page); otherwise the input is refused, never moved. */
  async reference(placementId: string, areaId = this.active?.areaId, shown?: { artifactRef: ArtifactRef; pageId: string }): Promise<void> {
    if (!areaId) return;
    if (!shown) return this.referenceMany([placementId], areaId);
    if (this.state.areas.find(value => value.areaId === areaId)?.placements.find(value => value.placementId === placementId)?.resourceRef.kind === 'task') return this.referenceTask(placementId, areaId);
    await this.edit(areaId, area => {
      const placement = area.placements.find(value => value.placementId === placementId);
      const resource = placement?.resourceRef.kind === 'resource' ? this.state.resources.find(value => value.resourceId === placement.resourceRef.resourceId) : undefined;
      const ref = placement?.resourceRef.kind === 'artifact' && placement.resourceRef.version ? { artifactId: placement.resourceRef.resourceId, version: placement.resourceRef.version } : resource?.artifactRef;
      if (!placement || !ref) throw new Error(controllerText.chooseAFileThatCanBeReferenced);
      if (shown && (refKey(shown.artifactRef) !== refKey(ref) || shown.pageId !== (placement.resourceRef.pageId ?? 'page-1'))) throw new Error(controllerText.theCardNowShowsADifferentPage);
      if (!area.draft.references.some(card => refKey(card.artifactRef) === refKey(ref) && card.pageId === (placement.resourceRef.pageId ?? 'page-1'))) {
        const card: BoardCard = { cardId: placementId, artifactRef: ref, pageId: placement.resourceRef.pageId ?? 'page-1', position: placement.position, width: placement.width, height: placement.height, rotation: 0 };
        area.draft.references.push(card);
      }
      return area;
    });
  }
  placementReference(placement: CanvasTaskArea['placements'][number]): BoardCard | undefined {
    const resource = placement.resourceRef.kind === 'resource' ? this.state.resources.find(value => value.resourceId === placement.resourceRef.resourceId) : undefined;
    const placements = this.state.areas.find(area => area.placements.some(value => value.placementId === placement.placementId))?.placements ?? [placement];
    const displayed = resolveAnchorPlacement(placement, placements, this.state.artifacts, this.state.resources);
    const ref = displayed.anchor && displayed.artifact ? { artifactId: displayed.artifact.artifactId, version: displayed.artifact.version }
      : placement.resourceRef.kind === 'artifact' && placement.resourceRef.version ? { artifactId: placement.resourceRef.resourceId, version: placement.resourceRef.version } : resource?.artifactRef;
    return ref ? { cardId: placement.placementId, artifactRef: ref, pageId: placement.resourceRef.pageId ?? 'page-1', position: placement.position, width: placement.width, height: placement.height, rotation: placement.rotation ?? 0, ...(placement.resourceRef.label ? { label: placement.resourceRef.label } : {}) } : undefined;
  }
  async referenceMany(placementIds: readonly string[], areaId = this.active?.areaId): Promise<void> {
    if (!areaId) return;
    this.assertMutable(areaId);
    const area = this.state.areas.find(value => value.areaId === areaId); if (!area) return;
    if (placementIds.length === 1 && area.placements.find(value => value.placementId === placementIds[0])?.resourceRef.kind === 'task') return this.referenceTask(placementIds[0]!, areaId);
    const members = expandReferenceSelection(area.placements, placementIds), resolved = new Map<string, BoardCard>(), resources = new Map<string, string>(), snapshots = new Map<string, ArtifactRef>();
    for (const card of area.draft.references) {
      const placement = area.placements.find(value => value.placementId === card.cardId);
      if (placement?.resourceRef.kind === 'document' && placement.resourceRef.target) snapshots.set(canonicalJson(placement.resourceRef.target), card.artifactRef);
    }
    for (const member of members) {
      if (member.resourceRef.kind === 'resource') resources.set(member.placementId, member.resourceRef.resourceId);
      const card = this.placementReference(member);
      if (card) { resolved.set(member.placementId, card); continue; }
      if (member.resourceRef.kind === 'task') {
        const resource = await this.ensureTaskResource(member.resourceRef.resourceId, member.resourceRef.label ?? controllerText.task);
        resources.set(member.placementId, resource.resourceId); continue;
      }
      if (member.resourceRef.kind === 'resource') continue;
      if (member.resourceRef.kind === 'document' && member.resourceRef.target) {
        const existing = area.draft.references.find(value => value.cardId === member.placementId);
        if (existing) { resolved.set(member.placementId, existing); continue; }
        const key = canonicalJson(member.resourceRef.target);
        let snapshot = snapshots.get(key);
        if (!snapshot) {
          const receipt = await this.documentAction(member.resourceRef.target, 'snapshot', { originAreaId: areaId });
          if (receipt.artifactRefs.length !== 1) throw new Error(controllerText.theSnapshotReceiptIsIncompleteNoReference);
          snapshot = receipt.artifactRefs[0]!; snapshots.set(key, snapshot);
        }
        resolved.set(member.placementId, { cardId: member.placementId, artifactRef: snapshot, pageId: 'page-1', position: member.position, width: member.width, height: member.height, rotation: 0, label: controllerText.snapshot(member.resourceRef.label ?? controllerText.document) });
        continue;
      }
      throw new Error(controllerText.chooseAFileThatCanBeReferenced);
    }
    await this.edit(areaId, current => {
      const live = expandReferenceSelection(current.placements, placementIds);
      if (canonicalJson(live.map(member => [member.placementId, member.resourceRef])) !== canonicalJson(members.map(member => [member.placementId, member.resourceRef]))) throw new Error(controllerText.theCardOrGroupMembersHaveChanged);
      const cards = live.flatMap(member => resolved.get(member.placementId) ?? []);
      const anchorCards = new Set(cards.filter(card => this.state.artifacts.some(artifact => artifact.artifactId === card.artifactRef.artifactId && artifact.version === card.artifactRef.version && isAnchorArtifact(artifact))).map(card => card.cardId));
      const references = uniqueReferences([...current.draft.references.filter(card => !anchorCards.has(card.cardId)), ...cards]);
      if (references.length > 128) throw new Error(controllerText.youCanReferenceUpTo128Cards);
      if (new Set(resources.values()).size > 128) throw new Error(controllerText.youCanReferenceUpTo128Resources);
      const groups = this.referenceGroups(areaId);
      for (const id of placementIds) {
        const placement = current.placements.find(value => value.placementId === id); if (!placement) continue;
        const loose = placement.resourceRef.kind !== 'group';
        if (loose && resolved.has(id)) continue;
        const grouped = loose ? [placement] : groupMembers(current.placements, id), keys = [...new Set(grouped.flatMap(member => resolved.get(member.placementId) ? [inputKey(resolved.get(member.placementId)!)] : []))];
        const resourceIds = [...new Set(grouped.flatMap(member => resources.get(member.placementId) ?? []))];
        const index = groups.findIndex(value => value.groupId === id), group: ReferenceGroup = { groupId: id, memberIds: grouped.map(member => member.placementId), referenceKeys: keys, resourceIds, ...(loose ? { loose: true, label: placement.resourceRef.label ?? this.state.resources.find(value => value.resourceId === resources.get(id))?.title ?? controllerText.file } : {}) };
        if (index < 0) groups.push(group); else groups[index] = group;
      }
      this.storeReferenceGroups(areaId, groups.filter(group => !group.loose || !groups.some(owner => !owner.loose && owner.memberIds.includes(group.groupId))));
      return { ...current, draft: { ...current.draft, references } };
    });
    this.recordReferenceSelection(areaId, placementIds);
  }
  /** Records a board the service returned; an older read never replaces a newer one. */
  acceptBoard(board: Board): void {
    this.assertCurrent();
    const current = this.state.board;
    if (current?.boardId === board.boardId && current.revision >= board.revision) return;
    this.publish({ board }); this.integration.changedBoard?.(board);
  }
  /** Undo/redo of a mark edit (canvas history); refuses to overwrite a mark someone else changed. */
  applyAnnotationEdit(edit: AnnotationEdit, direction: HistoryDirection): Promise<void> { this.assertCurrent(); return applyMarkEdit(this, edit, direction); }
  /** The exact version and page a card shows, for a new mark on it. */
  private markTarget(placementId: string, areaId: string, refusal: string): { artifactRef: ArtifactRef; pageId: string } {
    const area = this.state.areas.find(value => value.areaId === areaId), placement = area?.placements.find(value => value.placementId === placementId);
    const resource = placement?.resourceRef.kind === 'resource' ? this.state.resources.find(value => value.resourceId === placement.resourceRef.resourceId) : undefined;
    const ref = placement?.resourceRef.kind === 'artifact' && placement.resourceRef.version ? { artifactId: placement.resourceRef.resourceId, version: placement.resourceRef.version } : resource?.artifactRef;
    if (!placement || !ref) throw new Error(refusal);
    return { artifactRef: ref, pageId: placement.resourceRef.pageId ?? 'page-1' };
  }
  /** Saves a point mark with the user's text (one undo step) and makes the card an input. */
  async markReference(placementId: string, point: Point2D, text: string, areaId = this.active?.areaId, creation?: MarkCreation): Promise<void> {
    if (!areaId || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) throw new Error(controllerText.chooseARegionWithinTheImage);
    const body = markText(text); if (!body) throw new Error(MARK_TEXT_REQUIRED);
    await this.saveMarkInput(placementId, areaId, controllerText.chooseAnImageFileThatSupportsAnnotations, creation, { kind: 'text', position: { x: point.x, y: point.y }, text: body });
  }
  /** Saves a region mark as one closed outline carrying the user's text; a tiny drag is a point mark. */
  async markReferenceRegion(placementId: string, first: Point2D, second: Point2D, text: string, areaId = this.active?.areaId, creation?: MarkCreation): Promise<void> {
    if (!areaId || ![first.x, first.y, second.x, second.y].every(Number.isFinite)) throw new Error(controllerText.chooseAValidImageOrPdfRegion);
    const left = Math.max(0, Math.min(1, Math.min(first.x, second.x))), right = Math.max(0, Math.min(1, Math.max(first.x, second.x))), top = Math.max(0, Math.min(1, Math.min(first.y, second.y))), bottom = Math.max(0, Math.min(1, Math.max(first.y, second.y)));
    if (right - left < .005 || bottom - top < .005) return this.markReference(placementId, first, text, areaId, creation);
    const body = markText(text); if (!body) throw new Error(MARK_TEXT_REQUIRED);
    await this.saveMarkInput(placementId, areaId, controllerText.chooseAnImageOrPdfFileThat, creation, { kind: 'stroke', points: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }, { x: left, y: top }], width: .01, text: body });
  }
  /** Saves a drawn line or shape (画笔, 椭圆, 箭头) as one outline carrying the user's text. */
  async markReferenceStroke(placementId: string, points: readonly Point2D[], text: string, areaId = this.active?.areaId, creation?: MarkCreation): Promise<void> {
    if (!areaId || points.length < 2 || points.length > MARK_POINTS_LIMIT || !points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) throw new Error('请在图片或PDF范围内绘制。');
    const body = markText(text); if (!body) throw new Error(MARK_TEXT_REQUIRED);
    await this.saveMarkInput(placementId, areaId, '请选择可批注的图片或PDF资料。', creation, { kind: 'stroke', points: points.map(({ x, y }) => ({ x, y })), width: .01, text: body });
  }
  /**
   * Saves a stroke drawn straight onto the card (pen / shape) as a mark without text, one undo step, and makes the card an
   * input; a note can be added later. `target` is the version and page shown when the stroke began. Saves run one at a
   * time, so a quick second stroke never races the first one's board and input updates. Returns the mark's id.
   */
  markStroke(placementId: string, points: Point2D[], style: { color: string; width: number }, areaId = this.active?.areaId, target?: { artifactRef: ArtifactRef; pageId: string }): Promise<string> {
    const run = this.strokeSaves.then(async () => {
      if (!areaId || points.length < 2 || points.length > 4096 || !points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) throw new Error(controllerText.drawWithinTheImageBounds);
      const creation = { annotationId: newMarkId(), target: target ? structuredClone(target) : this.markTarget(placementId, areaId, controllerText.chooseAnImageOrPdfFileThat2) };
      await this.saveMarkInput(placementId, areaId, controllerText.chooseAnImageOrPdfFileThat2, creation, { kind: 'stroke', points: points.map(point => ({ x: point.x, y: point.y })), width: style.width, color: style.color });
      return creation.annotationId;
    });
    this.strokeSaves = run.catch(() => undefined);
    return run;
  }
  private strokeSaves: Promise<unknown> = Promise.resolve();
  /** Creation identities whose mark is saved but whose card is not an input yet. */
  private readonly savedMarks = new Set<string>();
  /**
   * Saves a new mark on the version and page it was drawn on, then makes the card an input of that
   * page. Both steps are tracked by the creation identity, so a retry does only the unfinished one.
   */
  private async saveMarkInput(placementId: string, areaId: string, refusal: string, creation: MarkCreation | undefined, shape: { kind: 'text'; position: Point2D; text: string } | { kind: 'stroke'; points: Point2D[]; width: number; text?: string; color?: string }): Promise<void> {
    const target = creation?.target ?? this.markTarget(placementId, areaId, refusal), annotationId = creation?.annotationId ?? newMarkId();
    this.assertCurrent();
    if (!this.savedMarks.has(annotationId)) {
      const recordRef = captureRecordOf(this.state.artifacts, target.artifactRef);
      const objectRefs = creation?.objectRefs ?? (recordRef ? resolveMarkObjects(shape, await this.loadCaptureRecord(recordRef)) : undefined);
      await createMark(this, areaId, { annotationId, artifactRef: { artifactId: target.artifactRef.artifactId, version: target.artifactRef.version }, pageId: target.pageId, coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: ANNOTATION_COLOR, ...shape, ...(objectRefs !== undefined ? { objectRefs } : {}) } as Annotation);
      this.savedMarks.add(annotationId);
    }
    try { await this.reference(placementId, areaId, target); }
    catch (error) { throw new MarkSavedNotInput(controllerText.annotationSavedButTheCardCouldNot(error instanceof Error ? errorMessage(error) : controllerText.unknownReason)); }
    this.savedMarks.delete(annotationId);
  }
  setWorkerModel(key: string | undefined): void {
    this.assertFeature('workers');
    this.publish({ workerModel: key });
    try { if (key) localStorage.setItem(WORKER_MODEL_KEY, key); else localStorage.removeItem(WORKER_MODEL_KEY); } catch { /* view preferences are optional */ }
  }
  /** A scoped arrangement command never reads or consumes the conversation draft. */
  async submitCanvasArrangement(areaId: string, intent: string, selectedPlacementIds: string[]): Promise<void> {
    this.assertMutable(areaId);
    if (this.submitting) throw new Error(canvasArrangementText.busy);
    const selected = [...new Set(selectedPlacementIds)];
    if (!intent.trim() || intent.trim().length > 2000 || selected.length > 150) throw new Error(canvasArrangementText.changed);
    this.submitting = true; this.publish({ busy: true });
    try {
      if (this.pending) {
        const previous = this.pending.action;
        if (this.pending.areaId !== areaId || previous.intent.intent !== intent.trim()
          || previous.command?.kind !== 'canvas-arrangement' || canonicalJson(previous.command.selectedPlacementIds) !== canonicalJson(selected)) throw new Error(canvasArrangementText.pending);
        await this.sendPending(); return;
      }
      await this.flush();
      const conversationId = await this.ensureDiscussion(areaId);
      const [board, scope] = await Promise.all([
        this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
        this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }),
      ]);
      this.assertMutable(areaId, conversationId);
      const area = this.state.areas.find(value => value.areaId === areaId);
      if (!area || this.active?.areaId !== areaId || !area.placements.length || selected.some(id => !area.placements.some(value => value.placementId === id))) throw new Error(canvasArrangementText.changed);
      const clientRequestId = crypto.randomUUID();
      const frozen = freezeRunIntent({ clientRequestId, intent: intent.trim(), board, selectedCardIds: new Set(), referenceCards: [], preference: 'auto', approvalMode: this.projectApprovalMode() });
      frozen.deliveryProfile = 'short';
      this.pending = { areaId, action: { clientRequestId, conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision,
        command: { kind: 'canvas-arrangement', selectedPlacementIds: selected }, intent: frozen } };
      this.persistPending();
      await this.sendPending();
    } finally { this.submitting = false; this.publish({ busy: false }); }
  }
  async submitInitialIntent(): Promise<void> {
    const intent = this.integration.initialIntent;
    if (!intent || !this.active) return;
    this.integration.initialIntent = undefined;
    await this.submit(intent);
  }
  async submit(intent: string, options: { selectedTarget?: TargetAddress; inputs?: DraftInputs; designVerification?: import('@aimo/contracts/web').RunIntent['designVerification'] } = {}): Promise<void> { this.assertMutable();
    this.assertCurrent();
    if (this.submitting) return;
    this.submitting = true; this.publish({ busy: true });
    if (this.active?.areaId) this.clearTargetError(this.active.areaId);
    try { await this.flushLocalMutations(); await this.submitDraft(intent, undefined, options.selectedTarget, options.inputs, options.designVerification); }
    finally { this.submitting = false; this.publish({ busy: false }); }
  }
  async submitParameterProgram(areaId: string, artifact: Artifact, program: import('@aimo/contracts/web').ParameterProgram, target: TargetAddress, clientRequestId: string): Promise<RunReceipt> { this.assertMutable(areaId);
    this.assertCurrent(); await this.flushLocalMutations();
    const identity = canonicalJson({ areaId, ref: { artifactId: artifact.artifactId, version: artifact.version }, target });
    let pending = this.programActions.get(clientRequestId);
    if (pending && pending.identity !== identity) throw new Error(controllerText.thisParameterExecutionIdHasAlreadyBeen);
    if (!pending) {
      if (this.programActions.size >= 32) throw new Error(controllerText.checkExistingParameterRequestsBeforeStartingAnother);
      if (this.active?.areaId !== areaId) throw new Error(controllerText.theTaskAreaHasChangedNothingWas);
      const bindings = program.execution.kind === 'operation' ? program.deviceFileBindings ?? [] : [];
      const boundRefs = [...new Map(bindings.map(value => [canonicalJson(value.fileRef), value.fileRef])).values()];
      if (this.selectedLocalInputs(areaId).some(value => value.inputSource === 'device' && !value.deviceFileRef)) throw new Error(controllerText.theDeviceOriginalIsUnconfirmedTransferIt);
      const selectedDeviceRefs = [...(this.state.areas.find(value => value.areaId === areaId)?.draft.deviceFiles?.map(value => value.fileRef) ?? []), ...this.selectedLocalInputs(areaId).filter(value => value.inputSource === 'device').flatMap(value => value.deviceFileRef ? [value.deviceFileRef] : [])];
      if ((selectedDeviceRefs.length && !boundRefs.length) || selectedDeviceRefs.some(value => !boundRefs.some(bound => canonicalJson(bound) === canonicalJson(value))) || boundRefs.some(value => value.deviceId !== target.deviceId)) throw new Error(controllerText.theParameterCardHasNoBoundDevice);
      const candidates = await this.programTargets(areaId, program);
      if (!candidates.some(value => canonicalJson(value.target) === canonicalJson(target))) throw new Error(controllerText.documentPermissionsOrCapabilitiesHaveChangedSelect);
      const localInputs = this.selectedLocalInputs(areaId).filter(value => value.inputSource !== 'device');
      if (localInputs.length) await this.synchronizeLocalDrafts(localInputs.map(value => value.draftId));
      this.assertCurrent(); if (this.active?.areaId !== areaId) throw new Error(controllerText.theTaskAreaHasChangedNothingWas);
      if (this.selectedLocalInputs(areaId).some(value => value.inputSource !== 'device')) throw new Error(controllerText.localInputsForTheParameterTaskHave);
      const localSelection = this.localSelectionSignature(areaId);
      const conversationId = await this.ensureDiscussion(areaId);
      await this.edit(areaId, area => {
        const ref = { artifactId: artifact.artifactId, version: artifact.version };
        if (!area.draft.references.some(value => refKey(value.artifactRef) === refKey(ref))) area.draft.references.push({ cardId: `program:${clientRequestId}`, artifactRef: ref, pageId: 'page-1', position: { x: 0, y: 0 }, width: 340, height: 250, rotation: 0 });
        if (boundRefs.length) area.draft = { ...area.draft, selectedTarget: target, deviceFiles: boundRefs.map((fileRef, index) => { const local = this.state.localDrafts.find(value => value.deviceFileRef && canonicalJson(value.deviceFileRef) === canonicalJson(fileRef)); const saved = area.draft.deviceFiles?.find(value => canonicalJson(value.fileRef) === canonicalJson(fileRef)); return saved ?? { fileRef, name: local?.name ?? controllerText.input(program.title, index + 1).slice(0, 128), mediaType: local?.mediaType ?? 'application/octet-stream' }; }) };
        return area;
      });
      const [board, scope] = await Promise.all([
        this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
        this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }),
      ]);
      this.assertCurrent(); if (this.active?.areaId !== areaId) throw new Error(controllerText.theTaskAreaHasChangedNothingWas);
      const area = this.state.areas.find(value => value.areaId === areaId)!;
      if (this.localSelectionSignature(areaId) !== localSelection) throw new Error(controllerText.localInputsForTheParameterTaskHave2);
      const intent = freezeRunIntent({ clientRequestId, intent: `运行参数程序：${program.title}`, board, selectedCardIds: new Set(), referenceCards: area.draft.references, selectedTarget: target, approvalMode: this.projectApprovalMode(), preference: program.execution.kind === 'code' ? 'csharp' : 'operation' }); // han-allow: model-only parameter execution intent; independent of interface language
      if (boundRefs.length) {
        const lease = await this.api.request<DeviceInputLease>('prepareDeviceInputs', { params: { id: this.state.projectId }, body: { clientRequestId, deviceId: target.deviceId, fileRefs: boundRefs } });
        this.assertCurrent(); if (this.active?.areaId !== areaId || this.localSelectionSignature(areaId) !== localSelection || this.state.areas.find(value => value.areaId === areaId)?.revision !== area.revision) throw new Error(controllerText.parameterTaskInputsHaveChangedNothingWas);
        if (lease.projectId !== this.state.projectId || lease.deviceId !== target.deviceId || canonicalJson(lease.fileRefs) !== canonicalJson(boundRefs) || Date.parse(lease.expiresAt) <= Date.now()) throw new Error(controllerText.theDesignComputerOriginalIsNotYet);
        intent.inputDeviceFileRefs = structuredClone(boundRefs); intent.deviceInputLeaseId = lease.leaseId;
      }

      intent.programArtifactRef = { artifactId: artifact.artifactId, version: artifact.version };
      if (area.draft.modelViews?.length) intent.modelViews = structuredClone(area.draft.modelViews);
      pending = { identity, areaId, action: { clientRequestId, conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision, intent } };
      this.programActions.set(clientRequestId, pending);
      localStorage.setItem(this.pendingKey() + '.programs', JSON.stringify([...this.programActions.values()]));
    }
    return this.retryParameterProgram(clientRequestId);
  }
  /**
   * Saves edited values as a new program version derived from the original and puts it on the
   * card in place of the original, so a run always executes exactly what the card shows.
   */
  async saveProgramVersion(areaId: string, placementId: string, original: Artifact, program: ParameterProgram): Promise<Artifact> { this.assertMutable(areaId);
    this.assertCurrent();
    const snapshot = validateProgram(structuredClone(program));
    // A retry of the same edit reuses the version it already produced instead of uploading another.
    const identity = canonicalJson([placementId, original.artifactId, original.version, snapshot.values]);
    const known = this.programSaves.get(identity);
    if (known) { await this.placeProgramVersion(areaId, placementId, known); return known; }
    const parentRefs = [{ artifactId: original.artifactId, version: original.version }, ...(snapshot.execution.kind === 'code' ? [snapshot.execution.templateRef] : [])];
    const saved = await uploadArtifact(this.api, this.state.projectId, new File([JSON.stringify(snapshot)], original.name, { type: PROGRAM_MEDIA_TYPE }), { kind: 'json', mediaType: PROGRAM_MEDIA_TYPE, parentRefs, ...(original.sourceRunId ? { sourceRunId: original.sourceRunId } : {}) });
    this.assertCurrent();
    this.programSaves.set(identity, saved);
    this.publish({ artifacts: [...this.state.artifacts, saved] });
    await this.placeProgramVersion(areaId, placementId, saved);
    return saved;
  }
  /**
   * Saves an explicitly edited source as a new version derived from the original and moves the cards
   * showing that exact version onto it. Saving never dispatches a run; a retry reuses the saved version.
   */
  async saveSourceVersion(original: Artifact, draft: string, areaId = this.active?.areaId): Promise<Artifact> { this.assertMutable();
    this.assertCurrent();
    const identity = canonicalJson([original.artifactId, original.version, draft]), from = { artifactId: original.artifactId, version: original.version };
    let saved = this.sourceSaves.get(identity);
    if (!saved) {
      saved = await uploadArtifact(this.api, this.state.projectId, sourceVersionFile(original, draft), { kind: 'code', mediaType: original.mediaType || 'text/plain', parentRefs: [from], ...(original.sourceRunId ? { sourceRunId: original.sourceRunId } : {}) });
      this.assertCurrent(); this.sourceSaves.set(identity, saved);
      this.publish({ artifacts: [...this.state.artifacts.filter(value => value.artifactId !== saved!.artifactId || value.version !== saved!.version), saved] });
    }
    const to = { artifactId: saved.artifactId, version: saved.version }, area = this.state.areas.find(value => value.areaId === areaId);
    if (areaId && showsArtifactVersion(area, from)) await this.edit(areaId, current => replaceArtifactVersion(current, from, to));
    else await this.addArtifact(to, areaId);
    return saved;
  }
  private async placeProgramVersion(areaId: string, placementId: string, saved: Artifact): Promise<void> {
    const ref = { kind: 'artifact' as const, resourceId: saved.artifactId, version: saved.version };
    // edit() rejects when the area is not persisted, so a run never starts from an unsaved card.
    await this.edit(areaId, area => ({ ...area, placements: area.placements.map(value => value.placementId === placementId ? { ...value, resourceRef: { ...value.resourceRef, ...ref } } : value) }));
  }
  /** One request identity per card and exact input, so a remounted card retries rather than duplicates a run. */
  programRequest(placementId: string, identity: string): string {
    const key = `${placementId}:${identity}`;
    let id = this.programRequests.get(key);
    if (!id) { id = crypto.randomUUID(); this.programRequests.set(key, id); }
    return id;
  }
  settleProgramRequest(placementId: string, identity: string): void { this.programRequests.delete(`${placementId}:${identity}`); }
  pendingParameterPrograms(areaId: string): Array<{ requestId: string; title: string }> {
    return [...this.programActions.values()].filter(value => value.areaId === areaId).map(value => ({ requestId: value.action.clientRequestId, title: value.action.intent.intent }));
  }
  async retryParameterProgram(requestId: string): Promise<RunReceipt> {
    this.assertCurrent(); const pending = this.programActions.get(requestId);
    if (!pending) throw new Error(controllerText.noPendingParameterRequestToCheck);
    try {
      const result = await this.api.request<CanvasVisualActionReceipt>('submitCanvasVisualAction', { params: { id: pending.areaId }, body: pending.action });
      this.assertCurrent(); this.programActions.delete(requestId);
      localStorage.setItem(this.pendingKey() + '.programs', JSON.stringify([...this.programActions.values()]));
      // The pending list is not part of the state; the explicit notification removes its recovery entry.
      this.publish({}); this.accept(result.area); await this.refreshRuns(); return result.receipt;
    } catch (error) { this.report(error); throw error; }
  }
  private inputFingerprint(value: unknown): string { return canonicalJson(JSON.parse(JSON.stringify(value))); }
  private async submitDraft(intent: string, thread?: string, selectedTarget?: TargetAddress, frozenInputs?: DraftInputs, designVerification?: import('@aimo/contracts/web').RunIntent['designVerification']): Promise<void> {
    if (this.pending) { const retried = this.pending.action.intent.intent, retriedScope = this.pending.action.intent.designVerification; await this.sendPending(); if (retried === intent && canonicalJson(retriedScope ?? null) === canonicalJson(designVerification ?? null)) return; }
    const areaId = this.active?.areaId; if (!areaId || !intent.trim()) return;
    const localMode = (typeof indexedDB !== 'undefined' || !!this.integration.draftStore) && (this.localStagingEnabled || this.state.localDrafts.length > 0);
    if (localMode) { await this.submitPreparedDraft(areaId, intent, thread, selectedTarget, frozenInputs, designVerification); return; }
    if (!frozenInputs && this.selectedLocalInputs(areaId).length) throw new Error(controllerText.localStorageIsUnavailableExplicitlySyncThe);
    await this.admitPreparedDraft(intent, thread, selectedTarget, frozenInputs, undefined, undefined, designVerification);
  }
  private localSelectionSignature(areaId: string): string {
    return canonicalJson(this.selectedLocalInputs(areaId).map(value => ({ draftId: value.draftId, revision: value.revision, page: value.page, rotation: value.rotation, annotations: value.annotations ?? [], inputSource: value.inputSource ?? 'cloud', selectedTarget: value.selectedTarget ?? null, deviceFileRef: value.deviceFileRef ?? null })).sort((a, b) => a.draftId.localeCompare(b.draftId)));
  }
  /** Local originals this turn will send; the dock lists them beside cloud references (D16 4). */
  localReferences(areaId: string): LocalDraftRecord[] { return this.selectedLocalInputs(areaId); }
  /** Removes a local original from this turn; any preparation in progress is cancelled, so a resumed upload is never admitted. */
  async removeLocalReference(areaId: string, draftId: string): Promise<void> {
    const record = this.localDraft(draftId); if (!record) return;
    this.cancelLocalPreparation();
    if (record.selected) await this.updateLocalDraft(draftId, { selected: false });
    const source = record.sourcePlacementId, area = this.state.areas.find(value => value.areaId === areaId);
    if (source && area?.draft.references.some(reference => reference.cardId === source)) await this.unreference(source, areaId);
  }
  private selectedLocalInputs(areaId: string): LocalDraftRecord[] {
    const area = this.state.areas.find(value => value.areaId === areaId);
    const resourceIds = new Set(area ? inputResourceIds(area) : []);
    return this.state.localDrafts.filter(value => value.areaId === areaId && !value.promoted && (value.selected || value.sourcePlacementId && (area?.draft.references.some(reference => reference.cardId === value.sourcePlacementId) || value.sourcePlacementId.startsWith('local-') && this.localDraft(value.sourcePlacementId.slice(6))?.selected) || value.relationId && this.state.graphRelations.some(relation => relation.relationId === value.relationId && resourceIds.has(relation.targetResourceId))));
  }
  private async submitPreparedDraft(areaId: string, intent: string, thread?: string, selectedTarget?: TargetAddress, frozenInputs?: DraftInputs, designVerification?: import('@aimo/contracts/web').RunIntent['designVerification']): Promise<void> {
    if (this.preparationAbort) throw new Error(controllerText.filesAreBeingPreparedWaitOrCancel);
    const area = this.state.areas.find(value => value.areaId === areaId)!;
    const selection = this.localSelectionSignature(areaId), inputDraft = this.inputFingerprint(frozenInputs ?? { ...area.draft, intent: '' }), approvalMode = this.projectApprovalMode(), workerModel = this.state.workerModel;
    const selected = (frozenInputs ? [] : this.selectedLocalInputs(areaId)).map(value => ({ draftId: value.draftId, revision: value.revision }));
    const closure = draftDependencyClosure(this.state.localDrafts, selected);
    let journal = await this.draftStore.preparation({ ...this.localScope(), areaId, signature: canonicalJson({ areaId, previousTask: area.runRefs.at(-1) ?? null, intent, thread: thread ?? this.threadOf(areaId) ?? null, selectedTarget: selectedTarget ?? null, approvalMode, workerModel: workerModel ?? null, selection, inputDraft, designVerification: designVerification ?? null }), dependencies: closure.map(value => ({ draftId: value.draftId, revision: value.revision })) });
    this.assertCurrent(); const abort = new AbortController(), signal = AbortSignal.any([abort.signal, this.localLifetime.signal]); this.preparationAbort = abort;
    this.publish({ preparing: { completed: 0, total: closure.length } });
    try {
      await this.withLocalLease(`submit:${areaId}`, signal, async () => {
        journal = await this.draftStore.preparation(journal); this.assertCurrent(); signal.throwIfAborted();
        if (journal.action) {
          this.pending = { areaId, action: journal.action, ...(journal.inputs ? { inputs: journal.inputs } : {}), ...(journal.parallel ? { parallel: true } : {}) }; localStorage.setItem(this.pendingKey(), JSON.stringify(this.pending));
          await this.sendPending(); await this.draftStore.savePreparation({ ...journal, accepted: true }); return;
        }
        const checkSelection = () => {
          this.assertCurrent(); signal.throwIfAborted();
          if (this.active?.areaId !== areaId || this.localSelectionSignature(areaId) !== selection || this.inputFingerprint(frozenInputs ?? { ...this.state.areas.find(value => value.areaId === areaId)!.draft, intent: '' }) !== inputDraft || this.projectApprovalMode() !== approvalMode || this.state.workerModel !== workerModel) throw new Error(controllerText.taskInputsOrFileSelectionsHaveChanged);
        };
        checkSelection();
        const artifacts = new Map<string, Artifact>(), deviceFiles = new Map<string, DeviceFileRef>();
        await boundedDraftQueue(closure, async record => {
          if (record.inputSource === 'device') {
            const deviceId = record.selectedTarget?.deviceId; if (!deviceId) throw new Error(controllerText.deviceFilesRequireAnExplicitDocumentSelection);
            const descriptor = await this.localTransferCandidate(deviceId); if (!descriptor) throw new Error(controllerText.theDesignComputerSFileChannelIs);
            deviceFiles.set(record.draftId, await this.sendLocalDraftToDevice(record.draftId, descriptor, signal));
          } else artifacts.set(record.draftId, await this.uploadLocalDraft(record, signal));
          this.publish({ preparing: { completed: artifacts.size + deviceFiles.size, total: closure.length } });
        }, signal);
        checkSelection();
        for (const record of closure) { const latest = this.localDraft(record.draftId); if (!latest || latest.revision !== record.revision) throw new Error(controllerText.theFileHasBeenRemovedOrChanged4); }
        // Promotion is sequential because all cards share the area's optimistic revision.
        for (const record of closure) { this.assertCurrent(); signal.throwIfAborted(); const deviceFile = deviceFiles.get(record.draftId); if (deviceFile) await this.promoteDeviceDraft(record, deviceFile, signal); else await this.promoteLocalDraft(record, artifacts.get(record.draftId)!, signal); }
        this.assertCurrent(); signal.throwIfAborted(); if (this.active?.areaId !== areaId) throw new Error(controllerText.theTaskAreaHasChangedNothingWas2);
        await this.admitPreparedDraft(intent, thread, selectedTarget, frozenInputs, journal, signal, designVerification);
      });
    } finally { if (this.preparationAbort === abort) this.preparationAbort = undefined; this.publish({ preparing: undefined }); }
  }
  private async admitPreparedDraft(intent: string, thread?: string, selectedTarget?: TargetAddress, frozenInputs?: DraftInputs, journal?: PreparationJournal, signal?: AbortSignal, designVerification?: import('@aimo/contracts/web').RunIntent['designVerification']): Promise<void> {
    const areaId = this.active?.areaId; if (!areaId || !intent.trim()) return;
    this.assertCurrent(); signal?.throwIfAborted();
    this.clearTargetError(areaId);
    let area = this.state.areas.find(value => value.areaId === areaId)!;
    const groups = this.referenceGroups(areaId);
    const resourceIds = groups.flatMap(group => group.loose || group.groupId.startsWith('workflow-group:') ? group.resourceIds ?? [] : groupMembers(area.placements, group.groupId).flatMap(member => member.resourceRef.kind === 'resource' ? [member.resourceRef.resourceId] : member.resourceRef.kind === 'task' ? this.state.resources.filter(resource => resource.kind === 'task' && resource.runId === member.resourceRef.resourceId).map(resource => resource.resourceId) : []));
    const references = orderReferenceCards(area.placements, expandGroupReferences(area, groups, placement => this.placementReference(placement)), this.referenceOrder(areaId), placement => this.placementReference(placement));
    const inputs: DraftInputs = structuredClone(frozenInputs ?? { references, resourceIds, taskInput: area.draft.taskInput, modelViews: area.draft.modelViews, preference: area.draft.preference, deviceFiles: area.draft.deviceFiles, executionContext: area.draft.executionContext, deliveryProfile: area.draft.deliveryProfile });
    if (inputs.references.length > 128) throw new Error(controllerText.youCanReferenceUpTo128Cards);
    let taskInput = inputs.taskInput;
    let source = taskInput && (this.state.runs.find(run => run.runId === taskInput!.runId) ?? await this.api.request<Run>('getRun', { params: { id: taskInput.runId } }).catch(() => undefined));
    this.assertCurrent();
    if (taskInput && !source) throw new Error(controllerText.theSelectedTaskIsUnavailableRemoveThe);
    const conversationId = thread ?? source?.conversationId ?? await this.ensureDiscussion(areaId, !!journal);
    source = source ?? (!thread ? this.selectedRunOf(areaId) : undefined);
    taskInput = source ? { runId: source.runId, placementId: area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === source!.runId)?.placementId ?? source.runId } : undefined;
    const interjectionRunId = !thread && turnSendKind(source) === 'interjection' ? source!.runId : undefined;
    if (!inputs.references.length && !thread) {
      const card = this.continuationReference(area, source); if (card) inputs.references.push(card);
    }
    inputs.taskInput = taskInput;
    const originalDraft = structuredClone(area.draft);
    const owner = { conversationId: this.threadOf(areaId) ?? conversationId, runId: this.selectedRunOf(areaId)?.runId };
    this.threadByArea.set(areaId, owner.conversationId); this.roundByArea.set(areaId, owner.runId ?? '');
    const submittedDraft = { ...originalDraft, intent, references: inputs.references, taskInput, modelViews: inputs.modelViews, preference: inputs.preference, deviceFiles: inputs.deviceFiles };
    // Undo only submitted fields that the person has not changed while the request was in flight.
    const restoreDraft = (value: CanvasTaskArea): CanvasTaskArea => {
      if (this.threadOf(areaId) !== owner.conversationId || this.selectedRunOf(areaId)?.runId !== owner.runId) return value;
      const keys = [...new Set([...Object.keys(submittedDraft), ...Object.keys(value.draft)])] as Array<keyof CanvasTaskArea['draft']>;
      const entries = keys.map(key => {
        const current = value.draft[key], submitted = submittedDraft[key];
        const unchanged = current === submitted || current !== undefined && submitted !== undefined && canonicalJson(current) === canonicalJson(submitted);
        return [key, unchanged ? originalDraft[key] : current] as const;
      });
      const draft: CanvasTaskArea['draft'] = { intent: value.draft.intent, references: value.draft.references, ...Object.fromEntries(entries.filter(([, field]) => field !== undefined)) };
      return { ...value, draft };
    };
    let dispatchId: string | undefined;
    const persist = journal ? this.editPrepared.bind(this) : this.edit.bind(this);
    try {
    await persist(areaId, value => ({ ...value, draft: submittedDraft }));
    area = this.state.areas.find(value => value.areaId === areaId)!;
    const [board, scope] = await Promise.all([
      this.api.request<Board>('getBoard', { params: { id: area.boardId } }),
      this.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }),
    ]);
    this.assertCurrent();
    signal?.throwIfAborted();
    const clientRequestId = journal?.requestId ?? crypto.randomUUID(); dispatchId = clientRequestId;
    const frozen = freezeRunIntent({ clientRequestId, intent, board, selectedCardIds: new Set(), referenceCards: inputs.references, preference: inputs.preference ?? 'auto', approvalMode: this.projectApprovalMode(), ...(taskInput ? { previousRunId: taskInput.runId } : {}), ...(selectedTarget ? { selectedTarget } : {}) });
    if (designVerification) frozen.designVerification = structuredClone(designVerification);
    if (inputs.executionContext) frozen.executionContext = structuredClone(inputs.executionContext);
    frozen.deliveryProfile = inputs.deliveryProfile ?? 'long';
    if (!frozen.selectedTarget && inputs.deviceFiles?.length && area.draft.selectedTarget) frozen.selectedTarget = structuredClone(area.draft.selectedTarget);
    if (inputs.deviceFiles?.length) {
      const target = frozen.selectedTarget, fileRefs = inputs.deviceFiles.map(value => value.fileRef);
      if (!target || fileRefs.some(value => value.deviceId !== target.deviceId)) throw new Error(controllerText.aDeviceOriginalMustUseADocument);
      const lease = await this.api.request<DeviceInputLease>('prepareDeviceInputs', { params: { id: this.state.projectId }, body: { clientRequestId, deviceId: target.deviceId, fileRefs }, signal });
      this.assertCurrent(); signal?.throwIfAborted();
      if (lease.projectId !== this.state.projectId || lease.deviceId !== target.deviceId || canonicalJson(lease.fileRefs) !== canonicalJson(fileRefs) || Date.parse(lease.expiresAt) <= Date.now()) throw new Error(controllerText.theDesignComputerOriginalIsNotYet2);
      frozen.inputDeviceFileRefs = structuredClone(fileRefs); frozen.deviceInputLeaseId = lease.leaseId;
    }
    if (inputs.modelViews?.length) frozen.modelViews = structuredClone(inputs.modelViews);
    const workerConfig = featureSelected(this.state.conversationViews?.[conversationId], 'workers', this.state.projectExtensionProfile) ? workerRunConfig(this.state.workerModels, this.state.workerModel) : undefined;
    if (workerConfig) frozen.workerConfig = workerConfig;
    const inputIds = [...new Set([...inputResourceIds({ ...area, draft: { ...area.draft, references: inputs.references } }), ...inputs.resourceIds ?? []])];
    if (inputIds.length > 128) throw new Error(controllerText.youCanReferenceUpTo128Resources);
    if (inputIds.length) frozen.inputResourceIds = inputIds;
    // Annotated pages also go as marked images, and referenced Rhino captures with their view records.
    await addAnnotatedInputs(this, frozen); this.assertCurrent();
    const action: CanvasVisualAction = { clientRequestId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision, conversationId, intent: frozen };
    this.assertCurrent(); signal?.throwIfAborted();
    if (journal) await this.draftStore.savePreparation({ ...journal, action, inputs, parallel: !!thread });
    this.assertCurrent(); signal?.throwIfAborted();
    this.pending = { areaId, action, phase: 'dispatch', owner, snapshot: structuredClone(area.draft), originalDraft, ...(interjectionRunId ? { interjectionRunId } : {}), inputs, ...(thread ? { parallel: true } : {}) }; this.persistPending();
    await this.sendPending();
    if (journal) await this.draftStore.savePreparation({ ...journal, action, inputs, parallel: !!thread, accepted: true });
    } catch (error) {
      if (dispatchId && this.acceptedRowRequests.has(dispatchId)) throw error;
      if (this.pending && this.pending.action.clientRequestId === dispatchId) {
        if (this.ownsPendingDraft(this.pending)) { this.publish({ areas: this.state.areas.map(value => value.areaId === areaId ? restoreDraft(value) : value) }); this.cacheTurnDraft(areaId); }
        throw error;
      }
      // Only a confirmed refusal or a failure before dispatch may roll back the persisted snapshot.
      try { await persist(areaId, restoreDraft); } catch { this.publish({ areas: this.state.areas.map(value => value.areaId === areaId ? restoreDraft(value) : value) }); }
      throw error;
    }
  }
  /** Registration starts from fresh service state and never writes this browser's currently selected draft. */
  private registerAcceptedInterjection(pending: PendingRowSubmission): Promise<void> {
    const operation = async () => {
      const receipt = pending.receipt!, placementId = `task-${receipt.runId}`;
      for (let attempt = 0; attempt < 2; attempt++) {
        const [remote, board] = await Promise.all([
          this.api.request<CanvasTaskArea>('getCanvasTaskArea', { params: { id: pending.areaId } }),
          this.api.request<Board>('getBoard', { params: { id: this.state.boardId } }),
        ]);
        this.assertMutable(pending.areaId);
        const placed = remote.placements.some(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === receipt.runId);
        let saved = remote;
        if (!placed || !remote.runRefs.includes(receipt.runId)) {
          const source = remote.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === pending.interjectionRunId);
          const outputs = projectTaskOutputs(remote.placements, this.state.runs, this.state.resources).find(value => value.runId === pending.interjectionRunId)?.placed ?? [];
          const bottom = Math.max(source ? source.position.y + Math.max(260, source.height) : 0, ...remote.placements.filter(value => outputs.some(output => output.placementId === value.placementId)).map(value => value.position.y + value.height));
          const next = { ...remote, discussionRefs: [...new Set([...remote.discussionRefs, receipt.conversationId])], runRefs: [...new Set([...remote.runRefs, receipt.runId])], placements: placed ? remote.placements : [...remote.placements, {
            placementId, resourceRef: { kind: 'task' as const, resourceId: receipt.runId }, position: { x: source?.position.x ?? 0, y: bottom + 60 }, width: 340, height: 250, collapsed: false, locked: false,
          }] };
          const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision: _revision, createdAt: _created, updatedAt: _updated, ...fields } = next;
          try { saved = await this.api.request<CanvasTaskArea>('updateCanvasTaskArea', { params: { id: pending.areaId }, body: { ...fields, expectedRevision: revision, expectedBoardRevision: board.revision } }); }
          catch (error) { if (attempt === 0 && error instanceof ApiFailure && error.status === 409) continue; throw error; }
          if (!placed) this.autoRowIds.add(placementId);
        }
        const local = this.unsaved.get(pending.areaId);
        if (local) {
          const merged = { ...local, revision: saved.revision, boardRevision: saved.boardRevision, runRefs: [...new Set([...local.runRefs, ...saved.runRefs])], placements: [...local.placements, ...saved.placements.filter(value => !local.placements.some(old => old.placementId === value.placementId))] };
          this.unsaved.set(pending.areaId, merged); this.accept(merged, false);
        } else this.accept(saved);
        return;
      }
    };
    const promise = this.queue.then(operation); this.queue = promise.catch(() => {}); return promise;
  }
  private async sendPending(): Promise<void> {
    this.assertCurrent();
    const pending = this.pending; if (!pending) return;
    this.publish({ busy: true, error: undefined });
    try {
      if (!pending.receipt) {
        // Exact idempotent replay is the receipt lookup. Never change its identity, revision or frozen body.
        if (pending.interjectionRunId) pending.receipt = await this.api.request<RunReceipt>('submitRun', { params: { id: pending.action.conversationId }, body: pending.action.intent });
        else {
          const result = await this.api.request<CanvasVisualActionReceipt>('submitCanvasVisualAction', { params: { id: pending.areaId }, body: pending.action });
          pending.receipt = result.receipt; pending.resultArea = result.area;
        }
        pending.phase = 'register'; this.acceptedRowRequests.add(pending.action.clientRequestId); this.persistPending();
      }
      const receipt = pending.receipt, arrangement = pending.action.command?.kind === 'canvas-arrangement', follow = !arrangement && this.ownsPendingDraft(pending);
      // Sent model views are consumed: the saved area draft must not offer them again to the next turn (the service
      // keeps the draft as sent). The accepted area is taken first so this save builds on its revision.
      const sentViews = pending.snapshot?.modelViews ?? pending.inputs?.modelViews;
      if (pending.resultArea && sentViews?.length && follow) {
        this.accept(pending.resultArea);
        try { await this.edit(pending.areaId, value => ({ ...value, draft: { ...value.draft, modelViews: (value.draft.modelViews ?? []).filter(view => !sentViews.some(sent => canonicalJson(sent) === canonicalJson(view))) } })); }
        catch (error) { this.report(error); }
      }
      if (!arrangement) this.clearSubmittedReferences(pending);
      if (pending.resultArea) {
        const current = this.state.areas.find(value => value.areaId === pending.areaId);
        this.accept(arrangement && current ? { ...pending.resultArea, draft: current.draft } : pending.resultArea);
      }
      if (pending.interjectionRunId && receipt.runId !== pending.interjectionRunId) await this.registerAcceptedInterjection(pending);
      if (pending.interjectionRunId === receipt.runId) {
        const rows = this.interjectionRows.get(receipt.runId) ?? [];
        if (!rows.some(row => row.requestId === pending.action.clientRequestId)) this.interjectionRows.set(receipt.runId, [...rows, { text: pending.action.intent.intent, createdAt: new Date().toISOString(), requestId: pending.action.clientRequestId }]);
      }
      this.pending = undefined; this.persistPending(); this.publish({ rowEpoch: (this.state.rowEpoch ?? 0) + 1 });
      await this.api.request<Conversation>('getConversation', { params: { id: receipt.conversationId } }).then(conversation => this.acceptConversation(conversation), error => this.report(error));
      await this.refreshRuns();
      if (follow && this.ownsPendingDraft(pending)) {
        this.selectThread(pending.areaId, receipt.conversationId, receipt.runId);
        this.cacheTurnDraft(pending.areaId);
        if (receipt.runId !== pending.owner?.runId || receipt.conversationId !== pending.owner?.conversationId) this.publish({ followedTurn: { areaId: pending.areaId, runId: receipt.runId, requestId: pending.action.clientRequestId } });
      }
    } catch (error) {
      const confirmedRefusal = error instanceof ApiFailure && ['canvas_area_stale', 'canvas_inputs_changed', 'canvas_model_inputs_changed', 'target_not_observed'].includes(error.detail.code);
      const refused = !pending.receipt && (!pending.uncertain || confirmedRefusal) && error instanceof ApiFailure && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) && error.detail.code !== 'canvas_request_conflict';
      if (refused) this.pending = undefined;
      else { if (!pending.receipt) pending.uncertain = true; this.pending = pending; }
      this.persistPending();
      if (!pending.receipt && error instanceof ApiFailure && error.detail.code === 'target_not_observed') {
        this.publish({ targetError: { ...this.state.targetError, [pending.areaId]: { details: error.detail.details ?? {}, intent: pending.action.intent.intent, inputs: pending.inputs ?? { references: [] }, mode: pending.parallel ? 'parallel' : 'submit', ...(pending.action.intent.selectedTarget ? { target: pending.action.intent.selectedTarget } : {}) } } });
        throw error;
      }
      this.report(error); throw error;
    } finally { this.publish({ busy: false }); }
  }
  clearTargetError(areaId: string): void {
    if (!this.state.targetError?.[areaId]) return;
    const { [areaId]: _cleared, ...rest } = this.state.targetError;
    this.publish({ targetError: rest });
  }
  /** Resends the refused request's own inputs with current revisions and a new identity; only the target may change. */
  async resendAfterTargetError(areaId: string, selectedTarget?: TargetAddress): Promise<void> {
    const failed = this.state.targetError?.[areaId]; if (!failed) return;
    if (this.active?.areaId !== areaId) this.selectArea(areaId);
    const options = { selectedTarget, inputs: failed.inputs };
    if (failed.mode === 'parallel') await this.submitParallel(failed.intent, options);
    else await this.submit(failed.intent, options);
  }
  /** One retry after a revision conflict, against the refreshed recovery. */
  async resolveTargetRecovery(run: Run, action: 'select' | 'refresh' | 'history_only', target?: TargetAddress): Promise<void> { this.assertRunMutable(run.runId);
    const send = (revision: number) => this.api.request<Run>('resolveTargetRecovery', { params: { id: run.runId }, body: { action, expectedRevision: revision, ...(target ? { target } : {}) } });
    let updated: Run;
    try { updated = await send(run.targetRecovery?.revision ?? 0); }
    catch (error) {
      if (!(error instanceof ApiFailure) || error.detail.code !== 'target_recovery_revision_conflict') throw error;
      await this.refreshRuns();
      updated = await send(this.state.runs.find(value => value.runId === run.runId)?.targetRecovery?.revision ?? 0);
    }
    this.assertCurrent(); this.acceptRun(updated); await this.refreshRuns();
  }
  private acceptRun(run: Run): void { this.publish({ runs: [...this.state.runs.filter(value => value.runId !== run.runId), run] }); }
  async cancel(runId: string): Promise<void> {
    this.assertRunMutable(runId);
    const conversationId = this.state.runs.find(run => run.runId === runId)?.conversationId;
    if (conversationId && this.state.conversationViews?.[conversationId]?.runtime === 'durable-1') await this.api.request('abortDurableConversation', { params: { conversationId }, body: {} });
    else { const run = await this.api.request<Run>('cancelRun', { params: { id: runId }, body: { clientRequestId: crypto.randomUUID() } }); this.acceptRun(run); }
    await this.refreshRuns();
  }
  /**
   * D17: the answer to a design question the run continued past, after that run ended, starts a continuation of that
   * task card with the answer as its intent.
   */
  async continueWithAnswer(runId: string, action: TaskAction, answers: readonly InputAnswer[]): Promise<void> { this.assertRunMutable(runId);
    this.assertCurrent();
    const holds = (area: CanvasTaskArea) => area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
    const area = (this.active && holds(this.active) ? this.active : undefined) ?? this.state.areas.find(value => !!holds(value));
    const placement = area && holds(area);
    if (!area || !placement) throw new Error(controllerText.thisTaskCardIsNoLongerOn);
    if (this.active?.areaId !== area.areaId) this.selectArea(area.areaId);
    await this.referenceTask(placement.placementId, area.areaId);
    await this.submit(deferredAnswerIntent(action.questions, answers));
  }
  decideTaskAction(runId: string, action: Pick<TaskAction, 'actionId' | 'revision'>, answers: [InputAnswer, ...InputAnswer[]]): Promise<void> { this.assertRunMutable(runId);
    this.assertCurrent();
    const key = `${runId}:${action.actionId}:${action.revision}`, signature = canonicalJson(answers), existing = this.actionPromises.get(key);
    if (existing) return existing.signature === signature ? existing.promise : Promise.reject(new Error(controllerText.thisDecisionIsProcessingAnotherChoiceWait));
    const authoredConversations = [...new Set(this.state.runs.filter(source => canvasDecisions(source, this.messagesFor(source)).some(value => value.kind === 'decide' && value.runId === runId && value.actionId === action.actionId)).map(source => source.conversationId))];
    const body: TaskActionDecision = { expectedRevision: action.revision, clientRequestId: crypto.randomUUID(), answers };
    const promise = this.api.request<RunReceipt>('decideTaskAction', { params: { id: runId, actionId: action.actionId }, body }).then(async () => { this.assertCurrent(); await this.refreshRuns();
      for (const id of authoredConversations) { const conversation = await this.api.request<Conversation>('getConversation', { params: { id } }).catch(() => undefined); if (conversation && this.current()) this.acceptConversation(conversation); } }).finally(() => { if (this.actionPromises.get(key)?.promise === promise) this.actionPromises.delete(key); });
    this.actionPromises.set(key, { signature, promise }); return promise;
  }
  /** A live notice updates its card at once; the run refresh that follows reconciles actions offered now. */
  private acceptNotice(notice: ExecutionNotice): void {
    const current = this.state.runs.find(value => value.runId === notice.runId);
    if (current) this.acceptRun(mergeNotice(current, notice));
  }
  /** A notice action returns at once; its result arrives on the notice through the run's next refresh. The task never waits for it. */
  async noticeAction(run: Pick<Run, 'runId'>, executionId: string, action: ExecutionNoticeAction['action']): Promise<void> { this.assertRunMutable(run.runId);
    this.assertCurrent();
    const notice = await this.api.request<ExecutionNotice>('executeNoticeAction', { params: { id: run.runId, executionId }, body: { action, clientRequestId: crypto.randomUUID() } });
    this.assertCurrent();
    const current = this.state.runs.find(value => value.runId === run.runId);
    if (current) this.acceptRun(mergeNotice(current, notice));
  }
  reconcile(run: Run, executionId: string): Promise<void> { this.assertRunMutable(run.runId);
    const key = `reconcile:${run.runId}:${executionId}:${run.revision}`, old = this.recoveryPromises.get(key); if (old) return old;
    const promise = this.api.request<Run>('reconcileRun', { params: { id: run.runId }, body: { clientRequestId: crypto.randomUUID(), expectedRunRevision: run.revision, executionId } }).then(value => { this.assertCurrent(); this.acceptRun(value); }).finally(() => { if (this.recoveryPromises.get(key) === promise) this.recoveryPromises.delete(key); });
    this.recoveryPromises.set(key, promise); return promise;
  }
  resume(run: Run): Promise<void> { this.assertRunMutable(run.runId);
    const key = `resume:${run.runId}:${run.revision}`, old = this.recoveryPromises.get(key); if (old) return old;
    const promise = this.api.request<RunReceipt>('resumeRun', { params: { id: run.runId }, body: { resumeRequestId: crypto.randomUUID(), expectedRunRevision: run.revision } }).then(() => this.refreshRuns()).finally(() => { if (this.recoveryPromises.get(key) === promise) this.recoveryPromises.delete(key); });
    this.recoveryPromises.set(key, promise); return promise;
  }
  /** Each close advances the run revision from the receipt it returns. */
  async closeTransfers(run: Run, executionIds: string[]): Promise<void> { this.assertRunMutable(run.runId);
    this.assertCurrent(); let revision = run.revision;
    for (const executionId of executionIds) revision = (await this.api.request<RunReceipt>('closeTransfer', { params: { id: run.runId }, body: { clientRequestId: crypto.randomUUID(), expectedRunRevision: revision, executionId, acknowledgeMissingOutputs: true } })).revision;
    await this.refreshRuns();
  }
  async closeTracking(run: Run, reason: string): Promise<void> { this.assertRunMutable(run.runId);
    this.assertCurrent();
    await this.api.request<RunReceipt>('closeTracking', { params: { id: run.runId }, body: { clientRequestId: crypto.randomUUID(), expectedRunRevision: run.revision, acknowledgeUnresolved: true, reason } });
    await this.refreshRuns();
  }
  async reauthorizeDevice(deviceId: string): Promise<Device> { this.assertMutable(); this.assertCurrent(); return this.api.request<Device>('reauthorizeDevice', { params: { deviceId } }); }
  async revokeDevice(deviceId: string): Promise<void> { this.assertMutable(); this.assertCurrent(); await this.api.request('revokeDevice', { params: { deviceId } }); }
  async createPairing(displayName: string): Promise<PairingTicket> { this.assertMutable(); this.assertCurrent(); return this.api.request<PairingTicket>('createPairing', { body: { displayName } }); }
  showDevices(open = true): void { if (!!this.state.devicesOpen !== open) this.publish({ devicesOpen: open }); }
  async workflow(workflowId: string, version?: number): Promise<CanvasFlowView> { if (!this.featureEnabled('design-workflows')) throw new Error(controllerFeatureText.workflowsNotSelected);
    const view = await this.api.request<DesignWorkflowView>('getDesignWorkflow', { params: { id: workflowId } });
    if (version === undefined) return view;
    const published = await this.api.request<DesignWorkflowVersion>('getDesignWorkflowVersion', { params: { id: workflowId, version: String(version) } });
    return { workflow: { ...view.workflow, title: published.title }, draft: { workflowId, projectId: published.projectId, title: published.title, nodes: published.nodes, relations: published.relations, publicPorts: published.publicPorts, ...(published.documentRoles ? { documentRoles: published.documentRoles } : {}), revision: published.sourceRevision, updatedAt: published.publishedAt }, publishedVersion: version };
  }
  async saveWorkflow(workflowId: string, update: DesignWorkflowDraftUpdate): Promise<void> { this.assertFeature('design-workflows'); this.assertCurrent(); await this.api.request('updateDesignWorkflow', { params: { id: workflowId }, body: update }); }
  async publishWorkflow(workflowId: string, expectedRevision: number): Promise<DesignWorkflowVersion> { this.assertFeature('design-workflows');
    this.assertCurrent();
    const version = await this.api.request<DesignWorkflowVersion>('publishDesignWorkflow', { params: { id: workflowId }, body: { expectedRevision } });
    this.assertCurrent();
    const view = await this.workflow(workflowId);
    this.publish({ workflows: this.state.workflows.map(value => value.workflowId === workflowId ? view.workflow : value) });
    return version;
  }
  async newWorkflow(title: string): Promise<DesignWorkflowView> { this.assertFeature('design-workflows');
    this.assertCurrent();
    const areaId = this.active?.areaId;
    const view = await this.api.request<DesignWorkflowView>('createDesignWorkflow', { params: { id: this.state.projectId }, body: { title, clientRequestId: crypto.randomUUID() } });
    this.publish({ workflows: [...this.state.workflows, view.workflow] });
    if (areaId) await this.edit(areaId, area => ({ ...area, collapsed: false, placements: [...area.placements, { placementId: crypto.randomUUID(), resourceRef: { kind: 'workflow', resourceId: view.workflow.workflowId }, position: { x: 50, y: area.placements.length * 100 }, width: 340, height: 180, collapsed: false, locked: false }] }));
    return view;
  }
}
