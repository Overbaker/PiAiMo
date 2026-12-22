// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hostCaptureText } from './host-capture.text.js';
import { viewCaptureText } from './view-capture.text.js';
import type { Artifact, ArtifactRef, CanvasDocumentActionReceipt, CanvasPlacement, CanvasTaskArea, Device, TargetAddress, TargetList, ViewCaptureRecord } from '@aimo/contracts/web';
import { assertContract, parseJson } from '@aimo/contracts/web';
import { targetKey, targetMetadata } from '../target-presentation.js';
import type { ContextMenuItem } from './context-menu.js';
import type { DesignCanvasController } from './controller.js';

/**
 * The service stores each capture's camera and selection as a JSON artifact derived from the PNG
 * (parentRefs = [image]); that lineage is the persisted image→record association, read back from the
 * project artifact list after a reload. Receipts seen in this session fill the gap until the list refreshes.
 */
export const VIEW_CAPTURE_MEDIA_TYPE = 'application/vnd.aimo.view-capture+json';
const key = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;
const seen = new Map<string, ArtifactRef>();

/** The capture record of an image card, if the image is a Rhino view capture. */
export function captureRecordOf(artifacts: readonly Artifact[], image: ArtifactRef): ArtifactRef | undefined {
  const derived = artifacts.filter(value => value.mediaType === VIEW_CAPTURE_MEDIA_TYPE && value.availability === 'available' && value.parentRefs.some(parent => key(parent) === key(image)))
    .sort((a, b) => b.version - a.version || b.createdAt.localeCompare(a.createdAt))[0];
  return derived ? { artifactId: derived.artifactId, version: derived.version } : seen.get(key(image));
}
/** Records of the captures among the given inputs, to be sent beside their images. */
export function captureRecordRefs(artifacts: readonly Artifact[], inputs: readonly ArtifactRef[]): ArtifactRef[] {
  return inputs.flatMap(ref => { const record = captureRecordOf(artifacts, ref); return record ? [record] : []; });
}

type DocumentState = { devices: Device[]; targetLists: TargetList[] };
/** A Rhino document target the device currently reports Ready. */
export function isReadyRhinoDocument(state: DocumentState, target: TargetAddress): boolean {
  const info = targetMetadata(target);
  if (info?.targetKind !== 'Rhino' || info.scope !== 'RhinoDocument') return false;
  if (state.devices.find(value => value.deviceId === target.deviceId)?.connectionState !== 'online') return false;
  return !!state.targetLists.find(value => value.deviceId === target.deviceId)?.targets.some(value => value.availability === 'Ready' && targetKey(value.target) === targetKey(target));
}

export interface CaptureSource { placementId: string; target: TargetAddress; label: string }
/** The capture source of one card: any card of a ready Rhino document, including a second card of the same document. */
export function captureSourceOf(state: DocumentState, placement: CanvasPlacement | undefined): CaptureSource | undefined {
  const ref = placement?.resourceRef;
  return ref?.kind === 'document' && ref.target && isReadyRhinoDocument(state, ref.target) ? { placementId: placement!.placementId, target: ref.target, label: ref.label ?? viewCaptureText.rhinoDocument } : undefined;
}
/** Ready Rhino documents, once each. The toolbar also offers connected documents without a card. */
export function captureSources(state: DocumentState, area: CanvasTaskArea | undefined, includeConnected = false): CaptureSource[] {
  const found = new Map<string, CaptureSource>();
  for (const placement of area?.placements ?? []) {
    const source = captureSourceOf(state, placement);
    if (source && !found.has(targetKey(source.target))) found.set(targetKey(source.target), source);
  }
  if (includeConnected) for (const list of state.targetLists) for (const entry of list.targets) {
    const id = targetKey(entry.target);
    if (!found.has(id) && isReadyRhinoDocument(state, entry.target)) {
      found.set(id, { placementId: `target:${id}`, target: entry.target, label: entry.displayName || viewCaptureText.rhinoDocument });
    }
  }
  return [...found.values()];
}

