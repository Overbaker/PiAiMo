// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CardModelPreview } from './card-model-preview.js';
import { openConstraintForm, regionConstraintCandidate } from './constraint-authoring.js';
import { cardModelPreviewText } from './card-model-preview.text.js';
import { validRegionTransform, type RegionCoordinateTransform } from '../model-region.js';
import type { CanvasPlacement } from '@aimo/contracts/web';
import { useStatusMessage } from './status-message.js';
import { modelRepresentationsText } from './model-representations.text.js';
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react';
import type { Artifact, ArtifactRef, DesignRepresentationAnnotationList, DesignRepresentationAnnotationRecord, DesignRepresentationList, DesignRepresentationRecord } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import type { ModelCameraState } from '../model-camera.js';
import type { DesignCanvasController } from './controller.js';
import { recommendedLabel, type ProjectionView } from './task-outputs.js';

/**
 * Saved model-derived representations (design-workflow 5.3) of the exact artifact version a card shows: plans,
 * sections, elevations, sheets and model views keep their source version, units, coordinate transform, view /
 * level / cut and page mapping. Annotations are stored on one exact representation version and view, and restored
 * from what was stored. A representation never implies native editability: without a verified element mapping it
 * is a visual reference only. The canvas reads and annotates; producers (workflows, tools) save representations.
 */

interface Frame { system: string; unit: string; dimension: number; name?: string }
interface View {
  viewId: string; viewVersion: number; viewName?: string; viewType: string; sourceModelRef: ArtifactRef;
  camera: ModelCameraState & { orthographic?: boolean };
  level?: { levelName: string; elevation: number; elevationUnit: string };
  cut?: { cutPlane: { origin: number[]; normal: number[] }; unit: string };
  transformToWorld?: { fromFrame: Frame; toFrame: Frame };
}
interface Representation {
  representationId: string; kind: string; coordinateFrame: Frame; sourceRef: { sourceModelRef: ArtifactRef };
  viewBinding?: View; coordinateTransform?: RegionCoordinateTransform & { fromFrame: Frame; toFrame: Frame };
  sheetPageMapping?: { sheetArtifactRef: ArtifactRef; pageNumber: number; viewports: Array<{ viewportId: string; viewSnapshot: View }> };
  elementMapping: { meaning: string; hasObjectMapping: boolean; elementMap?: Record<string, string> };
}
interface Restored { camera: ModelCameraState; worldPositionStatus: 'resolved' | 'unresolved'; unresolvedReason?: string; restoredWorldPosition?: number[]; worldFrame?: Frame }

export const kindText: Record<string, string> = { plan: modelRepresentationsText.plan, section: modelRepresentationsText.section, elevation: modelRepresentationsText.elevation, sheet: modelRepresentationsText.sheet, model_view: modelRepresentationsText.modelView, detail: modelRepresentationsText.detail };
const body = (record: DesignRepresentationRecord): Representation => record.representation as unknown as Representation;
const format = (value: number): string => String(Math.round(value * 1000) / 1000);

/** The views an annotation can target: the representation's own view, or each viewport snapshot of a sheet. */
export function representationViews(record: DesignRepresentationRecord): View[] {
  const value = body(record);
  return [...(value.viewBinding ? [value.viewBinding] : []), ...(value.sheetPageMapping?.viewports.map(viewport => viewport.viewSnapshot) ?? [])];
}

/**
 * The saved representation the composition gate suggested for this exact model version, if one of that kind exists:
 * the first record of the kind, preferring one with its own view so the card can open on it.
 */
export function suggestedRecord(records: readonly DesignRepresentationRecord[] | undefined, suggested: ProjectionView | undefined): DesignRepresentationRecord | undefined {
  if (!suggested || suggested === 'table') return undefined;
  const matching = (records ?? []).filter(record => body(record).kind === suggested);
  return matching.find(record => representationViews(record).length) ?? matching[0];
}
/** The camera a model card opens on by default: the suggested representation's view (absent once a person chose a view). */
export function suggestedCamera(record: DesignRepresentationRecord | undefined): ModelCameraState | undefined {
  return record ? representationViews(record)[0]?.camera : undefined;
}

