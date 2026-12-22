// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { openCanvasArrangement } from './canvas-arrangement.js';
import { canvasArrangementText } from './canvas-arrangement.text.js';
import { Icon } from '../ui/icon.js';
import { CaptureInfo, captureInfoActions, useCaptureFocus, type CaptureInfoProps } from './capture-info.js';
import { captureInfoText } from './capture-info.text.js';
import { captureFromHtml, pasteCapture } from './clipboard-capture.js';
import { hostCaptureText } from './host-capture.text.js';
import { IfcTags } from './ifc-tags.js';
import { ifcTagsText } from './ifc-tags.text.js';
import { useIfcSuggestions, ifcCardActions } from './ifc-integration.js';
import { CaptureRecordLoader, HostCaptureToast } from './host-capture.js';
import { selectCaptureObjects, restoreTarget } from './view-capture.js';
import { objectMarksText } from './object-marks.text.js';
import { Storyboard } from './storyboard.js';
import { StageStripCard, type StageStripData } from './stage-strip-card.js';
import { LEGIBILITY_CLASSES, LEGIBILITY_HIDDEN_SELECTOR, sizeBucket, surfaceClasses, type SizeBucket } from './legibility.js';
export { StageStripCard } from './stage-strip-card.js';
import { dockClearancePan, rowRevealPan, type RowBox } from './row-layout.js';
import { CanvasAuthorChip } from './conversation-controls.js';
import { ALL_MARK_AUTHORS, type MarkAuthorVisibility } from './annotation-layer.js';
import { TurnSelectionChanges } from './reference-selection.js';
import { rowsText } from './rows.text.js';
import { patchApplies } from './canvas-edit-messages.js';
import { projectRows, FOLD_STRIP, absoluteBoxes as shownRowBoxes, localDraftObstacles } from './layout.js';
import { intentCardHeight, sharedOutputHeights } from './card-size.js';
import { sourceChip, ResultSourceChip, canvasDecisions, rowDelivery, rowComposition, composedOutputs, inputPurposeOf, recommendedLabel, suggestedRepresentation, representationOverridden, type ProjectionView, isTextOutput, isRequestedTextDeliverable, TextResult, TextResultCard, RowNotes, ResultNote, ArtifactText, conclusionFirstLine } from './task-outputs.js';
import { humanArtifactTitle, opaqueArtifactName, followSelectedTurn } from './conversation-inputs.js';
import { useStatusMessage } from './status-message.js';
import { errorMessage } from './error-copy.js';
import { rootText } from './root.text.js';
import { AgentExecutionScope } from './agent-execution-scope.js';
import { LocalAgentJobs } from './local-agent-jobs.js';
import { DesignEvidenceDetail } from './design-evidence-detail.js';
import { DesignBasisPanel, verificationSummary } from './design-basis-panel.js';
import { DesignStoryboardPanel } from './design-storyboard-panel.js';
import { useDesignVerification } from './use-design-verification.js';
import { currentVerificationReady } from './design-verification-store.js';
import { verificationTargets } from './design-verification-targets.js';
import { ProjectRuntimeControl } from './project-runtime-control.js';
import { FrozenWorkspace } from './frozen-workspace.js';
import { LocalDraftControls, draftSizeLabel, draftStateLabel } from '../local-drafts/controls.js';
import type { SketchReference } from '../local-drafts/store.js';
import { StableCardData } from './stable-data.js';
import { cascade, uploadQueueFor } from './upload-queue.js';
import { isTextEntry, pastedFiles, UploadCard, uploadNodes, type UploadNode } from './upload-card.js';
import { LibraryDrawer } from './library-drawer.js';
import { ModulePicker } from './module-picker.js';
import { projectWorkflowRoots, searchWorkflowHierarchy, workflowMatchUrl, type WorkflowSearchMatch } from './workflow-search.js';
import { LinkFocus, type LinkFocusRequest } from './link-focus.js';
import { canvasResourceUrl, readCanvasResourceUrl } from './location.js';
import { resolveCanvasWorkflowLink } from './workflow-location.js';
import { CanvasSearch } from './canvas-search.js';
import { ResourceRelationCreator } from './resource-relation-creator.js';
import { AddPathResource, isPathResource, PathResourceCard } from './path-resource.js';
import { createElement as h, Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Background, ConnectionMode, Controls, Handle, MiniMap, NodeResizer, Position, MarkerType, ReactFlowProvider, useReactFlow, useStore } from '@xyflow/react';
import type { Connection, Edge, Node, NodeProps } from '@xyflow/react';
import { VisualPreview, visualFormat } from './visual-preview.js';
import { LocalDraftBody, localDraftBody } from './local-draft-body.js';
import { AnchorCardBody, useAnchorCollection } from './anchor-card.js';
import { constraintMenuItems, openMarkConstraintForm } from './constraint-authoring.js';
import { useConstraintBadges, useDockConstraints } from './constraint-badges.js';
import { anchorRefKey, anchorTension, isAnchorArtifact, resolveAnchorPlacement, type AnchorV1 } from './anchor-model.js';
import { AnchorSelectionPanel } from './anchor-selection-panel.js';
import { FIT_TOLERANCE, RESIZE_BOUNDS, boundedBox, naturalHeight, resizePatch, restoreAutoPatch, shownHeight } from './card-size.js';
import type { Annotation, ArtifactRef, Point2D, CanvasPlacement, DesignRelationPurposeGateResult, Artifact, CanvasDocumentActionReceipt, CanvasTaskArea, DesignRelationKind, DesignResource, DesignResolvedResourceLink, DesignWorkflowView, ExperienceEntryDetail, Run, TargetAddress } from '@aimo/contracts/web';
import { ApiClient, safeTicketUrl } from '../api.js';
import { askText, confirmAction } from '../dom.js';
import { editWorkflowLayout, workflowViewKey, workflowGroupCollapsed, storeWorkflowGroupCollapsed } from './layout.js';
import { WorkflowEditor } from './workflow-editor.js';
import { TaskScope } from './task-scope.js';
import { useLiveRefresh } from './live-refresh.js';
import { AnnotatedContent, AnnotatedPreview, MarkCountBadge, markTools, type AnnotationCardData, type PendingMark } from './annotation-overlay.js';
import { markedPageNumbers, newMarkId, pageMarks } from './annotation-layer.js';
import { localAnnotation } from '../local-drafts/marks.js';
import type { LocalDraftRecord } from '../local-drafts/store.js';
import { editMark, markExtent, editMarkObjectRefs, removeMark, savePendingMark } from './annotation-edits.js';
import { captureRecordOf, captureRhinoView, captureRhinoViewForTurn, captureSourceOf, captureSources, documentActionMessage, restoreRhinoView, viewCaptureMenuItems, type CaptureSource } from './view-capture.js';
import type { MarkTool } from './annotation-layer.js';
import { renderPdfPage } from '../pdf-preview.js';
import { projectTasks } from './task-projection.js';
import { TaskDetails, TaskStepList } from './task-details.js';
import { CanvasDecisionView, TaskActionView } from './task-actions.js';
import { TaskRecovery } from './task-recovery.js';
import { ExecutionNoticeList } from './execution-notices.js';
import { targetKey, targetMetadata } from '../target-presentation.js';
import { runLabel } from '../events.js';
import { DesignCanvasController, type CanvasIntegration, type CanvasFlowView } from './controller.js';
import { documentHostPresentation } from './document-host-adapters.js';
import { CanvasModelView } from './model-view.js';
import { ModelRepresentations } from './model-representations.js';
import { CompareDrawer } from './compare-results.js';
import { calculateLayout, placeLayout, planLocalLayout } from './auto-layout.js';
import { historyFor, recordCanvasEdit, removalOf, stepCanvasHistory, type CanvasEdit, type HistoryDirection } from './canvas-history.js';
import { applySelectChanges, movedPositions } from './selection.js';
import { relationKinds, relationPresentation } from './relations.js';
import { projectResourceRelations } from './resource-relations.js';
import { RelationPanel } from './relation-panel.js';
import { FlowSurface } from './flow-surface.js';
import { GroupCard, type GroupControls } from './group-card.js';
import { duplicatePlacementTree, groupStackLayout, groupTitle, groupWorkflowNodes, isGroupPlacement, moveWorkflowGroup, parentsFirst, placementGroupSelection, renameGroupPlacement, resolveGrouping, renameWorkflowGroup, ungroupPlacement, ungroupWorkflow, WORKFLOW_GROUP_PREFIX, workflowGroupBox, workflowGroupSelection, type LocalMember } from './group-model.js';
import { groupMembers, partitionReferenceSelection, selectedReferenceIds } from './reference-selection.js';
import { ungroupWithRelations } from './group-relations.js';
import { removeDraftReferences } from './remove-reference.js';
import { ReferenceStatus, referenceDocumentSnapshot, referenceKey, referenceModuleDefinition } from './conversation-inputs.js';
import { ContextMenu, formatShortcut, type ContextMenuGroup, type ContextMenuState } from './context-menu.js';
import { DialogueDock, anchorDisplayTitle, prefillDock, prefillMarkInterjection, setDockAnchorSelection, useAnchorContents } from './dialogue-dock.js';
import { anchorArtifactKey, assetLinkage, assetLinkageText } from './asset-linkage.js';
import { CheckIcon, CloseIcon, CopyIcon } from './icons.js';
import { ShortcutsModal } from './shortcuts-modal.js';
import { StatusBar, DeviceDot } from './status-bar.js';
import { TaskCardBody } from './task-card.js';
import { markWorkflowRunNodes, workflowRunMenuItems, WorkflowRunPanelHost } from './workflow-run-panel.js';
import { workflowLaunchMenuItems, WorkflowLaunchPanelHost } from './workflow-launch-panel.js';
import { ProgramCard } from './program-card.js';
import { CardModelPreview } from './card-model-preview.js';
import { HybridResultCard } from './hybrid-result-card.js';
import { GenerationCard, GenerationOptionsPopover, generatableSource, generationNodes, generationResultDetails, modelGenerationMenuItems, modelGenerationResultMenuItems, modelGenerationStore, ModelGenerationChip, type GenerationNode, type GenerationOptionsRequest } from './model-generation.js';
import { cardSides, intentLinkLabel, intentLinkState, isIntentLink, linkSides, sideHandle, suggestionText } from './intent-links.js';
import { IntentEdge } from './intent-edge.js';
import { RelationEdge } from './relation-edge.js';
import { IntentLinkEditor, type IntentLinkEditorProps } from './intent-link-editor.js';
import { FocusMode } from './focus-mode.js';
import { CardView } from './card-view.js';
import { lineageLinks } from './lineage-links.js';
import { continuesInPlace } from './task-input.js';
import { projectStageStrips } from './stage-strip.js';
import { cardOwnership, hiddenByFolds, inputAttention, liftToCanvas, wrapMembers, type CardOwnership } from './ownership.js';
import { groupModelText } from './group-model.text.js';
import { workflowFamily } from './workflow-run-model.js';
import { archiveGroups, attentionLevels, staleAnchors, staleReasonText, type AttentionLevel, type AttentionRow, type StaleReason } from './attention.js';
import { attentionText } from './attention.text.js';
import { absoluteBoxes, collapsedOwners, retargetEdges } from './container-nodes.js';
import { InputCheck, type InputToggle } from './input-check.js';
import { outputLinks, outputSlots, projectTaskOutputs, runDetailTask, type TaskOutputs } from './task-outputs.js';
import { ExactOpenDialog, ModuleCardSummary, ModuleNativeDock } from './native-exact-open.js';
import { TooltipProvider } from '../ui/tooltip.js';
import { designNodePrimitive, HYBRID_RESULT_MEDIA_TYPE, PROGRAM_MEDIA_TYPE } from '@aimo/contracts/web';
import { taskPanelState, activeRunOf, deviceStateLabel, openDecisions, threadRunOf, zoomLevel, type OpenDecision, type ZoomLevel, effectiveViewMode, STAGE_VIEW_KEY, storedViewMode, type StageViewMode, minimapShown, storedMinimap, storeMinimap } from './run-status.js';
import { CanvasKeyboardController, type CanvasShortcutHandlers } from './keyboard-shortcuts.js';
import { effectiveTool, flowGesture, isDrawingTool, storedTool, storeTool, type CanvasTool } from './canvas-tools.js';
import { storeDrawing, storedDrawing, type DrawingSettings, type DrawStyle } from './drawing.js';
import { DrawingBar, MarkNotePanel } from './drawing-controls.js';
import type { CardDrawing, MarkTarget } from './annotation-overlay.js';
import { MultiSelectionPanel, ToolRail } from './tool-rail.js';
import { SketchPad, sketchBackdrop, withSketchRegion } from './sketch-pad.js';
import { createNote, isNoteArtifact, NoteCardBody, NoteDraftCard, noteDraftNode } from './canvas-note.js';
import { INK_KIND, InkLayer, inkName, inkOrigin, inkPosition, isInkArtifact, renderInk, useCanvasInk, type InkBox, type InkStroke } from './canvas-ink.js';
import { canvasInkText } from './canvas-ink.text.js';
import { executionModeLabels, executionModes, executionModeOf, projectApprovalSettings, setExecutionMode, type ExecutionMode } from './approval-mode.js';

type ManagedResource = { controller: DesignCanvasController; artifact?: Artifact; resource?: DesignResource; placementId?: string };
/** A row folded by attention shows a strip of this height; folded rows after it in the same strip take no height (layout.ts places a continued row 60 below its source). */
const FOLD_HEIGHT = FOLD_STRIP.height;
type CardData = StageStripData & { verification?: { summary: string; open(): void }; captureInfo?: CaptureInfoProps; ifc?: React.ComponentProps<typeof IfcTags>; openIfc?: () => void; juxtapose?: () => void; title: string; sourceChip?: React.ReactNode; author?: 'human' | 'agent'; /** A row's incidental notes, folded into one strip under its last card. */ rowNotes?: React.ReactNode; collapseSuggestion?: boolean; /** A freehand sketch: drawn without card chrome. */ ink?: boolean; inputToggle?: InputToggle; wrap?: () => void; kind: string; kindText?: string; details?: string[]; documentPurpose?: string; preview?: string; requestPreview?: () => void; rotation?: 0 | 90 | 180 | 270; page?: { current: number; count?: number; previous(): void; next(): void; rotate(): void }; actions?: React.ReactNode[]; lifecycle?: React.ReactNode; manage?: ManagedResource; relations?: boolean; intentHandles?: boolean; ports?: Array<{ portId: string; direction: 'input' | 'output' }>; open?: () => void; openLabel?: string; reference?: () => void; referenceLabel?: string; referenceKey?: string; useInConversation?: { label: string; disabled?: boolean; action(): void }; referenced?: boolean; removeTask?: () => void; removeTaskLabel?: string; /** Finished task cards only: the one manual way to write an experience entry from this run. */ writeExperience?: () => void; editDocument?: { label: string; disabled?: boolean; action(): void }; confirmOutput?: { label: string; disabled?: boolean; action(): void }; remove?: () => void; onOpenContextMenu?: (x: number, y: number) => void; pending?: number; body?: React.ReactNode; generation?: React.ReactNode; moduleRef?: { moduleId: string; version: number }; deviceState?: React.ComponentProps<typeof DeviceDot>['state']; group?: GroupControls; /** Area cards: whether the card fits its text content and whether the user sized it by hand. */ sizing?: { fits: boolean; manual: boolean }; /** A fitting card reports its natural content height. */ fit?: (height: number) => void; /** Unlocked area cards can be resized by dragging while selected. */ resize?: { preview(box: ResizeBox): void; commit(box: ResizeBox): void }; restoreAutoSize?: () => void };
type ResizeBox = { x: number; y: number; width: number; height: number };
type CanvasNode = Node<CardData & AnnotationCardData & { collapsed?: boolean; toggleCollapsed?: () => void; unfold?: () => void }>;
/** A sketch over a source card: `shown` is the page raster the card shows (a PDF page), drawn turned like the card. */
const kindLabel: Record<string, string> = {
  artifact: rootText.filesAndDeliverables,
  local: rootText.localFile,
  workflow: rootText.workflow,
  module: rootText.module,
  task: rootText.task,
  file: rootText.devicePathFile,
  resource: rootText.projectDocument,
  document: rootText.liveDocument,
  group: rootText.group,
  subworkflow: rootText.subworkflow,
  action: rootText.designAction,
  adapter: rootText.conversion,
  rhino: rootText.rhinoDocument,
  grasshopper: rootText.grasshopperDocument,
  placeholder: rootText.disconnectedPlaceholderCard,
  note: rootText.note,
};
const primitiveLabel: Record<ReturnType<typeof designNodePrimitive>, string> = { file_resource: rootText.fileResource, operation: rootText.action };
class IntentLinkUnavailable extends Error {}

const isGlbArtifact = (artifact: Artifact): boolean => artifact.mediaType === 'model/gltf-binary' || /\.glb$/i.test(artifact.name);
/** Earlier builds wrote locally invented ids with these prefixes; no service resource or host document backs them. */
const isLegacyPlaceholder = (resourceId: string | undefined): boolean => /^(jev|custom|rhino|gh):/.test(resourceId ?? '');

/** Cards without a preview explain themselves only when the kind alone is not enough. */
const placeholderDetailKinds = new Set(['placeholder', 'document', 'rhino', 'grasshopper', 'local']);

/**
 * Reports a fitting card's natural content height (card-size.ts D2). `inner` is the natural-height child of the
 * card's one scrolling region; the width is fixed, so the measurement does not change with the shown height.
 */
/** Tiers that change anchor-card content and legibility states that enlarge titles both pause fitting (aimo-legible-zoom D6). */
const FIT_PAUSED_SELECTOR = `.zoom-overview, .zoom-preview, ${LEGIBILITY_HIDDEN_SELECTOR}`;
function useContentFit(card: React.RefObject<HTMLElement | null>, inner: React.RefObject<HTMLDivElement | null>, report: ((height: number) => void) | undefined): void {
  const reported = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const article = card.current, content = inner.current, region = content?.parentElement;
    if (!article || !content || !region || typeof ResizeObserver === 'undefined') return;
    // Content below the visible part fades out, so a clipped card reads as scrollable.
    const fade = () => region.classList.toggle('is-overflowing', region.scrollTop + region.clientHeight < region.scrollHeight - 1);
    const measure = () => {
      // Zoomed-out cards hide details and enlarge titles (paint only); fitting to that would move cards and links on every zoom step.
      fade(); if (!report || article.closest(FIT_PAUSED_SELECTOR)) return;
      const style = getComputedStyle(region), next = naturalHeight(article, { clientHeight: region.clientHeight, paddingY: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) }, content);
      if (reported.current === undefined || Math.abs(next - reported.current) > FIT_TOLERANCE) { reported.current = next; report(next); }
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(region); observer.observe(article); if (report) observer.observe(content);
    region.addEventListener('scroll', fade, { passive: true });
    return () => { observer.disconnect(); region.removeEventListener('scroll', fade); };
  }, [report]);
}

/** The mark-mode drawing tool chosen last, so the next card's mark mode starts with it. */
let lastMarkTool: MarkTool = 'pin';

function ResourceCard({ data, selected }: NodeProps<CanvasNode>) {
  const [markAuthors, setMarkAuthors] = useState<MarkAuthorVisibility>({ ...ALL_MARK_AUTHORS });
  const cardElement = useRef<HTMLElement | null>(null), fitContent = useRef<HTMLDivElement | null>(null);
  const [markTool, setMarkTool] = useState<MarkTool>(lastMarkTool);
  const captureFocused = useCaptureFocus(cardElement, !!data.captureInfo);
  const inspectCapture = !!(selected || captureFocused || data.captureInfo?.expanded);
  useContentFit(cardElement, fitContent, data.collapsed ? undefined : data.fit);
  useEffect(() => {
    // The callback keeps its identity, so the observer waits only while the shown page has no preview.
    if (data.collapsed || !data.requestPreview || data.preview || !cardElement.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) data.requestPreview?.(); });
    observer.observe(cardElement.current);
    return () => observer.disconnect();
  }, [data.collapsed, data.requestPreview, data.preview, data.page?.current]);
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    data.onOpenContextMenu?.(event.clientX, event.clientY);
  };
  const header = h('header', { className: 'card-drag-handle' },
    data.inputToggle && h(InputCheck, { input: data.inputToggle }),
    data.deviceState && h(DeviceDot, { state: data.deviceState }),
    // The row position already says a task card is an intent; only materials and results name their kind.
    data.kind !== 'task' && h('span', { className: `design-kind is-${data.kind}` }, data.kindText ?? kindLabel[data.kind] ?? data.kind),
    h('strong', { className: 'card-title', title: data.title }, data.title),
    data.author === 'agent' && data.kind !== 'task' && h(CanvasAuthorChip, { author: 'agent' }),
    data.sourceChip,
    data.ifc && h(IfcTags, data.ifc),
    data.juxtapose && h('button', { type: 'button', className: 'row-juxtapose nodrag nopan',
      onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
      onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.juxtapose?.(); } }, rowsText.juxtapose),
    data.viewCapture && h('span', { className: 'card-view-capture-badge', title: rootText.rhinoViewCaptureIncludesTheCameraDisplay }, rootText.view),
    data.captureInfo && h('button', { type: 'button', className: 'capture-info-menu nodrag nopan', 'aria-label': captureInfoText.menu, 'aria-haspopup': 'menu', onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(), onClick: (event: React.MouseEvent<HTMLButtonElement>) => { event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect(); data.onOpenContextMenu?.(box.left, box.bottom); } }, '⋯'),
    data.marks?.length ? h(MarkCountBadge, { objects: data.objectActions, marks: data.marks, authors: markAuthors, authorOf: data.markAuthor, onAuthorsChange: setMarkAuthors, ...(data.interjectMark ? { interject: data.interjectMark } : {}), ...(data.editMark ? { edit: data.editMark } : {}), ...(data.removeMark ? { remove: data.removeMark } : {}) }) : null,
    data.verification && h('button', { type: 'button', className: 'design-verification-badge nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); data.verification?.open(); } }, data.verification.summary),
    data.documentPurpose && h('span', { className: 'design-document-purpose' }, data.documentPurpose),
    data.pending ? h('span', { className: 'card-pending-badge', title: rootText.awaitingYou(data.pending), 'aria-label': rootText.awaitingYou(data.pending) }, data.pending) : null,
  );
  // Double-click opens the card's view (a folded card unfolds); the open view closes the same way.
  const common = { ref: cardElement, 'aria-label': data.title, onContextMenu: openMenu, onDoubleClick: (event: React.MouseEvent) => { event.stopPropagation(); if (data.collapsed && (data.unfold ?? data.toggleCollapsed)) (data.unfold ?? data.toggleCollapsed)!(); else data.open?.(); } };
  if (data.collapsed) return h('article', { ...common, className: 'design-resource-card is-collapsed' }, header);
  if (data.ink) return h('article', { ...common, className: `design-resource-card is-ink ${selected ? 'is-selected' : ''}` },
    data.inputToggle && h(InputCheck, { input: data.inputToggle }),
    data.preview && h('img', { objectActions: data.objectActions, src: data.preview, alt: data.title, draggable: false }));

  const marking = !!data.marking;
  return h('article', { ...common, className: `design-resource-card ${selected ? 'is-selected' : ''} kind-${data.kind}${data.fit ? ' is-fitting' : ''}` },
    header,
    data.referenceKey && h(ReferenceStatus, { progressKey: data.referenceKey }),
    data.generation,
    data.body ? h('div', { className: 'design-card-body' }, h('div', { ref: fitContent, className: 'card-fit-content' }, annotatedBody(data) ? h(AnnotatedContent, { content: data.body, marks: data.marks ?? [], authors: markAuthors, ...(data.marks?.length ? { onAuthorsChange: setMarkAuthors } : {}), authorOf: data.markAuthor, edit: data.editMark, remove: data.removeMark, interject: data.interjectMark,
      // A tool on: the drawing surface covers the body; strokes and marks save on the version shown (draw-anywhere D1).
      title: data.title, ...(data.drawing && data.saveStroke ? { drawing: data.drawing, onStroke: data.saveStroke } : {}), ...(marking && data.saveMark ? { marking, onMark: data.saveMark } : {}), ...(data.markTarget ? { target: data.markTarget } : {}), endMarking: () => data.endMarking?.() }) : data.body)) : data.preview ? h(AnnotatedPreview, {
      objectActions: data.objectActions && { ...data.objectActions, inspect: inspectCapture }, src: data.preview, alt: data.title, rotation: data.rotation ?? 0, marks: data.marks, marking, tool: markTool, markAuthor: data.markAuthor, authors: markAuthors, onAuthorsChange: setMarkAuthors, ...(data.interjectMark ? { interjectMark: data.interjectMark } : {}), markedPages: data.markedPages, ...(data.editMark ? { editMark: data.editMark } : {}), ...(data.removeMark ? { removeMark: data.removeMark } : {}),
      ...(data.page ? { page: { current: data.page.current, count: data.page.count } } : {}), ...(data.markTarget ? { target: data.markTarget } : {}), ...(data.saveMark ? { onMark: data.saveMark } : {}), endMarking: () => data.endMarking?.(),
      ...(data.drawing && data.saveStroke ? { drawing: data.drawing, onStroke: data.saveStroke } : {}),
    }) : data.kind === 'task' ? null : h('div', { className: 'design-resource-placeholder' },
      h('span', { className: 'placeholder-kind' }, kindLabel[data.kind] ?? rootText.object),
      ...(placeholderDetailKinds.has(data.kind) ? (data.details ?? []).slice(0, 2) : []).map(detail => h('small', { key: detail }, detail)),
    ),
    data.captureInfo && inspectCapture && h(CaptureInfo, { key: `${data.captureInfo.recordRef.artifactId}@${data.captureInfo.recordRef.version}`, ...data.captureInfo }),
    marking && h('div', { className: 'design-mark-bar nodrag', role: 'status' },
      h('div', { className: 'design-mark-tools', role: 'toolbar', 'aria-label': '标注工具' },
        ...markTools.map(spec => h('button', { key: spec.tool, type: 'button', className: `design-mark-tool ${spec.tool === markTool ? 'is-active' : ''}`, 'aria-pressed': spec.tool === markTool, 'aria-label': spec.label, title: spec.label,
          onClick: (event: React.MouseEvent) => { event.stopPropagation(); lastMarkTool = spec.tool; setMarkTool(spec.tool); } }, h(Icon, { name: spec.icon, size: 16 })))),
      h('span', { className: 'design-mark-hint' }, markTools.find(spec => spec.tool === markTool)!.hint),
      h('button', { type: 'button', className: 'card-mini-btn', onClick: () => data.endMarking?.() }, rootText.cancel),
    ),
    data.actions?.length ? h('section', { className: data.kind === 'task' ? 'design-card-task-status nodrag' : 'design-card-actions card-detail nodrag', 'aria-label': rootText.cardStatusLabel(data.title, data.kind === 'task' ? rootText.taskStatus : rootText.pendingItems) }, ...(data.kind === 'task' && !data.body ? [h('div', { key: 'fit', ref: fitContent, className: 'card-fit-content' }, ...data.actions)] : data.actions)) : null,
    data.rowNotes,
    data.resize && h(NodeResizer, { isVisible: selected, ...RESIZE_BOUNDS, handleClassName: 'card-resize-handle', lineClassName: 'card-resize-line', onResize: (_event, box) => data.resize?.preview(box), onResizeEnd: (_event, box) => data.resize?.commit(box) }),
    ...(data.ports ?? []).map((port, index) => h(Handle, {
      key: port.portId, id: port.portId,
      type: port.direction === 'input' ? 'target' : 'source',
      position: port.direction === 'input' ? Position.Left : Position.Right,
      title: port.portId, style: { top: 55 + index * 22 }, className: 'nodrag nopan',
      'aria-label': rootText.portLabel(port.direction === 'input' ? rowsText.reference : rootText.output, port.portId),
    })),
    data.relations && h(Handle, { id: '@relation-in', type: 'target', position: Position.Top, style: { top: 8, left: 'auto', right: 8, width: 12, height: 12, transform: 'none', zIndex: 10 }, className: 'nodrag nopan', 'aria-label': rootText.connectionEnd(data.title), title: rootText.connectionEnd2 }),
    data.relations && h(Handle, { id: '@relation-out', type: 'source', position: Position.Bottom, style: { bottom: 8, left: 'auto', right: 8, width: 12, height: 12, transform: 'none', zIndex: 10 }, className: 'nodrag nopan', 'aria-label': rootText.connectionStart(data.title), title: rootText.dragToConnectFiles }),
    ...(data.intentHandles ? cardSides.map(side => h(Handle, { key: side, id: sideHandle(side), type: 'source', position: sidePosition[side], className: 'intent-handle nodrag nopan', 'aria-label': rootText.connectFromThe(data.title, sideLabel[side]), title: rootText.dragToAnotherCardToConnectDesign })) : []),
  );
}
/**
 * Whether a text artifact (TXT, Markdown) shows its text as the card body: a turn's text result, and equally a plain
 * upload synced without any turn, so its body and migrated marks stay after sync. Only turn actions (expanding into
 * the row's text focus, the result styling) need the producing turn. A note without a turn keeps its note body.
 */
export const textBody = (artifact: Pick<Artifact, 'mediaType' | 'name'>, hasRun: boolean, isNote: boolean): boolean =>
  isTextOutput(artifact as Artifact) && !visualFormat(artifact) && (hasRun || !isNote);
/**
 * A body that can carry marks or strokes keeps one AnnotatedContent wrapper whether or not a tool is on, so turning
 * the pen on toggles only the overlay and never remounts the body (a live 3D view keeps its session and camera).
 */
export const annotatedBody = (data: { marks?: readonly unknown[]; drawing?: unknown; marking?: unknown; saveStroke?: unknown; saveMark?: unknown }): boolean =>
  !!(data.marks?.length || data.drawing || data.marking || data.saveStroke || data.saveMark);
/** Fixed card geometry lets React Flow cull nodes before their first DOM measurement. */
function workflowHandles(ports: NonNullable<CardData['ports']>): NonNullable<CanvasNode['handles']> {
  return [
    { id: '@relation-in', type: 'target', position: Position.Top, x: 300, y: 8, width: 12, height: 12 },
    { id: '@relation-out', type: 'source', position: Position.Bottom, x: 300, y: 190, width: 12, height: 12 },
    ...ports.map((port, index) => ({ id: port.portId, type: port.direction === 'input' ? 'target' as const : 'source' as const, position: port.direction === 'input' ? Position.Left : Position.Right, x: port.direction === 'input' ? -3 : 317, y: 52 + index * 22, width: 6, height: 6 })),
  ];
}
/** Both authors share the original group renderer and its controls. */
function GroupFrame(props: React.ComponentProps<typeof GroupCard>) {
  const author = props.data.author === 'agent' ? 'agent' : 'human';
  return h('div', { className: 'row-group-frame', 'data-author': author }, h(GroupCard, props), h('div', { className: 'row-group-author' }, h(CanvasAuthorChip, { author })));
}
/** Above the preview→detail boundary including its hysteresis, so zooming to a card always shows the card itself. */
const DETAIL_ZOOM = .85;
const nodeTypes = { stage: memo(StageStripCard), resource: memo(ResourceCard), upload: memo(UploadCard), generation: memo(GenerationCard), 'group-box': memo(GroupFrame), 'note-draft': memo(NoteDraftCard) };
const edgeTypes = { intent: IntentEdge, default: RelationEdge };
const intentMarkerColor = { confirmed: 'var(--md-sys-color-primary)', suggested: 'var(--md-sys-color-secondary)', pending: 'var(--md-sys-color-secondary)', stale: 'var(--md-sys-color-warning)' } as const;
/** Above this many intent links, only the selected card's link labels are mounted. */
const INTENT_LABEL_BUDGET = 120;
const sidePosition = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;
const sideLabel = { top: rootText.top, right: rootText.right, bottom: rootText.bottom, left: rootText.left } as const;
/** Four connection points on a card's edges, declared up front so React Flow can route links before measuring. */
/** A placement with the size its card is shown at, so links and free slots follow fitted and resized cards. */
const shownPlacement = (placement: CanvasPlacement, node: CanvasNode | undefined): CanvasPlacement => node && (node.type === 'resource' || node.type === 'group-box') && (node.width !== placement.width || node.height !== placement.height) ? { ...placement, width: node.width ?? placement.width, height: node.height ?? placement.height } : placement;
const intentHandleBoxes = (width: number, height: number): NonNullable<CanvasNode['handles']> => [
  { id: sideHandle('top'), type: 'source', position: Position.Top, x: width / 2 - 6, y: -6, width: 12, height: 12 },
  { id: sideHandle('right'), type: 'source', position: Position.Right, x: width - 6, y: height / 2 - 6, width: 12, height: 12 },
  { id: sideHandle('bottom'), type: 'source', position: Position.Bottom, x: width / 2 - 6, y: height - 6, width: 12, height: 12 },
  { id: sideHandle('left'), type: 'source', position: Position.Left, x: -6, y: height / 2 - 6, width: 12, height: 12 },
];
/** An untouched area sits at the origin; start it clear of the floating toolbar and left rail. */
const unsavedRootViewport = { x: 332, y: 88, zoom: 1 };
const isOriginViewport = (viewport: CanvasTaskArea['viewport']): boolean => viewport.x === 0 && viewport.y === 0 && viewport.zoom === 1;
/** Fitting leaves room for the floating dock (two rows + 24 px) so no card sits under it (D16 4). */
const controlsFitViewOptions = { includeHiddenNodes: true, maxZoom: 1, padding: { top: '96px', x: '10%', bottom: '168px' } } as const;
/** Screen space the top bar, the dock, the tool rail and the details panel (left 76 + 300) cover over the canvas. */
const VIEW_INSET = { top: 96, bottom: 168, left: 76, panel: 392, right: 8, twoCards: 710 } as const;
const noSelection: string[] = [];
/** Shift adds to the selection on every platform, alongside the platform's own modifier. */
const multiSelectionKeys = ['Meta', 'Control', 'Shift'];
/** At most this many discussion threads of an area stream events at once; polling covers older ones. */
const MAX_WATCHED_THREADS = 8;

function ViewportControls({ persist, report, onToggleShortcuts }: {
  persist(viewport: CanvasTaskArea['viewport']): Promise<void>;
  report(error: unknown): void;
  onToggleShortcuts?: () => void;
}) {
  const flow = useReactFlow();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const activate = async (kind: 'zoomin' | 'zoomout' | 'fitview'): Promise<void> => {
    if (kind === 'zoomin') await flow.zoomIn();
    else if (kind === 'zoomout') await flow.zoomOut();
    else {
      const targets = flow.getNodes();
      if (!targets.length) return;
      await flow.fitView({ ...controlsFitViewOptions, nodes: targets });
    }
    if (live.current) await persist(flow.getViewport());
  };
  return h('div', { onClickCapture: (event: React.MouseEvent<HTMLDivElement>) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button?.classList.contains('react-flow__controls-shortcuts')) {
      event.preventDefault();
      event.stopPropagation();
      onToggleShortcuts?.();
      return;
    }
    const kind = button?.classList.contains('react-flow__controls-zoomin') ? 'zoomin'
      : button?.classList.contains('react-flow__controls-zoomout') ? 'zoomout'
      : button?.classList.contains('react-flow__controls-fitview') ? 'fitview'
      : undefined;
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    void activate(kind).catch(report);
  } }, h(Controls, { fitViewOptions: controlsFitViewOptions, position: 'bottom-right' },
    onToggleShortcuts && h('button', {
      type: 'button',
      className: 'react-flow__controls-button react-flow__controls-shortcuts',
      title: rootText.keyboardShortcuts,
      'aria-label': rootText.keyboardShortcuts2,
      style: { fontWeight: 600, fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }
    }, '?')
  ));
}