/** Documents listed in one menu; more open a picker of the rest. */
export const CAPTURE_MENU_DOCUMENTS = 4;
/**
 * The capture commands for one or more documents; labelling the selection is the first, default choice.
 * Past four documents a "Capture other Rhino views…" entry hands the rest to `more`, so none is dropped.
 * `named`: always name the document (the "Capture other Rhino views…" menu, where even one remaining document is not the obvious one).
 */
export function viewCaptureMenuItems(sources: readonly CaptureSource[], capture: (source: CaptureSource, labelSelection: boolean) => void, more?: (rest: CaptureSource[]) => void, named = false): ContextMenuItem[] {
  const shown = more && sources.length > CAPTURE_MENU_DOCUMENTS ? sources.slice(0, CAPTURE_MENU_DOCUMENTS) : sources;
  return [...shown.flatMap(source => {
    const suffix = named || sources.length > 1 ? ` · ${source.label}` : '';
    return [
      { id: `view-capture:${source.placementId}`, label: viewCaptureText.captureMarked(suffix), action: () => capture(source, true) },
      { id: `view-capture-plain:${source.placementId}`, label: viewCaptureText.capturePlain(suffix), action: () => capture(source, false) },
    ];
  }), ...(shown.length < sources.length ? [{ id: 'view-capture-more', label: viewCaptureText.otherViews, action: () => more!(sources.slice(shown.length)) }] : [])];
}

/** The image and record a capture receipt names. */
export function captureResult(receipt: CanvasDocumentActionReceipt): { image: ArtifactRef; record?: ArtifactRef } {
  const record = receipt.viewCaptureRef, image = receipt.artifactRefs.find(ref => !record || key(ref) !== key(record));
  if (receipt.action !== 'view_capture' || !image) throw new Error(viewCaptureText.incomplete);
  return { image, ...(record ? { record } : {}) };
}

/**
 * Completes a capture receipt: keeps its record with the image and places the image card. Idempotent,
 * so the first attempt and a recovery (which replays the stored receipt) finish the same way.
 * A placement whose save committed but whose response was lost is already on the service: the area is
 * re-read first, and an image found there counts as placed instead of resending a save that can only conflict.
 */
export async function placeViewCapture(controller: Pick<DesignCanvasController, 'api' | 'acceptArtifact' | 'addArtifact' | 'reconcileUnsavedArea'>, receipt: CanvasDocumentActionReceipt, areaId: string, position?: { x: number; y: number }): Promise<ArtifactRef> {
  const { image, record } = captureResult(receipt);
  if (record) seen.set(key(image), record);
  const artifacts = await Promise.all([image, ...(record ? [record] : [])].map(ref => controller.api.request<Artifact>('getArtifact', { params: { id: ref.artifactId }, query: { version: ref.version } })));
  for (const artifact of artifacts) controller.acceptArtifact(artifact);
  const authoritative = await controller.reconcileUnsavedArea(areaId);
  if (authoritative?.placements.some(({ resourceRef: ref }) => ref.kind === 'artifact' && ref.resourceId === image.artifactId && ref.version === image.version)) return image;
  await controller.addArtifact(image, areaId, position);
  return image;
}

/** Captures the active Rhino viewport and places the image as a card; the record stays attached to the image. */
export async function captureRhinoView(controller: DesignCanvasController, areaId: string, target: TargetAddress, labelSelection: boolean, position?: { x: number; y: number }): Promise<ArtifactRef> {
  // The controller places the image before it releases the action's recovery entry.
  return captureResult(await controller.documentAction(target, 'view_capture', { labelSelection, originAreaId: areaId, ...(position ? { placeAt: position } : {}) })).image;
}

/** Toolbar capture: reference the placed image for the next turn, with the same undo toast as paste. */
export async function captureRhinoViewForTurn(controller: DesignCanvasController, areaId: string, target: TargetAddress, labelSelection: boolean, position: { x: number; y: number }): Promise<ArtifactRef> {
  const image = await captureRhinoView(controller, areaId, target, labelSelection, position);
  const area = controller.currentProjectArea(areaId);
  const placed = area?.placements.find(({ resourceRef: ref }) => ref.kind === 'artifact' && ref.resourceId === image.artifactId && ref.version === image.version);
  const record = captureRecordOf(controller.state.artifacts, image);
  if (!area || !placed || !record) throw new Error(viewCaptureText.incomplete);
  await controller.reference(placed.placementId, areaId);
  controller.notifyPastedCapture({
    projectId: area.projectId, areaId, deviceId: target.deviceId,
    captureId: crypto.randomUUID(), imageRef: image, recordRef: record,
  }, documentActionMessage({ action: 'view_capture' } as CanvasDocumentActionReceipt));
  return image;
}

