// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolveAnchorPlacement } from './anchor-model.js';
import { rowsText } from './rows.text.js';
import type { Artifact, DesignResource, Run } from '@aimo/contracts/web';
import { interfaceError } from './interface-error.js';
import { conversationInputsText, conversationInputsTextByLocale } from './conversation-inputs.text.js';
import { createElement as h, useSyncExternalStore } from 'react';
import type { Annotation, ArtifactRef, BoardCard, CanvasTaskArea, ConversationWorkingSet, DesignModuleVersion, DesignModuleVersionRef, TargetAddress, WorkingSetEntry } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { documentHostPresentation } from './document-host-adapters.js';

/** A working-set entry bound to a live host document, as shown in the conversation dock. */
export type ConversationDocument = WorkingSetEntry & { target: TargetAddress };
export const documentRoleLabel: Record<WorkingSetEntry['role'], string> = conversationInputsText.roles;

export function conversationDocuments(scope: ConversationWorkingSet | undefined): ConversationDocument[] {
  return (scope?.entries ?? []).filter((entry): entry is ConversationDocument => !!entry.target);
}

/** The service needs intent text; a send with only inputs states what the inputs are, like a typed intent would. */
export function inputsOnlyIntent(documents: ConversationDocument[], referenceNames: string[]): string {
  const parts = [
    ...(documents.length ? [`使用本次对话的文档：${documents.map(entry => `${entry.label}（${conversationInputsTextByLocale.zh.roles[entry.role]}）`).join('、')}`] : []), // han-allow: Model-only input description; preserve the prompt language.
    ...(referenceNames.length ? [rowsText.inputs(referenceNames)] : []), // han-allow: Model-only input description; preserve the prompt language.
  ];
  return parts.join('；'); // han-allow: model-only instruction separator; preserve the prompt language.
}

/** What the dock sends: typed text wins (trimmed); a blank draft with inputs states them; nothing to send yields ''. */
export function dockIntent(text: string, documents: ConversationDocument[], referenceNames: string[]): string {
  return text.trim() || inputsOnlyIntent(documents, referenceNames);
}

/** Where on the page the marks of one reference sit, in page-relative percent; no marks means the whole page. */
export function annotationRegion(annotations: readonly Annotation[]): string {
  if (!annotations.length) return conversationInputsText.wholePage;
  const percent = (value: number): string => `${Math.round(value * 100)}%`;
  const points = annotations.flatMap(annotation => annotation.kind === 'text' ? [annotation.position] : annotation.points);
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
  return left === right && top === bottom ? conversationInputsText.position(percent(left), percent(top)) : conversationInputsText.region(percent(left), percent(top), percent(right), percent(bottom));
}

/** The exact submission context of one input: version, and page and marks when they narrow it. */
export function referenceContext(ref: Pick<BoardCard, 'artifactRef' | 'pageId'>, annotations: readonly Annotation[]): string {
  const own = annotations.filter(annotation => annotation.artifactRef.artifactId === ref.artifactRef.artifactId && annotation.artifactRef.version === ref.artifactRef.version && annotation.pageId === ref.pageId);
  return own.length || ref.pageId !== 'page-1' ? conversationInputsText.referenceContext(ref.artifactRef.version, ref.pageId, annotationRegion(own), own.length) : `v${ref.artifactRef.version}`;
}

export const isConversationBusy = (error: unknown): boolean => error instanceof ApiFailure && error.status === 409 && error.detail.code === 'conversation_busy';