/** Reads the exact version's saved representations only while a suggestion applies, and returns its default camera. */
export function useSuggestedCamera(controller: DesignCanvasController, artifact: Pick<Artifact, 'artifactId' | 'version'>, suggested: ProjectionView | undefined): ModelCameraState | undefined {
  const [camera, setCamera] = useState<ModelCameraState | undefined>();
  useEffect(() => {
    setCamera(undefined);
    if (!suggested || suggested === 'table') return;
    let live = true;
    controller.api.request<DesignRepresentationList>('listDesignRepresentations', { params: { id: controller.state.projectId }, query: { sourceArtifactId: artifact.artifactId, sourceVersion: artifact.version } })
      .then(list => { if (live) setCamera(suggestedCamera(suggestedRecord(list.representations, suggested))); }, () => undefined);
    return () => { live = false; };
  }, [controller, artifact.artifactId, artifact.version, suggested]);
  return camera;
}

/** The plane frame an annotation position is given in: the view plane of its explicit world transform. */
export function annotationFrame(record: DesignRepresentationRecord, view: View): Frame | undefined {
  const frame = view.transformToWorld?.fromFrame ?? body(record).coordinateFrame;
  return frame && ['view_2d', 'cut_plane_2d'].includes(frame.system) ? frame : undefined;
}

/** What the card states about one representation: exact source, view, units and whether components can be edited. */
export function representationFacts(record: DesignRepresentationRecord, name: (ref: ArtifactRef) => string): string[] {
  const value = body(record), lines: string[] = [];
  lines.push(modelRepresentationsText.sources(record.sources.map(source => modelRepresentationsText.source(name(source.artifactRef), source.artifactRef.version, source.availability === 'available' ? '' : modelRepresentationsText.unavailableSuffix)).join(modelRepresentationsText.listSeparator)));
  const view = value.viewBinding;
  if (view) {
    lines.push(modelRepresentationsText.view(view.viewName ?? view.viewId, view.viewId, view.viewVersion, view.camera.orthographic ? modelRepresentationsText.orthographic : ''));
    if (view.level) lines.push(modelRepresentationsText.level(view.level.levelName, format(view.level.elevation), view.level.elevationUnit));
    if (view.cut) lines.push(modelRepresentationsText.cut(view.cut.cutPlane.origin.map(format).join(modelRepresentationsText.coordinateSeparator), view.cut.cutPlane.normal.map(format).join(modelRepresentationsText.coordinateSeparator), view.cut.unit));
  }
  if (value.sheetPageMapping) lines.push(modelRepresentationsText.sheetPage(value.sheetPageMapping.pageNumber, value.sheetPageMapping.viewports.length));
  const transform = value.coordinateTransform;
  lines.push(transform ? modelRepresentationsText.coordinateTransform(value.coordinateFrame.system, transform.fromFrame.unit, transform.toFrame.system, transform.toFrame.unit, transform.unitScale && transform.unitScale !== 1 ? modelRepresentationsText.unitScale(transform.unitScale) : '') : modelRepresentationsText.coordinates(value.coordinateFrame.system, value.coordinateFrame.unit));
  const mapped = Object.keys(value.elementMapping.elementMap ?? {}).length;
  lines.push(record.componentEdit.canDirectEditComponents
    ? modelRepresentationsText.mapped(mapped)
    : modelRepresentationsText.visualOnlyNote);
  return lines;
}