export function DocumentLifecycle({ controller, target }: { controller: DesignCanvasController; target: TargetAddress }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot), info = targetMetadata(target);
  const adapter = documentHostPresentation(target), kind = info?.targetKind, suffix = adapter?.suffix ?? '.gh';
  const [artifactKey, setArtifactKey] = useState(''), [name, setName] = useState(rootText.copyFilename(suffix)), [working, setWorking] = useState(false);
  const { message, role: messageRole, show: setMessage } = useStatusMessage();
  const [captured, setCaptured] = useState<CanvasDocumentActionReceipt>();
  const catalog = state.capabilityCatalogs.find(value => value.deviceId === target.deviceId), device = state.devices.find(value => value.deviceId === target.deviceId), list = state.targetLists.find(value => value.deviceId === target.deviceId);
  useEffect(() => { void controller.refreshDocumentDevice(target.deviceId).catch(error => setMessage(error instanceof Error ? errorMessage(error) : rootText.couldNotReadHostCapabilities, true)); }, [controller, target.deviceId]);
  useEffect(() => { setName(rootText.copyFilename(suffix)); setArtifactKey(''); setMessage(''); setCaptured(undefined); }, [targetKey(target), info?.targetGeneration, suffix]);
  const supports = (operation: string, scope = info?.scope, mutability: 'mutating' | 'read_only' = 'mutating', version = '1.0.0'): boolean => !!catalog?.operations.some(value => value.name === operation && value.version === version && value.source === 'host' && value.mutability === mutability && (value.targetKind === kind || value.targetKind === 'Any') && value.scope === scope);
  const current = device?.connectionState === 'online' && list?.targets.some(value => value.availability === 'Ready' && targetKey(value.target) === targetKey(target));
  const names = adapter ? { create: adapter.create.name, open: adapter.open, save: adapter.saveAs.name } : { create: '', open: '', save: '' };
  // The Cloud sends a save-as to the merged save operation, or to the legacy one an older plugin still advertises.
  const canSave = current && !!adapter && (supports(adapter.saveAs.name, info?.scope, 'mutating', adapter.saveAs.version) || supports(adapter.saveAs.legacy.name, info?.scope, 'mutating', adapter.saveAs.legacy.version));
  const canCreate = current && !!adapter && supports(names.create, adapter.create.scope, 'mutating', adapter.create.version), canOpen = current && !!adapter && supports(names.open);
  const observedGeneration = list?.targets.find(value => value.availability === 'Ready' && targetKey(value.target) === targetKey(target));
  const snapshotGeneration = observedGeneration && targetMetadata(observedGeneration.target)?.targetGeneration;
  const canSnapshot = current && !!adapter?.snapshot && supports(adapter.snapshot, info?.scope, 'read_only') && Number.isSafeInteger(snapshotGeneration) && (info?.targetGeneration === undefined || info.targetGeneration === snapshotGeneration);
  const otherGh = kind === 'Grasshopper' && list?.targets.some(value => { const candidate = targetMetadata(value.target); return value.availability === 'Ready' && candidate?.targetKind === 'Grasshopper' && candidate.scope === 'GhDocument' && candidate.hostInstanceId === info?.hostInstanceId && targetKey(value.target) !== targetKey(target); });
  const canClose = current && !!adapter?.close && (!adapter.closeRequiresAlternateDocument || !!otherGh) && supports(adapter.close);
  const files = state.artifacts.filter(artifact => artifact.availability === 'available' && !!adapter?.inputPattern.test(artifact.name));
  const act = async (action: 'new' | 'open' | 'save_as' | 'close' | 'snapshot'): Promise<void> => {
    if (working) return; setWorking(true); setMessage(action === 'close' ? rootText.requestingASafeCloseFromTheHost : rootText.waitingForHostConfirmation);
    try {
      const artifact = files.find(value => `${value.artifactId}@${value.version}` === artifactKey);
      const input = action === 'open' && artifact ? { artifactRef: { artifactId: artifact.artifactId, version: artifact.version } } : action === 'save_as' || action === 'snapshot' ? { name } : {};
      const receipt = await controller.documentAction(target, action, input);
      if (action === 'snapshot') setCaptured(receipt);
      setMessage(receipt.message);
    } catch (error) { setMessage(error instanceof Error ? errorMessage(error) : rootText.hostActionDidNotComplete, true); }
    finally { setWorking(false); }
  };
  const unavailable = !current ? rootText.deviceOfflineOrDocumentClosedTheCard : !catalog || catalog.completeness === 'unknown' ? rootText.hostCapabilitiesHaveNotBeenObservedRefresh : '';
  return h('section', { className: 'design-document-lifecycle', 'aria-label': rootText.liveDocumentActions },
    h('strong', {}, rootText.hostDocumentActions),
    unavailable && h('p', {}, unavailable),
    h(AddPathResource, { controller, target }),
    h('button', { disabled: working || !canCreate, title: canCreate ? '' : adapter ? rootText.hostDoesNotProvide(names.create) : rootText.thisApplicationHasNoDocumentActionAdapter, onClick: () => void act('new') }, rootText.newDocument(adapter?.shortLabel ?? kind ?? rootText.host)),
    !canCreate && current && h('small', {}, rootText.theCatalogDoesNotProvideSuccessWill(names.create)),
    h('label', {}, h('span', {}, rootText.openProjectFile), h('select', { value: artifactKey, disabled: working || !canOpen || files.length === 0, 'aria-label': rootText.chooseAProjectFileToOpen, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setArtifactKey(event.target.value) }, h('option', { value: '' }, files.length ? rootText.chooseAnImmutableProjectFile : rootText.noAvailableFiles(suffix)), ...files.map(value => h('option', { key: `${value.artifactId}@${value.version}`, value: `${value.artifactId}@${value.version}` }, rootText.versionedFile(value.name, value.version)))), h('button', { disabled: working || !canOpen || !artifactKey, onClick: () => void act('open') }, rootText.openInHost)),
    !canOpen && current && h('small', {}, rootText.theCatalogDoesNotProvideOpenIt(names.open)),
    h('label', {}, h('span', {}, rootText.outputFilename), h('input', { value: name, disabled: working || (!canSave && !canSnapshot), 'aria-label': rootText.outputFilename, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value) }), h('button', { disabled: working || !canSave || !name.toLowerCase().endsWith(suffix), onClick: () => void act('save_as') }, rootText.saveAs)),
    !canSave && current && h('small', {}, rootText.theCatalogDoesNotProvideSaveIt(names.save)),
    adapter?.snapshot && h('button', { disabled: working || !canSnapshot || !name.toLowerCase().endsWith(suffix), title: rootText.exportToTheProjectPreservingTheNative, onClick: () => void act('snapshot') }, rootText.exportNativeSnapshot),
    controller.featureEnabled('design-workflows') && captured && kind === 'Grasshopper' && h('button', { disabled: working || state.saving, onClick: () => {
      void (async () => {
        const title = await askText(rootText.saveAsNativeModule, rootText.moduleName, rootText.ghModule); if (!title?.trim()) return;
        setWorking(true);
        try { const saved = await controller.createNativeModule(captured, title.trim()); setCaptured(undefined); setMessage(rootText.savedModuleV1InterfaceAndRuntimeStill(saved.module.title)); }
        catch (error) { setMessage(error instanceof Error ? errorMessage(error) : rootText.moduleCreationIsUnconfirmedCheckTheOriginal, true); }
        finally { setWorking(false); }
      })();
    } }, rootText.saveAsNativeModule),
    // A host without a safe close operation never offers one; the person closes the file in the native software.
    adapter?.close && h('button', { disabled: working || !canClose, title: canClose ? '' : adapter.nativeCloseHelp, onClick: () => void act('close') }, rootText.closeLiveDocument),
    adapter?.closeRequiresAlternateDocument && !otherGh && current && h('small', {}, rootText.theOnlyDocumentCannotCloseItselfWhile(adapter.shortLabel)),
    message && h('p', { role: messageRole }, message),
  );
}

function ResourceActions({ controller, artifact, resource, placementId }: { controller: DesignCanvasController; artifact?: Artifact; resource?: DesignResource; placementId?: string }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot), current = resource ? state.resources.find(value => value.resourceId === resource.resourceId) ?? resource : undefined;
  const [busy, setBusy] = useState(false);
  const { message, role: messageRole, show: setMessage } = useStatusMessage();
  const resolve = async (): Promise<DesignResource> => current ?? controller.ensureArtifactResource(artifact!, placementId);
  const run = async (work: (value: DesignResource) => Promise<unknown>, success: string): Promise<void> => {
    if (busy) return; setBusy(true); setMessage(rootText.savingResourceState);
    try { await work(await resolve()); setMessage(success); }
    catch (error) { setMessage(error instanceof Error ? errorMessage(error) : rootText.resourceActionDidNotComplete, true); }
    finally { setBusy(false); }
  };
  return h('section', { className: 'design-resource-actions', 'aria-label': rootText.projectResourceActions },
    h('button', { disabled: busy || !!current?.trashedAt, onClick: () => void askText(rootText.resourceName, rootText.name, current?.title ?? artifact?.name ?? '').then(title => title?.trim() ? run(value => controller.mutateResource(value, 'rename', title.trim()), rootText.nameUpdatedFileContentsAndHistoricalReferences) : undefined) }, rootText.rename),
    h('button', { disabled: busy || !!current?.trashedAt, onClick: () => void askText(rootText.createProjectCopy, rootText.name, rootText.copy(current?.title ?? artifact?.name ?? rootText.resource)).then(title => title?.trim() ? run(value => controller.copyResource(value, title.trim()), rootText.createdAProjectCopyWithItsSource) : undefined) }, rootText.createProjectCopy),
    current?.trashedAt
      ? h('button', { disabled: busy, onClick: () => void run(value => controller.mutateResource(value, 'restore'), rootText.restoredTheSameResourceFromTheProject) }, rootText.restoreFromTrash)
      : h('button', { disabled: busy, onClick: () => void run(value => controller.mutateResource(value, 'trash'), rootText.movedToProjectTrashHistoricalTasksAnd) }, rootText.moveToProjectTrash),
    message && h('small', { role: messageRole }, message),
  );
}

/** Visibility changes update the dock's objects, never the addressed round. */
export function syncVisibleDockSelection(controller: DesignCanvasController, areaId: string | undefined, ids: string[], changes: TurnSelectionChanges): void {
  changes.changed(areaId, ids);
  setDockAnchorSelection(controller, areaId, ids);
}

/** Task state and settings only: the dialogue dock is the one place to type an intent or answer (consolidation D5). */
/** `notify`: tells the person how a recovered capture or restore ended (the same words as the first attempt). */
export function TaskPanel({ controller, area, runs, scopeRequest, notify }: { controller: DesignCanvasController; area: CanvasTaskArea; runs: Run[]; scopeRequest?: number; notify?: (text: string) => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const call = (work: Promise<unknown>): void => { void work.catch(error => controller.report(error)); };
  const tasks = projectTasks(runs);
  const actions = runs.flatMap(run => (run.taskActions ?? []).filter(action => action.status === 'open').map(action => ({ run, action })));
  const groups = ['queued', 'running', 'waiting', 'verification', 'ended'] as const;
  const renderedGroups = groups.map(group => {
    const label = rowsText[group], values = tasks.filter(task => taskPanelState(task) === group);
    return values.length > 0 && h('section', { key: label, className: 'design-task-group', 'data-task-group': group },
      h('h3', {}, rootText.taskGroupLabel(label, values.length)),
      ...values.map(task => h('article', { key: task.key, className: `design-task-row is-${task.group}`, 'data-task-status': task.step?.status ?? task.run.phase },
        h('strong', {}, task.title),
        h('span', { className: 'design-task-status' }, rowsText[taskPanelState(task)]),
        task.detail && h('p', {}, task.detail),
        h(TaskDetails, { controller, task }),
        task.run.phase !== 'terminal' && (!task.step || ['running', 'waiting_input', 'unknown'].includes(task.step.status)) && h('button', { disabled: task.run.cancelSummary.requested, onClick: () => call(controller.cancel(task.run.runId)) }, task.run.cancelSummary.requested ? rootText.cancellationRequested : rootText.cancelTask),
      )),
    );
  });
  const rowRecovery = controller.pendingRowSubmission(area.areaId);
  const recoveries = (rowRecovery ? 1 : 0) + controller.pendingNativeCreates(area.areaId).length + controller.pendingDocumentActions(area.areaId).length + controller.pendingParameterPrograms(area.areaId).length;
  const taskContents = [
      rowRecovery && h('div', { className: 'design-task-recovery row-submission-recovery' }, h('span', {}, rowRecovery.intent), h('button', { type: 'button', disabled: state.busy || state.saving, onClick: () => call(controller.retryRowSubmission()) }, rowRecovery.phase === 'register' ? rowsText.restoreRow : rowsText.checkReceipt)),
      ...controller.pendingNativeCreates(area.areaId).map(pending => h('div', { key: `native-create:${pending.request.clientRequestId}`, className: 'design-task-recovery' }, h('span', {}, rootText.createModule(pending.request.title)), h('button', { disabled: state.saving, onClick: () => call(controller.retryNativeCreate(pending.request.clientRequestId)) }, rootText.checkModuleCreation))),
      ...controller.pendingDocumentActions(area.areaId).map(pending => h('div', { key: `document:${pending.request.clientRequestId}`, className: 'design-task-recovery' }, h('span', {}, rootText.pendingDocumentAction(({ new: rootText.newDocument2, open: rootText.openDocument, save_as: rootText.saveDocumentAs, close: rootText.closeDocument, snapshot: rootText.exportSnapshot, open_exact: rootText.openExactModuleVersion, view_capture: rootText.captureRhinoView, view_restore: rootText.restoreRhinoView, tag_objects: rootText.action })[pending.request.action], pending.request.name ?? rootText.originalTarget)), h('button', { disabled: state.saving, onClick: () => call(controller.retryDocumentAction(pending.request.clientRequestId).then(receipt => { if (receipt.action === 'view_capture' || receipt.action === 'view_restore') notify?.(documentActionMessage(receipt)); })) }, rootText.checkDocumentAction))),
      ...controller.pendingParameterPrograms(area.areaId).map(pending => h('div', { key: pending.requestId, className: 'design-task-recovery' }, h('span', {}, pending.title), h('button', { onClick: () => call(controller.retryParameterProgram(pending.requestId)) }, rootText.checkParameterExecution))),


      actions.length > 0 && h('section', { className: 'design-task-actions', 'aria-label': rootText.pendingDecisions }, h('h3', {}, rootText.pendingDecisions2(actions.length)), ...actions.map(({ run, action }) => h(TaskActionView, { key: `${run.runId}:${action.actionId}:${action.revision}`, controller, runId: run.runId, action }))),
      h(ExecutionNoticeList, { controller, runs }),
      ...runs.filter(run => run.phase !== 'terminal').map(run => h(TaskRecovery, { key: `recovery:${run.runId}`, controller, run })),
      ...renderedGroups,
  ];
  return h('aside', { className: 'design-task-panel', 'aria-label': rootText.tasksAndStatus },
    h('div', { className: 'design-task-scroll' },
      h('h2', {}, area.title),
      // The log lives here, opened from the top bar's run status; the canvas has no separate log button (D16 5).
      h('h3', { className: 'design-task-log-heading' }, rowsText.logSection),
      tasks.length + recoveries + actions.length > 0 ? h('details', { className: 'design-task-counts' }, h('summary', {}, rowsText.taskCounts(...groups.map(group => tasks.filter(task => taskPanelState(task) === group).length + (group === 'verification' ? recoveries : 0)) as [number, number, number, number, number])), ...taskContents) : h('p', { className: 'design-task-counts' }, rowsText.taskCounts(0, 0, 0, 0, 0)),
      h(AgentExecutionScope, { key: area.areaId, controller, areaId: area.areaId }),
      h(TaskScope, { controller, areaId: area.areaId, activeRun: runs.some(run => run.phase !== 'terminal'), openRequest: scopeRequest }),
    ),
  );
}

export function ProjectExecutionSettings({ controller, area }: { controller: DesignCanvasController; area: CanvasTaskArea }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const call = (work: Promise<unknown>) => { void work.catch(error => controller.report(error)); };
  return h('details', { className: 'design-task-settings' },
    h('summary', { className: 'toolbar-btn' }, rowsText.settings),
    h('div', { className: 'design-task-settings-content' },
      h('label', {},
        h('span', {}, rowsText.executionPreference),
        h('select', {
          'aria-label': rootText.taskExecutionMode,
          value: executionModeOf(area.draft, projectApprovalSettings(controller).projectApprovalMode()),
          disabled: state.saving,
          onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
            const mode = event.target.value as ExecutionMode;
            call(setExecutionMode(controller, area.areaId, mode));
          }
        }, ...executionModes.map(mode => h('option', { key: mode, value: mode }, executionModeLabels[mode]))),
      ),
      projectApprovalSettings(controller).projectApprovalMode() === 'yolo' && h('p', { role: 'note' }, rootText.yoloIsEnabledForTheEntireProject),
      h('p', {}, rowsText.executionHelp),
      controller.featureEnabled('advisory-sidecar', area.areaId) && controller.integration.intentAdvisor && h('label', { className: 'design-advisor-toggle' },
        h('input', { type: 'checkbox', checked: state.advisorEnabled, onChange: (event: React.ChangeEvent<HTMLInputElement>) => controller.setAdvisorEnabled(event.target.checked) }),
        h('span', {}, rootText.experimentalActionSuggestionsOffByDefault),
      ),
      controller.featureEnabled('advisory-sidecar', area.areaId) && controller.integration.intentAdvisor && h('p', {}, rootText.suggestionsLocateExistingObjectsRunNoActions),
    ),
  );
}