type ReferenceProgress = { state: 'working' | 'failed'; message: string };
const progress = new Map<string, ReferenceProgress>();
const listeners = new Set<() => void>();
let epoch = 0;
const setProgress = (key: string, value: ReferenceProgress | undefined): void => {
  if (value) progress.set(key, value); else progress.delete(key);
  epoch++; for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const referenceKey = (areaId: string, cardId: string): string => `${areaId}:${cardId}`;

/** Snapshot or module-definition progress for one card; nothing is shown once the reference is in the draft. */
export function ReferenceStatus({ progressKey }: { progressKey: string }) {
  useSyncExternalStore(subscribe, () => epoch);
  const value = progress.get(progressKey); if (!value) return null;
  return h('small', { className: `card-reference-status is-${value.state}`, role: value.state === 'failed' ? 'alert' : 'status' }, value.message);
}

async function addFrozenReference(controller: DesignCanvasController, areaId: string, cardId: string, artifactRef: ArtifactRef, label: string): Promise<void> {
  await controller.edit(areaId, area => {
    if (area.draft.references.some(card => card.artifactRef.artifactId === artifactRef.artifactId && card.artifactRef.version === artifactRef.version && card.pageId === 'page-1')) return area;
    const placement = area.placements.find(value => value.placementId === cardId);
    const card: BoardCard = { cardId, artifactRef, pageId: 'page-1', position: placement?.position ?? { x: 0, y: 0 }, width: placement?.width ?? 320, height: placement?.height ?? 210, rotation: 0, label: label.slice(0, 256) };
    return { ...area, draft: { ...area.draft, references: [...area.draft.references, card] } };
  });
}

async function track(key: string, working: string, work: () => Promise<void>): Promise<void> {
  if (progress.get(key)?.state === 'working') return;
  setProgress(key, { state: 'working', message: working });
  try { await work(); setProgress(key, undefined); }
  catch (error) { setProgress(key, { state: 'failed', message: conversationInputsText.referenceFailed(interfaceError(error, conversationInputsText.actionIncomplete)) }); }
}

/** Exports a native snapshot of the live document and freezes that exact artifact as a reference. */
export function referenceDocumentSnapshot(controller: DesignCanvasController, area: CanvasTaskArea, placementId: string, target: TargetAddress, title: string): Promise<void> {
  return track(referenceKey(area.areaId, placementId), conversationInputsText.exportingSnapshot, async () => {
    const adapter = documentHostPresentation(target);
    if (!adapter?.snapshot) throw new Error(conversationInputsText.snapshotUnsupported(adapter?.shortLabel ?? conversationInputsText.thisDocument));
    const receipt = await controller.documentAction(target, 'snapshot', { name: `reference-snapshot${adapter.suffix}`, originAreaId: area.areaId });
    if (receipt.action !== 'snapshot' || receipt.artifactRefs.length !== 1) throw new Error(conversationInputsText.incompleteReceipt);
    await addFrozenReference(controller, area.areaId, placementId, receipt.artifactRefs[0]!, conversationInputsText.snapshotName(title));
  });
}

/** A module card references its archived definition file of the pinned version, never a live document. */
export function referenceModuleDefinition(controller: DesignCanvasController, areaId: string, cardId: string, moduleRef: DesignModuleVersionRef, title: string): Promise<void> {
  return track(referenceKey(areaId, cardId), conversationInputsText.readingDefinition, async () => {
    const version = await controller.api.request<DesignModuleVersion>('getDesignModuleVersion', { params: { id: moduleRef.moduleId, version: String(moduleRef.version) } });
    const file = version.manifest.files.find(value => value.path === version.manifest.entry) ?? (version.manifest.files.length === 1 ? version.manifest.files[0] : undefined);
    if (!file) throw new Error(conversationInputsText.noDefinition);
    await addFrozenReference(controller, areaId, cardId, file.artifactRef, `${title} · v${moduleRef.version}`);
  });
}

/** Labels may be absent or carry an older client's identity fallback. Never show those as names. */
export function readableReferenceTitle(value: string | undefined, ids: readonly (string | undefined)[]): value is string {
  return !!value?.trim() && !opaqueArtifactName(value.trim(), '') && !ids.some(id => !!id && (value.trim() === id || id.length >= 24 && value.includes(id)));
}

/** Resolve an exact reference to human copy; opaque identities are never a fallback label. */
export function referenceTitle(ref: BoardCard, artifacts: readonly Artifact[], anchorTitle?: (artifact: Artifact) => string, placements: readonly CanvasTaskArea['placements'][number][] = [], resources: readonly DesignResource[] = []): string {
  const artifact = artifacts.find(value => value.artifactId === ref.artifactRef.artifactId && value.version === ref.artifactRef.version);
  const placement = placements.find(value => value.placementId === ref.cardId), resource = placement?.resourceRef.kind === 'resource' ? resources.find(value => value.resourceId === placement.resourceRef.resourceId) : undefined;
  const ids = [ref.cardId, ref.pageId, ref.artifactRef.artifactId, placement?.resourceRef.resourceId, resource?.resourceId];
  const fallback = artifact ? humanArtifactTitle(artifact) : rowsText.reference;
  const safeFallback = readableReferenceTitle(fallback, ids) ? fallback : artifact ? humanArtifactTitle({ ...artifact, name: artifact.artifactId }) : rowsText.reference;
  if (artifact?.mediaType === 'application/vnd.aimo.anchor+json') {
    const title = anchorTitle?.(artifact) ?? artifact.name.replace(/\.anchor\.json$/, '');
    return readableReferenceTitle(title, ids) ? title : safeFallback;
  }
  return readableReferenceTitle(resource?.title, ids) ? resource.title : readableReferenceTitle(ref.label, ids) ? ref.label : safeFallback;
}

export function referenceDocumentTitle(document: ConversationDocument): string {
  const ids = [document.entryId, ...Object.entries(document.target).filter(([key]) => key.endsWith('Id')).map(([, value]) => typeof value === 'string' ? value : undefined)];
  return readableReferenceTitle(document.label, ids) ? document.label : rowsText.document;
}

export function selectedTurn(area: CanvasTaskArea, ids: readonly string[], runs: readonly Run[], artifacts: readonly Artifact[], resources: readonly DesignResource[]): Run | undefined {
  for (const id of ids) {
    const placement = area.placements.find(value => value.placementId === id), ref = placement?.resourceRef;
    if (!ref) continue;
    const resource = ref.kind === 'resource' ? resources.find(value => value.resourceId === ref.resourceId) : undefined;
    const artifactRef = ref.kind === 'artifact' ? { artifactId: ref.resourceId, version: ref.version } : resource?.artifactRef;
    const artifact = resolveAnchorPlacement(placement!, area.placements, artifacts, resources).artifact ?? (artifactRef && artifacts.find(value => value.artifactId === artifactRef.artifactId && value.version === artifactRef.version));
    const runId = ref.kind === 'task' ? ref.resourceId : artifact?.sourceRunId ?? resource?.runId;
    const run = runs.find(value => value.runId === runId && area.runRefs.includes(value.runId))
      ?? runs.find(value => area.runRefs.includes(value.runId) && value.deliverableRefs?.some(output => artifactRef && output.artifactId === artifactRef.artifactId && output.version === artifactRef.version));
    if (run) return run;
  }
  return undefined;
}

export function dockAddress(area: CanvasTaskArea, ids: readonly string[], runs: readonly Run[], artifacts: readonly Artifact[], resources: readonly DesignResource[], anchorTitle?: (artifact: Artifact) => string): string {
  const placement = area.placements.find(value => value.placementId === ids[0]);
  if (!placement) { const run = runs.find(run => ids[0]?.startsWith(`row-slot:${run.runId}:`)); return run ? run.phase === 'terminal' ? rowsText.textResult : rowsText.pendingOutput : rowsText.currentTurn; }
  const ref = placement.resourceRef;
  if (ref.kind === 'task') return Array.from(runs.find(value => value.runId === ref.resourceId)?.frozenInput.intent ?? rowsText.currentTurn).slice(0, 24).join('');
  const resource = ref.kind === 'resource' ? resources.find(value => value.resourceId === ref.resourceId) : undefined;
  const artifactRef = ref.kind === 'artifact' ? { artifactId: ref.resourceId, version: ref.version } : resource?.artifactRef;
  const displayed = resolveAnchorPlacement(placement, area.placements, artifacts, resources);
  const artifact = displayed.artifact ?? (artifactRef && artifacts.find(value => value.artifactId === artifactRef.artifactId && value.version === artifactRef.version));
  if (artifact?.mediaType === 'application/vnd.aimo.anchor+json') return anchorTitle?.(artifact) ?? (opaqueArtifactName(artifact.name, artifact.artifactId) ? humanArtifactTitle(artifact) : artifact.name.replace(/\.anchor\.json$/, ''));
  return resource?.title && !opaqueArtifactName(resource.title, resource.resourceId) && !opaqueArtifactName(resource.title, artifact?.artifactId ?? ref.resourceId) ? resource.title : artifact ? humanArtifactTitle(artifact) : ref.label && ref.label !== ref.resourceId ? ref.label : rowsText.currentTurn;
}

export function opaqueArtifactName(name: string, artifactId: string): boolean {
  return name === artifactId || /^(?:[0-9a-f]{24,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]+)*$/i.test(name);
}
export function humanArtifactTitle(artifact: Pick<Artifact, 'artifactId' | 'name' | 'mediaType' | 'createdAt'>): string {
  if (!opaqueArtifactName(artifact.name, artifact.artifactId)) return artifact.name;
  const date = new Date(artifact.createdAt), time = Number.isFinite(date.getTime()) ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '—';
  return artifact.mediaType.startsWith('image/') ? rowsText.imageUploaded(time) : rowsText.fileUploaded(time);
}

/** Only a real selection action may replace the receipt-driven addressed turn. */
export function followSelectedTurn(controller: DesignCanvasController, area: CanvasTaskArea | undefined, ids: readonly string[], changes: { changed(areaId: string | undefined, ids: readonly string[]): boolean }): boolean {
  if (!changes.changed(area?.areaId, ids)) return false;
  if (area && ids.length) {
    const state = controller.snapshot();
    const run = selectedTurn(area, ids, state.runs, state.artifacts, state.resources) ?? state.runs.find(run => ids[0]?.startsWith(`row-slot:${run.runId}:`));
    if (run) controller.selectThread(area.areaId, run.conversationId, run.runId);
  }
  return true;
}