/** Where a stored annotation restores to, as stated by the service from the stored representation version. */
export function restoredText(record: DesignRepresentationAnnotationRecord): string {
  const restored = record.restored as unknown as Restored;
  if (restored.worldPositionStatus === 'resolved' && restored.restoredWorldPosition) return modelRepresentationsText.worldCoordinates(restored.restoredWorldPosition.map(format).join(modelRepresentationsText.coordinateSeparator), restored.worldFrame?.unit ?? '').trim();
  return restored.unresolvedReason ?? modelRepresentationsText.worldUnresolved;
}

const failureText = (error: unknown, fallback: string): string => error instanceof ApiFailure ? ({
  annotation_view_mismatch: modelRepresentationsText.viewMismatch,
  annotation_source_version_mismatch: modelRepresentationsText.sourceMismatch,
  annotation_frame_mismatch: modelRepresentationsText.frameMismatch,
  annotation_conflict: modelRepresentationsText.conflict,
  annotation_invalid: modelRepresentationsText.invalid,
  representation_not_found: modelRepresentationsText.notFound,
  network_unavailable: modelRepresentationsText.networkUnavailable,
} as Record<string, string>)[error.detail.code] ?? error.detail.message : error instanceof Error ? error.message : fallback;

function Annotations({ controller, record, restore }: { controller: DesignCanvasController; record: DesignRepresentationRecord; restore?: (camera: ModelCameraState) => void }) {
  const projectId = controller.state.projectId, views = representationViews(record);
  const params = { id: projectId, representationId: record.representationId, version: String(record.version) };
  const [items, setItems] = useState<DesignRepresentationAnnotationRecord[] | undefined>(), [error, setError] = useState('');
  const [viewKey, setViewKey] = useState(views[0] ? `${views[0].viewId}@${views[0].viewVersion}` : ''), [x, setX] = useState(''), [y, setY] = useState(''), [note, setNote] = useState('');
  const [saving, setSaving] = useState(false), { message, role, show: setMessage } = useStatusMessage();
  // One identity per draft: a retry after an uncertain answer replays the same annotation instead of adding another.
  const draft = useRef<{ annotationId: string; clientRequestId: string; content: string } | undefined>(undefined), inflight = useRef(false);
  const load = useCallback(async () => {
    try { setItems((await controller.api.request<DesignRepresentationAnnotationList>('listDesignRepresentationAnnotations', { params })).annotations); setError(''); }
    catch (reason) { setError(failureText(reason, modelRepresentationsText.annotationsUnreadable)); }
  }, [controller, record.representationId, record.version]);
  useEffect(() => { void load(); }, [load]);
  const view = views.find(value => `${value.viewId}@${value.viewVersion}` === viewKey), frame = view && annotationFrame(record, view);
  const save = async (): Promise<void> => {
    if (inflight.current || !view || !frame) return;
    const position = [Number(x), Number(y)];
    if (x.trim() === '' || y.trim() === '' || !position.every(Number.isFinite)) { setMessage(modelRepresentationsText.enterCoordinates, true); return; }
    const content = JSON.stringify([viewKey, position, note.trim()]);
    if (draft.current?.content !== content) draft.current = { annotationId: crypto.randomUUID(), clientRequestId: crypto.randomUUID(), content };
    const annotation = { annotationId: draft.current.annotationId, targetViewId: view.viewId, targetViewVersion: view.viewVersion, sourceModelRef: view.sourceModelRef, positionFrame: frame, position2D: position, ...(note.trim() ? { note: note.trim().slice(0, 2000) } : {}) };
    inflight.current = true; setSaving(true); setMessage('');
    try {
      const saved = await controller.api.request<DesignRepresentationAnnotationRecord>('saveDesignRepresentationAnnotation', { params, body: { clientRequestId: draft.current.clientRequestId, annotation } });
      draft.current = undefined; setX(''); setY(''); setNote('');
      setItems(previous => [...(previous ?? []).filter(value => value.annotationId !== saved.annotationId), saved]);
      setMessage(modelRepresentationsText.saved(record.version, view.viewId, view.viewVersion, restoredText(saved)));
    } catch (reason) {
      if (reason instanceof ApiFailure && reason.status > 0 && reason.status < 500) draft.current = undefined;
      setMessage(failureText(reason, modelRepresentationsText.notSaved), true);
    } finally { inflight.current = false; setSaving(false); }
  };
  return h('div', { className: 'design-representation-annotations' },
    error && h('p', { role: 'alert' }, error),
    items && (items.length ? h('ul', { 'aria-label': modelRepresentationsText.annotations(record.representationId, record.version) }, ...items.map(item => {
      const restored = item.restored as unknown as Restored, annotation = item.annotation as unknown as { note?: string; position2D: number[]; positionFrame: Frame; targetViewId: string; targetViewVersion: number };
      return h('li', { key: item.annotationId, 'aria-label': annotation.note ?? item.annotationId },
        h('span', {}, modelRepresentationsText.annotation(annotation.note ?? modelRepresentationsText.unnamed, annotation.targetViewId, annotation.targetViewVersion, annotation.position2D.map(format).join(modelRepresentationsText.coordinateSeparator), annotation.positionFrame.unit)),
        h('small', {}, restoredText(item)),
        h('button', { type: 'button', className: 'card-mini-btn', disabled: !restore, title: restore ? modelRepresentationsText.restoreStored : modelRepresentationsText.expandFirst, onClick: () => restore?.(restored.camera) }, modelRepresentationsText.restore));
    })) : h('p', {}, modelRepresentationsText.noAnnotations)),
    h('fieldset', { className: 'design-representation-form', disabled: saving || !frame },
      h('legend', {}, modelRepresentationsText.add),
      views.length > 1 && h('select', { 'aria-label': modelRepresentationsText.annotationView, value: viewKey, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setViewKey(event.target.value) },
        ...views.map(value => h('option', { key: `${value.viewId}@${value.viewVersion}`, value: `${value.viewId}@${value.viewVersion}` }, modelRepresentationsText.viewName(value.viewName ?? value.viewId, value.viewId, value.viewVersion)))),
      h('label', {}, modelRepresentationsText.xUnit(frame?.unit ?? ''), h('input', { type: 'number', step: 'any', 'aria-label': modelRepresentationsText.annotationX, value: x, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setX(event.target.value) })),
      h('label', {}, modelRepresentationsText.yUnit(frame?.unit ?? ''), h('input', { type: 'number', step: 'any', 'aria-label': modelRepresentationsText.annotationY, value: y, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setY(event.target.value) })),
      h('textarea', { 'aria-label': modelRepresentationsText.content, maxLength: 2000, value: note, placeholder: modelRepresentationsText.content, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setNote(event.target.value) }),
      h('button', { type: 'button', onClick: () => void save() }, saving ? modelRepresentationsText.saving : modelRepresentationsText.save),
      !frame && h('small', {}, modelRepresentationsText.noPlane)),
    message && h('p', { role }, message));
}