function ExportDrawer({ controller, area, isOpen, onClose, onCopyLink }: {
  controller: DesignCanvasController;
  area: CanvasTaskArea;
  isOpen: boolean;
  onClose: () => void;
  onCopyLink: () => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [message, setMessage] = useState('');
  const files = useMemo(() => {
    const keys = new Set(area.adoptedRefs.map(ref => `${ref.artifactId}@${ref.version}`));
    for (const placement of area.placements) {
      const ref = placement.resourceRef;
      const artifact = ref.kind === 'artifact' ? state.artifacts.find(value => value.artifactId === ref.resourceId && value.version === ref.version) : ref.kind === 'resource' ? controller.artifactForResource(state.resources.find(value => value.resourceId === ref.resourceId)) : undefined;
      if (artifact) keys.add(`${artifact.artifactId}@${artifact.version}`);
    }
    return state.artifacts.filter(artifact => artifact.availability === 'available' && keys.has(`${artifact.artifactId}@${artifact.version}`));
  }, [area, state.artifacts, state.resources]);
  const download = (artifact: Artifact) => {
    setMessage(rootText.preparing(artifact.name));
    downloadArtifactHelper(controller.api, artifact).then(() => setMessage(rootText.downloadStarted(artifact.name)), error => setMessage(error instanceof Error ? errorMessage(error) : rootText.downloadDidNotComplete));
  };
  const exportLayout = () => {
    const blob = new Blob([JSON.stringify({ projectId: state.projectId, boardId: state.boardId, area, exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = `aimo-canvas-${area.title}.json`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
  return h('aside', { className: `design-task-drawer design-export-drawer ${isOpen ? 'is-open' : 'is-closed'}`, 'aria-label': rootText.export, 'aria-hidden': !isOpen, inert: !isOpen },
    h('div', { className: 'design-task-drawer-header' },
      h('span', { className: 'drawer-title' }, rootText.export),
      h('button', { type: 'button', className: 'drawer-close-btn', onClick: onClose, 'aria-label': rootText.closeExportPanel }, h(CloseIcon, { size: 14 })),
    ),
    isOpen && h('div', { className: 'stitch-export-drawer-body' },
      h('section', { className: 'stitch-export-card' },
        h('strong', {}, rootText.taskAreaFiles),
        h('p', { className: 'stitch-export-card-desc' }, rootText.downloadImmutableFileVersionsPlacedInThis),
        files.length ? h('ul', { className: 'stitch-export-files' }, ...files.map(artifact => h('li', { key: `${artifact.artifactId}@${artifact.version}` },
          h('span', { title: artifact.name }, rootText.versionedFile(artifact.name, artifact.version)),
          h('button', { type: 'button', className: 'stitch-export-action-btn', onClick: () => download(artifact) }, rootText.download),
        ))) : h('p', { className: 'stitch-export-empty' }, rootText.noFilesInThisTaskAreaYet),
      ),
      h('section', { className: 'stitch-export-card' },
        h('strong', {}, rootText.rhinoGrasshopperNativeSnapshots),
        h('p', { className: 'stitch-export-card-desc' }, rootText.selectAConnectedLiveDocumentCardAnd),
      ),
      h('section', { className: 'stitch-export-card' },
        h('strong', {}, rootText.canvasStructure),
        h('p', { className: 'stitch-export-card-desc' }, rootText.downloadTheTaskAreaSCardLayout),
        h('button', { type: 'button', className: 'stitch-export-action-btn', onClick: exportLayout }, rootText.downloadJson),
      ),
      h('section', { className: 'stitch-export-card' },
        h('strong', {}, rootText.canvasLink),
        h('p', { className: 'stitch-export-card-desc' }, rootText.openingTheLinkRequiresSignInAnd),
        h('button', { type: 'button', className: 'stitch-export-action-btn', onClick: onCopyLink }, rootText.copyLink),
      ),
      message && h('p', { role: 'status', className: 'stitch-export-status' }, message),
    ),
  );
}

function SelectionPanel({ node, runs, onClose, onCompare, onCopyLink, onFocusAsset, basis }: {
  node: CanvasNode;
  basis?: React.ReactNode;
  runs: Run[];
  onClose: () => void;
  onCompare?: () => void;
  onCopyLink?: () => void;
  onFocusAsset?: (placementId: string, areaId: string) => void;
}) {
  const data = node.data;
  const artifact = data.manage?.artifact;
  const sourceRun = artifact?.sourceRunId ? runs.find(run => run.runId === artifact.sourceRunId) : undefined;
  const [copied, setCopied] = useState(false);
  const copyPrompt = () => {
    if (!sourceRun) return;
    void navigator.clipboard.writeText(sourceRun.frozenInput.intent).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  };
  return h('aside', { className: 'stitch-session-dock nodrag', 'aria-label': rootText.details(data.title) },
    h('header', { className: 'selection-panel-header' },
      h('div', {},
        h('span', { className: `design-kind is-${data.kind}` }, kindLabel[data.kind] ?? data.kind),
        h('strong', { title: data.title }, data.title),
      ),
      h('button', { type: 'button', className: 'drawer-close-btn', onClick: onClose, 'aria-label': rootText.closeDetails }, h(CloseIcon, { size: 14 })),
    ),
    basis,
    artifact && isAnchorArtifact(artifact) && data.manage && h(AnchorSelectionPanel, { controller: data.manage.controller, artifact, onFocus: onFocusAsset }),
    sourceRun && h('section', { className: 'selection-panel-section', 'aria-label': rootText.generationSource },
      h('h3', {}, rootText.generatedFrom),
      h('div', { className: 'stitch-session-user-pill' },
        h('span', { className: 'stitch-user-prompt-text', title: sourceRun.frozenInput.intent }, sourceRun.frozenInput.intent),
        h('button', { type: 'button', className: 'stitch-copy-icon-btn', onClick: copyPrompt, 'aria-label': rootText.copyPrompt, title: copied ? rootText.copied : rootText.copyPrompt }, h(copied ? CheckIcon : CopyIcon, { size: 12 })),
      ),
      sourceRun.taskPlan?.steps?.length ? h('ul', { className: 'stitch-rationale-list' }, ...sourceRun.taskPlan.steps.map(step => h('li', { key: step.stepId, className: `is-${step.status}` }, h('span', { className: `step-status-bullet is-${step.status}`, 'aria-hidden': true }), step.title))) : null,
    ),
    data.details?.length ? h('section', { className: 'selection-panel-section', 'aria-label': rootText.properties }, h('h3', {}, rootText.properties), h('ul', { className: 'selection-panel-details' }, ...data.details.map(detail => h('li', { key: detail }, detail)))) : null,
    data.page && h('nav', { className: 'selection-panel-row', 'aria-label': rootText.pageAndOrientation },
      h('button', { type: 'button', disabled: data.page.current <= 1, onClick: data.page.previous }, rootText.previousPage),
      h('span', {}, rootText.page(data.page.current, data.page.count ? rootText.pageTotal(data.page.count) : '')),
      h('button', { type: 'button', disabled: !!data.page.count && data.page.current >= data.page.count, onClick: data.page.next }, rootText.nextPage),
      h('button', { type: 'button', onClick: data.page.rotate }, rootText.rotate(data.rotation ?? 0)),
    ),
    data.referenceKey && h(ReferenceStatus, { progressKey: data.referenceKey }),
    data.generation,
    data.group && h('div', { className: 'selection-panel-row', role: 'group', 'aria-label': rootText.groupActions },
      h('button', { type: 'button', onClick: data.group.rename }, rootText.renameGroup),
      h('button', { type: 'button', onClick: data.group.ungroup }, rootText.ungroup),
    ),
    (data.useInConversation || data.editDocument || data.confirmOutput) && h('div', { className: 'selection-panel-row' },
      data.useInConversation && h('button', { type: 'button', disabled: data.useInConversation.disabled, onClick: data.useInConversation.action }, data.useInConversation.label),
      data.editDocument && h('button', { type: 'button', disabled: data.editDocument.disabled, onClick: data.editDocument.action }, data.editDocument.label),
      data.confirmOutput && h('button', { type: 'button', disabled: data.confirmOutput.disabled, onClick: data.confirmOutput.action }, data.confirmOutput.label),
    ),
    data.lifecycle,
    data.manage && h(ResourceActions, data.manage),
    // Input is the tick on the card, opening is a double-click; only actions the card itself does not offer stay here.
    (onCompare || onCopyLink) && h('div', { className: 'stitch-session-dock-actions' },
      h('div', { className: 'stitch-dock-btn-row' },
        onCompare && h('button', { type: 'button', className: 'stitch-dock-secondary-btn', onClick: onCompare }, rootText.compareDesignVersions),
        onCopyLink && h('button', { type: 'button', className: 'stitch-dock-secondary-btn', onClick: onCopyLink }, rootText.copyVersionLink),
      ),
    ),
  );
}

/** The marks of a local draft's shown page, as the card draws them. */
const localMarks = (record: LocalDraftRecord): Annotation[] => (record.annotations ?? []).map((mark, index) => localAnnotation(mark, index, record, { artifactId: `local-${record.draftId}`, version: record.revision })).filter(mark => mark.pageId === `page-${record.page}`);

const runGlyph = (run: Run): string => run.phase === 'waiting_input' ? '!' : run.phase !== 'terminal' ? '●' : run.outcome === 'succeeded' ? '✓' : run.outcome === 'failed' ? '✕' : '○';

function StitchAgentManager({ runs, onSelectRun, onOpenLogs }: { runs: Run[]; onSelectRun: (runId: string) => void; onOpenLogs: () => void }) {
  const recent = useMemo(() => [...runs].reverse().slice(0, 6), [runs]);
  return h('section', { className: 'stitch-agent-widget nodrag', 'aria-label': rootText.task },
    h('header', { className: 'stitch-agent-header-row' },
      h('span', { className: 'stitch-agent-header-title' }, rootText.task),
      h('span', { className: 'stitch-agent-header-badge' }, runs.some(run => run.phase !== 'terminal') ? rootText.running : rootText.itemCount(runs.length)),
    ),
    h('ul', { className: 'stitch-agent-checklist' },
      recent.length ? recent.map(run => h('li', { key: run.runId },
        h('button', { type: 'button', className: `stitch-agent-check-row is-${run.phase}`, onClick: () => onSelectRun(run.runId), title: runLabel(run) },
          h('span', { className: `stitch-check-circle is-${run.phase}`, 'aria-hidden': true }, runGlyph(run)),
          h('span', { className: 'stitch-check-label' }, run.frozenInput.intent || runLabel(run)),
        ),
      )) : h('li', { className: 'stitch-agent-empty-row' }, rowsText.noTurnsYet),
    ),
    h('button', { type: 'button', className: 'stitch-agent-log-bar', onClick: onOpenLogs }, rootText.allTasksAndRecords),
  );
}

async function downloadArtifactHelper(api: ApiClient, artifact: Artifact): Promise<void> {
  const ticket = await api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'download' } });
  const link = document.createElement('a');
  link.href = safeTicketUrl(ticket.downloadUrl);
  link.download = artifact.name;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * The composition gate's suggested representation for one exact card version, from the turn that produced it. It is the
 * card's default until a person chose (a saved model view, a newer version, or a person's anchor head); never stored.
 */
function representationSuggestion(controller: DesignCanvasController, run: Run | undefined, artifact: Artifact | undefined, placement: CanvasPlacement | undefined, anchor: AnchorV1 | undefined): ProjectionView | undefined {
  if (!run || !artifact) return undefined;
  return suggestedRepresentation(rowComposition(run, controller.messagesFor(run)), artifact, { ...(anchor ? { anchorId: anchor.anchorId } : {}), overridden: representationOverridden(artifact, controller.state.artifacts, { modelView: placement?.modelView, ...(anchor ? { anchor } : {}) }) });
}

export function Workspace({ controller }: { controller: DesignCanvasController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const area = controller.active;
  const ifc = useIfcSuggestions(controller, area?.areaId);
  const [captureInfoOpen, setCaptureInfoOpen] = useState<string>();
  const [ifcOpen, setIfcOpen] = useState<{ id: string; serial: number }>();
  const frozen = !!(controller.conversationFor()?.frozen || controller.conversationFor()?.unavailable);
  const [basisDirection, setBasisDirection] = useState<string>(), [basisDirectionDraft, setBasisDirectionDraft] = useState('');
  const verification = useDesignVerification(controller, basisDirection);
  const [basisTargets, setBasisTargets] = useState<string[]>();
  const [designEvidence, setDesignEvidence] = useState<string>();
  const [focusedCriterion, setFocusedCriterion] = useState<string>();
  const workflowsEnabled = controller.featureEnabled('design-workflows');
  const experienceEnabled = controller.featureEnabled('experience-memory');
  const generationEnabled = controller.featureEnabled('hybrid-modeling');
  const [trashView, setTrashView] = useState(false), [selections, setSelections] = useState<Record<string, string[] | undefined>>({}), [previews, setPreviews] = useState<Record<string, string>>({}), [pageCounts, setPageCounts] = useState<Record<string, number>>({});
  const [path, setPath] = useState<Array<{ id: string; instanceId: string; title: string; view: CanvasFlowView }>>([]);
  const navigationEpoch = useRef(0);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [linkFocus, setLinkFocus] = useState<LinkFocusRequest>();
  const [linkedModule, setLinkedModule] = useState<{ moduleId: string; version: number }>();
  const [nodePositions, setNodePositions] = useState<Record<string, { x: number; y: number }>>({});
  /** Display-only sizes (card-size.ts): measured content heights of fitting cards, and boxes of cards being resized. */
  const [fitHeights, setFitHeights] = useState<Record<string, number>>({}), [resizeBoxes, setResizeBoxes] = useState<Record<string, ResizeBox>>({});
  const dragging = useRef(false);
  const dragViewport = useRef<CanvasTaskArea['viewport'] | undefined>(undefined);
  const groupDragKeys = useRef<string[]>([]);
  const [arranging, setArranging] = useState(false);
  const [markingNode, setMarkingNode] = useState<string>();
  const moveStart = useRef<{ x: number; y: number; zoom: number } | undefined>(undefined);
  const principalId = controller.api.session?.principal.principalId;
  // Canvas tool rail (11.9): the chosen lasting tool is remembered per user; one-shot tools return to Select.
  const [chosenTool, setChosenTool] = useState<CanvasTool>(() => storedTool(principalId));
  const [sketching, setSketching] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const captureInFlight = useRef(false);
  // pen / shape settings (remembered per user), and the mark just drawn, which the corner panel offers to name.
  const [drawingSettings, setDrawingSettings] = useState<DrawingSettings>(() => storedDrawing(principalId));
  // Space, the pan key, outside text fields: a drag anywhere then pans, on cards too.
  const [spacePan, setSpacePan] = useState(false);
  useEffect(() => {
    const typing = (target: EventTarget | null) => !!(target as Element | null)?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
    const down = (event: KeyboardEvent) => { if (event.code === 'Space' && !event.repeat && !typing(event.target)) setSpacePan(true); };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpacePan(false); };
    const reset = () => setSpacePan(false);
    window.addEventListener('keydown', down, true); window.addEventListener('keyup', up, true); window.addEventListener('blur', reset);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); window.removeEventListener('blur', reset); };
  }, []);
  const [lastMark, setLastMark] = useState<{ areaId: string; annotationId: string; draftId?: string }>();
  const [noteDraft, setNoteDraft] = useState<{ x: number; y: number }>();
  const menuOpener = useRef<(nodeId: string, x: number, y: number) => void>(() => undefined);
  // The minimap follows the stored choice; without one it shows on canvases of up to 100 cards.
  const [minimapChoice, setMinimapChoice] = useState<boolean | undefined>(storedMinimap);
  const [relationKind, setRelationKind] = useState<'data_binding' | 'depends_on' | 'references' | 'navigates_to' | 'contains'>('data_binding');
  const [visibleRelations, setVisibleRelations] = useState<DesignRelationKind[]>(relationKinds);
  const call = (work: Promise<unknown>): void => { void work.catch(error => controller.report(error)); };
  const openWorkflow = async (id: string, instanceId: string, version?: number, instanceTitle?: string): Promise<void> => {
    if (!controller.featureEnabled('design-workflows')) return;
    const epoch = ++navigationEpoch.current, areaId = controller.active?.areaId;
    const view = await controller.workflow(id, version);
    if (epoch === navigationEpoch.current && areaId === controller.active?.areaId) setPath(previous => [...previous, { id, instanceId, title: instanceTitle ? `${instanceTitle} · ${view.workflow.title}` : view.workflow.title, view }]);
  };
  useEffect(() => { void controller.load(); return () => controller.dispose(); }, [controller]);
  const activeRun = useMemo(() => activeRunOf(area, state.runs), [area, state.runs]);
  /** The dock follows one thread; its busy state is that thread's alone. */
  const threadRun = useMemo(() => area ? controller.selectedRunOf(area.areaId) : undefined, [area, state.runs, state.scopeEpoch]);
  const decisions = useMemo(() => openDecisions(area, state.runs), [area, state.runs]);
  const [viewMode, setViewMode] = useState<StageViewMode>(storedViewMode);
  const cardView = effectiveViewMode(viewMode, area ? state.runs.filter(run => area.runRefs.includes(run.runId)) : [], currentVerificationReady(verification.view) ? 'ready' : 'unresolved');
  /** The turn the dock addresses: the person's explicit pointer, so it is the default focus and never folds away. */
  const dockRun = threadRun ?? activeRun;
  /** Turns and anchors opened in this session from a fold or the satisfied list; derived, never written. */
  const [attentionOpened, setAttentionOpened] = useState<ReadonlySet<string>>(() => new Set());
  const openAttention = (ids: readonly string[]) => setAttentionOpened(previous => ids.every(id => previous.has(id)) ? previous : new Set([...previous, ...ids]));
  useEffect(() => { setAttentionOpened(new Set()); }, [area?.areaId]);
  const zoomTier = useRef<ZoomLevel>('detail'), flowSurface = useRef<HTMLElement>(null);
  // Legibility classes (aimo-legible-zoom D5): set directly by SemanticZoom, repeated here so a re-render keeps them.
  const legible = useRef<ReadonlySet<string>>(surfaceClasses(1));
  // Static width-bucket classes on nodes (D5); cached per node so unchanged nodes keep their identity for React Flow.
  const classedNodes = useRef(new WeakMap<CanvasNode, { className: string; node: CanvasNode }>()).current;
  const [focusCard, setFocusCard] = useState<string>();
  const [rowTextFocus, setRowTextFocus] = useState<{ runId: string; text: string }>();
  const [exactOpen, setExactOpen] = useState<{ moduleId: string; version: number; title: string }>();
  // A pending link keeps one relation id for its whole edit, so a retried save never creates a second link.
  const [pendingLink, setPendingLink] = useState<{ source: string; target: string; relationId: string; suggesting?: boolean }>();
  const [suggestions, setSuggestions] = useState<Record<string, DesignRelationPurposeGateResult>>({});
  const [linkSource, setLinkSource] = useState<string>();
  type LinkEditorState = { relationId?: string; x: number; y: number; revision?: number; sourceVersion?: string; targetVersion?: string };
  const [linkEditor, setLinkEditor] = useState<LinkEditorState>();
  const linkEditorOpener = useRef<(value: { relationId: string; x: number; y: number }) => void>(() => undefined);
  /** Opening an editor captures what the person reviews: the link's revision and both cards' versions. */
  linkEditorOpener.current = ({ relationId, x, y }) => {
    const relation = state.graphRelations.find(value => value.relationId === relationId); if (!relation) return;
    const version = (resourceId: string) => state.resources.find(value => value.resourceId === resourceId)?.contentVersion;
    const sourceVersion = version(relation.sourceResourceId), targetVersion = version(relation.targetResourceId);
    setLinkEditor({ relationId, x, y, revision: relation.revision, ...(sourceVersion ? { sourceVersion } : {}), ...(targetVersion ? { targetVersion } : {}) });
  };
  // Every thread of the area streams its own events: the one the dock follows and the most recent others, bounded.
  const followedThread = area ? controller.threadOf(area.areaId) : undefined;
  const watchedThreads = [...new Set([...(followedThread ? [followedThread] : []), ...[...(area?.discussionRefs ?? [])].reverse()])].slice(0, MAX_WATCHED_THREADS).sort().join(' ');
  const [streaming, setStreaming] = useState(false);
  useEffect(() => {
    setStreaming(false);
    const ids = watchedThreads ? watchedThreads.split(' ') : []; if (!ids.length) return;
    const abort = new AbortController(), live = new Map<string, boolean>();
    // Polling slows down only while every watched stream is live.
    for (const id of ids) void controller.watchConversation(id, abort.signal, value => { live.set(id, value); setStreaming(ids.every(key => live.get(key))); });
    return () => abort.abort();
  }, [controller, watchedThreads]);
  useEffect(() => {
    // Discovery is live on the device, so re-reading targets is how a host started after the last discovery appears.
    const refresh = () => { if (!document.hidden) void controller.refreshDocuments().catch(() => undefined); };
    refresh(); const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [controller]);
  // Polling reads the runs through a ref, so a refresh that changes them does not restart the timer.
  const latestRuns = useRef(state.runs); latestRuns.current = state.runs;
  const hasRunningTask = state.runs.some(r => r.phase === 'running' || r.phase === 'accepted' || r.phase === 'cancelling');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const running = latestRuns.current.some(r => r.phase === 'running' || r.phase === 'accepted' || r.phase === 'cancelling');
      // The stream carries run changes; polling still picks up area edits made elsewhere.
      timer = setTimeout(() => { if (!document.hidden) call(controller.refreshRuns()); schedule(); }, streaming || !running ? 4000 : 1200);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [controller, streaming, hasRunningTask]);
  // The dock follows its question across revisions and closes only when the question is gone.
  useEffect(() => {
    const answering = state.answering; if (!answering) return;
    const current = decisions.find(value => value.run.runId === answering.runId && value.action.actionId === answering.action.actionId);
    if (!current || !current.action.questions.some(question => question.kind === 'text' && question.questionId === answering.questionId)) controller.clearAnswering();
    else if (current.action.revision !== answering.action.revision) controller.answerInDock(current.run.runId, current.action, answering.contextLabel);
  }, [decisions, state.answering]);
  useEffect(() => { navigationEpoch.current++; setPath([]); setNodePositions({}); setFitHeights({}); setResizeBoxes({}); }, [area?.areaId]);
  // Canvas 11.8: availability and the project's 3D generation jobs (the menu entry stays hidden until it reports available).
  // The service places finished results; the canvas polls while work is pending and on returning to the tab.
  const generations = modelGenerationStore(controller);
  useEffect(() => { void generations.load(); return generations.attach(); }, [generations]);
  const generationEpoch = useSyncExternalStore(generations.subscribe, generations.version, generations.version);
  // The confirm popover before a paid generation (gate choice, tier override, credits), anchored where the menu was.
  const [generationOptions, setGenerationOptions] = useState<GenerationOptionsRequest & { x: number; y: number }>();
  const previewPending = useRef(new Set<string>());
  const previewReady = useRef(new Set<string>());
  const previewMounted = useRef(true);
  useEffect(() => { previewMounted.current = true; return () => { previewMounted.current = false; }; }, []);
  useEffect(() => {
    for (const key of previewReady.current) if (key.startsWith('local:')) previewReady.current.delete(key);
    setPreviews(values => Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith('local:'))));
    setPageCounts(values => Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith('local:'))));
  }, [state.localPreviewEpoch]);
  const loadPreview = (artifact: Artifact, page: number): void => {
    const artifactKey = `${artifact.artifactId}@${artifact.version}`, key = `${artifactKey}#page-${page}`;
    if (previewReady.current.has(key) || previews[key] || previewPending.current.has(key)) return;
    previewPending.current.add(key);
    void controller.api.request<{ downloadUrl: string }>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } })
      .then(async ticket => artifact.kind === 'pdf' ? renderPdfPage(artifactKey, safeTicketUrl(ticket.downloadUrl), page) : { url: safeTicketUrl(ticket.downloadUrl), pageCount: 1 })
      .then(result => { if (previewMounted.current) { previewReady.current.add(key); setPreviews(values => ({ ...values, [key]: result.url })); setPageCounts(values => ({ ...values, [artifactKey]: result.pageCount })); } })
      .catch(() => {})
      .finally(() => previewPending.current.delete(key));
  };
  const loadLocalPreview = (draftId: string, revision: number, page: number): void => {
    const key = `local:${draftId}:${revision}:page-${page}`;
    if (previewReady.current.has(key) || previews[key] || previewPending.current.has(key)) return;
    previewPending.current.add(key);
    void controller.localPreview(draftId).then(result => { if (result && previewMounted.current && controller.localDraft(draftId)) { previewReady.current.add(key); setPreviews(values => ({ ...values, [key]: result.url })); setPageCounts(values => ({ ...values, [`local:${draftId}:${revision}`]: result.pageCount })); } }).catch(() => {}).finally(() => previewPending.current.delete(key));
  };
  useEffect(() => { if (!workflowsEnabled) { navigationEpoch.current++; setPath([]); setLinkedModule(undefined); } }, [workflowsEnabled]);
  useEffect(() => { setContextMenu(null); if (frozen) { controller.showDevices(false); setSketching(false); setNoteDraft(undefined); setMarkingNode(undefined); setExactOpen(undefined); setLinkEditor(undefined); } }, [frozen, workflowsEnabled, generationEnabled]);
  const workflow = workflowsEnabled ? path.at(-1)?.view : undefined;
  const areaOverview = area && !workflow ? controller.areaOverview(area.areaId) : undefined;
  const areaCollapsed = !!area && controller.areaCollapsed(area.areaId);
  const tool = frozen ? 'select' : effectiveTool(chosenTool, !!workflow);
  const address = workflow ? { workflowId: workflow.workflow.workflowId, ...(workflow.publishedVersion !== undefined ? { version: workflow.publishedVersion } : {}), instancePath: path.map(entry => entry.instanceId) as [string, ...string[]] } : undefined;
  const viewKey = address ? workflowViewKey(address) : 'root';
  const selectionKey = JSON.stringify([area?.areaId, viewKey]);
  const groupLayoutKey = JSON.stringify([controller.api.session?.principal.principalId, state.projectId, area?.areaId, viewKey]);
  const [groupLayoutEpoch, setGroupLayoutEpoch] = useState(0);
  // Local drafts of this area as grouping sees them; their group membership is kept on this browser only.
  // A draft whose box is gone (removed here, by undo or elsewhere) is drawn on the canvas where the box last held it,
  // and rejoins the box if it comes back; nothing is written until the user moves or regroups it.
  const localMembers: LocalMember[] = useMemo(() => workflow ? [] : state.localDrafts.filter(record => record.areaId === area?.areaId && !record.promoted).map(record => {
    const boxed = !!record.groupPlacementId && !!area?.placements.some(placement => placement.placementId === record.groupPlacementId && isGroupPlacement(placement));
    const position = boxed || !record.groupPlacementId ? record.position : { x: (record.groupOrigin?.x ?? 0) + record.position.x, y: (record.groupOrigin?.y ?? 0) + record.position.y };
    return { id: `local-${record.draftId}`, draftId: record.draftId, ...(boxed ? { groupPlacementId: record.groupPlacementId!, ...(record.groupOrigin ? { groupOrigin: record.groupOrigin } : {}) } : {}), position, width: record.width, height: record.height };
  }), [workflow, area?.areaId, area?.placements, state.localDrafts]);
  /** Local drafts drawn inside a group box that is on the canvas, by card id. */
  const localParents = useMemo(() => new Map(localMembers.flatMap(local => local.groupPlacementId ? [[local.id, local.groupPlacementId] as const] : [])), [localMembers]);
  /** Local drafts anywhere inside a group box, nested boxes included. */
  const localsWithin = (groupId: string): LocalMember[] => {
    const byId = new Map((area?.placements ?? []).map(value => [value.placementId, value]));
    const inside = (id: string | undefined, depth = 0): boolean => !!id && depth <= byId.size && (id === groupId || inside(byId.get(id)?.parentPlacementId, depth + 1));
    return localMembers.filter(local => inside(local.groupPlacementId));
  };
  const localCards = useMemo(() => [...localParents].map(([id, parentId]) => ({ id, parentId })), [localParents]);
  // Cards chosen in this view, in the order they were chosen; a single one is also `selected`.
  const turnSelection = useRef(new TurnSelectionChanges());
  const foldedRows = area && !workflow ? controller.foldedRows(area.areaId) : [];
  const hiddenSelection = workflow ? new Map((area?.workflowLayouts?.find(value => workflowViewKey(value) === viewKey)?.groups ?? []).filter(group => workflowGroupCollapsed(groupLayoutKey, group.groupId)).flatMap(group => group.instanceIds.map(id => [id, group.groupId] as const))) : collapsedOwners(area?.placements ?? [], localCards);
  const rawSelectedIds = selections[selectionKey] ?? noSelection;
  const visibleSelectedIds = rawSelectedIds.filter(id => !hiddenSelection.has(id) && !foldedRows.some(row => row.members.includes(id) || id.startsWith(`row-slot:${row.run.runId}:`)));
  const selectedIds = visibleSelectedIds.length === rawSelectedIds.length ? rawSelectedIds : visibleSelectedIds;
  const selected = selectedIds.length === 1 ? selectedIds[0] : undefined;
  const setSelected = (id: string | undefined): void => setSelections(previous => ({ ...previous, [selectionKey]: id ? [id] : [] }));
  // Filter immediately for shortcuts; persist the cleaned selection without changing the receipt's round.
  useEffect(() => {
    if (selectedIds === rawSelectedIds) return;
    setSelections(previous => ({ ...previous, [selectionKey]: selectedIds }));
    syncVisibleDockSelection(controller, area?.areaId, selectedIds, turnSelection.current);
  }, [rawSelectedIds, selectedIds, selectionKey]);
  const followedSelection = useRef<string | undefined>(undefined);
  useEffect(() => {
    const followed = state.followedTurn;
    if (!followed || followed.areaId !== area?.areaId || followedSelection.current === followed.requestId) return;
    const task = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === followed.runId);
    if (!task) return;
    followedSelection.current = followed.requestId; setSelected(task.placementId); setDockAnchorSelection(controller, area.areaId, [task.placementId]);
  }, [state.followedTurn, area?.areaId, area?.placements]);
  useEffect(() => { dragging.current = false; dragViewport.current = undefined; }, [area?.areaId, viewKey]);
  const restoredResourceLink = useRef<string | undefined>(undefined);
  const [resourceLocation, setResourceLocation] = useState(() => location.href);
  const observedLocation = useRef(location.href);
  const [locationVisit, setLocationVisit] = useState(0);
  useEffect(() => {
    const changed = (event: Event) => { if (observedLocation.current === location.href && event.type === 'hashchange') return; setLocationVisit(value => value + 1); observedLocation.current = location.href; setLinkFocus(undefined); navigationEpoch.current++; restoredResourceLink.current = undefined; setResourceLocation(location.href); };
    window.addEventListener('popstate', changed); window.addEventListener('hashchange', changed);
    return () => { window.removeEventListener('popstate', changed); window.removeEventListener('hashchange', changed); };
  }, []);
  useEffect(() => {
    if (state.busy || !area || restoredResourceLink.current === resourceLocation) return;
    let link;
    try { link = readCanvasResourceUrl(resourceLocation); } catch (error) { restoredResourceLink.current = resourceLocation; controller.report(error); return; }
    if (!link) { restoredResourceLink.current = resourceLocation; setLinkedModule(undefined); setPath([]); return; }
    if (link.projectId !== state.projectId) return;
    if (!workflowsEnabled && ['workflow', 'module'].includes(link.resourceKind ?? '')) { restoredResourceLink.current = resourceLocation; return; }
    if (link.resourceKind === 'module') {
      restoredResourceLink.current = resourceLocation; const epoch = ++navigationEpoch.current;
      call(controller.api.request<DesignResolvedResourceLink>('resolveDesignResourceLink', { body: link }).then(resolved => {
        if (epoch !== navigationEpoch.current) return;
        if (resolved.kind !== 'module' || resolved.version === undefined) throw new Error(rootText.theModuleLinkNeedsAnExactVersion);
        setLinkedModule({ moduleId: resolved.resourceId, version: resolved.version });
      }).catch(error => { if (epoch === navigationEpoch.current) throw error; }));
      return;
    }
    setLinkedModule(undefined);
    if (link.resourceKind === 'artifact' || link.resourceKind === 'resource') {
      restoredResourceLink.current = resourceLocation;
      const epoch = ++navigationEpoch.current;
      call(controller.api.request<DesignResolvedResourceLink>('resolveDesignResourceLink', { body: link }).then(async resolved => {
        if (epoch !== navigationEpoch.current) return;
        const matches = controller.state.areas.flatMap(candidate => candidate.placements.filter(placement => {
          const ref = placement.resourceRef;
          if (resolved.kind === 'resource') return ref.kind === 'resource' && ref.resourceId === resolved.resourceId;
          if (ref.kind === 'artifact') return ref.resourceId === resolved.resourceId && ref.version === resolved.version;
          const resource = ref.kind === 'resource' ? controller.state.resources.find(value => value.resourceId === ref.resourceId) : undefined;
          return resource?.artifactRef?.artifactId === resolved.resourceId && resource.artifactRef.version === resolved.version;
        }).map(placement => ({ area: candidate, placement })));
        const hint = new URL(resourceLocation).searchParams.get('canvasPlacement');
        let destination = matches.find(value => value.placement.placementId === hint);
        if (!destination && matches.length === 1) destination = matches[0];
        if (!destination && matches.length > 1) throw new Error(rootText.thisFileAppearsInSeveralPlacesChoose);
        if (destination && destination.area.areaId !== area.areaId) { restoredResourceLink.current = undefined; controller.selectArea(destination.area.areaId); return; }
        if (!destination) {
          if (resolved.kind === 'artifact' && resolved.version !== undefined) await controller.addArtifact({ artifactId: resolved.resourceId, version: resolved.version });
          else {
            const resource = controller.state.resources.find(value => value.resourceId === resolved.resourceId);
            if (!resource) throw new Error(rootText.thisFileIsNoLongerAvailable);
            await controller.addResource(resource);
          }
          if (epoch !== navigationEpoch.current) return;
          const placement = controller.active?.placements.find(value => resolved.kind === 'artifact' ? value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === resolved.resourceId && value.resourceRef.version === resolved.version : value.resourceRef.kind === 'resource' && value.resourceRef.resourceId === resolved.resourceId); if (!placement) return;
          destination = { area: controller.active!, placement };
        }
        setPath([]); setSelections(previous => ({ ...previous, [JSON.stringify([area.areaId, 'root'])]: [destination!.placement.placementId] }));
        setLinkFocus({ scope: JSON.stringify([area.areaId, 'root']), nodeId: destination.placement.placementId, epoch });
      }).catch(error => { if (epoch === navigationEpoch.current) throw error; }));
      return;
    }
    if (link.resourceKind !== 'workflow') { restoredResourceLink.current = resourceLocation; controller.report(new Error(rootText.canvasNavigationIsNotAvailableForThis)); return; }
    const hint = new URL(resourceLocation).searchParams.get('canvasRoot');
    const owner = hint ? state.areas.find(candidate => candidate.placements.some(placement => placement.placementId === hint && placement.resourceRef.kind === 'workflow' && placement.resourceRef.resourceId === link.resourceId)) : undefined;
    if (owner && owner.areaId !== area.areaId) { controller.selectArea(owner.areaId); return; }
    restoredResourceLink.current = resourceLocation;
    const epoch = ++navigationEpoch.current;
    call(resolveCanvasWorkflowLink({ resolve: value => controller.api.request('resolveDesignResourceLink', { body: value }), workflow: (id, version) => controller.workflow(id, version) }, link, owner ? hint! : `link:${link.resourceId}`, new URL(resourceLocation).searchParams.get('canvasEnter') === '1').then(result => {
      if (epoch !== navigationEpoch.current) return;
      setPath(result.path);
      const last = result.path.at(-1)!;
      const key = JSON.stringify([area.areaId, workflowViewKey({ workflowId: last.id, ...(last.view.publishedVersion !== undefined ? { version: last.view.publishedVersion } : {}), instancePath: result.path.map(entry => entry.instanceId) as [string, ...string[]] })]);
      setSelections(previous => ({ ...previous, [key]: result.selected ? [result.selected] : [] }));
      if (result.selected) setLinkFocus({ scope: key, nodeId: result.selected, epoch });
    }).catch(error => { if (epoch === navigationEpoch.current) throw error; }));
  }, [state.busy, area?.areaId, state.projectId, resourceLocation, locationVisit]);
  const searchProjectWorkflows = (query: string, signal: AbortSignal) => searchWorkflowHierarchy(workflowsEnabled ? projectWorkflowRoots(state) : [], query, (id, version) => controller.workflow(id, version), { signal });
  const openSearchMatch = (match: WorkflowSearchMatch) => { history.pushState(null, '', workflowMatchUrl(location.href, state, match)); window.dispatchEvent(new PopStateEvent('popstate')); };
  const workflowLink = (): string | undefined => {
    const root = path[0]; if (!root) return undefined;
    const link = { projectId: state.projectId, boardId: state.boardId, resourceKind: 'workflow' as const, resourceId: root.id, ...(root.view.publishedVersion !== undefined ? { version: root.view.publishedVersion } : {}), instancePath: [...path.slice(1).map(entry => entry.instanceId), ...(selected ? [selected] : [])] };
    const url = new URL(canvasResourceUrl(location.href, link)); url.searchParams.set('canvasRoot', root.instanceId);
    url.searchParams.delete('canvasEnter'); if (!selected && path.length > 1) url.searchParams.set('canvasEnter', '1');
    return url.href;
  };
  const layout = area?.workflowLayouts?.find(value => workflowViewKey(value) === viewKey);
  const layoutPositions = useMemo(() => new Map(layout?.nodes.map(node => [node.instanceId, node.position])), [layout]);
  const positionKey = (instanceId: string): string => JSON.stringify([viewKey, instanceId]);
  // Each run's results, keyed by its task card; output links and the card's results chip read from it.
  const taskOutputs = useMemo(() => new Map((workflow ? [] : projectTaskOutputs(area?.placements ?? [], state.runs, state.resources)).map(entry => [entry.taskPlacementId, entry])), [workflow, area?.placements, state.runs, state.resources]);
  const sourceOpener = useRef<(runId: string) => void>(() => undefined);
  /** A stale anchor's reason line: unfold the replacing turn, then focus it with its log open. */
  const staleRunOpener = useRef<(runId: string) => void>(() => undefined);
  const resultSource = (run: Run, artifact?: Artifact) => {
    const source = area && sourceChip(run, artifact, area);
    return source ? h(ResultSourceChip, { source, onOpen: () => sourceOpener.current(source.runId) }) : undefined;
  };
  const outputsOpener = useRef<(entry: TaskOutputs) => void>(() => undefined);
  const latestOutputs = useRef(taskOutputs); latestOutputs.current = taskOutputs;
  const compareOp = useRef<(group: NonNullable<ReturnType<typeof rowComposition>>['compare'][number]) => void>(() => undefined);
  /**
   * What a double-click opened in place (a group, a folded card): it stays open until a click on the canvas outside
   * it, which folds it again. Each entry folds its own thing; opening it any other way (▾) does not register it.
   */
  const unfolded = useRef(new Map<string, () => void>());
  const doubleClickOpen = (id: string, wasClosed: boolean, toggle: () => void, fold: () => void): void => {
    toggle();
    if (wasClosed) unfolded.current.set(id, fold); else unfolded.current.delete(id);
  };
  /** Whether a clicked card is the opened thing or inside it (a group member, at any depth). */
  const insideOpened = (target: string, opened: string): boolean => {
    if (target === opened) return true;
    const workflowMembers = opened.startsWith(WORKFLOW_GROUP_PREFIX) ? layout?.groups?.find(group => WORKFLOW_GROUP_PREFIX + group.groupId === opened)?.instanceIds : undefined;
    if (workflowMembers) return workflowMembers.includes(target);
    const byId = new Map((area?.placements ?? []).map(value => [value.placementId, value]));
    for (let parent = byId.get(target)?.parentPlacementId ?? localParents.get(target), depth = 0; parent && depth <= byId.size; parent = byId.get(parent)?.parentPlacementId, depth++) if (parent === opened) return true;
    return false;
  };
  /** Whether a canvas point (flow coordinates) lies inside an opened thing's drawn box: its own background counts as inside. */
  const insideBox = (id: string, point: { x: number; y: number } | undefined): boolean => {
    const node = point && flowRef.current?.getInternalNode(id); if (!node) return false;
    const { x, y } = node.internals.positionAbsolute, width = node.measured.width ?? node.width ?? 0, height = node.measured.height ?? node.height ?? 0;
    return point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
  };
  /** A click on the canvas folds what double-clicks opened, except the thing clicked in (a member, or its own background). */
  const foldOutside = (target?: string, point?: { x: number; y: number }): void => {
    for (const [id, fold] of [...unfolded.current]) { if ((target && insideOpened(target, id)) || insideBox(id, point)) continue; unfolded.current.delete(id); fold(); }
  };
  // What was opened belongs to the task area and layer it was opened in.
  useEffect(() => { unfolded.current.clear(); }, [area?.areaId, viewKey]);
  const foldPlacement = (placementId: string): void => { if (area) call(controller.edit(area.areaId, current => ({ ...current, placements: current.placements.map(value => value.placementId === placementId ? { ...value, collapsed: true } : value) }))); };
  // Group actions are read through a ref so memoized card data never holds a stale area.
  const groupOps = useRef<{ rename(id: string): void; ungroup(id: string): void }>({ rename: () => undefined, ungroup: () => undefined });
  /** A group box: only its title bar drags; members are drawn above it. */
  const groupNode = (id: string, title: string, box: { x: number; y: number; width: number; height: number }, members: number, extra: { parentId?: string; locked?: boolean; remove?: () => void; summary?: Omit<GroupControls, 'members' | 'rename' | 'ungroup'> } = {}): CanvasNode => ({
    id, type: 'group-box', position: { x: box.x, y: box.y }, handles: id.startsWith(WORKFLOW_GROUP_PREFIX) ? intentHandleBoxes(box.width, box.height).flatMap(handle => [handle, { ...handle, type: 'target' as const }]) : intentHandleBoxes(box.width, box.height), ...(extra.parentId ? { parentId: extra.parentId } : {}), draggable: !extra.locked, dragHandle: '.design-group-title, .design-group-deck', zIndex: extra.summary?.collapsed ? 0 : -1,
    width: box.width, height: box.height, measured: { width: box.width, height: box.height }, style: { width: box.width, height: box.height },
    data: { title, author: area ? controller.arrangementAuthor(area.areaId, id) : 'human', kind: 'group', intentHandles: !id.startsWith(WORKFLOW_GROUP_PREFIX), details: [rootText.cardCount(members)], reference: () => referenceOp.current(id), ...(area ? { inputToggle: groupInput(area.areaId, id) } : {}), group: { ...extra.summary, members, rename: () => groupOps.current.rename(id), ungroup: () => groupOps.current.ungroup(id) }, ...(extra.remove ? { remove: extra.remove } : {}), onOpenContextMenu: (x: number, y: number) => menuOpener.current(id, x, y) },
  });
  const referenceOp = useRef<(id: string) => void>(() => undefined);
  /** Saves a stroke drawn on a card (pen / shape) and offers its note in the corner panel; failures are reported, not thrown. */
  const strokeOp = useRef<(id: string, points: Point2D[], style: DrawStyle, target?: MarkTarget) => Promise<void>>(async () => undefined);
  /** Strokes in the order they were drawn; the note panel follows the last one drawn, whichever save finishes last. */
  const strokeCount = useRef(0);
  const unreferenceGroupOp = useRef<(id: string) => void>(() => undefined);
  /** Whether a card is an input: its version is referenced, it is the task input, or it is in through a loose reference group. */
  const isInput = (current: CanvasTaskArea, id: string): boolean => current.draft.references.some(value => value.cardId === id) || current.draft.taskInput?.placementId === id || controller.referenceGroups(current.areaId).some(value => value.loose && value.groupId === id);
  /** The placed cards inside a group box, nested boxes included (the boxes themselves are no input). */
  const groupCardsOf = (current: CanvasTaskArea | undefined, id: string): CanvasPlacement[] => current ? groupMembers(current.placements, id).filter(value => !isGroupPlacement(value)) : [];
  // A group is ticked when it is an input as a group, or when every card in it is one (say its local drafts were synchronized since).
  const groupInput = (areaId: string, id: string): InputToggle => {
    const current = controller.state.areas.find(value => value.areaId === areaId), cards = groupCardsOf(current, id);
    const checked = controller.referenceGroups(areaId).some(value => value.groupId === id && !value.loose) || !!current && cards.length > 0 && cards.every(card => isInput(current, card.placementId));
    return { checked, label: checked ? rowsText.removeRef : rowsText.useReference, toggle: () => { if (checked) unreferenceGroupOp.current(id); else referenceOp.current(id); } };
  };
  /** The tick on a card: on adds it to this run's input (as the menu's Use as input does), off takes it out. */
  // A card without a version of its own (a device path, a task) is an input through a loose reference group.
  const cardInput = (id: string, referenced: boolean, label: string | undefined): InputToggle | undefined => referenced || !!area && controller.referenceGroups(area.areaId).some(value => value.loose && value.groupId === id)
    ? { checked: true, label: rowsText.removeRef, toggle: () => { if (area) call(controller.unreference(id, area.areaId)); } }
    : label ? { checked: false, label, toggle: () => referenceOp.current(id) } : undefined;
  const coverOf = (node: CanvasNode | undefined) => node ? { title: node.data.title, kindText: node.data.kindText ?? kindLabel[node.data.kind], preview: node.data.preview, requestPreview: node.data.requestPreview, body: node.data.body, rotation: node.data.rotation } : undefined;
  /** Workflow-view groups are drawn behind their member nodes; membership is presentation only. */
  const withWorkflowGroups = (cards: CanvasNode[]): CanvasNode[] => {
    const groups = layout?.groups ?? []; if (!groups.length) return cards;
    const shown = new Map(cards.map(card => [card.id, { ...card.position, width: card.width ?? 320, height: card.height ?? 210 }]));
    const hidden = new Set<string>();
    const boxes = groups.flatMap(group => {
      const box = workflowGroupBox(group, shown); if (!box) return [];
      const collapsed = workflowGroupCollapsed(groupLayoutKey, group.groupId), members = group.instanceIds.flatMap(id => cards.find(card => card.id === id) ?? []), stack = groupStackLayout(members.map(card => ({ width: card.width ?? 320, height: card.height ?? 210 })));
      if (collapsed) for (const id of group.instanceIds) hidden.add(id);
      return [groupNode(WORKFLOW_GROUP_PREFIX + group.groupId, group.title, collapsed ? { ...box, width: stack.width, height: stack.height } : box, members.length, { summary: { collapsed, layers: stack.layers, cover: coverOf(members[0]), toggle: () => { unfolded.current.delete(WORKFLOW_GROUP_PREFIX + group.groupId); storeWorkflowGroupCollapsed(groupLayoutKey, group.groupId, !collapsed); setGroupLayoutEpoch(value => value + 1); }, doubleClick: () => doubleClickOpen(WORKFLOW_GROUP_PREFIX + group.groupId, collapsed, () => { storeWorkflowGroupCollapsed(groupLayoutKey, group.groupId, !collapsed); setGroupLayoutEpoch(value => value + 1); }, () => { storeWorkflowGroupCollapsed(groupLayoutKey, group.groupId, true); setGroupLayoutEpoch(value => value + 1); }) } })];
    });
    return [...boxes, ...cards.map(card => hidden.has(card.id) ? { ...card, hidden: true } : card)];
  };
  // Live document cards follow files opened, saved or closed on the device.
  useLiveRefresh(() => controller.refreshDocuments(), !!area?.placements.some(placement => placement.resourceRef.kind === 'document'), 10_000);
  const anchorCollection = useAnchorCollection(state.artifacts, ref => controller.previewUrl(ref));
  /** Observed anchors whose basis a turn of this area replaced (attention decay D1); structural, no timestamps. */
  const staleById = useMemo(() => area && !workflow ? staleAnchors({ anchors: new Map([...anchorCollection.latest].map(([id, group]) => [id, group.head.anchor])), runRefs: area.runRefs, runs: state.runs, artifacts: state.artifacts, resources: state.resources }) : new Map<string, StaleReason>(), [area?.runRefs, workflow, anchorCollection, state.runs, state.artifacts, state.resources]);
  /** Every version of an anchor that needs review, so a turn that froze any of them shows "basis changed". */
  const staleAnchorRefs = useMemo(() => new Set([...staleById.keys()].flatMap(id => anchorCollection.latest.get(id)?.chain.map(entry => anchorRefKey(entry.ref)) ?? [])), [staleById, anchorCollection]);
  /** Constraint badges on their target cards (constraint-authoring D5), beside the source chip. */
  const constraintChip = useConstraintBadges(controller, area, anchorCollection, staleById, !workflow);
  /** Human state for attention: placed by hand, locked, opened in this session, or addressed by the dock. */
  const attentionPinned = useMemo(() => {
    if (!area || workflow) return new Set<string>();
    const tasks = new Map(area.placements.filter(value => value.resourceRef.kind === 'task').map(value => [value.resourceRef.resourceId, value.placementId]));
    // Hand placement pins row cards (the row grammar would otherwise move them); free cards are placed by hand anyway.
    const rowCards = new Set([...tasks.values(), ...[...taskOutputs.values()].flatMap(entry => entry.placed.map(value => value.placementId))]);
    return new Set([...[...controller.rowUserPlaced(area)].filter(id => rowCards.has(id)), ...area.placements.filter(value => value.locked).map(value => value.placementId),
      ...[...attentionOpened].map(id => tasks.get(id) ?? id), ...(dockRun && tasks.has(dockRun.runId) ? [tasks.get(dockRun.runId)!] : [])]);
  }, [area, workflow, attentionOpened, dockRun?.runId, state.rowEpoch, taskOutputs]);
  /**
   * Turns folded by attention (D2/D3). Decided from the dock's turn and the structure of the turns only — not from
   * hover or selection — so the layout does not jump while pointing at cards.
   */
  // Workflow-run marks come from the controller's workflow-run store, shared by every layer.
  const workflowRunFacts = useSyncExternalStore(controller.workflowRuns.subscribe, controller.workflowRuns.snapshot);
  const archivedRuns = useMemo(() => {
    if (!area || workflow) return new Set<string>();
    const runById = new Map(state.runs.map(run => [run.runId, run]));
    const tasks = new Map(area.placements.filter(value => value.resourceRef.kind === 'task' && !value.parentPlacementId).map(value => [value.resourceRef.resourceId, value]));
    const rows: AttentionRow[] = area.runRefs.flatMap(runId => {
      const run = runById.get(runId), task = tasks.get(runId);
      // A row folded by a person or by AI keeps its stored strip; attention does not fold it a second time.
      if (!run || !task || task.collapsed) return [];
      const sourceRunId = run.continuationOfRunId ?? run.lineage?.sourceRunId ?? run.frozenInput.previousRunId;
      return [{ runId, members: [task.placementId], terminal: run.phase === 'terminal', waiting: decisions.some(value => value.run.runId === runId), ...(sourceRunId ? { sourceRunId } : {}) }];
    });
    // Turns that read another turn's results are each other's neighbours.
    const producer = new Map<string, string>();
    for (const row of rows) { const run = runById.get(row.runId)!; for (const ref of [...run.artifactRefs, ...run.deliverableRefs ?? []]) producer.set(anchorRefKey(ref), row.members[0]!); }
    const adjacency = new Map<string, Set<string>>();
    for (const row of rows) for (const ref of runById.get(row.runId)!.frozenInput.inputArtifactRefs ?? []) {
      const other = producer.get(anchorRefKey(ref)), own = row.members[0]!;
      if (!other || other === own) continue;
      adjacency.set(own, (adjacency.get(own) ?? new Set()).add(other)); adjacency.set(other, (adjacency.get(other) ?? new Set()).add(own));
    }
    // Runs of one workflow in this area are one family (source, reruns, variants): each is in the others' circle.
    for (const row of rows) for (const member of workflowFamily(workflowRunFacts.facts, row.runId, area.runRefs)) {
      const other = tasks.get(member.run.workflowRunId)?.placementId, own = row.members[0]!;
      if (!other || other === own) continue;
      adjacency.set(own, (adjacency.get(own) ?? new Set()).add(other)); adjacency.set(other, (adjacency.get(other) ?? new Set()).add(own));
    }
    const focus = dockRun && tasks.get(dockRun.runId) ? [tasks.get(dockRun.runId)!.placementId] : [];
    // What the addressed turn was derived from (its source turn, its workflow family) is addressed with it, in either lens.
    const pinned = new Set(attentionPinned);
    for (const id of focus) {
      for (const other of adjacency.get(id) ?? []) pinned.add(other);
      const source = rows.find(row => row.members[0] === id)?.sourceRunId, sourceTask = source && tasks.get(source);
      if (sourceTask) pinned.add(sourceTask.placementId);
    }
    const levels = attentionLevels({ lens: cardView, focus, rows, anchors: [], stale: staleById, neighbors: id => adjacency.get(id) ?? [], pinned });
    return new Set(rows.filter(row => levels.get(row.members[0]!) === 'archive').map(row => row.runId));
  }, [area, workflow, state.runs, decisions, dockRun?.runId, cardView, staleById, attentionPinned, workflowRunFacts]);
  const archivedKey = [...archivedRuns].join(' ');
  const rowData = useMemo(() => {
    if (!area || workflow) return { placements: area?.placements ?? [], slots: [], heights: new Map<string, number>(), notes: new Set<string>(), folds: [] as Array<{ runIds: string[]; members: string[]; position: { x: number; y: number } }>, ownership: undefined as CardOwnership | undefined, obstacles: [] as RowBox[] };
    const userPlaced = controller.rowUserPlaced(area);
    const noteIds = new Set([...taskOutputs.values()].flatMap(output => {
      const run = state.runs.find(run => run.runId === output.runId); if (!run) return [];
      const delivery = rowDelivery(run, controller.messagesFor(run)), composition = rowComposition(run, controller.messagesFor(run));
      const notes = output.placed.filter(value => {
        const artifact = state.artifacts.find(artifact => artifact.artifactId === value.ref.artifactId && artifact.version === value.ref.version);
        return !userPlaced.has(value.placementId) && isTextOutput(artifact) && !isRequestedTextDeliverable(run, delivery, artifact)
          && (!composition || composition.notes.some(ref => ref.artifactId === value.ref.artifactId && ref.version === value.ref.version)
            || !run.deliverableRefs?.some(ref => ref.artifactId === value.ref.artifactId && ref.version === value.ref.version));
      }).map(value => value.placementId);
      // Incidental text stays a note; missing requested results keep their row slots.
      return notes;
    }));
    const rowArea = { ...area, placements: area.placements.filter(value => !noteIds.has(value.placementId)) };
    const messagesFor = (run: Run) => controller.messagesFor(run);
    // First pass: which slots each row has and where columns are, before any fold is applied.
    const first = projectRows(rowArea, state.runs, state.resources, userPlaced, { messagesFor, artifacts: state.artifacts }), base = first.placements;
    const presentations = [...taskOutputs.values()].map(output => ({ output, run: state.runs.find(value => value.runId === output.runId)! }));
    // Runs without deliveries also need a row body immediately after acceptance.
    for (const runId of area.runRefs) if (!presentations.some(value => value.run.runId === runId)) {
      const run = state.runs.find(value => value.runId === runId), task = base.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
      if (run && task) presentations.push({ run, output: { taskPlacementId: task.placementId, runId, placed: [], unplaced: [] } });
    }
    const rows = presentations.map(({ run, output }) => ({ ids: [...output.placed.filter(value => !noteIds.has(value.placementId)).map(value => value.placementId), ...first.slots.filter(value => value.runId === run.runId).map(value => value.id)] }));
    const heights = sharedOutputHeights(rows, new Map([...base.map(value => [value.placementId, value.height] as const), ...first.slots.map(value => [value.id, value.height] as const)]), fitHeights);
    // An intent card grows with its content (an expanded log included) without a ceiling, so the next row moves by
    // the height actually shown and never sits under it.
    for (const placement of base.filter(value => value.resourceRef.kind === 'task')) heights.set(placement.placementId, intentCardHeight(placement, fitHeights[placement.placementId]));
    // Free cards block rows at the height they are shown at, fitted text included.
    const layoutHeights = new Map(heights);
    for (const placement of base) if (!layoutHeights.has(placement.placementId)) layoutHeights.set(placement.placementId, shownHeight(placement.height, placement.sizing, fitHeights[placement.placementId] !== undefined, fitHeights[placement.placementId]));
    const rowMembers = (runId: string) => { const presentation = presentations.find(value => value.run.runId === runId); return presentation ? [presentation.output.taskPlacementId, ...presentation.output.placed.map(value => value.placementId), ...first.slots.filter(value => value.runId === runId).map(value => value.id)] : []; };
    const groups = archiveGroups(area.runRefs, archivedRuns, new Map(base.filter(value => value.resourceRef.kind === 'task' && !value.parentPlacementId).map(value => [value.resourceRef.resourceId, value.position.x])));
    // One ownership answer for every fold (card-ownership D2): a strip hides its turns' row cards and every card
    // whose owners are all inside it; a card other turns still read stays where it is.
    const locals = state.localDrafts.filter(record => record.areaId === area.areaId && !record.promoted);
    const ownership = cardOwnership(area, state.runs, state.resources, first.slots, locals.map(record => ({ id: `local-${record.draftId}`,
      ...(localParents.get(`local-${record.draftId}`) ? { parentId: localParents.get(`local-${record.draftId}`)! } : {}),
      ...(record.artifact ? { artifactRef: { artifactId: record.artifact.artifactId, version: record.artifact.version } } : {}), ...(record.deviceFileRef ? { deviceFileRef: record.deviceFileRef } : {}) })));
    // Folds decide what is shown before rows are placed (row-collision D2): folded cards block nothing, each strip
    // blocks its own place, and turns merged into an attention strip take no room of their own.
    const personFolds = controller.foldedRows(area.areaId).map(row => row.run.runId);
    const hidden = new Set([...hiddenByFolds(ownership, [...personFolds, ...groups.flat()]), ...[...personFolds, ...groups.flat()].flatMap(rowMembers)]);
    const strips = new Set([...personFolds, ...groups.map(group => group[0]!)]);
    const merged = new Map(groups.flatMap(group => group.slice(1).map(runId => [runId, group[0]!] as const)));
    // Local drafts inside a group box are covered by the box; folded-away ones block nothing (shared inputs stay).
    const extra = localDraftObstacles(locals, id => !!localParents.get(id), hidden);
    const projection = projectRows(rowArea, state.runs, state.resources, userPlaced, { heights: layoutHeights, messagesFor, artifacts: state.artifacts, hidden, strips, merged, extra });
    const shown = projection.placements, slots = projection.slots;
    const folds = groups.map(group => {
      const task = shown.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === group[0]);
      return { runIds: group, members: [...new Set([...group.flatMap(rowMembers), ...hiddenByFolds(ownership, group)])], position: task?.position ?? { x: 0, y: 0 } };
    });
    // What the canvas shows, as boxes: new cards without a position take the first clear spot among them (D5).
    const stripTasks = new Set(shown.filter(value => value.resourceRef.kind === 'task' && strips.has(value.resourceRef.resourceId)).map(value => value.placementId));
    const obstacles = [...shownRowBoxes(shown, layoutHeights).flatMap(box => stripTasks.has(box.id) ? [{ ...box, ...FOLD_STRIP }] : hidden.has(box.id) || noteIds.has(box.id) ? [] : [box]),
      ...slots.filter(slot => !hidden.has(slot.id)).map(slot => ({ ...slot.position, width: slot.width, height: layoutHeights.get(slot.id) ?? slot.height })), ...extra];
    return { placements: shown, slots, heights, notes: noteIds, folds, ownership, obstacles };
  }, [area, workflow, state.runs, state.resources, state.artifacts, state.rowEpoch, state.localDrafts, localParents, taskOutputs, fitHeights, archivedKey]);
  useEffect(() => { if (area && !workflow) controller.noteShownBoxes(area.areaId, rowData.obstacles); }, [area?.areaId, workflow, rowData.obstacles]);
  // New cards without a position land in the visible canvas, clear of the top bar and the dock (D5); when the view
  // has no room they go just below and the view follows them.
  useEffect(() => {
    if (!area || workflow) return;
    const areaId = area.areaId;
    controller.view = {
      areaId,
      visible: () => {
        const flow = flowRef.current, surface = flowSurface.current?.getBoundingClientRect(); if (!flow || !surface || surface.width < 1) return [];
        const region = (left: number) => {
          const top = flow.screenToFlowPosition({ x: surface.left + left, y: surface.top + VIEW_INSET.top }), bottom = flow.screenToFlowPosition({ x: surface.right - VIEW_INSET.right, y: surface.bottom - VIEW_INSET.bottom });
          return bottom.x > top.x && bottom.y > top.y ? { x: top.x, y: top.y, width: bottom.x - top.x, height: bottom.y - top.y } : undefined;
        };
        // A new card is selected, so the details panel opens over the canvas's left side: right of it first. When that
        // is too narrow for two cards side by side, the whole canvas from the right, so cards stay clear of the panel.
        const clear = region(VIEW_INSET.panel), whole = region(VIEW_INSET.left), zoom = flow.getViewport().zoom;
        if (clear && clear.width * zoom >= VIEW_INSET.twoCards) return [clear, ...whole ? [whole] : []];
        return whole ? [{ ...whole, rightToLeft: true }] : [];
      },
      reveal: box => {
        const flow = flowRef.current; if (!flow) return;
        // A view change only, like any programmatic move: the saved viewport is the person's own.
        void flow.setCenter(box.x + box.width / 2, box.y + box.height / 2, { zoom: flow.getViewport().zoom, duration: 200 }).catch(error => controller.report(error));
      },
    };
    return () => { if (controller.view?.areaId === areaId) controller.view = undefined; };
  }, [area?.areaId, workflow, frozen]);
  const rawNodes: CanvasNode[] = useMemo(() => {
    const savedPositions = layoutPositions;
    // Workflow nodes read as the two primitives; the stored kind stays as the operation subtype.
    if (workflow) return withWorkflowGroups(workflow.draft.nodes.map((node, index) => ({ id: node.instanceId, position: savedPositions.get(node.instanceId) ?? { x: (index % 3) * 380, y: Math.floor(index / 3) * 280 }, type: 'resource', handles: workflowHandles(node.ports), measured: { width: 320, height: 210 }, width: 320, height: 210, style: { width: 320, height: 210 }, data: { title: node.title, kind: node.kind, kindText: primitiveLabel[designNodePrimitive(node.kind)], details: [...(designNodePrimitive(node.kind) === 'operation' ? [rootText.actionType(kindLabel[node.kind] ?? node.kind)] : []), rootText.instance(node.instanceId), ...(node.moduleRef ? [rootText.moduleV(node.moduleRef.moduleId, node.moduleRef.version)] : []), ...(node.workflowRef ? [rootText.subworkflowV(node.workflowRef.workflowId, node.workflowRef.version)] : []), rootText.public(node.ports.length)], documentPurpose: workflow.draft.documentRoles?.find(role => role.roleId === node.documentRoleId)?.title, relations: true, ports: node.ports, ...(node.moduleRef ? { moduleRef: node.moduleRef, body: h(ModuleCardSummary, { controller, moduleRef: node.moduleRef }), ...(area ? { reference: () => referenceOp.current(node.instanceId), referenceLabel: rowsText.useReference, referenceKey: referenceKey(area.areaId, node.instanceId), referenced: area.draft.references.some(value => value.cardId === node.instanceId), inputToggle: cardInput(node.instanceId, area.draft.references.some(value => value.cardId === node.instanceId), rowsText.useReference) } : {}) } : {}), ...(node.workflowRef ? { open: () => call(openWorkflow(node.workflowRef!.workflowId, node.instanceId, node.workflowRef!.version, node.title)), openLabel: rootText.enterWorkflow } : { open: () => setFocusCard(node.instanceId) }), onOpenContextMenu: (x, y) => menuOpener.current(node.instanceId, x, y) } })));
    // Cards in a collapsed group stay known to search and links; React Flow just does not render them.
    const placements = rowData.placements.filter(placement => workflowsEnabled || !['workflow', 'module'].includes(placement.resourceRef.kind) && !state.resources.some(resource => resource.resourceId === placement.resourceRef.resourceId && ['workflow', 'module'].includes(resource.kind))), hidden = collapsedOwners(placements);
    const withHidden = (node: CanvasNode, placement: CanvasPlacement): CanvasNode => hidden.has(placement.placementId) ? { ...node, hidden: true } : node;
    // A container is drawn before its contents, whatever the saved order.
    const mapped = placements.map(placement => {
      if (isGroupPlacement(placement)) {
        const members = groupMembers(placements, placement.placementId), memberIds = new Set(members.map(value => value.placementId));
        const memberRuns = members.flatMap(value => value.resourceRef.kind === 'task' ? state.runs.filter(run => run.runId === value.resourceRef.resourceId) : []);
        const memberOutputs = members.flatMap(value => taskOutputs.get(value.placementId) ?? []);
        const outputs: TaskOutputs | undefined = memberOutputs.length ? { taskPlacementId: placement.placementId, runId: memberOutputs[0]!.runId, placed: memberOutputs.flatMap(value => value.placed), unplaced: memberOutputs.flatMap(value => value.unplaced) } : undefined;
        const summary = { collapsed: placement.collapsed, toggle: () => {
            // Opened or closed by hand (▾, the menu): it stays as the user left it.
            unfolded.current.delete(placement.placementId);
            call(controller.setPlacementCollapsed(area!.areaId, placement.placementId, !placement.collapsed));
          },
          doubleClick: () => doubleClickOpen(placement.placementId, !!controller.state.areas.find(value => value.areaId === area!.areaId)?.placements.find(value => value.placementId === placement.placementId)?.collapsed, () => summary.toggle(), () => foldPlacement(placement.placementId)),
          pending: decisions.filter(value => value.placementId && memberIds.has(value.placementId)).length,
          attention: memberRuns.filter(run => run.phase === 'terminal' ? run.outcome !== 'succeeded' : run.phase !== 'running' && run.phase !== 'accepted').length,
          outputs: outputs ? outputs.placed.length + outputs.unplaced.length : 0, ...(outputs ? { showOutputs: () => outputsOpener.current(outputs) } : {}) };
        const stack = groupStackLayout(members), size = placement.collapsed ? stack : placement;
        return withHidden(groupNode(placement.placementId, groupTitle(placement), { ...placement.position, width: size.width, height: size.height }, members.length, { ...(placement.parentPlacementId ? { parentId: placement.parentPlacementId } : {}), locked: placement.locked, remove: () => removeCards([placement.placementId]), summary: { ...summary, layers: stack.layers } }), placement);
      }
      const ref = placement.resourceRef, resource = ref.kind === 'resource' ? state.resources.find(value => value.resourceId === ref.resourceId) : undefined;
      const originalArtifact = ref.kind === 'artifact' ? state.artifacts.find(value => value.artifactId === ref.resourceId && value.version === ref.version) : controller.artifactForResource(resource);
      const anchorResult = originalArtifact && isAnchorArtifact(originalArtifact) ? anchorCollection.results.get(anchorRefKey(originalArtifact)) : undefined;
      const displayed = resolveAnchorPlacement(placement, area?.placements ?? placements, state.artifacts, state.resources, anchorCollection);
      const anchorGroup = displayed.group, artifact = displayed.artifact ?? originalArtifact, anchor = displayed.anchor;
      const placeholder = isLegacyPlaceholder(ref.resourceId);
      const documentTarget = ref.kind === 'document' && !placeholder ? ref.target : undefined, metadata = documentTarget && targetMetadata(documentTarget);
      const targetList = documentTarget && state.targetLists.find(value => value.deviceId === documentTarget.deviceId), observedDocument = documentTarget && targetList?.targets.find(value => targetKey(value.target) === targetKey(documentTarget));
      const device = documentTarget && state.devices.find(value => value.deviceId === documentTarget.deviceId), scope = area && controller.scopeFor(area.areaId), scopeEntry = documentTarget && scope?.entries.find(value => value.target && targetKey(value.target) === targetKey(documentTarget));
      const relation = metadata?.targetKind === 'Grasshopper' && metadata.scope !== 'Host' && 'documentId' in metadata ? targetList?.relationships?.find(value => value.hostInstanceId === metadata.hostInstanceId && value.ghDocumentId === metadata.documentId) : undefined;
      const rhinoTarget = relation && targetList?.targets.find(value => { const candidate = targetMetadata(value.target); return candidate?.targetKind === 'Rhino' && candidate.scope === 'RhinoDocument' && candidate.hostInstanceId === relation.hostInstanceId && candidate.documentId === relation.rhinoDocumentId; })?.target;
      const outputEntry = rhinoTarget && scope?.entries.find(value => value.target && targetKey(value.target) === targetKey(rhinoTarget));
      const taskRun = ref.kind === 'task' ? state.runs.find(value => value.runId === ref.resourceId) : undefined;
      const pathResource = isPathResource(resource) ? resource : undefined, pathDevice = pathResource && state.devices.find(value => value.deviceId === pathResource.location.deviceId);

      const effectiveKind = placeholder ? 'placeholder' : metadata?.targetKind === 'Rhino' ? 'rhino' : metadata?.targetKind === 'Grasshopper' ? 'grasshopper' : ref.kind;

      const title = anchor ? anchor.title : taskRun ? taskRun.frozenInput.intent : resource?.title && !opaqueArtifactName(resource.title, resource.resourceId) && !opaqueArtifactName(resource.title, artifact?.artifactId ?? ref.resourceId) ? resource.title : (artifact ? humanArtifactTitle(artifact) : ref.label ?? (ref.kind === 'document' ? rootText.liveDocument : state.workflows.find(value => value.workflowId === ref.resourceId)?.title ?? rootText.document));
      const pageId = ref.pageId ?? 'page-1', pageNumber = Number(pageId.replace('page-', '')) || 1, artifactKey = artifact ? `${artifact.artifactId}@${artifact.version}` : '';
      const preview = artifact ? previews[`${artifactKey}#page-${pageNumber}`] : undefined;
      // Marks of the shown page, the other marked pages, and whether this image is a Rhino view capture.
      const shownRef = artifact && { artifactId: artifact.artifactId, version: artifact.version }, marks = shownRef ? pageMarks(state.board?.annotations, shownRef, pageId) : [];
      const markedPages = shownRef && artifact.kind === 'pdf' ? markedPageNumbers(state.board?.annotations, shownRef) : [], captureRecord = shownRef && artifact.mediaType.startsWith('image/') ? captureRecordOf(state.artifacts, shownRef) : undefined;
      const ifcEntry = [...ifc.entries].reverse().find(entry => entry.parentRefs.some(parent =>
        [captureRecord, shownRef, ...(taskRun?.frozenInputRefs ?? [])].some(ref => ref && ref.artifactId === parent.artifactId && ref.version === parent.version)));
      const ifcProps = ifcEntry && area ? { entry: ifcEntry, actions: ifcCardActions(controller, area.areaId, ifcEntry, ifc.refresh), documentOpen: !!restoreTarget(state, ifcEntry.suggestion), openRequest: ifcOpen?.id === ifcEntry.id ? ifcOpen.serial : 0 } : undefined;
      const documentDetails = documentTarget ? [`${metadata?.targetKind ?? rootText.hostFallback} · ${metadata?.scope ?? rootText.unknownScope}`, rootText.device(device?.displayName ?? documentTarget.deviceId, device ? deviceStateLabel[device.connectionState] : rootText.unknownStatus), rootText.taskRole(scopeEntry?.role === 'edit' ? rootText.allowEdits : scopeEntry?.role === 'output' ? rootText.output2 : scopeEntry?.role === 'read' ? rootText.readOnly : rootText.notPartOfTask), metadata?.targetKind === 'Grasshopper' ? relation ? rootText.rhinoOutput(relation.rhinoDocumentId.slice(0, 8), relation.source === 'native' ? rootText.nativeLink : relation.source === 'creation' ? rootText.creationSource : rootText.runtimeLink, outputEntry && ['edit', 'output'].includes(outputEntry.role) ? rootText.authorized : rootText.permissionPending) : rootText.rhinoOutputLinkIsUnconfirmed : ''] .filter(Boolean) : [];
      const cardDecisions = decisions.filter(value => value.placementId === placement.placementId);
      const markImage = artifact?.availability === 'available' && artifact.mediaType.startsWith('image/') ? { artifactId: artifact.artifactId, version: artifact.version } : undefined;
      const actionViews: React.ReactNode[] = taskRun ? [] : cardDecisions.map(({ run, action }) => h(TaskActionView, { key: `${run.runId}:${action.actionId}:${action.revision}`, controller, runId: run.runId, action, compact: true, context: { title, ...(markImage ? { image: markImage } : {}) } }));
      if (state.pdfTextNotices?.[artifactKey]) actionViews.push(h('p', { key: 'pdf-text-notice', role: 'status' }, state.pdfTextNotices[artifactKey]));
      if (artifact && !taskRun) for (const run of state.runs.filter(run => area?.runRefs.includes(run.runId))) {
        for (const decision of canvasDecisions(run, controller.messagesFor(run))) if (decision.kind === 'confirm_anchor' && decision.artifactRef.artifactId === artifact.artifactId && decision.artifactRef.version === artifact.version) actionViews.push(h(CanvasDecisionView, { key: decision.messageId, controller, decision }));
      }
      const referenced = area?.draft.references.some(value => value.cardId === placement.placementId) || area?.draft.taskInput?.placementId === placement.placementId;
      const program = artifact?.mediaType === PROGRAM_MEDIA_TYPE ? artifact : undefined, model = artifact && isGlbArtifact(artifact) ? artifact : undefined;
      const hybrid = artifact?.mediaType === HYBRID_RESULT_MEDIA_TYPE ? artifact : undefined;
      const note = artifact && isNoteArtifact(artifact) ? artifact : undefined;
      const visual = artifact?.availability === 'available' && visualFormat(artifact) ? artifact : undefined;
      const sourceRunId = anchor?.state.sourceRunId ?? artifact?.sourceRunId;
      const outputRun = sourceRunId ? state.runs.find(run => run.runId === sourceRunId) : state.runs.find(run => run.deliverableRefs?.some(value => artifact && value.artifactId === artifact.artifactId && value.version === artifact.version));
      const provenance = outputRun && artifact ? resultSource(outputRun, artifact) : undefined;
      const compositionEntry = outputRun && composedOutputs(outputRun, [...taskOutputs.values()].find(value => value.runId === outputRun.runId)?.placed ?? [], controller.messagesFor(outputRun)).find(value => value.placementId === placement.placementId);
      const compareGroup = outputRun && compositionEntry?.compareGroup !== undefined ? rowComposition(outputRun, controller.messagesFor(outputRun))?.compare[compositionEntry.compareGroup] : undefined;
      const staleReason = anchor && !displayed.historical ? staleById.get(anchor.anchorId) : undefined;
      const stale = staleReason && area ? { reason: staleReasonText(staleReason, area.runRefs, state.runs), ...(staleReason.reason === 'artifact' && area.runRefs.includes(staleReason.byRunId) ? { open: () => staleRunOpener.current(staleReason.byRunId) } : {}) } : undefined;
      const suggested = representationSuggestion(controller, outputRun, artifact, placement, anchor);
      const body = artifact && isAnchorArtifact(artifact) ? h(AnchorCardBody, { key: `${artifact.artifactId}@${artifact.version}`, artifact, anchor, stale, ...(suggested ? { representation: suggested } : {}), sourceChip: provenance, ...(compareGroup ? { juxtapose: () => compareOp.current(compareGroup) } : {}), historical: displayed.historical, heads: anchorGroup?.heads, chain: anchorGroup?.chain, artifacts: state.artifacts, previewUrl: ref => controller.previewUrl(ref), error: anchorResult && 'error' in anchorResult ? anchorResult.error : undefined })
        : artifact && textBody(artifact, !!outputRun, !!note) ? h(ArtifactText, { artifact, previewUrl: ref => controller.previewUrl(ref), ...(outputRun ? { onExpand: (text: string) => setRowTextFocus({ runId: outputRun.runId, text }) } : {}) })
        : note ? h(NoteCardBody, { key: `${placement.placementId}:${note.artifactId}@${note.version}`, controller, areaId: area!.areaId, placementId: placement.placementId, artifact: note })
        : program ? focusCard === placement.placementId ? h('p', { className: 'program-card is-loading' }, rootText.editingAllParameters) : h(ProgramCard, { key: placement.placementId, controller, areaId: area!.areaId, placementId: placement.placementId, artifact: program, onExpand: () => setFocusCard(placement.placementId) })
        : hybrid ? h(HybridResultCard, { key: `${hybrid.artifactId}@${hybrid.version}`, controller, artifact: hybrid })
        : model ? h(CardModelPreview, { key: `${model.artifactId}@${model.version}`, controller, artifact: model, ...(suggested ? { suggested } : {}) })
        : visual ? h(VisualPreview, { key: `${visual.artifactId}@${visual.version}`, artifact: visual, previewUrl: ref => controller.previewUrl(ref), alt: title })
        : pathResource ? h(PathResourceCard, { key: pathResource.resourceId, controller, resource: pathResource }) : undefined;

      const linkable = !placeholder && (ref.kind === 'artifact' || ref.kind === 'resource' || ref.kind === 'task');
      // Text cards fit their content; previews and 3D views keep their box (card-size.ts D2).
      const fits = !placement.collapsed && (!!taskRun || !!body && !model && !visual);
      const handles = linkable ? intentHandleBoxes(placement.width, placement.height) : [];

      // A run's text deliverable reads as a text result card (D16 3.2), not as a note.
      const textCard = !!artifact && isTextOutput(artifact) && !!outputRun && !visualFormat(artifact);
      const nodeClass = [compositionEntry?.compareGroup !== undefined ? `row-compare-group group-${compositionEntry.compareGroup}` : '', textCard ? 'row-text-card is-agent' : ''].filter(Boolean).join(' ');
      return withHidden({ id: placement.placementId, ...(nodeClass ? { className: nodeClass } : {}), position: placement.position, ...(placement.parentPlacementId ? { parentId: placement.parentPlacementId } : {}), draggable: !placement.locked, type: 'resource', handles, measured: { width: placement.width, height: placement.height }, width: placement.width, height: placement.height, style: { width: placement.width, height: placement.height }, data: { title: note && !resource ? title.replace(/\.md$/i, '') : title, kind: note ? 'note' : effectiveKind, ...(() => { const source = artifact && !isAnchorArtifact(artifact) ? provenance : undefined, badge = constraintChip(placement.placementId); return source || badge ? { sourceChip: badge ? h(Fragment, {}, source, badge) : source } : {}; })(), ...(outputRun && artifact && !taskRun && !note ? { author: 'agent' as const } : {}), intentHandles: linkable, ...(experienceEnabled && taskRun && taskRun.phase === 'terminal' ? { writeExperience: () => writeExperience(taskRun) } : {}), details: taskRun ? [] : placeholder ? [rootText.aCardGeneratedLocallyByAnOlder, rootText.rightClickToRemoveItFromThe] : documentTarget ? documentDetails : artifact ? [
        artifact.name,
        rootText.immutableVersionV(artifact.version),
        rootText.page2(pageId),
        rootText.viewRotation(placement.rotation ?? 0),
        artifact.mediaType,
        // A placed Tripo result: the imported bounding box (an estimate under auto size) and the gate's size hint (canvas 11.8).
        ...(model ? generationResultDetails(generations.jobForResult({ artifactId: model.artifactId, version: model.version })) : []),
        ...(resource?.sourceResourceId ? [rootText.projectCopySource(resource.sourceResourceId.slice(0, 8))] : []),
        ...(resource?.trashedAt ? [rootText.inProjectTrash] : [])
      ] : ref.kind === 'document' ? documentDetails : ref.kind === 'workflow' ? [rootText.workflow2(ref.resourceId), ref.version ? rootText.historicalVersionV(ref.version) : rootText.currentDraft] : pathResource ? [rootText.devicePath(pathResource.location.path), rootText.device2(pathDevice?.displayName ?? pathResource.location.deviceId), rootText.referencesAFileOnTheDeviceWithout] : [rootText.resource2(ref.resourceId)], preview, rotation: placement.rotation ?? 0,
        page: artifact?.kind === 'pdf' ? { current: pageNumber, count: pageCounts[artifactKey], previous: () => call(controller.setPlacementPage(placement.placementId, pageNumber - 1, area!.areaId)), next: () => call(controller.setPlacementPage(placement.placementId, pageNumber + 1, area!.areaId)), rotate: () => call(controller.rotatePlacement(placement.placementId, area!.areaId)) } : artifact && (artifact.kind === 'image' || artifact.kind === 'drawing2d') ? { current: 1, count: 1, previous: () => {}, next: () => {}, rotate: () => call(controller.rotatePlacement(placement.placementId, area!.areaId)) } : undefined,
        actions: taskRun ? [h(TaskCardBody, { key: 'task', controller, run: taskRun, placementId: placement.placementId, devices: state.devices, decisions: cardDecisions, outputs: taskOutputs.get(placement.placementId), basisChanged: (taskRun.frozenInput.inputArtifactRefs ?? []).some(ref => staleAnchorRefs.has(anchorRefKey(ref))), onShowOutputs: () => { const entry = latestOutputs.current.get(placement.placementId); if (entry) outputsOpener.current(entry); },
          // Parallel threads: the dock follows one; this card's own thread can be continued from its ⋯ menu.
          menu: { onExpand: () => setFocusCard(placement.placementId), ...(area && area.discussionRefs.length > 1 && area.discussionRefs.includes(taskRun.conversationId) && controller.threadOf(area.areaId) !== taskRun.conversationId ? { continueThread: { label: rootText.continueThisTask, action: () => { controller.selectThread(area.areaId, taskRun.conversationId, taskRun.runId); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.aimo-dock-textarea')?.focus()); } } } : {}) } })] : actionViews,
        pending: cardDecisions.length,
        body,
        ...(compareGroup ? { juxtapose: () => compareOp.current(compareGroup) } : {}),
        ...(ifcProps ? { ifc: ifcProps, openIfc: () => setIfcOpen({ id: ifcProps.entry.id, serial: Date.now() }) } : {}),
        generation: generationEnabled && artifact && generatableSource(artifact) ? h(ModelGenerationChip, { key: 'generation', controller, sourceRef: { artifactId: artifact.artifactId, version: artifact.version }, page: artifact.kind === 'pdf' ? pageNumber : undefined })
          // A placed Tripo result: its imported dimensions (an estimate under auto size) and the gate's size hint, on the card (canvas 11.8).
          : model ? (() => { const lines = generationResultDetails(generations.jobForResult({ artifactId: model.artifactId, version: model.version })).slice(0, 2); return lines.length ? h('small', { key: 'generation', className: 'card-generation-status is-done card-generation-dimensions', role: 'note' }, lines.join(' · ')) : undefined; })() : undefined,
        ...(documentTarget ? { deviceState: device?.connectionState ?? 'offline' } : pathResource ? { deviceState: pathDevice?.connectionState ?? (pathResource.availability === 'unavailable' ? 'offline' : 'online'), kindText: kindLabel.file } : {}),
        requestPreview: !areaCollapsed && !visual && artifact?.availability === 'available' && (artifact.mediaType.startsWith('image/') || artifact.kind === 'pdf') ? () => loadPreview(artifact, pageNumber) : undefined,
        collapsed: placement.collapsed,
        toggleCollapsed: () => { unfolded.current.delete(placement.placementId); if (taskRun && placement.collapsed) openAttention([taskRun.runId]); call(taskRun?.phase === 'terminal' ? controller.setRowCollapsed(area!.areaId, taskRun.runId, !placement.collapsed) : controller.setPlacementCollapsed(area!.areaId, placement.placementId, !placement.collapsed)); },
        // Double-click unfolds a folded card until a click on the canvas outside it.
        unfold: () => doubleClickOpen(placement.placementId, true, () => call(controller.edit(area!.areaId, current => ({ ...current, placements: current.placements.map(value => value.placementId === placement.placementId ? { ...value, collapsed: false } : value) }))), () => foldPlacement(placement.placementId)),
        // A note opens for editing in place on its own body, so double-clicking it never opens the file viewer.
        // Every card opens a view: its own (flow, parameters, task, file viewer) or the card view with its picture and details.
        open: ref.kind === 'workflow' ? () => call(openWorkflow(ref.resourceId, placement.placementId, ref.version)) : artifact && !note && !program && !taskRun ? () => controller.integration.inspectArtifact?.(artifact) : () => setFocusCard(placement.placementId),
        openLabel: ref.kind === 'workflow' ? rootText.enterWorkflow : program ? rootText.allParameters : taskRun ? rootText.expand : rootText.view2,
        reference: artifact || documentTarget || taskRun || resource ? () => referenceOp.current(placement.placementId) : undefined,
        ...(taskRun ? { referenceLabel: rowsText.say } : {}),
        ...(documentTarget ? { referenceLabel: rowsText.useReference, referenceKey: referenceKey(area!.areaId, placement.placementId) } : {}),
        referenced,
        ...(isInkArtifact(artifact) ? { ink: true } : {}),
        inputToggle: cardInput(placement.placementId, !!referenced, artifact || documentTarget || taskRun || resource ? taskRun ? rowsText.say : rowsText.useReference : undefined),
        ...(shownRef && (preview || body) ? { markTarget: { artifactRef: shownRef, pageId }, saveMark: (mark: PendingMark, text: string) => savePendingMark(controller, placement.placementId, mark, text, area!.areaId, mark.creation), saveStroke: (points: Point2D[], style: DrawStyle, target?: MarkTarget) => strokeOp.current(placement.placementId, points, style, target) } : {}),
        ...(marks.length ? { marks, markAuthor: (mark: Annotation) => controller.annotationAuthor(mark), editMark: (mark: Annotation, text: string) => editMark(controller, area!.areaId, mark, text), removeMark: (mark: Annotation) => removeMark(controller, area!.areaId, mark), interjectMark: (mark: Annotation, action?: 'constraint') => action === 'constraint' ? openMarkConstraintForm(controller, area!.areaId, placement, mark) : prefillMarkInterjection(controller, area!.areaId, placement.placementId, mark) } : {}),
        ...(markedPages.length ? { markedPages } : {}),
        ...(captureRecord ? { captureInfo: {
          controller, recordRef: captureRecord, areaId: area!.areaId, expanded: captureInfoOpen === placement.placementId,
          toggle: () => setCaptureInfoOpen(previous => previous === placement.placementId ? undefined : placement.placementId),
          preferenceKey: `aimo.canvas.showObjects.${controller.api.session?.principal.principalId ?? 'anonymous'}`,
        }, viewCapture: { restore: () => restoreView(captureRecord), disabledReason: captureInfoActions(state.captureRecords?.[`${captureRecord.artifactId}@${captureRecord.version}`], !!(state.captureRecords?.[`${captureRecord.artifactId}@${captureRecord.version}`] && restoreTarget(state, state.captureRecords[`${captureRecord.artifactId}@${captureRecord.version}`]!))).disabledReason }, objectActions: {
          preferenceKey: `aimo.canvas.showObjects.${controller.api.session?.principal.principalId ?? 'anonymous'}`,
          record: state.captureRecords?.[`${captureRecord.artifactId}@${captureRecord.version}`],
          select: (objects: readonly import('./object-marks.js').ObjectRef[]) => selectCaptureObjects(controller, captureRecord, objects.map(object => object.id), area!.areaId),
          remove: (mark: Annotation, objects: import('./object-marks.js').ObjectRef[]) => editMarkObjectRefs(controller, area!.areaId, mark, objects),
          disabledReason: state.captureRecords?.[`${captureRecord.artifactId}@${captureRecord.version}`]?.restoreUnavailable ? hostCaptureText.restoreUnavailable : state.captureRecords?.[`${captureRecord.artifactId}@${captureRecord.version}`] && restoreTarget(state, state.captureRecords[`${captureRecord.artifactId}@${captureRecord.version}`]!) ? undefined : objectMarksText.hostClosed,
        } } : {}),
        removeTask: !documentTarget && referenced ? () => call(controller.unreference(placement.placementId, area!.areaId)) : undefined,
        removeTaskLabel: rowsText.removeRef,
        lifecycle: taskRun ? undefined : documentTarget ? h(DocumentLifecycle, { controller, target: documentTarget }) : model ? h(CanvasModelView, { key: `${area!.areaId}:${placement.placementId}:${model.artifactId}:${model.version}`, controller, artifact: model, placement, areaId: area!.areaId, ...(suggested ? { suggested } : {}) }) : artifact?.kind === 'pdf' ? h(ModelRepresentations, { key: `${artifact.artifactId}:${artifact.version}`, controller, artifact }) : undefined,
        manage: artifact ? { controller, artifact, ...(resource ? { resource } : {}), placementId: placement.placementId } : pathResource ? { controller, resource: pathResource } : undefined,
        remove: () => removeCards([placement.placementId]),
        onOpenContextMenu: (x: number, y: number) => menuOpener.current(placement.placementId, x, y),
        sizing: { fits, manual: placement.sizing === 'manual' },
        ...(fits && placement.sizing !== 'manual' ? { fit: (height: number) => reportFit(placement.placementId, height) } : {}),
        ...(!placement.locked && !placement.collapsed ? { resize: { preview: (box: ResizeBox) => setResizeBoxes(previous => ({ ...previous, [placement.placementId]: boundedBox(box) })), commit: (box: ResizeBox) => commitResize(placement.placementId, box) } } : {}),
        ...(placement.sizing === 'manual' ? { restoreAutoSize: () => restoreAutoSize(placement.placementId) } : {}),
      } }, placement);
    });
    for (const slot of rowData.slots) {
      const text = slot.text, expand = text ? () => setRowTextFocus({ runId: slot.runId, text }) : undefined;
      // Slots come first so a real card that overlaps one (a hand-placed or older row) draws, and takes clicks, above it.
      mapped.unshift({ id: slot.id, position: slot.position, type: 'resource', draggable: false, selectable: true,
        width: slot.width, height: slot.height, style: { width: slot.width, height: slot.height }, className: `row-output-slot is-${slot.kind}${slot.kind === 'text' ? ' row-text-card is-agent' : ''}`,
        // A text result's header is its first line; the kind stays as a small label before it (D16 3.2).
        data: { ...(text ? { sourceChip: resultSource(state.runs.find(run => run.runId === slot.runId)!) } : {}), title: text ? conclusionFirstLine(text) || slot.title : slot.title, kind: slot.kind === 'text' ? 'text' : 'placeholder', kindText: slot.kind === 'text' ? rowsText.textResult : rowsText.pendingOutput,
          body: text ? h(TextResultCard, { text, onExpand: expand }) : h('span', { className: 'row-slot-label', 'aria-hidden': true }), ...(expand ? { open: expand } : {}), sizing: { fits: slot.kind === 'text', manual: false }, ...(slot.kind === 'text' ? { fit: (height: number) => reportFit(slot.id, height) } : {}) } });
    }
    for (const run of state.runs.filter(run => area?.runRefs.includes(run.runId))) {
      const delivery = rowDelivery(run, controller.messagesFor(run)), composition = rowComposition(run, controller.messagesFor(run));
      const summaryNote = delivery.requestedText ? '' : delivery.summary;
      const outputs = taskOutputs.get(placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === run.runId)?.placementId ?? '');
      const textCards = [...outputs?.placed.filter(value => rowData.notes.has(value.placementId)) ?? [],
        ...outputs?.unplaced.filter(ref => {
          const artifact = state.artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version);
          return isTextOutput(artifact) && !isRequestedTextDeliverable(run, delivery, artifact)
            && (!composition || composition.notes.some(value => value.artifactId === ref.artifactId && value.version === ref.version));
        }).map(ref => ({ ref, placementId: `row-note:${ref.artifactId}@${ref.version}` })) ?? []];
      const textIds = new Set(textCards.map(value => value.placementId));
      const last = [...outputs?.placed ?? []].reverse().find(value => !textIds.has(value.placementId));
      const node = mapped.find(value => value.id === last?.placementId) ?? mapped.find(value => value.id.startsWith(`row-slot:${run.runId}:`)) ?? mapped.find(value => value.id === outputs?.taskPlacementId || placements.find(p => p.placementId === value.id)?.resourceRef.resourceId === run.runId);
      // Incidental notes fold into one "n notes" strip under the row's last card (D16 3.2).
      const notes = [...(summaryNote ? [h(ResultNote, { key: 'row-note', text: summaryNote })] : []),
        ...textCards.flatMap(value => { const artifact = state.artifacts.find(artifact => artifact.artifactId === value.ref.artifactId && artifact.version === value.ref.version); return artifact ? [h(ArtifactText, { key: value.placementId, artifact, previewUrl: ref => controller.previewUrl(ref), note: true })] : []; })];
      if (node && notes.length) node.data = { ...node.data, rowNotes: h(RowNotes, { key: 'row-notes', notes }) };
      for (const id of textIds) { const index = mapped.findIndex(value => value.id === id); if (index >= 0) mapped.splice(index, 1); }
    }
    return parentsFirst(mapped.map(node => {
      if (!node.data.group?.collapsed) return node;
      const first = groupMembers(placements, node.id)[0];
      return { ...node, data: { ...node.data, group: { ...node.data.group, cover: coverOf(mapped.find(member => member.id === first?.placementId)) } } };
    }));
  }, [ifc.entries, ifcOpen, captureInfoOpen, workflowsEnabled, experienceEnabled, generationEnabled, area, workflow, state.artifacts, state.resources, state.workflows, state.runs, state.devices, state.targetLists, state.scopeEpoch, previews, pageCounts, viewKey, layout, decisions, focusCard, taskOutputs, generationEpoch, groupLayoutEpoch, state.board, anchorCollection, rowData, state.rowEpoch, state.rearrangingRows, state.pdfTextNotices, state.captureRecords, areaCollapsed, staleById, staleAnchorRefs, constraintChip]);
  const localNodes: CanvasNode[] = useMemo(() => {
    const hidden = collapsedOwners(area?.placements ?? [], localCards);
    return (workflow ? [] : state.localDrafts).filter(record => record.areaId === area?.areaId && !record.promoted).map(record => {
      const key = `local:${record.draftId}:${record.revision}`, preview = previews[`${key}:page-${record.page}`], controls = h(LocalDraftControls, { controller, record }), id = `local-${record.draftId}`, parentId = localParents.get(id);
      const position = localMembers.find(member => member.id === id)?.position ?? record.position;
      // SVG/HTML/Mermaid, text/Markdown and GLB drafts show their content from this browser's copy, through the same render as synced artifacts.
      const visual = localDraftBody(record), body = visual && record.state !== 'missing' ? h(LocalDraftBody, { key: `${record.draftId}:${record.revision}`, controller, record, read: draftId => controller.readLocalDraftBytes(draftId), alt: record.name }) : undefined;
      const formatText = record.kind === 'pdf' ? 'PDF' : visual ? visual.name : record.mediaType.startsWith('image/') ? rootText.image : rootText.file;
      return { id, type: 'resource', ...(parentId ? { parentId } : {}), ...(hidden.has(id) ? { hidden: true } : {}), position, width: record.width, height: record.height, measured: { width: record.width, height: record.height }, style: { width: record.width, height: record.height }, data: {
        title: record.name, kind: 'local', kindText: `${formatText} · ${draftStateLabel[record.state]}`, details: [draftSizeLabel(record.size), rootText.localDraftNotYetSyncedToThe, ...(record.kind !== 'pdf' && !visual && !record.mediaType.startsWith('image/') ? [rootText.noBrowserPreviewForThisFormat] : [])], preview, ...(body ? { body } : {}), rotation: record.rotation, referenced: record.selected,
        inputToggle: { checked: record.selected, label: record.selected ? rowsText.removeRef : rowsText.useReference, toggle: () => call(controller.updateLocalDraft(record.draftId, record.selected ? { selected: false } : { selected: true, inputSource: 'cloud', selectedTarget: undefined })) },
        requestPreview: record.state !== 'missing' && !visual && (record.kind === 'pdf' || record.mediaType.startsWith('image/')) ? () => loadLocalPreview(record.draftId, record.revision, record.page) : undefined,
        ...(record.kind === 'pdf' ? { page: { current: record.page, count: pageCounts[key], previous: () => call(controller.updateLocalDraft(record.draftId, { page: Math.max(1, record.page - 1) })), next: () => call(controller.updateLocalDraft(record.draftId, { page: record.page + 1 })), rotate: () => call(controller.updateLocalDraft(record.draftId, { rotation: ((record.rotation + 90) % 360) as 0 | 90 | 180 | 270 })) } } : {}),
        reference: () => referenceOp.current(`local-${record.draftId}`),
        open: () => setFocusCard(`local-${record.draftId}`),
        sizing: { fits: false, manual: true }, resize: { preview: (box: ResizeBox) => setResizeBoxes(previous => ({ ...previous, [`local-${record.draftId}`]: boundedBox(box) })), commit: (box: ResizeBox) => call(controller.updateLocalDraft(record.draftId, { position: { x: box.x, y: box.y }, width: box.width, height: box.height, ...(parentId ? {} : { groupPlacementId: undefined, groupOrigin: undefined }) }).finally(() => clearResize(`local-${record.draftId}`))) }, saveMark: preview ? async (mark: PendingMark, text: string) => { const live = controller.localDraft(record.draftId); if (!live || live.revision !== record.revision) throw new Error(rootText.theLocalFileVersionHasChanged); await controller.updateLocalDraft(record.draftId, { selected: true, annotations: [...(live.annotations ?? []), { ...markExtent(mark), text, page: record.page, annotationId: crypto.randomUUID() }] }); } : undefined, lifecycle: controls, ...(preview ? { saveStroke: (points: Point2D[], style: DrawStyle) => strokeOp.current(`local-${record.draftId}`, points, style) } : {}), marks: localMarks(record), editMark: (mark: Annotation, text: string) => controller.setLocalMarkText(record.draftId, mark.annotationId, text, area?.areaId), removeMark: (mark: Annotation) => controller.removeLocalMark(record.draftId, mark.annotationId, area?.areaId), removeTask: record.selected ? () => call(controller.updateLocalDraft(record.draftId, { selected: false })) : undefined, removeTaskLabel: rowsText.removeRef, remove: () => call(controller.removeLocalDraft(record.draftId)), onOpenContextMenu: (x, y) => menuOpener.current(`local-${record.draftId}`, x, y),
      } };
    });
  }, [workflow, area?.areaId, area?.placements, localMembers, localParents, localCards, state.localDrafts, state.localPreviewEpoch, previews, pageCounts, controller]);
  // A card whose content did not change keeps its data object, so the memoized card skips rendering.
  const cardData = useRef(new StableCardData<CanvasNode['data']>()).current;
  const baseNodes = useMemo(() => {
    cardData.begin();
    // A group box counts the local drafts drawn in it too, and shows one as its cover when it has no other card.
    const localIn = new Map<string, CanvasNode[]>();
    for (const node of localNodes) { const parent = localParents.get(node.id); if (parent) localIn.set(parent, [...localIn.get(parent) ?? [], node]); }
    const counted = localIn.size ? rawNodes.map(node => {
      const locals = localIn.get(node.id), group = node.data.group; if (!group || !locals && node.type !== 'group-box') return node;
      const nested = new Set(localsWithin(node.id).map(member => member.id)); if (!nested.size) return node;
      const members = group.members + (locals?.length ?? 0), input = node.data.inputToggle, inside = localNodes.filter(local => nested.has(local.id));
      // Ticked when every member is an input: its placed cards through the group input, its local drafts each on their own.
      const checked = (!groupCardsOf(area, node.id).length || !!input?.checked) && inside.every(local => local.data.referenced);
      return { ...node, data: { ...node.data, details: [rootText.cardCount(members)], group: { ...group, members, ...(group.collapsed && !group.cover && locals ? { cover: coverOf(locals[0]) } : {}) }, ...(input ? { inputToggle: { checked, label: checked ? rowsText.removeRef : rowsText.useReference, toggle: () => { if (checked) unreferenceGroupOp.current(node.id); else referenceOp.current(node.id); } } } : {}) } };
    }) : rawNodes;
    const stable = [...counted, ...localNodes].map(node => { const data = cardData.get(JSON.stringify([viewKey, node.id]), node.data); return data === node.data ? node : { ...node, data }; });
    cardData.end(); return stable;
  }, [rawNodes, localNodes, localParents, area?.placements]);
  const runLayer = useMemo(() => path[0] ? { workflowId: path[0].view.workflow.workflowId, instancePath: path.slice(1).map(entry => entry.instanceId) } : undefined, [path]);
  const markedNodes = useMemo(() => workflowsEnabled ? markWorkflowRunNodes(baseNodes, controller, workflowRunFacts, area, runLayer) : baseNodes, [baseNodes, workflowRunFacts, area, runLayer, workflowsEnabled]);
  const positionKeys = useMemo(() => new Map(markedNodes.map(node => [node.id, JSON.stringify([viewKey, node.id])])), [markedNodes, viewKey]);
  /** The card at its shown size: a box being resized, or a fitted content height (never saved). */
  const sizedNode = (node: CanvasNode): CanvasNode => {
    const box = resizeBoxes[node.id], sizing = node.data.sizing;
    if (!box && !sizing) return node;
    const width = box?.width ?? node.width ?? 320, height = box?.height ?? rowData.heights.get(node.id) ?? shownHeight(node.height ?? 210, sizing?.manual ? 'manual' : undefined, !!sizing?.fits, fitHeights[node.id]);
    if (!box && width === node.width && height === node.height) return node;
    return { ...node, ...(box ? { position: { x: box.x, y: box.y } } : {}), width, height, measured: { width, height }, style: { ...node.style, width, height }, ...(node.data.intentHandles ? { handles: intentHandleBoxes(width, height) } : {}) };
  };
  // pen / shape: every card with a picture can be drawn on while the tool is active.
  const drawingOn: CardDrawing | undefined = useMemo(() => tool === 'pen' ? { tool: 'pen', style: drawingSettings.pen } : tool === 'shape' ? { tool: 'shape', style: drawingSettings.pen, shape: drawingSettings.shape } : undefined, [tool, drawingSettings]);
  const anchorContents = useAnchorContents(controller);
  const placedAnchors = useMemo(() => new Map(baseNodes.flatMap(node => {
    const artifact = node.data.manage?.artifact, anchor = artifact && anchorContents.get(anchorArtifactKey(artifact));
    return anchor ? [[node.id, anchor] as [string, AnchorV1]] : [];
  })), [baseNodes, anchorContents]);
  // Display decisions: a person's confirmed intent link between two cards outranks the composition's input purpose.
  const humanIntentPairs = useMemo(() => new Set(projectResourceRelations(state.resources, area?.placements ?? [], state.graphRelations.filter(relation => isIntentLink(relation) && relation.provenance === 'user')).relations.flatMap(relation => [JSON.stringify([relation.source.nodeId, relation.target.nodeId]), JSON.stringify([relation.target.nodeId, relation.source.nodeId])])), [state.resources, area?.placements, state.graphRelations]);
  const linkage = useMemo(() => assetLinkage({ anchors: placedAnchors, runs: state.runs, references: area?.draft.references ?? [], placements: area?.placements ?? [], resources: state.resources, resolveReference: placement => controller.placementReference(placement)?.artifactRef, localDrafts: state.localDrafts.filter(value => value.areaId === area?.areaId), inputPurpose: (runId, ref) => { const run = state.runs.find(value => value.runId === runId); return run ? inputPurposeOf(rowComposition(run, controller.messagesFor(run)), ref) : undefined; }, humanLinked: (source, target) => humanIntentPairs.has(JSON.stringify([source, target])) }), [placedAnchors, state.runs, area?.draft.references, area?.placements, state.resources, state.localDrafts, humanIntentPairs]);
  const [hoveredLinkageNode, setHoveredLinkageNode] = useState<string>();
  // Keep pointer tracking in the node presentation block; no card renderer or persisted placement gains hover state.
  useEffect(() => {
    const surface = flowSurface.current; setHoveredLinkageNode(undefined);
    if (!surface || tool !== 'select' || workflow) return;
    const nodeAt = (target: EventTarget | null) => {
      const element = (target as Element | null)?.closest?.('.react-flow__node');
      return element && surface.contains(element) ? element.getAttribute('data-id') ?? undefined : undefined;
    };
    const enter = (event: PointerEvent) => setHoveredLinkageNode(nodeAt(event.target));
    const leave = (event: PointerEvent) => setHoveredLinkageNode(nodeAt(event.relatedTarget));
    const clear = () => setHoveredLinkageNode(undefined);
    surface.addEventListener('pointerover', enter); surface.addEventListener('pointerout', leave); surface.addEventListener('pointerleave', clear);
    return () => { surface.removeEventListener('pointerover', enter); surface.removeEventListener('pointerout', leave); surface.removeEventListener('pointerleave', clear); };
  }, [area?.areaId, workflow, tool]);
  const linkageFocus = useMemo(() => tool === 'select' && !workflow ? [...selectedIds, ...(hoveredLinkageNode ? [hoveredLinkageNode] : []), ...(focusCard ? [focusCard] : [])] : [], [tool, workflow, placedAnchors, selectedIds, hoveredLinkageNode, focusCard]);
  /** The anchor each card shows, from the shared immutable parse cache the cards themselves render. */
  const shownAnchors = useMemo(() => new Map(baseNodes.flatMap(node => {
    const artifact = node.data.manage?.artifact, result = artifact && isAnchorArtifact(artifact) ? anchorCollection.results.get(anchorRefKey(artifact)) : undefined;
    return result && 'anchor' in result ? [[node.id, result.anchor] as [string, AnchorV1]] : [];
  })), [baseNodes, anchorCollection]);
  /**
   * Attention levels for cards (D2): the dock's turn is the centre; its impact circle stays lit, the far ring is
   * dimmed, satisfied anchors outside it go to the "satisfied n" list. Explicit pointing keeps the linkage highlight.
   */
  const attention = useMemo(() => {
    if (!area || workflow) return new Map<string, AttentionLevel>();
    const tasks = new Map(area.placements.filter(value => value.resourceRef.kind === 'task').map(value => [value.resourceRef.resourceId, value.placementId]));
    const runById = new Map(state.runs.map(run => [run.runId, run]));
    const rows: AttentionRow[] = area.runRefs.flatMap(runId => {
      const run = runById.get(runId), task = tasks.get(runId);
      if (!run || !task || archivedRuns.has(runId)) return [];
      const sourceRunId = run.continuationOfRunId ?? run.lineage?.sourceRunId ?? run.frozenInput.previousRunId;
      return [{ runId, members: [task, ...(taskOutputs.get(task)?.placed.map(value => value.placementId) ?? []), ...rowData.slots.filter(value => value.runId === runId).map(value => value.id)], terminal: run.phase === 'terminal', waiting: decisions.some(value => value.run.runId === runId), ...(sourceRunId ? { sourceRunId } : {}) }];
    });
    const anchors = [...shownAnchors].map(([id, anchor]) => ({ id, anchorId: anchor.anchorId, tension: anchorTension(anchor) }));
    const dockTask = dockRun && tasks.get(dockRun.runId);
    // Input cards are shared by every turn that read them (card-ownership D4): attention's rows stay one turn each,
    // and an input card takes the highest level among its owners' rows.
    return inputAttention(attentionLevels({ lens: cardView, focus: dockTask ? [dockTask] : [], rows, anchors, stale: staleById, neighbors: id => linkage.neighbors(id), pinned: attentionPinned }), rowData.ownership, runId => tasks.get(runId), { focus: 3, near: 2, far: 1, archive: 0 });
  }, [area, workflow, taskOutputs, state.runs, archivedRuns, rowData.slots, rowData.ownership, decisions, shownAnchors, dockRun?.runId, cardView, staleById, linkage, attentionPinned]);
  useDockConstraints(controller, workflow ? undefined : area, attention, shownAnchors, staleById, anchorCollection.latest.size);
  const archivedAnchors = useMemo(() => [...shownAnchors].filter(([id]) => attention.get(id) === 'archive').map(([id, anchor]) => ({ id, title: anchor.title })), [shownAnchors, attention]);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const highlights = useMemo(() => {
    const result = linkage.highlightSets(linkageFocus), owners = collapsedOwners(area?.placements ?? [], localCards);
    // Without explicit pointing, the far ring of the attention levels is dimmed; nothing dims when nothing is lit.
    if (!linkageFocus.length && [...attention.values()].some(level => level === 'focus' || level === 'near')) for (const [id, level] of attention) if (level === 'far') result.dim.add(id);
    // A pointed-at turn also lights the anchors it put back under review, however far away they sit (D17 L1).
    const pointedRuns = new Set(linkageFocus.flatMap(id => { const entry = taskOutputs.get(id); const ref = area?.placements.find(value => value.placementId === id)?.resourceRef; return entry ? [entry.runId] : ref?.kind === 'task' ? [ref.resourceId] : []; }));
    if (pointedRuns.size) for (const [id, anchor] of shownAnchors) { const reason = staleById.get(anchor.anchorId); if (reason?.reason === 'artifact' && pointedRuns.has(reason.byRunId)) { result.highlight.add(id); result.dim.delete(id); } }
    // A focused turn keeps its own row lit: its results (and a focused result's intent card) are never dimmed.
    if (result.highlight.size) for (const entry of taskOutputs.values()) {
      const row = [entry.taskPlacementId, ...entry.placed.map(value => value.placementId)];
      if (row.some(id => linkageFocus.includes(id))) for (const id of row) result.dim.delete(id);
    }
    for (const id of result.highlight) { const owner = owners.get(id); if (owner) { result.highlight.add(owner); result.dim.delete(owner); } }
    return result;
  }, [linkage, linkageFocus, area?.placements, localCards, taskOutputs, attention, shownAnchors, staleById]);
  const previousAnchorSelection = useRef<{ areaId?: string; versions: Map<string, string> }>({ versions: new Map() });
  useEffect(() => {
    const ids = tool === 'select' && !workflow ? selectedIds.filter(id => { const artifact = baseNodes.find(node => node.id === id)?.data.manage?.artifact; const placement = area?.placements.find(value => value.placementId === id); return !!placement && (!!artifact || placement.resourceRef.kind === 'document') && !resolveAnchorPlacement(placement, area!.placements, state.artifacts, state.resources, anchorCollection).historical; }) : [];
    const addressed = tool === 'select' && !workflow ? selectedIds : [];
    if (followSelectedTurn(controller, area, addressed, turnSelection.current)) setDockAnchorSelection(controller, area?.areaId, addressed);
    if (area) controller.prepareTurnDraft(area.areaId);
    const previous = previousAnchorSelection.current;
    const versions = new Map(ids.map(id => { const placement = area!.placements.find(value => value.placementId === id)!; const ref = controller.placementReference(placement)?.artifactRef; return [id, ref ? anchorRefKey(ref) : '']; }));
    previousAnchorSelection.current = { areaId: area?.areaId, versions };
    const added = ids.filter(id => previous.areaId !== area?.areaId || previous.versions.get(id) !== versions.get(id));
    // Selection uses the same exact-version reference path for every result and document.
    if (!frozen && area && added.length) call(controller.referenceMany(added, area.areaId));
  }, [controller, area?.areaId, selectedIds, baseNodes, tool, workflow, frozen]);
  /** A sketch attached to a card (draw-anywhere D3): a child placement of a card that is not a group box. */
  const attachedSketch = (id: string): boolean => {
    const placements = area?.placements ?? [], parent = placements.find(value => value.placementId === id)?.parentPlacementId;
    return !!parent && !isGroupPlacement(placements.find(value => value.placementId === parent));
  };
  /** The sketches attached to a card, cleared from its context menu. */
  const attachedSketchesOf = (id: string): string[] => (area?.placements ?? []).filter(value => value.parentPlacementId === id && attachedSketch(value.placementId) && baseNodes.find(node => node.id === value.placementId)?.data.ink).map(value => value.placementId);
  /**
   * A local draft shown through its body (a format previewed in the browser, not a picture) is drawn and marked on like
   * a synchronised card: strokes and marks go into the draft record, and synchronising carries them to the board.
   */
  const localDrawing = (node: CanvasNode): CanvasNode => {
    if (!node.id.startsWith('local-') || !node.data.body || node.data.saveStroke) return node;
    const record = controller.localDraft(node.id.slice(6)); if (!record) return node;
    const target: MarkTarget = { artifactRef: { artifactId: node.id, version: record.revision }, pageId: `page-${record.page}` };
    return { ...node, data: { ...node.data, markTarget: target,
      saveStroke: (points: Point2D[], style: DrawStyle) => strokeOp.current(node.id, points, style),
      saveMark: (mark: PendingMark, text: string) => saveLocalMark(record.draftId, record.revision, mark, text) } };
  };
  const saveLocalMark = async (draftId: string, revision: number, mark: PendingMark, text: string): Promise<void> => {
    const live = controller.localDraft(draftId); if (!live || live.revision !== revision) throw new Error(rootText.theLocalFileVersionHasChanged);
    await controller.appendLocalMark(draftId, { ...markExtent(mark), text, page: live.page, annotationId: mark.creation?.annotationId ?? newMarkId() }, area?.areaId);
    if (!live.selected) await controller.updateLocalDraft(draftId, { selected: true });
  };
  const nodes: CanvasNode[] = useMemo(() => {
    const chosen = new Set(selectedIds), several = chosen.size > 1;
    return markedNodes.map(sizedNode).map(localDrawing).map(node => {
      const position = nodePositions[positionKeys.get(node.id)!];
      const marking = markingNode === node.id, isSelected = chosen.has(node.id), draws = !!drawingOn && !!node.data.saveStroke;
      // Under pen / shape a sketch is drawn over, so it can be neither selected nor dragged by a press on it.
      const inked = !!drawingOn && !!node.data.ink;
      // Under pen / shape / mark mode no card moves from a press (draw-anywhere D4); a card without a drawing surface of
      // its own takes the stroke as a sketch attached to it, and a sketch attached to a card never takes a pointer (D3).
      const noDrawingSurface = node.type === 'resource' && (!!drawingOn || marking);
      const sketchable = !!drawingOn && (node.type === 'resource' || node.type === 'group-box') && !node.data.saveStroke && !node.data.ink;
      const attached = !!node.data.ink && attachedSketch(node.id);
      const className = [node.className, isSelected && several && 'is-multi-selected', sketchable && 'is-sketchable', attached && 'is-attached', highlights.highlight.has(node.id) && 'is-highlight-target', highlights.dim.has(node.id) && 'is-dimmed'].filter(Boolean).join(' ');
      return isSelected || position || marking || draws || inked || noDrawingSurface || className !== (node.className ?? '') ? { ...node, selected: isSelected, className, ...(noDrawingSurface ? { draggable: false } : {}), ...(inked || attached ? { selectable: false, draggable: false } : {}), ...(attached ? { focusable: false, style: { ...node.style, pointerEvents: 'none' as const } } : {}), ...(position ? { position } : {}), ...(marking ? { data: { ...node.data, marking, endMarking: () => setMarkingNode(undefined) } } : draws ? { data: { ...node.data, drawing: drawingOn } } : {}) } : node;
    });
  }, [markedNodes, selectedIds, nodePositions, positionKeys, markingNode, fitHeights, resizeBoxes, drawingOn, highlights, rowData, area?.placements, controller]);
  const referenceNodes = (ids: readonly string[]): boolean => {
    if (!area) return false;
    const eligible = ids.filter(id => baseNodes.find(node => node.id === id)?.data.reference);
    if (!eligible.length) return false;
    call((async () => {
      controller.recordReferenceSelection(area.areaId, eligible);
      if (!workflow) {
        const { local, placed } = partitionReferenceSelection(area.placements, eligible);
        if (placed.length === 1 && !local.length) {
          const placement = area.placements.find(value => value.placementId === placed[0]);
          if (placement?.resourceRef.kind === 'document' && placement.resourceRef.target) { await referenceDocumentSnapshot(controller, area, placement.placementId, placement.resourceRef.target, placement.resourceRef.label ?? rootText.document); return; }
        }
        // A group's local drafts go in with it; they are not on the service, so the group input cannot name them,
        // and a group holding only local drafts is no service input of its own.
        const served = placed.filter(id => !isGroupPlacement(area.placements.find(value => value.placementId === id)) || groupMembers(area.placements, id).length);
        if (served.length) await controller.referenceMany(served, area.areaId);
        const grouped = placed.flatMap(id => isGroupPlacement(area.placements.find(value => value.placementId === id)) ? localsWithin(id).map(member => member.id) : []);
        for (const id of new Set([...local, ...grouped])) await controller.updateLocalDraft(id.slice(6), { selected: true });
        return;
      }
      const expanded = [...new Set(eligible.flatMap(id => layout?.groups?.find(group => WORKFLOW_GROUP_PREFIX + group.groupId === id)?.instanceIds ?? [id]))];
      for (const id of expanded) {
        const data = baseNodes.find(node => node.id === id)?.data;
        if (data?.moduleRef) await referenceModuleDefinition(controller, area.areaId, id, data.moduleRef, data.title);
      }
      for (const id of eligible) {
        const group = layout?.groups?.find(value => WORKFLOW_GROUP_PREFIX + value.groupId === id);
        if (group) controller.rememberReferenceGroup(area.areaId, id, group.instanceIds);
      }
    })());
    return true;
  };
  referenceOp.current = id => { referenceNodes(selectedReferenceIds(selectedIds, id)); };
  strokeOp.current = async (id, points, style, target) => {
    const areaId = area?.areaId; if (!areaId || !area) return;
    const drawn = ++strokeCount.current, latest = () => drawn === strokeCount.current;
    try {
      const local = !area.placements.some(value => value.placementId === id) && id.startsWith('local-') ? controller.localDraft(id.slice(6)) : undefined;
      if (local) {
        const annotationId = newMarkId();
        await controller.appendLocalMark(local.draftId, { point: points[0]!, points, color: style.color, width: style.width, page: local.page, annotationId }, areaId);
        if (latest()) setLastMark({ areaId, annotationId, draftId: local.draftId });
        return;
      }
      const annotationId = await controller.markStroke(id, points, style, areaId, target);
      if (latest()) setLastMark({ areaId, annotationId });
    } catch (error) { controller.report(error); }
  };
  unreferenceGroupOp.current = id => {
    if (!area) return;
    const areaId = area.areaId, locals = localsWithin(id).filter(member => controller.localDraft(member.draftId)?.selected);
    call((async () => {
      if (controller.referenceGroups(areaId).some(value => value.groupId === id)) await controller.unreferenceGroup(id, areaId);
      // Cards that are inputs on their own (not through the group input) leave too.
      const current = controller.state.areas.find(value => value.areaId === areaId);
      for (const card of groupCardsOf(current, id)) if (current && isInput(current, card.placementId)) await controller.unreference(card.placementId, areaId);
      for (const member of locals) await controller.updateLocalDraft(member.draftId, { selected: false });
    })());
  };
  // Each grouped draft remembers where its box is drawn, so it keeps its place if the box goes while this browser is away.
  useEffect(() => {
    if (!area || workflow) return;
    const boxes = absoluteBoxes(area.placements);
    for (const local of localMembers) {
      const at = local.groupPlacementId ? boxes.get(local.groupPlacementId) : undefined;
      if (at && (local.groupOrigin?.x !== at.x || local.groupOrigin?.y !== at.y)) call(controller.updateLocalDraft(local.draftId, { groupOrigin: { x: at.x, y: at.y } }));
    }
  }, [area?.placements, localMembers]);
  // Canvas 11.8: a placeholder beside the source card for each pending/failed 3D generation (derived from the service job list).
  const generationPlaceholders = useMemo(() => workflow || !generationEnabled ? [] : generations.placeholders(area).filter(value => !nodes.some(node => node.id === value.id)), [generationEpoch, generationEnabled, workflow, area, state.resources, nodes]);
  const rootRelations = useMemo(() => projectResourceRelations(state.resources, area?.placements ?? [], state.graphRelations), [state.resources, area?.placements, state.graphRelations]);
  const displayedRelations = workflow?.draft.relations ?? rootRelations.relations;
  const allEdges: Edge[] = useMemo(() => {
    if (workflow) return retargetEdges(displayedRelations.map(relation => {
      const presentation = relationPresentation[relation.kind];
      return { id: relation.relationId, source: relation.source.nodeId, target: relation.target.nodeId, sourceHandle: relation.kind === 'data_binding' && relation.source.portId ? relation.source.portId : '@relation-out', targetHandle: relation.kind === 'data_binding' && relation.target.portId ? relation.target.portId : '@relation-in', label: presentation.label, className: `design-edge-${relation.kind}`, data: { kind: relation.kind }, markerEnd: { type: MarkerType.ArrowClosed, color: presentation.color }, style: { stroke: presentation.color, strokeDasharray: presentation.dash, strokeWidth: relation.kind === 'data_binding' ? 2 : 1.5 } };
    }), new Map((layout?.groups ?? []).filter(group => workflowGroupCollapsed(groupLayoutKey, group.groupId)).flatMap(group => group.instanceIds.map(id => [id, WORKFLOW_GROUP_PREFIX + group.groupId] as const))));
    // Task-area links run between the facing sides of the two cards; intent links draw with their purpose.
    // Canvas-space boxes for every card, including those hidden in collapsed groups, so their edges can be retargeted.
    const shown = new Map(nodes.map(node => [node.id, node]));
    const boxes = absoluteBoxes((area?.placements ?? []).map(value => shownPlacement(value, shown.get(value.placementId))), new Map(nodes.map(node => [node.id, node.position])));
    const graph = new Map(state.graphRelations.map(relation => [relation.relationId, relation]));
    const drawn: Edge[] = displayedRelations.flatMap(relation => {
      const from = boxes.get(relation.source.nodeId), to = boxes.get(relation.target.nodeId); if (!from || !to) return [];
      const sides = linkSides(from, to), stored = graph.get(relation.relationId), presentation = relationPresentation[relation.kind];
      if (stored && isIntentLink(stored)) {
        const linkState = intentLinkState(stored);
        return [{ id: relation.relationId, type: 'intent', source: relation.source.nodeId, target: relation.target.nodeId, ...sides, data: { kind: 'references', state: linkState, label: intentLinkLabel(stored) + (state.localDrafts.some(value => value.relationId === stored.relationId && !value.promoted) ? rootText.localSketch : ''), showLabel: true, open: (x: number, y: number) => linkEditorOpener.current({ relationId: relation.relationId, x, y }) }, markerEnd: { type: MarkerType.ArrowClosed, color: intentMarkerColor[linkState] } } as Edge];
      }
      return [{ id: relation.relationId, source: relation.source.nodeId, target: relation.target.nodeId, ...sides, label: presentation.label, className: `design-edge-${relation.kind}`, data: { kind: relation.kind }, markerEnd: { type: MarkerType.ArrowClosed, color: presentation.color }, style: { stroke: presentation.color, strokeDasharray: presentation.dash, strokeWidth: 1.5 } }];
    });
    // Output links are drawn from run state only: not stored relations, not editable, never relation context.
    // Task lineage is drawn from the persisted previousRunId: never stored as a relation, never editable.
    for (const link of lineageLinks(area?.placements ?? [], state.runs, boxes)) {
      // Auxiliary weight (D16 3.3): a 1 px outline-variant line; its label is quiet until the edge is hovered.
      const color = 'var(--md-sys-color-outline-variant)';
      drawn.push({ id: link.id, source: link.source, target: link.target, sourceHandle: link.sourceHandle, targetHandle: link.targetHandle, label: link.fork ? rootText.branch : rootText.continuation, className: `design-edge-lineage${link.fork ? ' is-fork' : ''}`, data: { kind: 'lineage' }, deletable: false, selectable: false, focusable: false, markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 }, labelBgStyle: { fill: 'var(--md-sys-color-surface)' }, style: { stroke: color, strokeWidth: 1, ...(link.fork ? { strokeDasharray: '6 3' } : {}) } });
    }
    for (const link of outputLinks([...taskOutputs.values()], boxes)) drawn.push({ ...link, className: 'design-edge-output', data: { kind: 'output' }, deletable: false, selectable: false, focusable: false, style: { stroke: 'var(--md-sys-color-outline-variant)', strokeWidth: 1 } });
    for (const link of linkage.tensionEdges(linkageFocus)) drawn.push({ ...link, className: 'design-edge-tension', data: { kind: 'references', transient: true }, deletable: false, selectable: false, focusable: false, style: { stroke: 'var(--md-sys-color-error)', strokeDasharray: '6 4', strokeWidth: 1.5 } });
    // Derived reference relation (D16): which cards a turn read, shown only while one end is focused; never a stored relation.
    for (const link of linkage.referenceEdges(linkageFocus)) drawn.push({ ...link, label: link.label ?? rowsText.reference, className: 'design-edge-reference', data: { kind: 'references', transient: true }, deletable: false, selectable: false, focusable: false, labelBgStyle: { fill: 'var(--md-sys-color-surface)' }, style: { stroke: 'var(--md-sys-color-outline-variant)', strokeDasharray: '4 3', strokeWidth: 1 } });
    const pendingFrom = pendingLink && boxes.get(pendingLink.source), pendingTo = pendingLink && boxes.get(pendingLink.target);
    if (pendingLink && pendingFrom && pendingTo) drawn.push({ id: 'pending-intent-link', type: 'intent', source: pendingLink.source, target: pendingLink.target, ...linkSides(pendingFrom, pendingTo), data: { kind: 'references', state: 'pending', label: pendingLink.suggesting ? rootText.suggesting : rootText.chooseAPurpose }, markerEnd: { type: MarkerType.ArrowClosed, color: intentMarkerColor.pending } } as Edge);
    // Edges of cards hidden in a collapsed group end at the group, on its facing side.
    return retargetEdges(drawn, collapsedOwners(area?.placements ?? [], localCards)).map(edge => {
      if (edge.sourceHandle !== undefined && edge.targetHandle !== undefined) return edge;
      const from = boxes.get(edge.source), to = boxes.get(edge.target);
      return from && to ? { ...edge, ...linkSides(from, to) } : edge;
    });
  }, [displayedRelations, workflow, nodes, state.graphRelations, state.localDrafts, localCards, pendingLink, taskOutputs, area?.placements, state.runs, linkage, linkageFocus]);
  // Labels cost a text measurement per edge; show them only where the reader is looking.
  const edges = useMemo(() => {
    const intentCount = allEdges.filter(edge => edge.type === 'intent').length, touches = (edge: Edge) => !!selected && (edge.source === selected || edge.target === selected);
    // Intent labels carry the link's meaning, so they show unless a dense canvas would pay for hundreds of them.
    const shown = allEdges.filter(edge => edge.data?.transient || edge.id === 'pending-intent-link' || (edge.data!.kind === 'output' || edge.data!.kind === 'lineage' ? visibleRelations.length > 0 : visibleRelations.includes(edge.data!.kind as DesignRelationKind))).map(edge => edge.type === 'intent'
      ? intentCount > INTENT_LABEL_BUDGET && edge.id !== 'pending-intent-link' && !touches(edge) ? { ...edge, data: { ...edge.data!, showLabel: false } } : edge
      : edge.data?.transient || touches(edge) || edge.data!.kind === 'lineage' ? edge : { ...edge, label: undefined });
    // A generation placeholder is linked to its source card by the pending link the service saves as iterated_from on completion.
    const boxes = new Map(nodes.map(node => [node.id, { ...node.position, width: node.width ?? 320, height: node.height ?? 210 }]));
    for (const placeholder of generationPlaceholders) {
      const anchor = boxes.get(placeholder.anchorId); if (!anchor) continue;
      shown.push({ id: `pending-${placeholder.id}`, type: 'intent', source: placeholder.id, target: placeholder.anchorId, ...linkSides({ ...placeholder.position, width: placeholder.width, height: placeholder.height }, anchor),
        selectable: false, focusable: false, deletable: false, data: { kind: 'references', state: 'pending', label: placeholder.phase === 'failed' || placeholder.phase === 'unplaced' ? rootText.iteratedFromIncomplete : rootText.iteratedFromGenerating, showLabel: true }, markerEnd: { type: MarkerType.ArrowClosed, color: intentMarkerColor.pending } } as Edge);
    }
    return shown;
  }, [allEdges, visibleRelations, selected, generationPlaceholders, nodes]);
  const editWorkflowRelation = async (id: string, change: (relation: DesignWorkflowView['draft']['relations'][number]) => DesignWorkflowView['draft']['relations'][number] | undefined) => {
    if (!workflow || workflow.publishedVersion !== undefined) throw Error(rootText.historicalVersionRelationsAreReadOnly);
    const relation = workflow.draft.relations.find(value => value.relationId === id);
    if (!relation || relation.kind === 'derived_from') throw Error(rootText.sourceRelationsAreReadOnly);
    const relations = workflow.draft.relations.flatMap(value => { if (value.relationId !== id) return [value]; const next = change(value); return next ? [next] : []; });
    const epoch = navigationEpoch.current;
    await controller.saveWorkflow(workflow.workflow.workflowId, { expectedRevision: workflow.draft.revision, title: workflow.draft.title, nodes: workflow.draft.nodes, relations, publicPorts: workflow.draft.publicPorts, ...(workflow.draft.documentRoles ? { documentRoles: workflow.draft.documentRoles } : {}) });
    const view = await controller.workflow(workflow.workflow.workflowId);
    if (epoch === navigationEpoch.current) setPath(previous => previous.map((entry, index) => index === previous.length - 1 ? { ...entry, view, title: view.workflow.title } : entry));
  };
  const removeRelation = (id: string) => editWorkflowRelation(id, () => undefined);
  /** The project resource behind a task-area card; intent links join resources, never placements. */
  const placementResource = async (placementId: string): Promise<DesignResource> => {
    const placement = area?.placements.find(value => value.placementId === placementId), ref = placement?.resourceRef;
    if (ref?.kind === 'group' && placement) return controller.ensureGroupResource(placement);
    if (ref?.kind === 'resource') {
      const resource = state.resources.find(value => value.resourceId === ref.resourceId && !value.trashedAt);
      if (resource) return resource;
    }
    if (ref?.kind === 'artifact') {
      const artifact = state.artifacts.find(value => value.artifactId === ref.resourceId && value.version === ref.version);
      if (artifact) return controller.ensureArtifactResource(artifact);
    }
    if (ref?.kind === 'task') {
      const run = state.runs.find(value => value.runId === ref.resourceId);
      return controller.ensureTaskResource(ref.resourceId, run?.frozenInput.intent ?? rootText.task);
    }
    throw new IntentLinkUnavailable(rootText.liveDocumentsAndWorkflowCardsCannotHave);
  };
  /**
   * A new link asks the decision gate for a purpose; the service keeps the answer as an unconfirmed,
   * dashed link and the editor opens on it. If the suggestion cannot be requested, the link stays
   * local until confirmed, and closing the editor leaves nothing behind.
   */
  const openPendingLink = (source: string, target: string) => {
    if (source === target) return;
    const from = baseNodes.find(node => node.id === source), to = baseNodes.find(node => node.id === target);
    if (!from?.data.intentHandles || !to?.data.intentHandles) { showToast(rootText.thisCardTypeCannotHaveIntentConnections); return; }
    const middle = flowRef.current?.flowToScreenPosition({ x: (from.position.x + (from.width ?? 0) / 2 + to.position.x + (to.width ?? 0) / 2) / 2, y: (from.position.y + (from.height ?? 0) / 2 + to.position.y + (to.height ?? 0) / 2) / 2 });
    const x = middle?.x ?? innerWidth / 2, y = middle?.y ?? innerHeight / 2, relationId = crypto.randomUUID();
    setPendingLink({ source, target, relationId, suggesting: true });
    void (async () => {
      const [sourceResource, targetResource] = await Promise.all([placementResource(source), placementResource(target)]);
      if (sourceResource.resourceId === targetResource.resourceId) throw new IntentLinkUnavailable(rootText.theseCardsReferenceTheSameFileNo);
      const result = await controller.suggestIntentLink(sourceResource.resourceId, targetResource.resourceId);
      if (result.suggestion) setSuggestions(previous => ({ ...previous, [result.relation.relationId]: result.suggestion! }));
      setPendingLink(undefined);
      linkEditorOpener.current({ relationId: result.relation.relationId, x, y });
    })().catch(error => {
      // The link can still be made by hand; only the suggestion is missing.
      if (error instanceof IntentLinkUnavailable || error instanceof Error && /同一份资料|暂不能建立/.test(error.message)) { setPendingLink(undefined); controller.report(error); return; } // han-allow: recognize legacy server validation text when no stable code is available
      setPendingLink({ source, target, relationId });
      setLinkEditor({ x, y });
    });
  };
  useEffect(() => {
    if (!linkSource) return;
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setLinkSource(undefined); } };
    window.addEventListener('keydown', cancel); return () => window.removeEventListener('keydown', cancel);
  }, [linkSource]);
  const connect = async (connection: Connection): Promise<void> => {
    if (!workflow) {
      if (!connection.source || !connection.target || connection.source === connection.target) return;
      openPendingLink(connection.source, connection.target);
      return;
    }
    if (workflow.publishedVersion !== undefined) throw new Error(rootText.historicalVersionsAreReadOnlyEditThe);
    const relations = [...workflow.draft.relations, { relationId: crypto.randomUUID(), kind: relationKind, source: { nodeId: connection.source, ...(relationKind === 'data_binding' && connection.sourceHandle ? { portId: connection.sourceHandle } : {}) }, target: { nodeId: connection.target, ...(relationKind === 'data_binding' && connection.targetHandle ? { portId: connection.targetHandle } : {}) } }];
    const epoch = navigationEpoch.current;
    await controller.saveWorkflow(workflow.workflow.workflowId, { expectedRevision: workflow.draft.revision, title: workflow.draft.title, nodes: workflow.draft.nodes, relations, publicPorts: workflow.draft.publicPorts, ...(workflow.draft.documentRoles ? { documentRoles: workflow.draft.documentRoles } : {}) });
    const view = await controller.workflow(workflow.workflow.workflowId); if (epoch === navigationEpoch.current) setPath(previous => previous.map((entry, index) => index === previous.length - 1 ? { ...entry, title: view.workflow.title, view } : entry));
  };
  const selectedNode = nodes.find(node => node.id === selected);
  // Opening properties must not cover the very card being inspected, especially in a narrow window. Pan only
  // on a selection change, preserving zoom and every placement; background run updates never move this view.
  useEffect(() => {
    if (!selectedNode || workflow || selectedNode.data.kind === 'task' || markingNode === selectedNode.id) return;
    const frame = requestAnimationFrame(() => {
      const flow = flowRef.current, panel = document.querySelector('.design-left-rail .stitch-session-dock')?.getBoundingClientRect();
      const node = flow?.getInternalNode(selectedNode.id);
      if (!flow || !panel || !node) return;
      const left = flow.flowToScreenPosition(node.internals.positionAbsolute).x;
      const right = left + (node.measured.width ?? node.width ?? 340) * flow.getViewport().zoom;
      const pan = rowRevealPan(left, right, window.innerWidth, panel.right + 16);
      if (pan) {
        const viewport = flow.getViewport(), next = { ...viewport, x: viewport.x - pan };
        void flow.setViewport(next, { duration: 0 }).then(() => persistViewport(next)).catch(error => controller.report(error));
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, area?.areaId, workflow, markingNode]);
  const overview = minimapShown(minimapChoice, nodes.length);
  const artifactLink = (nodeId: string, artifact: Artifact): string => {
    const url = new URL(canvasResourceUrl(location.href, { projectId: state.projectId, boardId: state.boardId, resourceKind: 'artifact', resourceId: artifact.artifactId, version: artifact.version }));
    url.searchParams.delete('canvasEnter'); url.searchParams.delete('canvasRoot'); url.searchParams.set('canvasPlacement', nodeId);
    return url.href;
  };
  const arrange = async (selectedId?: string) => {
    if (!workflow || !address || !area || arranging) return;
    const origin = area, epoch = navigationEpoch.current;
    const placed = new Set(layout?.nodes.map(value => value.instanceId) ?? []);
    const plan = planLocalLayout(nodes.map(node => ({ id: node.id, position: node.position, width: node.width ?? 320, height: node.height ?? 210, placed: placed.has(node.id) || !!nodePositions[positionKey(node.id)] })), allEdges.map(edge => ({ id: edge.id, source: edge.source, target: edge.target })), selectedId);
    if (!plan) { if (selectedId) showToast(rootText.noUnplacedNodesNearTheSelectedNode); return; }
    setArranging(true);
    try {
      const positions = placeLayout(plan, await calculateLayout(plan.nodes, plan.edges));
      if (epoch !== navigationEpoch.current || controller.active?.areaId !== origin.areaId) return;
      // Layout only fills nodes without a saved position, so undo returns each of them to unplaced.
      const moves = positions.map(node => ({ instanceId: node.instanceId, ...(layoutPositions.get(node.instanceId) ? { before: layoutPositions.get(node.instanceId)! } : {}), after: node.position }));
      await recordCanvasEdit(controller, origin.areaId, rootText.autoLayout, { kind: 'layout', address, moves }, current => {
        if (current.revision !== origin.revision) throw new Error(rootText.theLayoutHasChangedArrangeItAgain);
        return current;
      });
    } finally { setArranging(false); }
  };
  const canvasHistory = historyFor(controller);
  useSyncExternalStore(canvasHistory.subscribe, canvasHistory.snapshot);
  const undoEntry = area ? canvasHistory.peek(area.areaId, 'undo') : undefined, redoEntry = area ? canvasHistory.peek(area.areaId, 'redo') : undefined;
  /** Undo and redo are ordinary area edits on the controller's queue: they never start a run. */
  const stepHistory = (direction: HistoryDirection): boolean => {
    if (!area || !(direction === 'undo' ? undoEntry : redoEntry) || canvasHistory.busy) return false;
    call(stepCanvasHistory(controller, area.areaId, direction).then(entry => { if (entry) showToast(rootText.historyResult(direction === 'undo' ? rootText.undone : rootText.redone, entry.label)); }));
    return true;
  };
  const workflowEditor = useMemo(() => workflow && area ? h(WorkflowEditor, { controller, view: workflow, selected, parameterDrafts: controller.parameterDraftsFor(JSON.stringify([area.areaId, viewKey])), changed: view => setPath(previous => previous.map((entry, index) => index === previous.length - 1 ? { ...entry, view, title: view.workflow.title } : entry)) }) : null, [controller, workflow, selected, area?.areaId, viewKey, state.workflows]);
  const visibleResources = state.resources.filter(value => trashView ? !!value.trashedAt : !value.trashedAt);
  const persistViewport = async (viewport: CanvasTaskArea['viewport']): Promise<void> => {
    if (frozen) return;
    if (area && address && JSON.stringify(viewport) !== JSON.stringify(layout?.viewport)) await controller.edit(area.areaId, current => editWorkflowLayout(current, address, { viewport }));
    if (area && !workflow && JSON.stringify(viewport) !== JSON.stringify(area.viewport)) await controller.saveViewport(area.areaId, viewport);
  };
  type Drawer = 'history' | 'export' | 'compare' | 'library' | 'find' | 'basis' | 'storyboard';
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [drawer, setDrawer] = useState<Drawer>();
  // The library opened from the dock adds what is picked as an input; from the canvas it only places it.
  const [libraryInput, setLibraryInput] = useState(false);
  // Each request opens the live-document picker (task files) in the task drawer.
  const [scopeRequest, setScopeRequest] = useState(0);
  const [compareTarget, setCompareTarget] = useState<{ left: string; right?: string; view?: string; request: number }>();
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [toast, setToast] = useState<string>();
  const toastTimer = useRef<number | undefined>(undefined);
  const flowRef = useRef<ReturnType<typeof useReactFlow> | undefined>(undefined);
  // A new row (first turn, continuation or branch) whose intent card lands under the dock or past the window edge pans
  // the view just enough to show it (D16 4). Never a refit, and only while the view is where it was when the turn was accepted.
  // Keep each area's pending reveal while another area is being inspected; its late run must never move that other view.
  const rowPan = useRef(new Map<string, { runs: number; pending?: string; viewport?: CanvasTaskArea['viewport'] }>());
  useEffect(() => {
    const flow = flowRef.current;
    if (!area || workflow) return;
    const current = rowPan.current.get(area.areaId), runs = area.runRefs.length;
    if (!current) { rowPan.current.set(area.areaId, { runs }); return; }
    if (runs > current.runs) rowPan.current.set(area.areaId, { runs, pending: area.runRefs.at(-1), ...(flow ? { viewport: flow.getViewport() } : {}) });
    else if (runs !== current.runs) rowPan.current.set(area.areaId, { runs });
    const { pending, viewport: since } = rowPan.current.get(area.areaId)!;
    const placement = pending && area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === pending);
    if (!flow || !placement || !since) return;
    // Until its turn loads, the card stands at Cloud's seed; the row is placed (and revealed) once it is projected.
    if (!state.runs.some(run => run.runId === pending)) return;
    const unmoved = () => { const now = flow.getViewport(); return now.x === since.x && now.y === since.y && now.zoom === since.zoom; };
    // Use the final row projection rather than React Flow's asynchronously populated internal node store. The
    // seed can already be mounted while the collision-free column is still being adopted (or not mounted yet).
    const projected = nodes.find(node => node.id === placement.placementId);
    if (!projected || projected.parentId) return;
    const frame = requestAnimationFrame(() => {
      const dock = document.querySelector('.aimo-dialogue-dock')?.getBoundingClientRect();
      if (!dock) return;
      rowPan.current.set(area.areaId, { runs });
      // A person's view change cancels this reveal, even if they later restore the accepted viewport exactly.
      if (!unmoved()) return;
      const top = projected.position.y, height = projected.height ?? placement.height;
      const bottom = flow.flowToScreenPosition({ x: projected.position.x, y: top + height }).y;
      // A branch in a new column can land past the window edge: bring it in sideways just as far (row-collision).
      const left = flow.flowToScreenPosition(projected.position).x, right = flow.flowToScreenPosition({ x: projected.position.x + (projected.width ?? placement.width), y: top }).x;
      const pan = dockClearancePan(bottom, dock.top, window.innerHeight), sideways = rowRevealPan(left, right, window.innerWidth); if (!pan && !sideways) return;
      const viewport = flow.getViewport(), next = { ...viewport, x: viewport.x - sideways, y: viewport.y - pan };
      // An interrupted/unmounted d3 transition never resolves its completion promise. Save the target now so
      // switching areas mid-pan restores this row; a later user move still saves its own viewport onMoveEnd.
      void flow.setViewport(next, { duration: 200 }).catch(error => controller.report(error));
      void persistViewport(next).catch(error => controller.report(error));
    });
    return () => cancelAnimationFrame(frame);
  }, [area?.areaId, area?.runRefs.length, area?.placements, workflow, state.runs, nodes]);
  /**
   * A freehand sketch: one transparent picture, placed as a frameless card where it was drawn (one undo step). Drawn
   * on a card without a drawing surface, it is attached to that card (a child placement at the same place on it), so it
   * moves, folds, groups and is removed with it; on a row slot or a local draft (not placements) it stays free.
   */
  const saveInk = async (strokes: InkStroke[], box: InkBox, host?: string): Promise<void> => {
    const areaId = area?.areaId; if (!areaId) return;
    const ref = await controller.uploadSketch(await renderInk(strokes, box), inkName(), undefined, { kind: INK_KIND, areaId });
    const current = controller.state.areas.find(value => value.areaId === areaId); if (!current) return;
    // Offset from where the host is shown (after row layout and live moves), not where it is saved.
    const origin = host ? inkOrigin(absoluteBoxes(current.placements).get(host), flowRef.current?.getInternalNode(host)?.internals.positionAbsolute) : undefined;
    const placement: CanvasPlacement = { placementId: crypto.randomUUID(), resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: ref.version, pageId: 'page-1' }, ...(origin ? { parentPlacementId: host! } : {}), position: inkPosition(box, origin), width: box.width, height: box.height, collapsed: false, locked: false, sizing: 'manual' };
    await recordCanvasEdit(controller, areaId, rootText.drawing, { kind: 'patch', changes: [{ placementId: placement.placementId, index: current.placements.length, after: placement }] });
  };
  const inkStrokes = useCanvasInk({ surface: flowSurface, flow: flowRef, drawing: area && !frozen && !workflow ? drawingOn : undefined, scope: area?.areaId, save: saveInk, failed: error => { controller.report(error); showToast(rootText.drawingWasNotSaved(error instanceof Error ? errorMessage(error) : rootText.pleaseRetry)); } });
  const uploadInput = useRef<HTMLInputElement>(null);
  const copiedPlacement = useRef<CanvasTaskArea['placements'][number] | undefined>(undefined);
  const closeMenu = useCallback(() => setContextMenu(null), []);
  const toggleDrawer = (next: Drawer) => setDrawer(current => current === next ? undefined : next);
  const showToast = (text: string) => {
    setToast(text); window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(undefined), 2600);
  };
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  /** The only manual way into the experience libraries: one entry from a finished run and an optional note (no model call). */
  const writeExperience = (run: Run) => {
    void askText(rootText.saveToLibrary, rootText.noteOptional, '').then(note => {
      if (note === null) return;
      controller.api.request<ExperienceEntryDetail>('writeExperienceEntry', { body: { projectId: controller.state.projectId, runId: run.runId, ...(note.trim() ? { note: note.trim() } : {}) } })
        .then(detail => showToast(rootText.savedToLibrary(detail.entry.title)), (error: unknown) => showToast(error instanceof Error ? errorMessage(error) : rootText.couldNotSaveToLibraryTryAgain));
    });
  };
  const copyText = (text: string, done: string) => { navigator.clipboard.writeText(text).then(() => showToast(done), () => showToast(rootText.couldNotWriteToTheClipboardCopy)); };
  const copyCanvasLink = () => copyText(location.href, rootText.canvasLinkCopied);
  const compare = (artifact: Artifact) => { setCompareTarget(previous => ({ left: `${artifact.artifactId}@${artifact.version}`, request: (previous?.request ?? 0) + 1 })); setDrawer('compare'); };
  compareOp.current = group => {
    const [left, right] = group.artifactRefs;
    if (!left || !right) return;
    setCompareTarget(previous => ({ left: `${left.artifactId}@${left.version}`, right: `${right.artifactId}@${right.version}`, view: group.view, request: (previous?.request ?? 0) + 1 }));
    setDrawer('compare');
  };
  /** Expands every collapsed group around a card; resolves once the card can render, or undefined if nothing was collapsed. */
  const revealContainers = (nodeId: string): Promise<void> | undefined => {
    const placements = area?.placements ?? [], byId = new Map(placements.map(value => [value.placementId, value])), closed = new Set<string>();
    for (let parent = byId.get(nodeId)?.parentPlacementId; parent && !closed.has(parent); parent = byId.get(parent)?.parentPlacementId) if (byId.get(parent)?.collapsed) closed.add(parent);
    if (!closed.size || !area) return;
    return controller.edit(area.areaId, current => ({ ...current, placements: current.placements.map(value => closed.has(value.placementId) ? { ...value, collapsed: false } : value) }));
  };
  const focusNode = (nodeId: string) => {
    // Detail zoom also reveals a card folded into a stage strip.
    const fit = () => { setSelected(nodeId); const flow = flowRef.current; if (flow) void flow.fitView({ nodes: [{ id: nodeId }], includeHiddenNodes: true, minZoom: DETAIL_ZOOM, maxZoom: Math.max(1, DETAIL_ZOOM), padding: .5, duration: 300 }).catch(error => controller.report(error)); };
    const revealed = revealContainers(nodeId);
    if (!revealed) { fit(); return; }
    void revealed.then(() => requestAnimationFrame(() => requestAnimationFrame(fit))).catch(error => controller.report(error));
  };
  useEffect(() => { if (linkFocus) void revealContainers(linkFocus.nodeId)?.catch(error => controller.report(error)); }, [linkFocus?.nodeId, linkFocus?.epoch]);
  /** Return to the producing turn; the log drawer consumes its own UI request. */
  sourceOpener.current = runId => {
    if (!area || workflow) return;
    const run = controller.state.runs.find(value => value.runId === runId);
    const task = controller.active?.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
    if (!run || !task) return;
    controller.selectThread(area.areaId, run.conversationId, run.runId);
    controller.openLogFor(run.runId, task.placementId);
    focusNode(task.placementId);
  };
  staleRunOpener.current = runId => {
    if (!area || workflow) return;
    const task = area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId);
    openAttention([runId]);
    // A row a person folded is opened the way its own strip opens it, then the turn is focused with its log.
    if (task?.collapsed && !frozen) call(controller.setRowCollapsed(area.areaId, runId, false));
    requestAnimationFrame(() => sourceOpener.current(runId));
  };
  /** Unplaced results go in free slots under their task card; once all are cards, the chip focuses the first. */
  outputsOpener.current = entry => {
    if (!area || workflow) return;
    if (!entry.unplaced.length) { if (entry.placed[0]) focusNode(entry.placed[0].placementId); return; }
    const task = area.placements.find(value => value.placementId === entry.taskPlacementId); if (!task) return;
    const shown = new Map(nodes.map(node => [node.id, node]));
    // Free slots clear both the saved and the shown box: a fitted card can grow back to its content.
    const box = (value: CanvasTaskArea['placements'][number]) => { const sized = shownPlacement(value, shown.get(value.placementId)); return { ...value.position, width: Math.max(value.width, sized.width), height: Math.max(value.height, sized.height) }; };
    const slots = outputSlots(box(task), area.placements.map(box), entry.unplaced.length), areaId = area.areaId, scope = selectionKey, first = entry.unplaced[0]!;
    call((async () => {
      // Results put back in their row stay automatic, so the row lays them out and never avoids them.
      for (const [index, ref] of entry.unplaced.entries()) await controller.addArtifact(ref, areaId, slots[index], true);
      const placed = controller.active?.areaId === areaId ? controller.active.placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === first.artifactId && value.resourceRef.version === first.version) : undefined;
      if (placed) { setSelections(previous => ({ ...previous, [scope]: [placed.placementId] })); setLinkFocus({ scope, nodeId: placed.placementId, epoch: Date.now() }); }
      showToast(rootText.placed(entry.unplaced.length));
    })());
  };
  const focusDecision = (decision: OpenDecision) => {
    const placementId = decision.placementId;
    if (!placementId || workflow || !area) { setDrawer('history'); return; }
    if (area.placements.find(value => value.placementId === placementId)?.collapsed) call(controller.edit(area.areaId, current => ({ ...current, placements: current.placements.map(value => value.placementId === placementId ? { ...value, collapsed: false } : value) })));
    focusNode(placementId);
  };
  const managedResource = async (manage: ManagedResource): Promise<DesignResource> => manage.resource ? state.resources.find(value => value.resourceId === manage.resource!.resourceId) ?? manage.resource : controller.ensureArtifactResource(manage.artifact!, manage.placementId);
  const renameResource = (manage: ManagedResource, current: string) => call(askText(rootText.rename, rootText.name, current).then(async title => { if (title?.trim()) await controller.mutateResource(await managedResource(manage), 'rename', title.trim()); }));
  const copyResource = (manage: ManagedResource, current: string) => call(askText(rootText.createProjectCopy, rootText.name, rootText.copy(current)).then(async title => { if (title?.trim()) { await controller.copyResource(await managedResource(manage), title.trim()); showToast(rootText.projectCopyCreatedPlaceItOnThe); } }));
  const trashResource = (manage: ManagedResource, trashed: boolean) => call(managedResource(manage).then(resource => controller.mutateResource(resource, trashed ? 'restore' : 'trash')).then(() => showToast(trashed ? rootText.restoredFromTrash : rootText.movedToProjectTrashHistoricalTasksAnd2)));
  const uploads = uploadQueueFor(controller), localUploads = useSyncExternalStore(uploads.subscribe, uploads.snapshot);
  useEffect(() => () => uploads.clear(), [uploads]);
  const uploadFiles = async (files: File[], areaId: string, positions?: Array<{ x: number; y: number }>) => {
    showToast(rootText.uploadProgress(controller.localStagingEnabled ? rootText.savingLocally : rootText.uploading, files.length));
    const result = await uploads.add(files, areaId, positions);
    showToast(result.failed ? rootText.toUploadRetryOrRemoveOnThe(result.failed) : rootText.uploadComplete(controller.localStagingEnabled ? rootText.savedLocally : rootText.uploaded, result.uploaded));
  };
  /** Dropped and pasted files upload into the task area root; a sub-workflow has no place for them. */
  const uploadAt = (files: File[], origin: { x: number; y: number }) => {
    if (!area || !files.length) return;
    if (workflow) { showToast(rootText.returnToTheTaskAreaSRoot); return; }
    call(uploadFiles(files, area.areaId, files.map((_file, index) => cascade(origin, index))));
  };
  const cardOrigin = (point: { x: number; y: number }) => ({ x: Math.round(point.x - 170), y: Math.round(point.y - 125) });
  const pasteFiles = useRef<(event: ClipboardEvent) => void>(() => undefined);
  pasteFiles.current = event => {
    if (isTextEntry(event.target as Element | null) || isTextEntry(document.activeElement)) return;
    const files = pastedFiles(event.clipboardData); if (!area) return;
    const capture = captureFromHtml(event.clipboardData?.getData('text/html') ?? '', files);
    if (!files.length && !capture) return;
    event.preventDefault();
    // Next to the selected card, otherwise at the centre of the visible canvas.
    const anchor = selected ? baseNodes.find(node => node.id === selected) : undefined, surface = flowSurface.current?.getBoundingClientRect();
    const centre = surface && flowRef.current?.screenToFlowPosition({ x: surface.left + surface.width / 2, y: surface.top + surface.height / 2 });
    if (capture && !workflow) {
      call(pasteCapture(controller, capture, area.areaId, centre ? cardOrigin(centre) : { x: 0, y: 0 }));
      return;
    }
    uploadAt(files, anchor ? { x: anchor.position.x + (anchor.width ?? 340) + 40, y: anchor.position.y } : centre ? cardOrigin(centre) : { x: 0, y: 0 });
  };
  useEffect(() => {
    const paste = (event: ClipboardEvent) => pasteFiles.current(event);
    document.addEventListener('paste', paste); return () => document.removeEventListener('paste', paste);
  }, []);
  const uploadNodeCache = useRef(new WeakMap<Parameters<typeof uploadNodes>[0][number], UploadNode>()).current;
  // Person/AI folds and attention folds hide by one rule (card-ownership D2): a card goes when every turn that owns
  // it is folded, whichever way each was folded.
  const foldedMembers = new Set(foldedRows.flatMap(row => [...row.members, ...rowData.slots.filter(slot => slot.runId === row.run.runId).map(slot => slot.id)]));
  // A card shared by a person-folded turn and an attention-folded turn is in neither strip, yet all its owners are folded.
  // The final hidden set always comes from the union of manual folds and every archived turn; attention segments only
  // decide where strips are drawn, so a card whose owners sit in different segments still hides once all are folded.
  const crossFolded = rowData.ownership ? hiddenByFolds(rowData.ownership, [...foldedRows.map(row => row.run.runId), ...archivedRuns]) : new Set<string>();
  // A stage stands for everything its turns own: zoomed out those cards hide, and wrapping takes all of them.
  const stages = useMemo(() => workflow || !area ? [] : projectStageStrips(area.runRefs, state.runs, rowData.placements, runIds => rowData.ownership ? wrapMembers(rowData.ownership, runIds) : [], new Map(rowData.slots.map(slot => [slot.id, { ...slot.position, width: slot.width, height: slot.height }]))), [workflow, area, state.runs, rowData]);
  const openBasis = (ids?: string[]) => { setDesignEvidence(undefined); setBasisTargets(ids); setDrawer('basis'); };
  const openEvidence = (ref: string) => {
    const run = state.runs.find(value => ref === value.runId || ref === `run:${value.runId}`);
    if (run) { const node = area?.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === run.runId); if (node) setSelected(node.placementId); setDrawer('history'); return; }
    const artifact = state.artifacts.find(value => ref === `${value.artifactId}@${value.version}` || ref === `artifact:${value.artifactId}@${value.version}` || ref === `${value.artifactId}:${value.version}`);
    if (artifact) { controller.integration.inspectArtifact?.(artifact); return; }
    const artifactRef = /^(?:artifact:)?(.+)[@:](\d+)$/.exec(ref);
    if (artifactRef) { call(controller.api.request<Artifact>('getArtifact', { params: { id: artifactRef[1]! }, query: { version: Number(artifactRef[2]) } }).then(value => { if (value.projectId !== state.projectId) throw new Error('证据不属于当前项目'); controller.integration.inspectArtifact?.(value); })); return; }
    setDesignEvidence(ref); setDrawer('basis');
  };
  const checkCriterion = (criterionId: string) => { call(controller.submit(`检查设计条件 ${criterionId}，获取当前证据并说明不满足、未知或过期原因；必要的修正遵循当前审批设置。`, { designVerification: { mode: 'study', criterionIds: [criterionId], ...(basisDirection ? { directionId: basisDirection } : {}) } })); };
  const basisPanel = (ids?: string[]) => h(DesignBasisPanel, { mode: cardView, view: verification.view, resourceIds: ids, focusedCriterionId: focusedCriterion, onRefresh: () => verification.store.invalidate(), ...(!frozen ? { onCheck: checkCriterion, onDeliver: () => { call(controller.submit(`按${basisDirection ? `方向 ${basisDirection}` : '项目主依据'}完成方案，核验该范围内的必需条件并提供可查看的证据；未满足或未知条件如实说明。`, { designVerification: { mode: 'delivery', ...(basisDirection ? { directionId: basisDirection } : {}) } })); } } : {}), onEvidence: openEvidence });
  const flowNodes = useMemo(() => {
    const local = workflow || !area ? [] : localUploads.filter(entry => entry.areaId === area.areaId);
    const extra = [...(local.length ? uploadNodes(local, uploads, uploadNodeCache) : []), ...generationNodes(generationPlaceholders, generations, error => controller.report(error)), ...(noteDraft && !workflow && area ? [noteDraftNode(noteDraft, text => saveNote(area.areaId, noteDraft, text), () => setNoteDraft(undefined))] : [])];
    // Stage strips stand in for finished task sequences while zoomed out; their members are hidden there by CSS.
    const visibleStages = stages.filter(stage => !stage.members.some(id => foldedMembers.has(id)));
    const members = new Set(visibleStages.flatMap(stage => stage.members));
    // A stage folds when its widest card no longer holds a legible label (aimo-legible-zoom D2/D3): the strip and its
    // members carry that width bucket as a static class; the surface's merge-<bucket> class decides, without re-rendering.
    const widths = new Map(nodes.map(node => [node.id, node.width ?? 0]));
    const stageRow = new Map(visibleStages.map(stage => [stage.id, sizeBucket(Math.max(0, ...stage.members.map(id => widths.get(id) ?? 0)))]));
    const memberRow = new Map<string, SizeBucket>();
    for (const stage of visibleStages) for (const id of stage.members) if (!memberRow.has(id)) memberRow.set(id, stageRow.get(stage.id)!);
    const name = (ref: ArtifactRef) => state.artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version)?.name ?? rootText.deliverable;
    const staged = visibleStages.map((stage): CanvasNode => {
      const names = stage.deliverables.map(name);
      return { id: stage.id, type: 'stage', position: { x: stage.box.x, y: stage.box.y }, width: stage.box.width, height: stage.box.height, style: { width: stage.box.width, height: stage.box.height }, draggable: false, selectable: false, focusable: false, className: `stage-strip-node row-${stageRow.get(stage.id)}`,
        data: { verification: { summary: (verification.view.reconciled ? '' : '历史状态 · ') + verificationSummary(verification.view.projection, verificationTargets(stage.members, area?.placements ?? [], state.resources, state.runs)), open: () => openBasis(verificationTargets(stage.members, area?.placements ?? [], state.resources, state.runs)) }, title: stage.goal, kind: 'stage', kindText: rootText.completed2(stage.runCount), details: [...names.slice(0, 3), ...(names.length > 3 ? [`+${names.length - 3}`] : [])], wrap: () => createGroup(liftToCanvas(area?.placements ?? [], stage.members.map(id => localParents.get(id) ?? id))), open: () => void flowRef.current?.fitView({ nodes: stage.members.map(id => ({ id })), includeHiddenNodes: true, minZoom: DETAIL_ZOOM, padding: .2, duration: 300 }) } };
    });
    const folded = foldedRows.map((row): CanvasNode => {
      const task = nodes.find(node => node.id === row.task.placementId), position = task?.position ?? row.task.position;
      return { id: `row-fold:${row.run.runId}`, type: 'stage', position, width: 550, height: 76, style: { width: 550, height: 76 }, draggable: false, selectable: false, className: 'row-fold-strip',
        data: { title: row.run.frozenInput.intent, kind: 'stage', author: row.author, kindText: (row.run.phase === 'terminal' ? rowsText.rowCount : rowsText.rowCountRunning)(row.run.deliverableRefs?.length ?? 0), openLabel: rowsText.expandRow, open: () => { if (!frozen && area) { openAttention([row.run.runId]); call(controller.setRowCollapsed(area.areaId, row.run.runId, false)); } } } };
    });
    staged.push(...folded);
    // Attention folds (D3): the same row-fold strip, derived, without an author chip and without writing the placement.
    const attentionFolded = new Set(rowData.folds.flatMap(fold => fold.members));
    for (const fold of rowData.folds) {
      const runs = fold.runIds.flatMap(id => state.runs.find(run => run.runId === id) ?? []), first = runs[0]; if (!first) continue;
      // Zoomed out, a settled stage that covers these turns stands in for the strip.
      const inStage = fold.members.find(id => members.has(id));
      const deliverables = runs.reduce((count, run) => count + (run.deliverableRefs?.length ?? 0), 0);
      staged.push({ id: `attention-fold:${first.runId}`, type: 'stage', position: fold.position, width: 550, height: FOLD_HEIGHT, style: { width: 550, height: FOLD_HEIGHT }, draggable: false, selectable: false,
        className: ['row-fold-strip', 'is-attention-fold', inStage && `is-stage-member row-${memberRow.get(inStage)}`].filter(Boolean).join(' '),
        data: { title: first.frozenInput.intent, kind: 'stage', kindText: runs.length > 1 ? attentionText.foldedTurns(runs.length) : rowsText.rowCount(deliverables), ...(runs.length > 1 ? { details: [rowsText.rowCount(deliverables)] } : {}), openLabel: rowsText.expandRow, open: () => openAttention(fold.runIds) } });
    }
    // Static classes only: `size-<bucket>` from the card's width, and a stage member's row bucket. Zoom never enters here.
    const classed = (node: CanvasNode): CanvasNode => {
      const className = [node.className, `size-${sizeBucket(node.width)}`, members.has(node.id) && `is-stage-member row-${memberRow.get(node.id)}`].filter(Boolean).join(' ');
      const cached = classedNodes.get(node); if (cached?.className === className) return cached.node;
      const next = { ...node, className }; classedNodes.set(node, { className, node: next }); return next;
    };
    const shown = nodes.map(node => {
      // Direct pointing reveals an archived anchor without changing the dock's attention or row layout.
      const hideArchive = attention.get(node.id) === 'archive' && shownAnchors.has(node.id) && !linkageFocus.includes(node.id) && !highlights.highlight.has(node.id);
      const ids = verificationTargets([node.id], area?.placements ?? [], state.resources, state.runs);
      const related = verification.view.projection?.criteria.some(value => value.targets.some(target => ids.includes(target.resourceId)));
      if (related) node = { ...node, data: { ...node.data, verification: { summary: (verification.view.reconciled ? '' : '历史状态 · ') + verificationSummary(verification.view.projection, ids), open: () => openBasis(ids) } } };
      return foldedMembers.has(node.id) || attentionFolded.has(node.id) || crossFolded.has(node.id) || hideArchive ? { ...node, hidden: true } : classed(node);
    });
    return [...shown, ...staged, ...extra] as unknown as CanvasNode[];
  }, [nodes, localUploads, workflow, area?.areaId, generationPlaceholders, stages, state.artifacts, noteDraft, state.rowEpoch, state.scopeEpoch, state.runs, area, frozen, rowData.folds, attention, shownAnchors, linkageFocus, highlights, verification.view, state.resources]);
  // While Space is held no card drags (React Flow marks draggable nodes `nopan`), so a drag starting on a card pans.
  const panningNodes = useMemo(() => flowNodes.map(node => node.draggable === false ? node : { ...node, draggable: false }), [flowNodes]);
  /** A card copy, with all of a group's contents, saved as one edit and one undo step. */
  const duplicatePlacement = (source: CanvasTaskArea['placements'][number]) => {
    const current = area && !workflow ? controller.state.areas.find(value => value.areaId === area.areaId) : undefined; if (!current) return;
    let edit: ReturnType<typeof duplicatePlacementTree>;
    try { edit = duplicatePlacementTree(current, source); } catch (error) { controller.report(error); return; }
    const duplicate = edit.changes[0]!.after!;
    call(recordCanvasEdit(controller, current.areaId, rootText.createCardCopy, edit).then(() => setSelected(duplicate.placementId)));
    return duplicate;
  };
  const placementOf = (nodeId: string) => workflow ? undefined : area?.placements.find(value => value.placementId === nodeId);
  /** One remove, however many cards, is one undo step; the cards' contained children go with them. */
  const removeCards = (placementIds: string[]) => {
    const current = area && controller.state.areas.find(value => value.areaId === area.areaId); if (!current) return;
    call(recordCanvasEdit(controller, current.areaId, placementIds.length > 1 ? rootText.remove(placementIds.length) : rootText.removeCard, removalOf(current, placementIds)));
  };
  const workflowGroupOf = (nodeId: string) => nodeId.startsWith(WORKFLOW_GROUP_PREFIX) ? layout?.groups?.find(group => WORKFLOW_GROUP_PREFIX + group.groupId === nodeId) : undefined;
  const nodeBoxes = () => new Map(nodes.map(node => [node.id, { ...node.position, width: node.width ?? 320, height: node.height ?? 210 }]));
  const groupingSelection = (current: CanvasTaskArea, ids: readonly string[]) => workflow
    ? workflowGroupSelection(workflow.draft.nodes.map(node => node.instanceId), layout?.groups ?? [], ids)
    : placementGroupSelection(current, ids, localMembers);
  // Derived cards are never dropped silently (card-ownership D6): a row slot whose result exists becomes a real
  // card first; uploads in flight, note drafts and slots still waiting are named in a notice instead. The entry
  // points and the action share this one resolver, so a real card plus a materialisable slot can be grouped.
  const groupingOf = (current: CanvasTaskArea, nodeIds: readonly string[]) => resolveGrouping(nodeIds,
    id => !!workflow || current.placements.some(value => value.placementId === id) || localMembers.some(local => local.id === id),
    id => {
      const slot = rowData.slots.find(value => value.id === id); if (!slot) return undefined;
      const first = Math.min(...rowData.slots.filter(value => value.runId === slot.runId).map(value => value.index));
      const ref = [...taskOutputs.values()].find(entry => entry.runId === slot.runId)?.unplaced[slot.index - first];
      return ref ? { ref, position: slot.position } : undefined;
    },
    ids => groupingSelection(current, ids));
  const selectedGroup = area ? groupingOf(area, selectedIds) : { disabledReason: rootText.theTaskAreaHasChangedOrIs };
  /** Groups the chosen cards (or workflow nodes) under a named box, as one undo step. */
  const createGroup = (nodeIds: readonly string[]) => {
    const current = area && controller.state.areas.find(value => value.areaId === area.areaId); if (!current) return;
    const { slotCards, notReady, kept, disabledReason } = groupingOf(current, nodeIds);
    if (disabledReason) { showToast(disabledReason); return; }
    call(askText(rootText.createGroup, rootText.groupName, rootText.group).then(async title => {
      if (!title?.trim()) return;
      for (const card of slotCards) await controller.addArtifact(card.ref, current.areaId, card.position);
      const latest = controller.state.areas.find(value => value.areaId === current.areaId); if (!latest) throw new Error(rootText.theTaskAreaHasChangedOrIs);
      const made = slotCards.flatMap(({ ref }) => latest.placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === ref.artifactId && value.resourceRef.version === ref.version)?.placementId ?? []);
      const selection = groupingSelection(latest, [...kept, ...made]);
      if (selection.disabledReason) throw new Error(selection.disabledReason);
      let created: string | undefined;
      if (workflow && address) {
        const edit = groupWorkflowNodes(address, layout?.groups ?? [], layoutPositions, nodeBoxes(), selection.ids, title);
        await recordCanvasEdit(controller, current.areaId, rootText.createGroup, edit);
        created = (edit.kind === 'batch' ? edit.edits : [edit]).flatMap(part => part.kind === 'groups' ? part.changes.map(change => WORKFLOW_GROUP_PREFIX + change.groupId) : [])[0];
      } else created = await controller.groupRowCards(current.areaId, selection.ids, title, localMembers);
      if (created) setSelected(created);
      const left = notReady + (selection.skipped?.length ?? 0);
      showToast(left ? `${rootText.groupCreatedYouCanUndoThis} ${groupModelText.notReady(left)}` : rootText.groupCreatedYouCanUndoThis);
    }));
  };
  groupOps.current = {
    rename: id => {
      const current = area && controller.state.areas.find(value => value.areaId === area.areaId); if (!current) return;
      const group = workflowGroupOf(id), placement = current.placements.find(value => value.placementId === id);
      call(askText(rootText.renameGroup, rootText.groupName, group?.title ?? (placement ? groupTitle(placement) : rootText.group)).then(async title => {
        if (!title?.trim()) return;
        await recordCanvasEdit(controller, current.areaId, rootText.renameGroup, group && address ? renameWorkflowGroup(address, group, title) : renameGroupPlacement(current, id, title));
      }));
    },
    ungroup: id => {
      const current = area && controller.state.areas.find(value => value.areaId === area.areaId); if (!current) return;
      const group = workflowGroupOf(id);
      call(recordCanvasEdit(controller, current.areaId, rootText.ungroup, group && address ? ungroupWorkflow(address, group) : ungroupWithRelations(current, id, controller.state.graphRelations, localMembers)).then(() => { setSelected(undefined); showToast(rootText.ungroupedConnectionsToTheGroupRemovedYou); }));
    },
  };
  const deleteNodes = (nodeIds: readonly string[]) => {
    const removable = nodeIds.flatMap(id => { const node = baseNodes.find(value => value.id === id); return node?.data.remove ? [node] : []; });
    if (!removable.length) return false;
    const subject = removable.length === 1 ? rootText.quoted(removable[0]!.data.title) : rootText.selected(removable.length);
    void confirmAction(rootText.removeFromTaskArea, rootText.removeFromTheCurrentTaskAreaProject(subject), rootText.remove2).then(ok => { if (ok) { removeCards(removable.map(node => node.id)); setSelected(undefined); } });
    return true;
  };
  const reportFit = (placementId: string, height: number) => setFitHeights(previous => previous[placementId] !== undefined && Math.abs(previous[placementId]! - height) <= FIT_TOLERANCE ? previous : { ...previous, [placementId]: height });
  const clearResize = (placementId: string) => setResizeBoxes(previous => { if (!(placementId in previous)) return previous; const next = { ...previous }; delete next[placementId]; return next; });
  /** A drag-resize is one patch edit, one undo step; the live box stays until the save settles. */
  const commitResize = (placementId: string, box: ResizeBox) => {
    const current = area && !workflow ? controller.state.areas.find(value => value.areaId === area.areaId) : undefined;
    if (!current) { clearResize(placementId); return; }
    call(recordCanvasEdit(controller, current.areaId, rootText.resizeCard, resizePatch(current, placementId, box)).finally(() => clearResize(placementId)));
  };
  const restoreAutoSize = (placementId: string) => {
    const current = area && controller.state.areas.find(value => value.areaId === area.areaId); if (!current) return;
    call(recordCanvasEdit(controller, current.areaId, rootText.restoreAutomaticSize, restoreAutoPatch(current, placementId)));
  };
  /** Saves dropped or nudged positions of several cards as one edit and one undo step. */
  const saveMoves = (dropped: ReadonlyArray<{ id: string; position: { x: number; y: number } }>, label: string, viewport?: CanvasTaskArea['viewport']) => {
    if (!area) return;
    const local = dropped.filter(value => !workflow && !area.placements.some(placement => placement.placementId === value.id) && value.id.startsWith('local-') && controller.localDraft(value.id.slice(6)));
    // A draft drawn on its own because its box is gone is now placed by the user: it leaves that box for good.
    for (const move of local) call(controller.updateLocalDraft(move.id.slice(6), { position: move.position, ...(localParents.has(move.id) ? {} : { groupPlacementId: undefined, groupOrigin: undefined }) }));
    dropped = dropped.filter(value => !local.some(move => move.id === value.id));
    if (!dropped.length) return;
    const shown = new Map(baseNodes.map(node => [node.id, node.position])), moves = movedPositions(shown, dropped);
    if (address && workflow) {
      const boxes = new Map(baseNodes.map(node => [node.id, { ...node.position, width: node.width ?? 320, height: node.height ?? 210 }]));
      const groupEdits = moves.flatMap(move => { const group = workflowGroupOf(move.id), box = boxes.get(move.id); return group && box ? [moveWorkflowGroup(address, group, box, move.after, layoutPositions, boxes)] : []; });
      // A member dragged along with its own group moves once, with the group.
      const carried = new Set(moves.flatMap(move => workflowGroupOf(move.id)?.instanceIds ?? []));
      const layoutMoves = moves.filter(move => !move.id.startsWith(WORKFLOW_GROUP_PREFIX) && !carried.has(move.id)).map(move => ({ instanceId: move.id, ...(layoutPositions.get(move.id) ? { before: layoutPositions.get(move.id)! } : {}), after: move.after }));
      const allMoves = [...layoutMoves, ...groupEdits.flatMap(edit => edit.kind === 'batch' ? edit.edits.flatMap(part => part.kind === 'layout' ? part.moves : []) : [])];
      const keys = allMoves.map(move => ({ key: positionKey(move.instanceId), position: move.after }));
      setNodePositions(previous => ({ ...previous, ...Object.fromEntries(keys.map(value => [value.key, { ...value.position }])) }));
      const edit: CanvasEdit = groupEdits.length ? { kind: 'batch', edits: [...(layoutMoves.length ? [{ kind: 'layout' as const, address, moves: layoutMoves }] : []), ...groupEdits] } : { kind: 'layout', address, moves: layoutMoves };
      call(recordCanvasEdit(controller, area.areaId, label, edit, viewport ? current => editWorkflowLayout(current, address, { viewport }) : undefined)
        .then(() => setNodePositions(previous => {
          const settled = keys.filter(value => previous[value.key]?.x === value.position.x && previous[value.key]?.y === value.position.y);
          if (!settled.length) return previous;
          const next = { ...previous }; for (const value of settled) delete next[value.key]; return next;
        })));
      return;
    }
    if (!workflow) call(recordCanvasEdit(controller, area.areaId, label, { kind: 'move', moves: moves.map(move => ({ placementId: move.id, before: move.before, after: move.after })) }, viewport ? current => ({ ...current, viewport }) : undefined));
  };
  const handleNudgeNodes = (nodeIds: readonly string[], dx: number, dy: number) => {
    const moved = nodeIds.flatMap(id => { const node = baseNodes.find(value => value.id === id); return node && node.draggable !== false ? [{ id, position: { x: node.position.x + dx, y: node.position.y + dy } }] : []; });
    if (moved.length) saveMoves(moved, moved.length > 1 ? rootText.nudge(moved.length) : rootText.nudgePosition);
  };
  const runPlacement = (runId: string): string | undefined => area?.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === runId)?.placementId
    ?? area?.placements.find(value => { const ref = value.resourceRef; const artifact = ref.kind === 'artifact' ? state.artifacts.find(item => item.artifactId === ref.resourceId && item.version === ref.version) : ref.kind === 'resource' ? controller.artifactForResource(state.resources.find(item => item.resourceId === ref.resourceId)) : undefined; return artifact?.sourceRunId === runId; })?.placementId;

  useEffect(() => {
    const keepBrowserMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!event.altKey && target?.closest('.design-stage') && !target.closest('input, textarea')) event.preventDefault();
    };
    window.addEventListener('contextmenu', keepBrowserMenu, { capture: true });
    return () => window.removeEventListener('contextmenu', keepBrowserMenu, { capture: true });
  }, []);

  const openNodeContextMenu = (nodeId: string, x: number, y: number) => {
    // A local draft shown through its body is marked like a synced card (draw-anywhere 7.4).
    const found = baseNodes.find(value => value.id === nodeId), node = found && localDrawing(found); if (!node) return;
    const data = node.data, artifact = data.manage?.artifact, placement = placementOf(nodeId);
    const managed = data.manage, resource = managed?.resource && state.resources.find(value => value.resourceId === managed.resource!.resourceId);
    const anchor = artifact && isAnchorArtifact(artifact), anchorTitle = anchor ? anchorDisplayTitle(artifact, anchorContents) : data.title;
    const producer = artifact && state.runs.find(run => run.runId === artifact.sourceRunId);
    const projection = producer && artifact ? rowComposition(producer, controller.messagesFor(producer))?.projection?.[anchorContents.get(anchorArtifactKey(artifact))?.anchorId ?? ''] : undefined;
    // "AI recommended" marker: the composition's suggestion for this exact version, hidden once a person changed the projection (newer version) or the model view.
    const recommended = representationSuggestion(controller, producer, artifact, placement, artifact ? anchorContents.get(anchorArtifactKey(artifact)) : undefined);
    const groups: ContextMenuGroup[] = [
      { id: 'open', items: [
        ...(data.openIfc && data.ifc ? [{ id: 'ifc-tags', label: ifcTagsText.tags(data.ifc.entry.suggestion.objects.length), action: data.openIfc }] : []),
        ...(data.open ? [{ id: 'open', label: data.openLabel ?? rootText.open, shortcut: 'I', action: data.open }] : []),
        ...(data.preview ? [{ id: 'preview', label: rootText.preview, shortcut: '⇧P', action: () => window.open(data.preview, '_blank', 'noopener') }] : []),
        { id: 'focus', label: rootText.focus, shortcut: 'F', action: () => focusNode(nodeId) },
      ] },
      { id: 'design', title: rootText.design, items: [
        ...(anchor ? [
          { id: 'anchor-projection', label: assetLinkageText.projection, disabled: frozen, action: () => {
            if (frozen || !area) return;
            const areaId = area.areaId;
            window.setTimeout(() => setContextMenu({ x, y, targetType: 'node', targetId: nodeId, groups: [{ id: 'anchor-projections', title: assetLinkageText.projection, items: assetLinkageText.projections.map((type, index) => ({ id: `anchor-projection-${type}`, label: recommendedLabel(type, ['table', 'plan', 'section', 'elevation'][index] === recommended), checked: ['table', 'plan', 'section', 'elevation'][index] === projection, disabled: frozen, action: () => {
              call(prefillDock(controller, areaId, assetLinkageText.projectionIntent(anchorTitle, type)));
            } })) }] }), 0);
          } },
          { id: 'anchor-reference', label: rowsText.useReference, disabled: frozen, action: () => { if (!frozen) referenceOp.current(nodeId); } },
          { id: 'anchor-link', label: assetLinkageText.link, disabled: !!workflow || !data.intentHandles, action: () => { setLinkSource(nodeId); } },
        ] : !workflow ? constraintMenuItems(controller, area, placement, artifact, frozen, !!data.group, data.markTarget?.pageId) : []),
        ...(!workflow && data.intentHandles ? [linkSource && linkSource !== nodeId
          ? { id: 'link-here', label: rowsText.handover, action: () => { const source = linkSource; setLinkSource(undefined); openPendingLink(source, nodeId); } }
          : { id: 'link-from', label: rowsText.handover, action: () => { setLinkSource(nodeId); showToast(rootText.chooseACardToConnectClickIt); } }] : []),
        ...(!anchor && data.reference && (!data.referenced || selectedIds.length > 1 && selectedIds.includes(nodeId)) ? [{ id: 'reference', label: selectedIds.length > 1 && selectedIds.includes(nodeId) || data.group ? rowsText.useReference : data.referenceLabel ?? rowsText.useReference, shortcut: '⌥C', action: () => referenceOp.current(nodeId) }] : []),
        ...(!workflow && area ? [{ id: 'new-direction', label: rowsText.newDirection, disabled: frozen, action: () => { call(askText(rowsText.newDirection, rowsText.say, area.draft.intent).then(intent => intent?.trim() ? controller.submitParallel(intent.trim()) : undefined)); } }] : []),
        ...(data.removeTask ? [{ id: 'remove-task', label: data.removeTaskLabel ?? rowsText.removeRef, action: data.removeTask }] : []),
        ...(data.writeExperience ? [{ id: 'write-experience', label: rootText.saveToLibrary2, action: data.writeExperience }] : []),
        ...(data.saveMark ? [{ id: 'mark', label: rootText.markChanges, action: () => { setSelected(nodeId); setMarkingNode(nodeId); } }] : []),
        ...(() => { const sketches = attachedSketchesOf(nodeId); return sketches.length && !frozen ? [{ id: 'clear-sketches', label: canvasInkText.clearSketches(sketches.length), action: () => removeCards(sketches) }] : []; })(),
        ...(artifact ? [{ id: 'compare', label: rootText.compareDesignVersions, shortcut: '⌥V', action: () => compare(artifact) }] : []),
        ...(data.juxtapose ? [{ id: 'juxtapose', label: rowsText.juxtapose, action: data.juxtapose }] : []),
        ...(!workflow && workflowsEnabled ? workflowRunMenuItems(controller, area, placement, artifact) : []),
        ...(!workflow && workflowsEnabled ? workflowLaunchMenuItems(controller, area, placement) : []),
        ...(!workflow && generationEnabled ? modelGenerationMenuItems(modelGenerationStore(controller), area, placement, artifact, data.page?.current, request => setGenerationOptions({ ...request, x, y })) : []),
        ...(!workflow && generationEnabled ? modelGenerationResultMenuItems(modelGenerationStore(controller), artifact, request => setGenerationOptions({ ...request, x, y })) : []),
      ] },
      { id: 'document', title: rootText.hostDocument, items: [
        ...(data.moduleRef ? [{ id: 'exact-open', label: rootText.openExactVersion, action: () => { setSelected(nodeId); setExactOpen({ ...data.moduleRef!, title: data.title }); } }] : []),
        ...(data.useInConversation ? [{ id: 'use-in-conversation', label: data.useInConversation.label, disabled: data.useInConversation.disabled, action: data.useInConversation.action }] : []),
        ...(data.editDocument ? [{ id: 'edit-document', label: data.editDocument.label, disabled: data.editDocument.disabled, action: data.editDocument.action }] : []),
        ...(data.confirmOutput ? [{ id: 'confirm-output', label: data.confirmOutput.label, disabled: data.confirmOutput.disabled, action: data.confirmOutput.action }] : []),
      ] },
      { id: 'rhino-view', title: rootText.rhinoView, items: [
        ...(() => { const source = workflow ? undefined : captureSourceOf(state, placement); return source ? viewCaptureMenuItems([source], (chosen, labels) => captureView(chosen, labels)) : []; })(),
        ...(data.captureInfo ? [{ id: 'view-info', label: captureInfoText.info, checked: data.captureInfo.expanded, action: () => { setSelected(nodeId); if (data.collapsed) (data.unfold ?? data.toggleCollapsed)?.(); data.captureInfo!.toggle(); } }] : []),
        ...(data.viewCapture ? [{ id: 'view-restore', label: rootText.restoreThisViewInRhino, disabled: !!data.viewCapture.disabledReason, description: data.viewCapture.disabledReason, action: data.viewCapture.restore }] : []),
      ] },
      { id: 'page', title: rootText.page3, items: data.page ? [
        ...((data.page.count ?? 1) > 1 || artifact?.kind === 'pdf' || data.kind === 'local' ? [
          { id: 'page-previous', label: rootText.previousPage, disabled: data.page.current <= 1, action: data.page.previous },
          { id: 'page-next', label: rootText.nextPage, disabled: !!data.page.count && data.page.current >= data.page.count, action: data.page.next },
        ] : []),
        { id: 'rotate', label: rootText.rotate90Currently(data.rotation ?? 0), action: data.page.rotate },
      ] : [] },
      { id: 'resource', title: rootText.projectResource, items: managed ? [
        { id: 'rename', label: rootText.rename2, disabled: !!resource?.trashedAt, action: () => renameResource(managed, data.title) },
        { id: 'copy-resource', label: rootText.createProjectCopy2, disabled: !!resource?.trashedAt, action: () => copyResource(managed, data.title) },
        ...(artifact ? [
          { id: 'download', label: rootText.downloadFile, action: () => call(downloadArtifactHelper(controller.api, artifact)) },
          { id: 'copy-link', label: rootText.copyVersionLink, action: () => copyText(artifactLink(nodeId, artifact), rootText.versionLinkCopied) },
        ] : []),
        { id: 'trash', label: resource?.trashedAt ? rootText.restoreFromProjectTrash : rootText.moveToProjectTrash, destructive: !resource?.trashedAt, action: () => trashResource(managed, !!resource?.trashedAt) },
      ] : [] },
      ...(data.group ? [{ id: 'group', title: rootText.group, items: [
        { id: 'rename-group', label: rootText.renameGroup2, action: data.group.rename },
        { id: 'ungroup', label: rootText.ungroup, action: data.group.ungroup },
      ] }] : []),
      { id: 'card', title: rootText.card, items: [
        ...(!workflow && area && placement ? [{ id: 'ai-arrange', label: canvasArrangementText.menu, disabled: frozen || state.busy, action: () => openCanvasArrangement(controller, area.areaId, selectedIds.includes(nodeId) ? selectedIds : [nodeId]) }] : []),
        ...(selectedIds.length > 1 && selectedIds.includes(nodeId) ? [{ id: 'create-group', label: rootText.createGroup2, disabled: !!selectedGroup.disabledReason, description: selectedGroup.disabledReason, action: () => createGroup(selectedIds) }] : []),
        ...(data.toggleCollapsed ? [{ id: 'collapse', label: data.collapsed ? rootText.expandCard : rootText.collapseCard, action: data.toggleCollapsed }] : []),
        ...(data.restoreAutoSize ? [{ id: 'auto-size', label: rootText.restoreAutomaticSize, action: data.restoreAutoSize }] : []),
        ...(placement ? [{ id: 'duplicate', label: rootText.createCardCopy, shortcut: '⌘D', action: () => { duplicatePlacement(placement); } }] : []),
        ...(data.remove ? [{ id: 'remove', label: selectedIds.length > 1 && selectedIds.includes(nodeId) ? rootText.removeSelected(selectedIds.length) : rootText.removeFromCurrentTaskArea, shortcut: 'Delete', destructive: true, action: () => { deleteNodes(selectedIds.length > 1 && selectedIds.includes(nodeId) ? selectedIds : [nodeId]); } }] : []),
      ] },
    ];
    setContextMenu({ x, y, targetType: 'node', targetId: nodeId, groups: groups.filter(group => group.items.length) });
  };
  menuOpener.current = openNodeContextMenu;

  const openCanvasContextMenu = (x: number, y: number) => {
    if (!area) return;
    const kinds = ['data_binding', 'depends_on', 'references', 'navigates_to', 'contains'] as const;
    const groups: ContextMenuGroup[] = [
      // With several cards selected, the canvas menu acts on them first, as the selection toolbar does.
      ...(selectedIds.length > 1 ? [{ id: 'selection', title: rootText.selected2(selectedIds.length), items: [
        { id: 'create-group', label: rootText.createGroup2, disabled: !!selectedGroup.disabledReason, ...(selectedGroup.disabledReason ? { description: selectedGroup.disabledReason } : {}), action: () => createGroup(selectedIds) },
        ...(selectedIds.some(id => baseNodes.find(node => node.id === id)?.data.reference) ? [{ id: 'reference-selection', label: rowsText.useReference, action: () => { referenceNodes(selectedIds); } }] : []),
        ...(!workflow ? [{ id: 'remove-selection', label: rootText.removeSelected(selectedIds.length), destructive: true, action: () => { deleteNodes(selectedIds); } }] : []),
        { id: 'clear-selection', label: rootText.deselect, action: () => setSelected(undefined) },
      ] }] : []),
      { id: 'create', title: rootText.add, items: [
        { id: 'upload', label: rootText.uploadFiles, action: () => uploadInput.current?.click() },
        { id: 'library', label: rootText.addFromLibrary, action: () => { setLibraryInput(false); setDrawer('library'); } },
        { id: 'documents', label: rootText.addRhinoGrasshopperLiveDocument, action: () => { setDrawer('history'); setScopeRequest(value => value + 1); } },
        // Freehand drawing without a picture underneath; on a picture, pen draws straight onto the card.
        ...(!workflow ? [{ id: 'blank-sketch', label: rootText.blankSketch, action: () => setSketching(true) }] : []),
        ...(copiedPlacement.current && !workflow ? [{ id: 'paste', label: rootText.pasteCard, shortcut: '⌘V', action: () => { copiedPlacement.current = duplicatePlacement(copiedPlacement.current!); } }] : []),
        ...(workflowsEnabled ? [{ id: 'new-workflow', label: rootText.newWorkflow, action: () => call(askText(rootText.newWorkflow2, rootText.name, rootText.designWorkflow).then(async title => {
          if (!title) return;
          const view = await controller.newWorkflow(title);
          const created = controller.active?.placements.find(value => value.resourceRef.kind === 'workflow' && value.resourceRef.resourceId === view.workflow.workflowId);
          if (created) { navigationEpoch.current++; setPath([{ id: view.workflow.workflowId, instanceId: created.placementId, title, view }]); }
        })) }] : []),
      ] },
      ...(() => {
        const sources = workflow ? [] : captureSources(state, area), at = flowRef.current?.screenToFlowPosition({ x, y });
        const capture = (source: CaptureSource, labels: boolean) => captureView(source, labels, at && cardOrigin(at));
        // Past four documents the rest open in a follow-up menu at the same place (after this one closes).
        const more = (rest: CaptureSource[]): void => { window.setTimeout(() => setContextMenu({ x, y, targetType: 'canvas', groups: [{ id: 'rhino-view-more', title: rootText.otherRhinoViews, items: viewCaptureMenuItems(rest, capture, more, true) }] }), 0); };
        return sources.length ? [{ id: 'rhino-view', title: rootText.rhinoView, items: viewCaptureMenuItems(sources, capture, more) }] : [];
      })(),
      { id: 'area', title: rootText.taskArea, items: [
        ...(!workflow && area.placements.length ? [{ id: 'ai-arrange', label: canvasArrangementText.menu, disabled: frozen || state.busy, action: () => openCanvasArrangement(controller, area.areaId, selectedIds) }] : []),
        { id: 'new-area', label: rootText.newTaskArea, action: () => call(askText(rootText.newTaskArea2, rootText.name, rootText.newDesign).then(title => title ? controller.createArea(title) : undefined)) },
        { id: 'rename-area', label: rootText.renameCurrentTaskArea, action: () => call(askText(rootText.taskAreaName, rootText.name, area.title).then(title => title?.trim() ? controller.edit(area.areaId, current => ({ ...current, title: title.trim() })) : undefined)) },
        { id: 'collapse-area', label: area.collapsed ? rootText.expandTaskArea : rootText.collapseTaskArea, action: () => call(controller.setAreaCollapsed(area.areaId, !area.collapsed)) },
      ] },
      ...(workflow ? [{ id: 'relation', title: rootText.newConnectionType, items: kinds.map(kind => ({ id: `kind-${kind}`, label: rootText.relationDescription(relationPresentation[kind].label, relationPresentation[kind].description), checked: relationKind === kind, action: () => setRelationKind(kind) })) }] : []),
      { id: 'view', title: rootText.view3, items: [
        { id: 'fit', label: rootText.showAllCards, shortcut: '⇧1', action: () => void flowRef.current?.fitView({ ...controlsFitViewOptions, duration: 300 }) },
        { id: 'connections', label: visibleRelations.length ? rootText.hideConnections : rootText.showConnections, shortcut: 'X', action: () => setVisibleRelations(previous => previous.length ? [] : [...relationKinds]) },
        { id: 'find', label: rootText.findAndRelations, action: () => setDrawer('find') },
        ...(workflow ? [
          { id: 'arrange', label: arranging ? rootText.arranging : rootText.arrangeUnplacedNodes, disabled: arranging, action: () => call(arrange()) },
          ...(selected ? [{ id: 'arrange-selection', label: rootText.arrangeNearSelectedNodes, disabled: arranging, action: () => call(arrange(selected)) }] : []),
        ] : []),
        { id: 'undo', label: undoEntry ? rootText.undo(undoEntry.label) : rootText.undo2, shortcut: '⌘Z', disabled: !undoEntry || canvasHistory.busy, action: () => { stepHistory('undo'); } },
        { id: 'redo', label: redoEntry ? rootText.redo(redoEntry.label) : rootText.redo2, shortcut: '⌘⇧Z', disabled: !redoEntry || canvasHistory.busy, action: () => { stepHistory('redo'); } },
        { id: 'minimap', label: overview ? rootText.hideMinimap : rootText.showMinimap, action: () => { setMinimapChoice(!overview); storeMinimap(!overview); } },
      ] },
      { id: 'more', items: [
        { id: 'export', label: rootText.export2, shortcut: '⌘⇧E', action: () => setDrawer('export') },
        ...(workflow ? [{ id: 'copy-workflow-link', label: path[0]?.view.publishedVersion === undefined ? rootText.copyDraftLink : rootText.copyVersionLink, action: () => { const link = workflowLink(); if (link) copyText(link, rootText.workflowLinkCopied); } }] : []),
        { id: 'devices', label: rootText.myDevices, action: () => controller.showDevices() },
        { id: 'shortcuts', label: rootText.keyboardShortcuts2, shortcut: '?', action: () => setShortcutsModalOpen(true) },
      ] },
    ];
    setContextMenu({ x, y, targetType: 'canvas', groups });
  };

  const openEdgeContextMenu = (edgeId: string, x: number, y: number) => {
    const kinds = ['references', 'navigates_to', 'contains'] as const;
    let groups: ContextMenuGroup[];
    if (workflow) {
      const relation = workflow.draft.relations.find(value => value.relationId === edgeId);
      const readonly = !relation || workflow.publishedVersion !== undefined || relation.kind === 'derived_from';
      const portBound = relation?.kind === 'data_binding';
      groups = [
        { id: 'kind', title: rootText.relationType, items: (['depends_on', ...kinds] as const).map(kind => ({ id: kind, label: relationPresentation[kind].label, checked: relation?.kind === kind, disabled: readonly || portBound, action: () => call(editWorkflowRelation(edgeId, value => ({ ...value, kind, source: { nodeId: value.source.nodeId }, target: { nodeId: value.target.nodeId } }))) })) },
        { id: 'remove', items: [{ id: 'disconnect', label: readonly ? rootText.readOnlyRelation : rootText.disconnect, destructive: true, disabled: readonly, action: () => call(removeRelation(edgeId)) }] },
      ];
      if (portBound) groups[0]!.title = rootText.relationTypeDataConnectionsAreDeterminedBy;
    } else {
      const relation = state.graphRelations.find(value => value.relationId === edgeId);
      const editable = relation?.owner === 'user';
      if (relation && isIntentLink(relation)) {
        setContextMenu({ x, y, targetType: 'edge', targetId: edgeId, groups: [
          { id: 'intent', items: [{ id: 'edit', label: intentLinkState(relation) === 'suggested' ? rootText.confirmPurpose : rootText.editPurposeAndDescription, action: () => linkEditorOpener.current({ relationId: edgeId, x, y }) }] },
          { id: 'remove', items: [{ id: 'disconnect', label: rootText.disconnect, destructive: true, action: () => call(controller.removeResourceRelation(edgeId)) }] },
        ] });
        return;
      }
      groups = [
        { id: 'kind', title: editable ? rootText.relationType : rootText.systemGeneratedRelationReadOnly, items: kinds.map(kind => ({ id: kind, label: relationPresentation[kind].label, checked: relation?.kind === kind, disabled: !editable, action: () => call(controller.updateResourceRelation(edgeId, kind)) })) },
        { id: 'remove', items: [{ id: 'disconnect', label: rootText.disconnect, destructive: true, disabled: !editable, action: () => call(controller.removeResourceRelation(edgeId)) }] },
      ];
    }
    setContextMenu({ x, y, targetType: 'edge', targetId: edgeId, groups });
  };

  /**
   * Upload, generation and stage cards and output links: a menu of the actions they already show inline,
   * so a right-click on them never falls through to the canvas menu. False for every other object.
   */
  const openObjectContextMenu = (object: { type?: string; id: string; data?: unknown; source?: string; target?: string }, x: number, y: number): boolean => {
    let title: string, items: ContextMenuGroup['items'];
    if (object.type === 'upload') {
      const data = object.data as UploadNode['data'], status = data.upload.status;
      title = `${status === 'failed' ? rootText.uploadFailed : status === 'waiting' ? rootText.waitingToUpload : rootText.uploading2} · ${data.upload.name}`;
      items = status === 'failed' ? [{ id: 'retry', label: rootText.retry, action: data.retry }, { id: 'remove', label: rootText.remove3, destructive: true, action: data.remove }]
        : status === 'waiting' ? [{ id: 'remove', label: rootText.remove3, destructive: true, action: data.remove }]
        : [{ id: 'status', label: rootText.uploadingItWillBecomeAFileCard, disabled: true, action: () => undefined }];
    } else if (object.type === 'generation') {
      const data = object.data as GenerationNode['data'], phase = data.placeholder.phase, working = phase === 'preparing' || phase === 'queued' || phase === 'running' || phase === 'placing';
      title = working ? rootText.generating3dModel : phase === 'unplaced' ? rootText.model3dModelNotPlacedOnCanvas : rootText.model3dGenerationFailed;
      items = working ? [{ id: 'status', label: rootText.cannotCancelAfterSubmissionTheModelCard, disabled: true, action: () => undefined }]
        : [{ id: 'retry', label: rootText.retry, action: data.retry }, { id: 'remove', label: rootText.remove3, destructive: true, action: data.remove }];
    } else if (object.type === 'stage') {
      const data = object.data as CardData;
      title = `${data.title} · ${data.kindText ?? ''}`;
      items = [...(data.open ? [{ id: 'open', label: rootText.zoomInToViewTasks2, action: data.open }] : []), ...(data.wrap ? [{ id: 'wrap', label: rootText.wrapInContainer, action: data.wrap }] : [])];
    } else if ((object.data as { kind?: string } | undefined)?.kind === 'output' && object.source && object.target) {
      const { source, target } = object;
      title = rootText.taskOutputsGeneratedByExecutionReadOnly;
      items = [{ id: 'focus-task', label: rootText.focusTaskCard, action: () => focusNode(source) }, { id: 'focus-output', label: rootText.focusOutputCard, action: () => focusNode(target) }];
    } else return false;
    setContextMenu({ x, y, targetType: object.source ? 'edge' : 'node', targetId: object.id, groups: [{ id: 'object', title, items }] });
    return true;
  };

  const selectedArtifact = selectedNode?.data.manage?.artifact;
  const closeLinkEditor = () => { setLinkEditor(undefined); setPendingLink(undefined); };
  const resourceTitle = (resourceId: string) => area?.placements.find(value => value.resourceRef.kind === 'group' && value.resourceRef.resourceId === resourceId)?.resourceRef.label ?? state.resources.find(value => value.resourceId === resourceId)?.title ?? rootText.card;
  const placementArtifact = (placementId: string): ArtifactRef | undefined => {
    const ref = area?.placements.find(value => value.placementId === placementId)?.resourceRef;
    if (ref?.kind === 'artifact' && ref.version !== undefined) return { artifactId: ref.resourceId, version: ref.version };
    return ref?.kind === 'resource' ? state.resources.find(value => value.resourceId === ref.resourceId)?.artifactRef : undefined;
  };
  /** A card showing a resource, for drawing a sketch over what that card shows. */
  const resourceNode = (resourceId: string): CanvasNode | undefined => baseNodes.find(node => node.data.manage?.resource?.resourceId === resourceId || area?.placements.some(value => value.placementId === node.id && value.resourceRef.kind === 'group' && value.resourceRef.resourceId === resourceId));
  /** The picture a sketch is drawn over: an image card's file, or the page raster a PDF card currently shows. */
  const sketchBackground = (source: CanvasNode | undefined, artifact: Artifact | undefined): (() => Promise<string | undefined>) | undefined => {
    const backdrop = sketchBackdrop(artifact, source?.data.preview);
    return backdrop === 'file' ? () => controller.previewUrl({ artifactId: artifact!.artifactId, version: artifact!.version }) : backdrop ? () => Promise.resolve(backdrop.page) : undefined;
  };
  /** Sketches are drawn over the source card's image when it has one, and stored as project images. */
  const sketchTools = (base: ArtifactRef | undefined, current?: SketchReference, source?: CanvasNode): NonNullable<IntentLinkEditorProps['sketch']> => {
    const image = base && state.artifacts.find(value => value.artifactId === base.artifactId && value.version === base.version);
    const background = sketchBackground(source, image);
    return {
      ...(current ? { current } : {}),
      ...(background ? { background } : {}), ...(source?.data.rotation ? { rotation: source.data.rotation } : {}),
      upload: blob => controller.stageSketch(blob, rootText.connectionSketchPng(new Date().toISOString().replace(/[:.]/g, '-')), base),
      preview: ref => controller.sketchPreview(ref),
    };
  };
  const linkEditorProps = (editor: LinkEditorState): IntentLinkEditorProps => {
    const relation = editor.relationId ? state.graphRelations.find(value => value.relationId === editor.relationId) : undefined;
    if (relation) {
      const stale = intentLinkState(relation) === 'stale';
      const suggested = intentLinkState(relation) === 'suggested';
      return {
        x: editor.x, y: editor.y, title: rootText.connectionTitle(suggested ? rootText.confirmConnection : rootText.connection, resourceTitle(relation.sourceResourceId), resourceTitle(relation.targetResourceId)),
        ...(suggested ? { suggestion: suggestionText(suggestions[relation.relationId]) ?? (relation.purpose === 'unspecified' ? rootText.noSuggestionAvailableChooseAPurpose : rootText.thisSuggestedPurposeTakesEffectAfterConfirmation) } : {}),
        purpose: relation.purpose ?? 'unspecified', ...(relation.note ? { note: relation.note } : {}),
        ...(stale ? { stale: { affected: (relation.affectedResourceIds ?? []).map(resourceTitle) } } : {}),
        sketch: sketchTools(state.resources.find(value => value.resourceId === relation.sourceResourceId)?.artifactRef, (() => { const local = state.localDrafts.find(value => value.relationId === relation.relationId && !value.promoted); return local ? { kind: 'local-draft' as const, draftId: local.draftId, revision: local.revision } : relation.sketchAnnotationRef; })(), resourceNode(relation.sourceResourceId)),
        save: async (purpose, note, sketch, region) => { await controller.saveIntentLink({ relationId: relation.relationId, ...(editor.revision !== undefined ? { expectedRevision: editor.revision } : {}), sourceResourceId: relation.sourceResourceId, targetResourceId: relation.targetResourceId, purpose, note: sketch === null ? withSketchRegion(note, undefined) : region ? withSketchRegion(note, region) : note, ...(sketch !== undefined ? { sketchAnnotationRef: sketch } : {}), ...(editor.sourceVersion ? { sourceVersion: editor.sourceVersion } : {}), ...(editor.targetVersion ? { targetVersion: editor.targetVersion } : {}) }); },
        remove: () => controller.removeResourceRelation(relation.relationId),
        regenerate: () => {
          const affected = (relation.affectedResourceIds ?? []).map(resourceTitle);
          call(controller.edit(area!.areaId, current => ({ ...current, draft: { ...current.draft, intent: `「${resourceTitle(relation.sourceResourceId)}」已更新，请据此重新生成：${affected.join('、') || resourceTitle(relation.targetResourceId)}` } })).then(() => { showToast(rowsText.regenerationPrepared); document.querySelector<HTMLTextAreaElement>('.aimo-dock-textarea')?.focus(); })); // han-allow: model-only regeneration intent; independent of interface language
        },
        close: closeLinkEditor,
      };
    }
    const title = (placementId: string) => baseNodes.find(node => node.id === placementId)?.data.title ?? rootText.card;
    return {
      x: editor.x, y: editor.y, title: pendingLink ? rootText.newConnection(title(pendingLink.source), title(pendingLink.target)) : rootText.newConnection2, purpose: 'reference',
      sketch: sketchTools(pendingLink ? placementArtifact(pendingLink.source) : undefined, undefined, pendingLink ? baseNodes.find(node => node.id === pendingLink.source) : undefined),
      save: async (purpose, note, sketch, region) => {
        if (!pendingLink) return;
        const [source, target] = await Promise.all([placementResource(pendingLink.source), placementResource(pendingLink.target)]);
        if (source.resourceId === target.resourceId) throw new IntentLinkUnavailable(rootText.theseCardsReferenceTheSameFileNo);
        // A link already joining this pair in this direction is updated rather than duplicated.
        const existing = state.graphRelations.find(value => isIntentLink(value) && value.sourceResourceId === source.resourceId && value.targetResourceId === target.resourceId);
        await controller.saveIntentLink({ relationId: existing?.relationId ?? pendingLink.relationId, ...(existing ? { expectedRevision: existing.revision } : {}), sourceResourceId: source.resourceId, targetResourceId: target.resourceId, purpose, note: region ? withSketchRegion(note, region) : note, ...(sketch ? { sketchAnnotationRef: sketch } : {}), ...(source.contentVersion ? { sourceVersion: source.contentVersion } : {}), ...(target.contentVersion ? { targetVersion: target.contentVersion } : {}) });
      },
      close: closeLinkEditor,
    };
  };
  const focusedNode = focusCard ? baseNodes.find(node => node.id === focusCard) : undefined, focusedArtifact = focusedNode?.data.manage?.artifact;
  const focusedProgram = focusedNode && focusedArtifact?.mediaType === PROGRAM_MEDIA_TYPE ? { placementId: focusedNode.id, title: focusedNode.data.title, artifact: focusedArtifact } : undefined;
  const focusedRef = focusedNode?.data.kind === 'task' ? area?.placements.find(value => value.placementId === focusedNode.id)?.resourceRef : undefined;
  const focusedRun = focusedRef?.kind === 'task' ? state.runs.find(run => run.runId === focusedRef.resourceId) : undefined;
  const areaRuns = area ? state.runs.filter(run => area.runRefs.includes(run.runId)) : [];
  /** Switches the rail's tool; false when the tool does not apply to this layer. */
  const chooseTool = (next: CanvasTool): boolean => {
    if (!area || effectiveTool(next, !!workflow) !== next) return false;
    setMarkingNode(undefined);
    if (next !== 'note') setNoteDraft(undefined);
    setChosenTool(next); storeTool(principalId, next);
    return true;
  };
  const chooseDrawing = (next: DrawingSettings) => { setDrawingSettings(next); storeDrawing(principalId, next); };
  // The note of the mark just drawn: on the board, or on the local draft it was drawn on.
  const noteFor = (() => {
    if (!lastMark || lastMark.areaId !== area?.areaId) return undefined;
    const { areaId, annotationId, draftId } = lastMark, close = () => setLastMark(undefined);
    // A local draft synchronized since carries its marks on the board, under the same ids.
    const local = draftId ? controller.localDraft(draftId) : undefined;
    if (draftId && local && !local.promoted) {
      const mark = local.annotations?.find(value => value.annotationId === annotationId); if (!mark) return undefined;
      return { markKey: annotationId, initial: mark.text ?? '', onSave: (text: string) => controller.setLocalMarkText(draftId, annotationId, text, areaId), onClose: close };
    }
    const mark = state.board?.annotations.find(value => value.annotationId === annotationId); if (!mark) return undefined;
    return { markKey: annotationId, initial: mark.text ?? '', onSave: (text: string) => { const latest = controller.state.board?.annotations.find(value => value.annotationId === annotationId); return latest ? editMark(controller, areaId, latest, text) : Promise.reject(new Error(rootText.thisAnnotationHasBeenDeleted)); }, onClose: close };
  })();
  const endOneShot = () => { setChosenTool('select'); storeTool(principalId, 'select'); };
  /** Where a card goes beside another one, in canvas coordinates even when the anchor sits in a group. */
  const besideCard = (nodeId: string | undefined): { x: number; y: number } | undefined => {
    const anchor = nodeId ? baseNodes.find(node => node.id === nodeId) : undefined; if (!anchor) return undefined;
    const at = flowRef.current?.getInternalNode(anchor.id)?.internals.positionAbsolute ?? anchor.position;
    return { x: Math.round(at.x + (anchor.width ?? 340) + 60), y: Math.round(at.y) };
  };
  const visibleCentre = (): { x: number; y: number } => {
    const surface = flowSurface.current?.getBoundingClientRect(), centre = surface && flowRef.current?.screenToFlowPosition({ x: surface.left + surface.width / 2, y: surface.top + surface.height / 2 });
    return centre ? cardOrigin(centre) : { x: 0, y: 0 };
  };
  /** A saved sketch becomes an image card beside its source card, linked to it with the sketch attached. */
  /** Blank sketch: a freehand drawing without a picture underneath, saved as a project image in view (pen draws on pictures). */
  const saveSketch = async (image: Blob): Promise<void> => {
    if (!area) return;
    const areaId = area.areaId, ref = await controller.stageSketch(image, rootText.sketchPng(new Date().toISOString().replace(/[:.]/g, '-')));
    if ('kind' in ref) { await controller.updateLocalDraft(ref.draftId, { position: visibleCentre() }); showToast(rootText.sketchPlacedOnCanvas); return; }
    await controller.addArtifact(ref, areaId, visibleCentre());
    const placed = controller.state.areas.find(value => value.areaId === areaId)?.placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === ref.artifactId && value.resourceRef.version === ref.version);
    if (placed) setSelected(placed.placementId);
    showToast(rootText.sketchPlacedOnCanvas);
  };
  /** Capture Rhino view: the capture becomes an image card beside its document card, or where the canvas menu opened. */
  const captureView = (source: CaptureSource, labelSelection: boolean, at?: { x: number; y: number }) => {
    if (!area || workflow) return;
    const areaId = area.areaId; showToast(rootText.capturingRhinoView);
    call(captureRhinoView(controller, areaId, source.target, labelSelection, at ?? besideCard(source.placementId) ?? visibleCentre()).then(image => {
      const placed = controller.state.areas.find(value => value.areaId === areaId)?.placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === image.artifactId && value.resourceRef.version === image.version);
      if (placed) setSelected(placed.placementId);
      showToast(documentActionMessage({ action: 'view_capture' } as CanvasDocumentActionReceipt));
    }));
  };
  const restoreView = (record: ArtifactRef) => { showToast(rootText.restoringRhinoView); call(restoreRhinoView(controller, record, area?.areaId).then(showToast)); };
  const toolbarCaptureSources = captureSources(state, area, true);
  const captureFromToolbar = (button: HTMLButtonElement) => {
    if (!area || workflow || frozen || captureInFlight.current) return;
    const areaId = area.areaId;
    const capture = (source: CaptureSource, labels: boolean) => {
      // A menu may outlive a document connection or the active area.
      if (captureInFlight.current || controller.active?.areaId !== areaId) return;
      captureInFlight.current = true; setCapturing(true);
      call(captureRhinoViewForTurn(controller, areaId, source.target, labels, visibleCentre())
        .finally(() => { captureInFlight.current = false; setCapturing(false); }));
    };
    if (toolbarCaptureSources.length === 1) capture(toolbarCaptureSources[0]!, true);
    else if (toolbarCaptureSources.length > 1) {
      const rect = button.getBoundingClientRect(), x = rect.right, y = rect.top;
      const more = (rest: CaptureSource[]): void => { window.setTimeout(() => setContextMenu({ x, y, targetType: 'canvas', groups: [{ id: 'rhino-view-more', title: rootText.otherRhinoViews, items: viewCaptureMenuItems(rest, capture, more, true) }] }), 0); };
      setContextMenu({ x, y, targetType: 'canvas', groups: [{ id: 'rhino-view', title: rootText.rhinoView, items: viewCaptureMenuItems(toolbarCaptureSources, capture, more) }] });
    }
  };
  const saveNote = async (areaId: string, position: { x: number; y: number }, text: string): Promise<void> => {
    const placementId = await createNote(controller, areaId, text, position);
    setNoteDraft(undefined); endOneShot();
    if (placementId) setSelections(previous => ({ ...previous, [JSON.stringify([areaId, 'root'])]: [placementId] }));
    showToast(rootText.noteSaved);
  };
  const shortcutHandlers: CanvasShortcutHandlers = {
    help: () => setShortcutsModalOpen(value => !value),
    // Escape also leaves any tool, a card's mark mode and an unsaved new note.
    deselect: () => { setSelected(undefined); setMarkingNode(undefined); setNoteDraft(undefined); if (chosenTool !== 'select') endOneShot(); },
    tool: next => chooseTool(next),
    delete: () => deleteNodes(selectedIds),
    duplicate: () => { const placement = selected ? placementOf(selected) : undefined; if (!placement) return false; duplicatePlacement(placement); },
    copy: () => { const placement = selected ? placementOf(selected) : undefined; if (!placement) return false; copiedPlacement.current = structuredClone(placement); showToast(rootText.cardCopied); },
    paste: () => { if (!copiedPlacement.current || workflow) return false; copiedPlacement.current = duplicatePlacement(copiedPlacement.current); },
    export: () => setDrawer('export'),
    preview: () => { if (selectedNode?.data.preview) window.open(selectedNode.data.preview, '_blank', 'noopener'); else if (selectedNode?.data.open) selectedNode.data.open(); else return false; },
    connections: () => setVisibleRelations(previous => previous.length ? [] : [...relationKinds]),
    details: () => { if (!selectedNode?.data.open) return false; selectedNode.data.open(); },
    undo: () => stepHistory('undo'),
    redo: () => stepHistory('redo'),
    reference: () => referenceNodes(selectedIds),
    'select-all': () => setSelections(previous => ({ ...previous, [selectionKey]: flowNodes.filter(node => !node.hidden && node.selectable !== false).map(node => node.id) })),
    compare: () => { if (!selectedArtifact) return false; compare(selectedArtifact); },
    nudge: (dx, dy) => { if (selectedIds.length) handleNudgeNodes(selectedIds, dx, dy); },
    // F / ⇧2 do what "Focus" does: reveal collapsed containers, zoom to detail and save the view.
    focus: () => { if (!selected) return false; focusNode(selected); },
    viewportChanged: viewport => call(persistViewport(viewport)),
  };

  return h(FrozenWorkspace, { controller, frozen, children: null }, h('div', { className: `design-workspace${storyboardOpen ? ' is-storyboard-open' : ''}` },
    h('div', { className: 'cv3-header-gradient', 'aria-hidden': true }),
    h('header', { className: 'design-toolbar' },
      h('nav', { className: 'design-toolbar-left', 'aria-label': rootText.canvasHierarchy },
        controller.integration.onBackToProjects && h('button', { type: 'button', className: 'toolbar-btn toolbar-back-btn', onClick: controller.integration.onBackToProjects, 'aria-label': rootText.backToProjects, title: rootText.backToProjects }, '‹'),
        controller.integration.projectName && h('span', { className: 'design-project-name', title: controller.integration.projectName }, controller.integration.projectName),
        h('span', { className: 'toolbar-slash', 'aria-hidden': true }, '/'),
        h('select', { className: 'design-area-select', 'aria-label': rootText.currentTaskArea, value: area?.areaId ?? '', onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { navigationEpoch.current++; setPath([]); controller.selectArea(event.target.value); } }, ...state.areas.map(value => h('option', { key: value.areaId, value: value.areaId }, value.title))),
        path.length > 0 && h('button', { type: 'button', className: 'breadcrumb-item-btn', onClick: () => { navigationEpoch.current++; setPath([]); } }, area?.title ?? rootText.taskArea),
        ...path.map((entry, index) => h('button', { key: `${entry.id}:${index}`, type: 'button', className: 'breadcrumb-item-btn', 'aria-current': index === path.length - 1 ? 'location' : undefined, onClick: () => { navigationEpoch.current++; setPath(previous => previous.slice(0, index + 1)); } }, rootText.workflowBreadcrumb(entry.title, entry.view.publishedVersion))),
        area && h(StatusBar, { controller, run: activeRun, devices: state.devices, decisions, onOpenTimeline: () => toggleDrawer('history'), onFocusDecision: focusDecision, storyboardOpen, onToggleStoryboard: () => setStoryboardOpen(value => !value), viewMode, onViewMode: mode => { setViewMode(mode); try { localStorage.setItem(STAGE_VIEW_KEY, mode); } catch { /* view preferences are optional */ } } }),
      ),
      h('div', { className: 'design-toolbar-right' },
        h(ProjectRuntimeControl, { controller }),
        h('button', { type: 'button', className: `toolbar-btn ${drawer === 'basis' ? 'is-active' : ''}`, 'aria-pressed': drawer === 'basis', onClick: () => openBasis() }, `设计依据 · ${currentVerificationReady(verification.view) ? '当前范围就绪' : cardView === 'present' ? '部分成果 · 有验证缺口' : '尚有验证缺口'}`),
        h('button', { type: 'button', className: `toolbar-btn ${drawer === 'storyboard' ? 'is-active' : ''}`, 'aria-pressed': drawer === 'storyboard', onClick: () => setDrawer(drawer === 'storyboard' ? undefined : 'storyboard') }, '设计过程'),
        area && h(ProjectExecutionSettings, { controller, area }),
        h('div', { className: 'design-history-actions', role: 'group', 'aria-label': rootText.undoAndRedo },
          h('button', { type: 'button', className: 'toolbar-btn', disabled: !undoEntry || canvasHistory.busy, title: undoEntry ? rootText.undo3(undoEntry.label, formatShortcut('⌘Z')) : rootText.nothingToUndo, onClick: () => { stepHistory('undo'); } }, rootText.undo2),
          h('button', { type: 'button', className: 'toolbar-btn', disabled: !redoEntry || canvasHistory.busy, title: redoEntry ? rootText.redo3(redoEntry.label, formatShortcut('⌘⇧Z')) : rootText.nothingToRedo, onClick: () => { stepHistory('redo'); } }, rootText.redo2),
        ),
        h('span', { className: `design-save-state ${state.saving ? 'is-saving' : state.busy ? 'is-busy' : controller.hasUnsavedChanges ? 'is-dirty' : 'is-clean'}`, role: 'status' }, state.saving ? rootText.saving : state.busy ? rootText.loading : controller.hasUnsavedChanges ? rootText.unsaved : state.localDrafts.some(value => !value.promoted) ? rootText.savedToCloudLocalFilesPresent : rootText.saved),
        h('button', { type: 'button', className: `toolbar-btn ${drawer === 'export' ? 'is-active' : ''}`, 'aria-pressed': drawer === 'export', onClick: () => toggleDrawer('export') }, rootText.export),
        h('button', { type: 'button', className: 'toolbar-btn', onClick: copyCanvasLink, title: rootText.copyCanvasLink }, rootText.share),
      ),
    ),
    state.preparing && h('div', { className: 'local-draft-preparation', role: 'status' }, rootText.preparingFiles(state.preparing.completed, state.preparing.total), h('button', { type: 'button', onClick: () => controller.cancelLocalPreparation() }, rootText.cancelPreparation)),
    state.error && h('div', { className: 'design-error', role: 'alert' }, state.error, h('button', { type: 'button', onClick: () => call(controller.load()) }, rootText.reload)),
    h('div', {
      className: 'design-stage',
      onContextMenu: (event: React.MouseEvent) => {
        const target = event.target as HTMLElement | null;
        if (event.altKey || target?.closest('.design-task-drawer, .aimo-dialogue-dock, .aimo-context-menu, .stitch-session-dock, .stitch-agent-widget, input, textarea')) return;
        event.preventDefault();
        if (!target?.closest('.design-resource-card, .design-upload-card, .stage-strip-card, .design-group-box, .react-flow__node, .react-flow__edge')) openCanvasContextMenu(event.clientX, event.clientY);
      },
    },
      storyboardOpen && h(Storyboard, { controller, anchors: anchorContents, onClose: () => setStoryboardOpen(false), onSelect: areaId => { navigationEpoch.current++; setPath([]); controller.selectArea(areaId); setStoryboardOpen(false); } }),
      area && h(ReactFlowProvider, { key: `${area.areaId}:${viewKey}`, children: null },
        h(FlowBridge, { flowRef }),
        h(CanvasKeyboardController<CanvasNode>, { selectedNode, hasSelection: selectedIds.length > 0, toolActive: tool !== 'select' || !!markingNode || !!noteDraft, handlers: frozen ? { help: shortcutHandlers.help, deselect: shortcutHandlers.deselect, connections: shortcutHandlers.connections } : shortcutHandlers }),
        h('div', { className: `design-flow-column ${areaCollapsed ? 'is-collapsed' : ''}` },
          linkFocus?.scope === selectionKey && h(LinkFocus, { request: linkFocus, done: () => setLinkFocus(undefined) }),
          workflowsEnabled && linkedModule && h('section', { 'aria-label': rootText.linkedModuleVersion, className: 'design-relations' }, h('button', { type: 'button', onClick: () => setLinkedModule(undefined) }, rootText.closeModuleDetails), h(ModulePicker, { key: `${linkedModule.moduleId}:${linkedModule.version}`, controller, disabled: true, viewOnly: true, initialVersion: linkedModule, add: async () => {} })),
          h('aside', { className: `design-task-drawer design-find-drawer ${drawer === 'find' ? 'is-open' : 'is-closed'}`, 'aria-label': rootText.findAndRelations2, 'aria-hidden': drawer !== 'find', inert: drawer !== 'find' },
            h('div', { className: 'design-task-drawer-header' }, h('span', { className: 'drawer-title' }, rootText.findAndRelations2), h('button', { type: 'button', className: 'drawer-close-btn', onClick: () => setDrawer(undefined), 'aria-label': rootText.closeFindAndRelations }, h(CloseIcon, { size: 14 }))),
            drawer === 'find' && h('div', { className: 'design-find-drawer-body' },
              h(CanvasSearch, { key: `${area.areaId}:${viewKey}`, items: nodes.map(node => ({ id: node.id, title: node.data.title, details: node.data.details })), select: focusNode, searchProject: searchProjectWorkflows, openMatch: openSearchMatch }),
              workflow && h(RelationPanel, { nodes: workflow.draft.nodes, relations: workflow.draft.relations, visible: visibleRelations, readonly: workflow.publishedVersion !== undefined, inspect: setSelected, remove: removeRelation, toggle: kind => setVisibleRelations(previous => previous.includes(kind) ? previous.filter(value => value !== kind) : [...previous, kind]) }),
              !workflow && state.graphRelations.length > 0 && h(RelationPanel, { nodes: nodes.map(node => ({ instanceId: node.id, kind: 'action' as const, title: node.data.title, ports: [] })), relations: rootRelations.relations, visible: visibleRelations, readonly: false, readonlyIds: state.graphRelations.filter(relation => relation.owner !== 'user').map(relation => relation.relationId), fixedKindIds: state.graphRelations.filter(isIntentLink).map(relation => relation.relationId), inspect: setSelected, remove: id => controller.removeResourceRelation(id), update: (id, kind) => controller.updateResourceRelation(id, kind), toggle: kind => setVisibleRelations(previous => previous.includes(kind) ? previous.filter(value => value !== kind) : [...previous, kind]) }),
              !workflow && h(ResourceRelationCreator, { controller, resources: visibleResources }),
              !workflow && rootRelations.unmapped > 0 && h('small', { role: 'status' }, rootText.projectUnmappedInThisViewEndpointsAre(rootRelations.unmapped)),
            ),
          ),
          workflowEditor,
          h('section', {
            ref: flowSurface, className: `design-flow-surface zoom-${zoomTier.current} ${[...legible.current].join(' ')} view-${cardView} is-tool-${tool}`, 'aria-label': rootText.layeredDesignCanvas,
            onDragOver: (event: React.DragEvent<HTMLElement>) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } },
            onDrop: (event: React.DragEvent<HTMLElement>) => {
              if (frozen || !event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              const point = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
              uploadAt([...event.dataTransfer.files], point ? cardOrigin(point) : { x: 0, y: 0 });
            },
          },
            !areaCollapsed && archivedAnchors.length > 0 && h('div', { className: 'attention-archive nodrag nopan' },
              h('button', { type: 'button', 'aria-expanded': archiveOpen, title: attentionText.satisfiedList, onClick: () => setArchiveOpen(value => !value) }, attentionText.satisfiedCount(archivedAnchors.length)),
              archiveOpen && h('ul', { 'aria-label': attentionText.satisfiedList }, ...archivedAnchors.map(entry => h('li', { key: entry.id },
                h('button', { type: 'button', title: entry.title, onClick: () => { setArchiveOpen(false); openAttention([entry.id]); requestAnimationFrame(() => focusNode(entry.id)); } }, entry.title))))),
            !workflow && h('div', { className: 'row-area-suggestion nodrag nopan' },
              !areaCollapsed && areaOverview?.suggested && h(CanvasAuthorChip, { author: 'agent', pending: true, label: rowsText.collapseSuggestion, disabled: frozen || state.saving, onConfirm: () => call(controller.setAreaCollapsed(area.areaId, true, areaOverview.key)) }),
              ...controller.canvasEditProposals(area.areaId).map(proposal => h('div', { key: proposal.messageId, className: 'row-canvas-edit-proposal' },
                h(CanvasAuthorChip, { author: 'agent', pending: true, label: rowsText.aiEditSuggestion }),
                h('span', { className: 'row-canvas-edit-reason' }, proposal.reason),
                !patchApplies(area, proposal.patch) && h('span', { role: 'status' }, rowsText.layoutChanged),
                h('button', { type: 'button', disabled: frozen || state.saving || !patchApplies(area, proposal.patch), onClick: () => call(controller.applyCanvasEditProposal(area.areaId, proposal)) }, rowsText.applyCanvasEdit),
                h('button', { type: 'button', onClick: () => controller.dismissCanvasEditProposal(proposal.messageId) }, rowsText.dismissCanvasEdit)))),
            h('div', { className: 'design-flow-content', 'aria-hidden': areaCollapsed,
              // Inside a workflow, double-clicking empty canvas closes it again: back to the layer it was entered from.
              onDoubleClick: (event: React.MouseEvent) => { const target = event.target as Element; if (!workflow || !target.closest?.('.react-flow__pane') || target.closest('.react-flow__node, .react-flow__edge')) return; navigationEpoch.current++; setPath(previous => previous.slice(0, -1)); } },
              h(FlowSurface<CanvasNode>, {
                key: `${area.areaId}:${viewKey}`,
                nodes: frozen ? flowNodes.map(node => ({ ...node, draggable: false, connectable: false, data: { ...node.data, resize: undefined, saveMark: undefined, editMark: undefined, removeMark: undefined, interjectMark: undefined, toggleCollapsed: undefined, unfold: undefined } })) : spacePan ? panningNodes : flowNodes, edges: edges.filter(edge => !foldedMembers.has(edge.source) && !foldedMembers.has(edge.target)), nodeTypes, edgeTypes,
                nodesDraggable: !frozen, nodesConnectable: !frozen, edgesReconnectable: !frozen,
                connectionMode: workflow ? ConnectionMode.Strict : ConnectionMode.Loose,
                minZoom: 0.02, maxZoom: 4,
                fitView: workflow ? !layout?.viewport : !area.viewport,
                fitViewOptions: controlsFitViewOptions,
                defaultViewport: workflow ? layout?.viewport : area.viewport && isOriginViewport(area.viewport) ? unsavedRootViewport : area.viewport,
                onlyRenderVisibleElements: true,
                onNodeClick: (event, node) => {
                  foldOutside(node.id);
                  if (node.type === 'upload' || node.type === 'note-draft') return;
                  if (linkSource && linkSource !== node.id) { const source = linkSource; setLinkSource(undefined); openPendingLink(source, node.id); return; }
                  // A press on a sketch with pen / shape drew on the canvas; it is not a click on the sketch.
                  if (isDrawingTool(tool) && node.data.ink) return;
                  if (!(event.shiftKey || event.metaKey || event.ctrlKey)) setSelected(node.id);
                },
                // Only selection is taken from React Flow; positions and removal stay with the canvas edits.
                onNodesChange: changes => { const select = changes.filter(change => change.type === 'select'); if (select.length) setSelections(previous => ({ ...previous, [selectionKey]: applySelectChanges(previous[selectionKey] ?? noSelection, select) })); },
                multiSelectionKeyCode: multiSelectionKeys, deleteKeyCode: null,
                ...flowGesture(tool),
                onPaneClick: event => {
                  setSelected(undefined); setDockAnchorSelection(controller, area?.areaId, []);
                  foldOutside(undefined, flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
                  // note: a click on empty canvas opens a new note there.
                  const point = tool === 'note' && !workflow ? flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) : undefined;
                  if (point) { setSelected(undefined); setNoteDraft({ x: Math.round(point.x - 24), y: Math.round(point.y - 24) }); return; }
                  setSelected(undefined); setMarkingNode(undefined);
                },
                onEdgeContextMenu: (event: MouseEvent | React.MouseEvent, edge: Edge) => { event.preventDefault(); if (openObjectContextMenu(edge, event.clientX, event.clientY)) return; openEdgeContextMenu(edge.id, event.clientX, event.clientY); },
                onNodeContextMenu: (event: React.MouseEvent, node: Node) => { if (!openObjectContextMenu(node, event.clientX, event.clientY)) return; event.preventDefault(); event.stopPropagation(); },
                onConnect: connection => { if (!frozen) call(connect(connection)); },
                onNodeDragStart: (_event, node, moved) => { dragging.current = true; dragViewport.current = undefined; if (markingNode !== node.id) setMarkingNode(undefined); if (moved.length <= 1) setSelected(node.id); },
                onNodeDrag: (_event, _node, moved) => {
                  if (!workflow) return;
                  const follow: Record<string, { x: number; y: number }> = {};
                  for (const value of moved) {
                    const group = workflowGroupOf(value.id), start = group && baseNodes.find(node => node.id === value.id)?.position; if (!group || !start) continue;
                    for (const id of group.instanceIds) { const at = baseNodes.find(node => node.id === id)?.position; if (at) follow[positionKey(id)] = { x: at.x + value.position.x - start.x, y: at.y + value.position.y - start.y }; }
                  }
                  if (Object.keys(follow).length) { groupDragKeys.current = Object.keys(follow); setNodePositions(previous => ({ ...previous, ...follow })); }
                },
                // Every card the drag moved is saved in one edit, which is one undo step.
                onNodeDragStop: (_event, _node, moved) => {
                  const viewport = dragViewport.current; dragging.current = false; dragViewport.current = undefined;
                  // Follow offsets are only a preview; the saved group move sets the members' real positions.
                  const following = groupDragKeys.current; groupDragKeys.current = [];
                  if (following.length) setNodePositions(previous => { const next = { ...previous }; for (const key of following) delete next[key]; return next; });
                  saveMoves(moved.filter(value => value.type !== 'upload'), moved.length > 1 ? rootText.move(moved.length) : rootText.moveCard, viewport);
                },
                // A gesture that did not move the view (a right-click opening the menu starts a pan too) saves nothing.
                onMoveStart: (_event, viewport) => { moveStart.current = viewport; },
                onMoveEnd: (event, viewport) => {
                  if (dragging.current) { dragViewport.current = viewport; return; }
                  const start = moveStart.current; moveStart.current = undefined;
                  if (start && start.x === viewport.x && start.y === viewport.y && start.zoom === viewport.zoom) return;
                  if (event) call(persistViewport(viewport));
                },
              },
              h(Background, { gap: 20, size: 1.5, color: 'var(--canvas-dot)' }),
              h(InkLayer, { strokes: inkStrokes }),
              h(SemanticZoom, { level: zoomTier, legible, surface: flowSurface }),
              h(ViewportControls, { persist: persistViewport, report: error => controller.report(error), onToggleShortcuts: () => setShortcutsModalOpen(value => !value) }),
              overview && h(MiniMap, { ariaLabel: rootText.canvasMinimap, pannable: true })),
            ),
            areaCollapsed && h('div', { className: 'design-area-summary row-area-overview', 'aria-label': rootText.collapsedTaskArea }, h(StageStripCard, { data: {
              title: areaOverview?.title ?? area.title, kind: 'stage', kindText: rowsText.overviewCount(areaOverview?.turns ?? area.runRefs.length), author: areaOverview?.author ?? controller.arrangementAuthor(area.areaId, 'area'),
              details: (areaOverview?.adopted ?? area.adoptedRefs).map(ref => { const artifact = state.artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version); return artifact ? humanArtifactTitle(artifact) : rowsText.reference; }),
              openLabel: rowsText.expandArea, open: () => { if (!frozen) call(controller.setAreaCollapsed(area.areaId, false)); },
            } })),
          ),
        ),
      ),
      area && h('aside', { className: `design-task-drawer ${drawer === 'history' ? 'is-open' : 'is-closed'}`, 'aria-label': rootText.tasksAndFiles, 'aria-hidden': drawer !== 'history', inert: drawer !== 'history' },
        h('div', { className: 'design-task-drawer-header' },
          h('span', { className: 'drawer-title' }, rootText.tasksAndFiles),
          h('button', { type: 'button', className: 'drawer-close-btn', onClick: () => setDrawer(undefined), 'aria-label': rootText.collapseTaskPanel }, h(CloseIcon, { size: 14 })),
        ),
        h(TaskPanel, { key: area.areaId, controller, area, runs: areaRuns, scopeRequest, notify: showToast }),
      ),
      h('aside', {
        className: `design-task-drawer design-verification-drawer ${drawer === 'basis' ? 'is-open' : 'is-closed'}`,
        hidden: drawer !== 'basis',
        'aria-label': '设计依据详情',
        'aria-hidden': drawer !== 'basis',
        inert: drawer !== 'basis',
      },
        h('div', { className: 'design-task-drawer-header' },
          h('span', { className: 'drawer-title' }, '设计依据'),
          h('button', { type: 'button', className: 'drawer-close-btn', onClick: () => setDrawer(undefined), 'aria-label': '关闭设计依据', title: '关闭设计依据' }, h(CloseIcon, { size: 14 })),
        ),
        drawer === 'basis' && h('div', { className: 'design-verification-drawer-body' },
          h('div', { className: 'design-basis-scope-bar' },
            h('label', { className: 'design-basis-scope-label' },
              h('span', { className: 'design-basis-scope-title' }, '方向范围（留空为项目主依据）'),
              h('input', { className: 'design-basis-scope-input', placeholder: '项目主依据', value: basisDirectionDraft, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setBasisDirectionDraft(event.target.value) }),
            ),
            h('button', { type: 'button', className: 'toolbar-btn design-basis-scope-btn', onClick: () => setBasisDirection(basisDirectionDraft.trim() || undefined) }, '应用范围'),
          ),
          designEvidence ? h(DesignEvidenceDetail, { api: controller.api, projectId: state.projectId, onEvidence: openEvidence, evidenceRef: designEvidence, close: () => setDesignEvidence(undefined) }) : basisPanel(basisTargets),
        ),
      ),
      h('aside', {
        className: `design-task-drawer design-verification-drawer ${drawer === 'storyboard' ? 'is-open' : 'is-closed'}`,
        hidden: drawer !== 'storyboard',
        'aria-label': '设计过程详情',
        'aria-hidden': drawer !== 'storyboard',
        inert: drawer !== 'storyboard',
      },
        h('div', { className: 'design-task-drawer-header' },
          h('span', { className: 'drawer-title' }, '设计过程'),
          h('button', { type: 'button', className: 'drawer-close-btn', onClick: () => setDrawer(undefined), 'aria-label': '关闭设计过程', title: '关闭设计过程' }, h(CloseIcon, { size: 14 })),
        ),
        drawer === 'storyboard' && h('div', { className: 'design-verification-drawer-body' },
          h(DesignStoryboardPanel, { key: state.projectId, api: controller.api, projectId: state.projectId, projection: verification.view.projection, reconciled: verification.view.reconciled, ...(!frozen ? { save: (expectedSourceDigest: string | null, draft: import('./design-storyboard-panel.js').StoryboardEdit[]) => controller.api.request<import('@aimo/contracts/web').DesignStoryboardProjection>('saveDesignStoryboard', { params: { id: state.projectId }, body: { expectedSourceDigest, draft } }) } : {}), onCriterion: id => { setFocusedCriterion(id); openBasis(); }, onEvidence: openEvidence }),
        ),
      ),
      area && h(ExportDrawer, { controller, area, isOpen: drawer === 'export', onClose: () => setDrawer(undefined), onCopyLink: copyCanvasLink }),
      area && h(CompareDrawer, { key: area.areaId, controller, areaId: area.areaId, isOpen: drawer === 'compare', onClose: () => setDrawer(undefined), initialLeft: compareTarget?.left, initialRight: compareTarget?.right, initialView: compareTarget?.view, openRequest: compareTarget?.request }),
      h(LibraryDrawer, { controller, isOpen: drawer === 'library', onClose: () => setDrawer(undefined), trashView, setTrashView, asInput: libraryInput }),
    ),
    h('input', { ref: uploadInput, type: 'file', multiple: true, hidden: true, 'aria-hidden': true, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { const files = [...(event.target.files ?? [])], areaId = area?.areaId; event.target.value = ''; if (files.length && areaId) call(uploadFiles(files, areaId)); } }),
    area && !areaCollapsed && h(ToolRail, { tool, inWorkflow: !!workflow, selectedCount: selectedIds.length, onTool: next => { chooseTool(next); }, capture: { sourceCount: toolbarCaptureSources.length, busy: capturing, disabled: frozen, onClick: captureFromToolbar }, ...(isDrawingTool(tool) ? { options: h(DrawingBar, { tool, settings: drawingSettings, onChange: chooseDrawing }) } : {}) }),
    area && h('div', { className: 'design-left-rail' },
      // One panel per mark: a note still saving for an earlier mark never touches the panel of the next one.
      noteFor && h(MarkNotePanel, { key: noteFor.markKey, ...noteFor }),
      selectedIds.length > 1 && h(MultiSelectionPanel, { count: selectedIds.length, ...(selectedIds.some(id => baseNodes.find(node => node.id === id)?.data.reference) ? { reference: () => { referenceNodes(selectedIds); } } : {}), group: () => createGroup(selectedIds), groupReason: selectedGroup.disabledReason, ...(!workflow ? { remove: () => { deleteNodes(selectedIds); } } : {}), clear: () => setSelected(undefined) }),
      // Task cards and row slots have no panel: the dock address line and the card's own layers say everything (D16 5).
      selectedNode && !workflow && markingNode !== selectedNode.id && selectedNode.data.kind !== 'task' && !selectedNode.id.startsWith('row-slot:') && h(SelectionPanel, {
        key: selectedNode.id,
        node: selectedNode,
        basis: basisPanel(verificationTargets([selectedNode.id], area.placements, state.resources, state.runs)),
        runs: areaRuns,
        onFocusAsset: (placementId, areaId) => {
          if (tool !== 'select') return;
          if (areaId === area?.areaId) { focusNode(placementId); return; }
          controller.selectArea(areaId);
          const scope = JSON.stringify([areaId, 'root']);
          setSelections(previous => ({ ...previous, [scope]: [placementId] }));
          setLinkFocus({ scope, nodeId: placementId, epoch: ++navigationEpoch.current });
        },
        onClose: () => setSelected(undefined),
        ...(selectedArtifact ? { onCompare: () => compare(selectedArtifact), onCopyLink: () => copyText(artifactLink(selectedNode.id, selectedArtifact), rootText.versionLinkCopied) } : {}),
      }),
      selectedNode && workflow && selectedNode.data.moduleRef && h(ModuleNativeDock, { key: selectedNode.id, controller, moduleRef: selectedNode.data.moduleRef, title: selectedNode.data.title, onClose: () => setSelected(undefined) }),
    ),
    area && h(DialogueDock, { key: area.areaId, controller, area, activeRun: threadRun, historyOpen: drawer === 'history', onExpandHistory: () => toggleDrawer('history'), onOpenLibrary: () => { if (drawer === 'library' && libraryInput) setDrawer(undefined); else { setLibraryInput(true); setDrawer('library'); } } }),
    !frozen && area && sketching && h(SketchPad, { key: 'canvas-sketch', title: rootText.blankSketch2, save: image => saveSketch(image), close: () => setSketching(false) }),
    !frozen && area && linkEditor && h(IntentLinkEditor, { key: `${linkEditor.relationId ?? 'new'}:${linkEditor.x}:${linkEditor.y}`, ...linkEditorProps(linkEditor) }),
    generationEnabled && !frozen && generationOptions && h(GenerationOptionsPopover, { key: `generation:${generationOptions.x}:${generationOptions.y}`, x: generationOptions.x, y: generationOptions.y, request: generationOptions, store: generations, close: () => setGenerationOptions(undefined), report: (error: unknown) => controller.report(error) }),
    area && rowTextFocus && h(FocusMode, { title: rowsText.textResult, onClose: () => setRowTextFocus(undefined), returnFocus: () => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === rowTextFocus.runId)?.placementId ?? '')}"]`) }, h('div', { className: 'row-full-text' }, h(TextResult, { text: rowTextFocus.text }))),
    // Every other card opens the card view: its picture or content at full size, details and its own actions.
    area && focusedNode && !focusedProgram && !focusedRun && h(FocusMode, { title: focusedNode.data.title, onClose: () => setFocusCard(undefined), returnFocus: () => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(focusedNode.id)}"]`) },
      h(CardView, { content: { kindText: focusedNode.data.kindText ?? kindLabel[focusedNode.data.kind] ?? focusedNode.data.kind, ...(focusedNode.data.preview ? { preview: focusedNode.data.preview } : {}), ...(focusedNode.data.rotation ? { rotation: focusedNode.data.rotation } : {}), ...(focusedNode.data.body ? { body: focusedNode.data.body } : {}), ...(focusedNode.data.details && focusedNode.data.kind !== 'note' ? { details: focusedNode.data.details } : {}), ...(focusedNode.data.lifecycle ? { actions: focusedNode.data.lifecycle } : {}) } })),
    area && focusedProgram && h(FocusMode, { title: focusedProgram.title, onClose: () => setFocusCard(undefined), returnFocus: () => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(focusedProgram.placementId)}"]`) },
      h(ProgramCard, { key: focusedProgram.placementId, controller, areaId: area.areaId, placementId: focusedProgram.placementId, artifact: focusedProgram.artifact, full: true })),
    area && focusedNode && focusedRun && h(FocusMode, { title: focusedRun.frozenInput.intent, onClose: () => setFocusCard(undefined), returnFocus: () => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(focusedNode.id)}"]`) },
      h('div', { className: 'task-focus-detail' },
        h(TaskCardBody, { controller, run: focusedRun, devices: state.devices, decisions: [] }),
        h(LocalAgentJobs, { api: controller.api, run: focusedRun }),
        h(TaskDetails, { key: focusedRun.runId, controller, task: runDetailTask(focusedRun), defaultOpen: true }))),
    area && exactOpen && h(ExactOpenDialog, { key: JSON.stringify([exactOpen.moduleId, exactOpen.version]), controller, moduleRef: { moduleId: exactOpen.moduleId, version: exactOpen.version }, title: exactOpen.title, onClose: () => setExactOpen(undefined) }),
    !frozen && contextMenu && h(ContextMenu, { state: contextMenu, onClose: closeMenu }),
    workflowsEnabled && !frozen && h(WorkflowRunPanelHost, { controller }),
    workflowsEnabled && !frozen && h(WorkflowLaunchPanelHost, { controller }),
    shortcutsModalOpen && h(ShortcutsModal, { isOpen: shortcutsModalOpen, onClose: () => setShortcutsModalOpen(false) }),
    h(CaptureRecordLoader, { controller }), h(HostCaptureToast, { controller }),
    toast && h('div', { className: 'design-toast', role: 'status' }, toast),
  ));
}