/** What the person is told when a capture or restore completes, first time or on recovery. */
export function documentActionMessage(receipt: CanvasDocumentActionReceipt): string {
  if (receipt.action === 'view_restore') return restoreMessage(receipt);
  if (receipt.action === 'view_capture') return viewCaptureText.captured;
  return viewCaptureText.done;
}

export async function readRecord(controller: DesignCanvasController, ref: ArtifactRef): Promise<ViewCaptureRecord> {
  const response = await fetch(await controller.previewUrl(ref), { credentials: 'same-origin' });
  if (!response.ok) throw new Error(viewCaptureText.readFailed);
  // A $defs-only schema: validated by name, though it is not a top-level registry message.
  return assertContract<ViewCaptureRecord>('ViewCaptureRecord' as Parameters<typeof assertContract>[0], parseJson(await response.text(), { maxBytes: 1048576, maxStringLength: 65536 }));
}

/** The ready target of the exact document a capture was taken in; a different file at the same path is not it. */
export function restoreTarget(state: DocumentState, record: Pick<ViewCaptureRecord, 'document'> & { restoreUnavailable?: boolean }): TargetAddress | undefined {
  if (record.restoreUnavailable) return undefined;
  const wanted = record.document;
  for (const list of state.targetLists) for (const value of list.targets) {
    const info = targetMetadata(value.target);
    if (value.target.deviceId === wanted.deviceId && info?.targetKind === 'Rhino' && info.scope === 'RhinoDocument' && info.hostInstanceId === wanted.hostInstanceId && info.documentId === wanted.documentId && isReadyRhinoDocument(state, value.target)) return value.target;
  }
  return undefined;
}

/** What the person is told after a restore. */
export function restoreMessage(receipt: CanvasDocumentActionReceipt): string {
  if (receipt.messageCode && receipt.messageCode !== 'view_restore_completed') return receipt.message;
  const counts = receipt.restore ? { selected: receipt.restore.selected, missing: receipt.restore.missing.length } : receipt.messageCode === 'view_restore_completed' ? receipt.restoreCounts : undefined;
  if (!counts) return receipt.message;
  return viewCaptureText.restored(counts.selected, counts.missing ? viewCaptureText.missing(counts.missing) : '');
}

/** Restores the captured camera, display mode and selection on the document the capture came from. */
export async function restoreRhinoView(controller: DesignCanvasController, recordRef: ArtifactRef, areaId?: string): Promise<string> {
  const record = await readRecord(controller, recordRef);
  if (record.restoreUnavailable) throw new Error(hostCaptureText.restoreUnavailable);
  let target = restoreTarget(controller.state, record);
  if (!target) { await controller.refreshDocuments(); target = restoreTarget(controller.state, record); }
  if (!target) throw new Error(viewCaptureText.closed);
  return restoreMessage(await controller.documentAction(target, 'view_restore', { artifactRef: recordRef, ...(areaId ? { originAreaId: areaId } : {}) }));
}

/** Selection-only restore uses the same checked document identity and never requests a camera change. */
export async function selectCaptureObjects(controller: DesignCanvasController, recordRef: ArtifactRef, objectIds: string[], areaId?: string): Promise<string> {
  const record = await controller.loadCaptureRecord(recordRef);
  if (record.restoreUnavailable) throw new Error(hostCaptureText.restoreUnavailable);
  const target = restoreTarget(controller.state, record);
  if (!target) throw new Error(viewCaptureText.closed);
  return restoreMessage(await controller.documentAction(target, 'view_restore', { artifactRef: recordRef, objectIds, selectionOnly: true, ...(areaId ? { originAreaId: areaId } : {}) }));
}