/** The suggested representation first, the rest in service order. */
export function orderedRecords(records: readonly DesignRepresentationRecord[], suggested: ProjectionView | undefined): DesignRepresentationRecord[] {
  const first = suggestedRecord(records, suggested);
  return first ? [first, ...records.filter(record => record !== first)] : [...records];
}

/** The representation panel for a card showing one exact artifact version (a model, or a sheet document). */
export function ModelRepresentations({ controller, artifact, restore, constraintPlacement, suggested }: { controller: DesignCanvasController; artifact: Artifact; restore?: (camera: ModelCameraState) => void; suggested?: ProjectionView; constraintPlacement?: { areaId: string; placement: CanvasPlacement } }) {
  const [selecting, setSelecting] = useState<string>();
  const [records, setRecords] = useState<DesignRepresentationRecord[] | undefined>(), [error, setError] = useState(''), [open, setOpen] = useState<string | undefined>();
  const [disabled, setDisabled] = useState(false);
  const load = useCallback(async () => {
    try {
      const list = await controller.api.request<DesignRepresentationList>('listDesignRepresentations', { params: { id: controller.state.projectId }, query: { sourceArtifactId: artifact.artifactId, sourceVersion: artifact.version } });
      setRecords(list.representations); setError('');
    } catch (reason) {
      // A service without design workflows has no representations; the panel is simply absent there.
      if (reason instanceof ApiFailure && reason.detail.code === 'design_workflows_disabled') { setDisabled(true); return; }
      setError(failureText(reason, modelRepresentationsText.unreadable));
    }
  }, [controller, artifact.artifactId, artifact.version]);
  useEffect(() => { void load(); }, [load]);
  if (disabled) return null;
  const name = (ref: ArtifactRef): string => controller.state.artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version)?.name ?? ref.artifactId.slice(0, 8);
  return h('section', { className: 'design-representations', 'aria-label': modelRepresentationsText.representations },
    h('header', {}, h('strong', {}, modelRepresentationsText.title), h('button', { type: 'button', className: 'card-mini-btn', onClick: () => void load() }, modelRepresentationsText.refresh)),
    error && h('p', { role: 'alert' }, error),
    records && !records.length && h('p', {}, modelRepresentationsText.empty(artifact.version)),
    records && records.length > 0 && h('ul', { 'aria-label': modelRepresentationsText.savedRepresentations }, ...orderedRecords(records, suggested).map(record => {
      const value = body(record), key = `${record.representationId}@${record.version}`, recommended = record === suggestedRecord(records, suggested);
      const title = modelRepresentationsText.representationName(kindText[value.kind] ?? value.kind, value.viewBinding?.viewName ?? record.representationId);
      return h('li', { key, 'aria-label': title, ...(recommended ? { 'data-recommended': 'true' } : {}) },
        h('div', { className: 'design-representation-head' },
          h('span', {}, recommendedLabel(modelRepresentationsText.versionName(title, record.version), recommended)),
          h('span', { className: `design-representation-edit${record.componentEdit.canDirectEditComponents ? ' is-mapped' : ''}` }, record.componentEdit.canDirectEditComponents ? modelRepresentationsText.mappedComponents : modelRepresentationsText.visualOnly),
          h('button', { type: 'button', className: 'card-mini-btn', 'aria-expanded': open === key, onClick: () => setOpen(open === key ? undefined : key) }, open === key ? modelRepresentationsText.collapseAnnotations : modelRepresentationsText.annotationLabel)),
        h('ul', { className: 'design-representation-facts' }, ...representationFacts(record, name).map(line => h('li', { key: line }, line))),
        value.viewBinding && h('button', { type: 'button', className: 'card-mini-btn', disabled: !restore, title: restore ? modelRepresentationsText.restoreCamera : modelRepresentationsText.expandFirst, onClick: () => restore?.(value.viewBinding!.camera) }, modelRepresentationsText.goToView),
        constraintPlacement && value.coordinateTransform && validRegionTransform(value.coordinateTransform) && h('button', { type: 'button', className: 'card-mini-btn nodrag nopan', onClick: () => { controller.assertMutable(constraintPlacement.areaId); setSelecting(selecting === key ? undefined : key); } }, selecting === key ? cardModelPreviewText.cancelRegion : cardModelPreviewText.selectRegion),
        selecting === key && constraintPlacement && value.coordinateTransform && h(CardModelPreview, { key, controller, artifact, regionSelection: { transform: value.coordinateTransform, camera: value.viewBinding?.camera,
          onSelect: region => { controller.assertMutable(constraintPlacement.areaId); openConstraintForm(controller, constraintPlacement.areaId, constraintPlacement.placement, undefined, regionConstraintCandidate(region, { artifactId: artifact.artifactId, version: artifact.version })); } } }),
        open === key && h(Annotations, { controller, record, ...(restore ? { restore } : {}) }));
    })));
}
