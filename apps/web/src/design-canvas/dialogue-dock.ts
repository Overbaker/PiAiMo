// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ObjectChip } from './object-marks.js';
import { objectMarksText } from './object-marks.text.js';
import type { ViewCaptureRecord } from '@aimo/contracts/web';
import { canonicalJson, type Annotation, type BoardCard } from '@aimo/contracts/web';
import { anchorArtifactKey, assetLinkageText } from './asset-linkage.js';
import { ArrowUpIcon, ChevronDownIcon, CloseIcon, PaperclipIcon } from './icons.js';
import { occupiesArea } from './run-status.js';
import { rowsText } from './rows.text.js';
import { dockAddress, referenceTitle, referenceDocumentTitle, humanArtifactTitle, opaqueArtifactName } from './conversation-inputs.js';
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Artifact, CanvasTaskArea, ConversationWorkingSet, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { actionErrorCopy } from './error-copy.js';
import { shouldSubmitComposer } from '../composer-state.js';
import { conversationDocuments, dockIntent } from './conversation-inputs.js';
import { dockReferences, referenceChips, shortReferenceName } from './reference-selection.js';
import { DOCK_TARGET_ERROR_ID, DockTargetError, isTargetNotObserved } from './dock-target-error.js';
import { isAnchorArtifact, readAnchorWithRetry, resolveAnchorPlacement, type AnchorV1 } from './anchor-model.js';
import { DockConstraints } from './constraint-badges.js';
import { WorkerModelPicker } from './worker-model-picker.js';

type AnchorView = { contents: ReadonlyMap<string, AnchorV1>; areaId?: string; selectedIds: readonly string[]; prefill?: { areaId: string; text: string } };
const anchorViews = new WeakMap<DesignCanvasController, ReturnType<typeof createAnchorView>>();
function createAnchorView() {
  let value: AnchorView = { contents: new Map(), selectedIds: [] };
  const listeners = new Set<() => void>(), attempted = new Set<string>();
  return { attempted, snapshot: () => value,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish: (next: AnchorView) => { value = next; for (const listener of listeners) listener(); },
  };
}
const anchorView = (controller: DesignCanvasController) => {
  let view = anchorViews.get(controller);
  if (!view) { view = createAnchorView(); anchorViews.set(controller, view); }
  return view;
};

/** The dock is outside React Flow's provider; share only its transient anchor address, never persisted canvas data. */
export function setDockAnchorSelection(controller: DesignCanvasController, areaId: string | undefined, selectedIds: readonly string[]): void {
  const view = anchorView(controller), current = view.snapshot();
  if (current.areaId === areaId && current.selectedIds.length === selectedIds.length && current.selectedIds.every((id, index) => id === selectedIds[index])) return;
  view.publish({ ...current, areaId, selectedIds: [...selectedIds] });
}

/** An explicit prefill also replaces an unsaved composer buffer; ordinary background draft refreshes do not. */
export async function prefillDock(controller: DesignCanvasController, areaId: string, text: string, reference?: BoardCard): Promise<void> {
  await controller.edit(areaId, current => ({ ...current, draft: { ...current.draft, intent: text, ...(reference ? { references: [...current.draft.references.filter(value => value.cardId !== reference.cardId && !(value.artifactRef.artifactId === reference.artifactRef.artifactId && value.artifactRef.version === reference.artifactRef.version && value.pageId === reference.pageId)), reference] } : {}) } }));
  if (controller.active?.areaId !== areaId) return;
  controller.clearAnswering();
  const view = anchorView(controller);
  view.publish({ ...view.snapshot(), prefill: { areaId, text } });
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.aimo-dock-textarea')?.focus());
}

/** Controller-scoped view of the immutable content cache shared with cards and the back panel. */
export function useAnchorContents(controller: DesignCanvasController): ReadonlyMap<string, AnchorV1> {
  const view = anchorView(controller), snapshot = useSyncExternalStore(view.subscribe, view.snapshot, view.snapshot);
  const artifacts = controller.state.artifacts;
  useEffect(() => {
    for (const artifact of artifacts) {
      const key = anchorArtifactKey(artifact);
      if (!isAnchorArtifact(artifact) || artifact.availability !== 'available' || artifact.size > 1024 * 1024 || view.attempted.has(key)) continue;
      view.attempted.add(key);
      void readAnchorWithRetry(artifact, ref => controller.previewUrl(ref)).then(parsed => {
        if ('error' in parsed) { view.attempted.delete(key); return; }
        const current = view.snapshot();
        view.publish({ ...current, contents: new Map(current.contents).set(key, parsed.anchor) });
      }).catch(() => { view.attempted.delete(key); });
    }
  }, [controller, artifacts, view]);
  return snapshot.contents;
}