/**
 * Card detail follows zoom through container classes, so crossing a threshold never remounts cards or
 * drops their drafts; the classes are set directly so zooming never re-renders the workspace or any node.
 * Each frame writes one custom property (`--zoom`, for counter-scaled labels); the per-bucket legibility classes
 * and the `zoom-<tier>` class (scene renderer, edges, annotation layer, anchor strips) change only at crossings.
 */
function SemanticZoom({ level, legible, surface }: { level: React.MutableRefObject<ZoomLevel>; legible: React.MutableRefObject<ReadonlySet<string>>; surface: React.RefObject<HTMLElement | null> }) {
  const zoom = useStore(store => store.transform[2]);
  useEffect(() => {
    const element = surface.current; if (!element) return;
    element.style.setProperty('--zoom', String(zoom));
    const classes = surfaceClasses(zoom, legible.current);
    for (const name of LEGIBILITY_CLASSES) if (classes.has(name) !== legible.current.has(name)) element.classList.toggle(name, classes.has(name));
    legible.current = classes;
    const next = zoomLevel(zoom, level.current);
    if (next === level.current) return;
    element.classList.replace(`zoom-${level.current}`, `zoom-${next}`); level.current = next;
  }, [zoom]);
  return null;
}
function FlowBridge({ flowRef }: { flowRef: React.MutableRefObject<ReturnType<typeof useReactFlow> | undefined> }) {
  const flow = useReactFlow();
  flowRef.current = flow;
  return null;
}

export function mountDesignCanvas(container: HTMLElement, api: ApiClient, projectId: string, boardId: string, integration: CanvasIntegration = {}): { dispose(): void; controller: DesignCanvasController } {
  for (const name of ['design-canvas-vendor', 'design-canvas']) if (!document.querySelector(`link[data-design-style="${name}"]`)) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = `/${name}.css`; link.dataset.designStyle = name; document.head.append(link);
  }
  const controller = new DesignCanvasController(api, projectId, boardId, integration);
  const root = createRoot(container); root.render(h(TooltipProvider, { children: h(Workspace, { controller }) }));
  return { controller, dispose() { controller.dispose(); root.unmount(); } };
}