export function anchorDisplayTitle(artifact: Artifact, contents: ReadonlyMap<string, AnchorV1>): string {
  return contents.get(anchorArtifactKey(artifact))?.title ?? (opaqueArtifactName(artifact.name, artifact.artifactId) ? humanArtifactTitle(artifact) : artifact.name.replace(/\.anchor\.json$/, ''));
}

export type DockLayout = 'floating' | 'side';


export interface DialogueDockProps {
  controller: DesignCanvasController;
  area: CanvasTaskArea;
  /** The active run of the thread the dock follows; other threads of the area keep running beside it. */
  activeRun?: Run;
  onExpandHistory?: () => void;
  historyOpen?: boolean;
  onOpenLibrary?: () => void;
}

export function DialogueDock({ controller, area, activeRun }: DialogueDockProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const contents = useAnchorContents(controller), view = anchorView(controller);
  const selected = useSyncExternalStore(view.subscribe, view.snapshot, view.snapshot);
  const ids = selected.areaId === area.areaId ? selected.selectedIds : [];
  const title = dockAddress(area, ids, state.runs, state.artifacts, state.resources, artifact => anchorDisplayTitle(artifact, contents));
  const [intent, setIntent] = useState(area.draft.intent), [answer, setAnswer] = useState(''), [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null), currentIntent = useRef(intent), dirty = useRef(false), edits = useRef(0);
  const composing = useRef(false), compositionEndedAt = useRef<number | null>(null);
  const setText = (value: string, edited: boolean) => { currentIntent.current = value; setIntent(value); dirty.current = edited; if (edited) { edits.current++; controller.setTurnIntent(area.areaId, value); } };
  useEffect(() => { if (!dirty.current) setText(area.draft.intent, false); }, [area.draft.intent]);
  useEffect(() => { if (selected.prefill?.areaId === area.areaId) setText(selected.prefill.text, false); }, [selected.prefill, area.areaId]);
  const roundKey = `${controller.threadOf(area.areaId)}:${controller.selectedRunOf(area.areaId)?.runId ?? ''}`;
  useEffect(() => { setText(area.draft.intent, false); }, [roundKey]);
  const conversationId = controller.threadOf(area.areaId);
  const [fetchedScope, setFetchedScope] = useState<ConversationWorkingSet>();
  useEffect(() => {
    setFetchedScope(undefined); if (!conversationId) return;
    let live = true;
    void controller.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }).then(scope => { if (live) setFetchedScope(scope); }, () => undefined);
    return () => { live = false; };
  }, [controller, conversationId]);
  const projected = controller.scopeFor(area.areaId);
  const scope = [projected, fetchedScope].filter(value => value?.conversationId === conversationId).sort((a, b) => b!.revision - a!.revision)[0];
  const documents = conversationDocuments(scope), chips = referenceChips(area, controller.referenceGroups(area.areaId));
  const selections = selectionReferences(area, state.captureRecords ?? {});
  const selectionIds = new Set(selections.map(item => item.reference.cardId));
  // A capture's record travels with its image but is represented by that image's single reference chip.
  for (const reference of area.draft.references) {
    const image = state.captureRecords?.[`${reference.artifactRef.artifactId}@${reference.artifactRef.version}`]?.imageRef;
    if (image && area.draft.references.some(ref => ref.artifactRef.artifactId === image.artifactId && ref.artifactRef.version === image.version)) selectionIds.add(reference.cardId);
  }
  const referenceName = (ref: CanvasTaskArea['draft']['references'][number]): string => referenceTitle(ref, state.artifacts, artifact => anchorDisplayTitle(artifact, contents), area.placements, state.resources);
  const answering = state.answering && area.runRefs.includes(state.answering.runId) ? state.answering : undefined;
  useEffect(() => { setAnswer(''); if (answering) textareaRef.current?.focus(); }, [answering?.action.actionId, answering?.questionId]);
  const text = answering ? answer : intent;
  const locals = controller.localReferences(area.areaId).map(record => ({ key: record.draftId, name: record.name, title: rowsText.localInputName(record.name, record.inputSource === 'device' ? rowsText.designComputer : rowsText.localOnly),
    remove: () => { void controller.removeLocalReference(area.areaId, record.draftId).catch(error => controller.report(error)); } }));
  const canSend = answering ? !!answer.trim() : !!intent.trim() || documents.length > 0 || chips.length > 0 || locals.length > 0;
  const submit = async () => {
    const typed = currentIntent.current, submittedEdit = edits.current;
    const sameDraft = () => edits.current === submittedEdit && `${controller.threadOf(area.areaId)}:${controller.selectedRunOf(area.areaId)?.runId ?? ''}` === roundKey;
    const value = answering ? answer.trim() : dockIntent(typed, documents, chips.map(chip => chip.kind === 'group' ? chip.label : referenceName(chip.card)));
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      if (answering) { await controller.submitAnswer(value); setAnswer(''); }
      else { await controller.submit(value); if (sameDraft()) setText(controller.state.areas.find(value => value.areaId === area.areaId)?.draft.intent ?? '', false); }
    } catch (error) {
      if (!answering && sameDraft()) {
        const accepted = controller.pendingRowSubmission(area.areaId)?.phase === 'register';
        setText(accepted ? controller.state.areas.find(value => value.areaId === area.areaId)?.draft.intent ?? '' : typed, !accepted);
      }
      if (!isTargetNotObserved(error)) controller.report(new Error(actionErrorCopy(error).line));
    } finally { setSubmitting(false); }
  };
  const interjecting = !answering && occupiesArea(activeRun);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const sendLabel = answering ? rowsText.answer : interjecting ? rowsText.interject : rowsText.say;
  const references = dockReferences(documents.map(entry => ({ key: entry.entryId, name: referenceDocumentTitle(entry), title: referenceDocumentTitle(entry) })), chips.filter(chip => chip.kind !== 'card' || !selectionIds.has(chip.card.cardId)),
    chip => chip.kind === 'group' ? chip.label : referenceName(chip.card), (chip, name) => chip.kind === 'card' ? rowsText.referenceTitle(name, chip.card.artifactRef.version) : name, locals);
  const remove = (chip: NonNullable<typeof references[number]['chip']>) => { void (chip.kind === 'group' ? controller.unreferenceGroup(chip.group.groupId, area.areaId) : controller.unreference(chip.card.cardId, area.areaId)).catch(error => controller.report(error)); };
  // Two rows (D16 4): the address with one folded reference count, then the composer. The list opens below the address.
  const address = !activeRun && !area.runRefs.length && !ids.length ? rowsText.newTurn : activeRun && !answering ? rowsText.addressWith(title, interjecting ? rowsText.running : rowsText.continuation) : title;
  return h('section', { className: `aimo-dialogue-dock is-floating is-rows${referencesOpen && references.length ? ' is-references-open' : ''}`, 'aria-label': rowsText.conversation },
    h('div', { className: 'aimo-dock-address-row' },
      h('span', { className: 'aimo-dock-address', role: 'status', title: rowsText.address(address) }, rowsText.address(address)),
      references.length > 0 && h('button', { type: 'button', className: 'aimo-dock-ref-count', 'aria-expanded': referencesOpen, title: references.map(item => item.title).join(assetLinkageText.listSeparator), onClick: () => setReferencesOpen(value => !value) },
        h(PaperclipIcon, { size: 12 }), rowsText.referenceCount(references.length), h(ChevronDownIcon, { size: 12 })),
      ...selections.map(({ reference, record }) => h('span', { key: reference.cardId, className: 'aimo-dock-selection' },
        h(ObjectChip, { objects: record.selection.objects, record, label: objectMarksText.selectedChip(record.selection.total, record.viewportName) }),
        h('button', { type: 'button', className: 'aimo-dock-ref-remove', 'aria-label': rowsText.removeReference(objectMarksText.selectedChip(record.selection.total, record.viewportName)), onClick: () => { void controller.unreference(reference.cardId, area.areaId).catch(error => controller.report(error)); } }, h(CloseIcon, { size: 10 })))),
      // Constraints this turn may affect fold into the address row like the references (constraint-authoring D5).
      h(DockConstraints, { controller, areaId: area.areaId }),
      controller.featureEnabled('workers', area.areaId) && h(WorkerModelPicker, { catalog: state.workerModels, selected: state.workerModel, disabled: submitting || !!answering || interjecting,
        onChange: (value: string | undefined) => controller.setWorkerModel(value) }),
    referencesOpen && references.length > 0 && h('div', { className: 'aimo-dock-references', role: 'list', 'aria-label': rowsText.designInputs },
      ...references.map(item => h('span', { key: item.key, className: 'aimo-dock-ref-pill', role: 'listitem', title: item.title },
        h(PaperclipIcon, { size: 12 }),
        h('span', { className: 'aimo-dock-ref-name' }, shortReferenceName(item.name)),
        (item.chip || item.remove) && h('button', { type: 'button', className: 'aimo-dock-ref-remove', 'aria-label': rowsText.removeReference(item.name), onClick: () => item.chip ? remove(item.chip) : item.remove?.() }, h(CloseIcon, { size: 10 })))))),
    h('div', { className: 'aimo-dock-input-row' },
      h('textarea', { ref: textareaRef, className: 'aimo-dock-textarea', 'aria-label': answering ? rowsText.answerLabel(answering.prompt) : rowsText.intent,
        ...(state.targetError?.[area.areaId] ? { 'aria-describedby': DOCK_TARGET_ERROR_ID } : {}),
        placeholder: answering ? rowsText.answerPlaceholder : rowsText.intentPlaceholder, value: text, rows: 1,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => answering ? setAnswer(event.target.value) : setText(event.target.value, true),
        onBlur: () => { dirty.current = false; },
        onCompositionStart: () => { composing.current = true; }, onCompositionEnd: () => { composing.current = false; compositionEndedAt.current = Date.now(); },
        onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
          if (event.key === 'Escape' && answering && !composing.current && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); controller.clearAnswering(); setAnswer(''); return; }
          if (!shouldSubmitComposer({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, isComposing: event.nativeEvent.isComposing, defaultPrevented: event.defaultPrevented, keyCode: event.keyCode }, composing.current, compositionEndedAt.current, Date.now())) return;
          event.preventDefault(); void submit();
        } }),
      h('button', { type: 'button', className: `aimo-dock-submit-btn ${canSend && !submitting ? 'is-ready' : 'is-disabled'}${interjecting ? ' is-interject' : ''}`, disabled: !canSend || submitting,
        title: sendLabel, 'aria-label': sendLabel, onClick: () => void submit() }, h(ArrowUpIcon, { size: 16 }))),
    h(DockTargetError, { controller, areaId: area.areaId, compact: true }));
}


/** Both authors use the same interjection draft; its reference is the mark's precise version and page. */
export async function prefillMarkInterjection(controller: DesignCanvasController, areaId: string, placementId: string, mark: Annotation): Promise<void> {
  const area = controller.state.areas.find(value => value.areaId === areaId), placement = area?.placements.find(value => value.placementId === placementId);
  const current = controller.state.board?.annotations.find(value => value.annotationId === mark.annotationId);
  if (!area || !placement || !current || canonicalJson(current) !== canonicalJson(mark) || !mark.text?.trim()) throw new Error(rowsText.annotationUnavailable);
  const artifact = controller.state.artifacts.find(value => value.artifactId === mark.artifactRef.artifactId && value.version === mark.artifactRef.version);
  const authorRun = controller.annotationRunId(mark);
  const run = controller.state.runs.find(value => area.runRefs.includes(value.runId) && value.runId === authorRun) ?? controller.state.runs.find(value => area.runRefs.includes(value.runId) && (value.runId === artifact?.sourceRunId || value.deliverableRefs?.some(ref => ref.artifactId === mark.artifactRef.artifactId && ref.version === mark.artifactRef.version)));
  if (controller.active?.areaId !== areaId) controller.selectArea(areaId);
  if (run) controller.selectThread(areaId, run.conversationId, run.runId);
  await prefillDock(controller, areaId, mark.text.trim(), { cardId: placementId, artifactRef: { ...mark.artifactRef }, pageId: mark.pageId,
    position: { ...placement.position }, width: placement.width, height: placement.height, rotation: placement.rotation ?? 0,
    ...(artifact ? { label: humanArtifactTitle(artifact) } : {}) });
}

/** Image captures already have one reference-count entry; only image-free records need a selection chip. */
export function selectionReferences(area: CanvasTaskArea, records: Readonly<Record<string, ViewCaptureRecord>>) {
  const seen = new Set<string>();
  return area.draft.references.flatMap(reference => {
    const key = `${reference.artifactRef.artifactId}@${reference.artifactRef.version}`, record = records[key];
    if (!record || record.imageRef || !record.selection.total || seen.has(key)) return [];
    seen.add(key); return [{ reference, record }];
  });
}
