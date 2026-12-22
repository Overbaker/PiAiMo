// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { isIfcClass, type ViewCaptureRecord } from '@aimo/contracts/web';
import { objectMarksText } from './object-marks.text.js';
import type { WorldRegion } from '../model-region.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Annotation, Artifact, ArtifactRef, CanvasPlacement, CanvasTaskArea, DesignResource, TargetAddress } from '@aimo/contracts/web';
import { ANCHOR_SCHEMA, anchorRefKey, isAnchorArtifact, parseAnchor, type AnchorConstraint, type MeasuredAnchorConstraint, type AnchorKind, type AnchorSourceRef, type AnchorV1, type IntentAnchorTarget, type AnchorScopeSuggestion } from './anchor-model.js';
import type { ContextMenuItem } from './context-menu.js';
import type { DesignCanvasController } from './controller.js';
import { constraintText } from './constraint-authoring.text.js';
import { targetMetadata } from '../target-presentation.js';
import { prefillDock, prefillMarkInterjection } from './dialogue-dock.js';
import { editMark } from './annotation-edits.js';

/**
 * "Set as constraint" for people (constraint-authoring D1/D2): what a card can be constrained on, a small form, and the
 * publication through the existing anchor route. Intent requirements can instead become the next turn's input.
 */

export type ConstraintOperator = MeasuredAnchorConstraint['operator'];
export interface ConstraintTargetCandidate {
  kind: AnchorKind;
  target: Record<string, unknown>;
  /** The value the card shows now, for the label and the operator's value type. */
  valueType: 'number' | 'boolean' | 'string';
  label: string;
  /** Where the requirement is measured; cited as the constraint's source (≥ 1 is required by the contract). */
  source?: AnchorSourceRef;
  mark?: Annotation;
  text?: string;
}
export interface ConstraintCard {
  artifact?: Pick<Artifact, 'artifactId' | 'version' | 'mediaType' | 'name'>;
  /** Parsed JSON of the artifact, when it is a JSON result. */
  json?: unknown;
  text?: string;
  excerpt?: string;
  pageId?: string;
  marks?: readonly Annotation[];
  /** A live host document card, with its project resource when the server knows one. */
  document?: { ifcClasses?: string[]; target: TargetAddress; resource?: { resourceId: string; contentVersion: string } };
}

export const isJsonResult = (artifact: Pick<Artifact, 'mediaType' | 'name'>): boolean =>
  !isAnchorArtifact(artifact) && (artifact.mediaType === 'application/json' || /\.json$/i.test(artifact.name));

export const isIntentCard = (artifact: Pick<Artifact, 'mediaType' | 'name'>): boolean => {
  const media = artifact.mediaType.split(';')[0]!;
  return media.startsWith('image/') || media === 'application/pdf' || ['text/plain', 'text/markdown', 'text/html'].includes(media) || /\.(md|txt|html?)$/i.test(artifact.name);
};
/** Cards with a supported target offer the entry. */
export function constraintCardKind(placement: Pick<CanvasPlacement, 'resourceRef'> | undefined, artifact: Pick<Artifact, 'mediaType' | 'name'> | undefined): 'json' | 'document' | 'intent' | 'none' {
  if (placement?.resourceRef.kind === 'document') return 'document';
  return artifact && isJsonResult(artifact) ? 'json' : artifact && isIntentCard(artifact) ? 'intent' : 'none';
}

const escapePointer = (key: string): string => key.replace(/~/g, '~0').replace(/\//g, '~1');
/** Numeric and boolean leaves, depth-first, bounded: the fields a metric can point at. */
export function jsonLeaves(value: unknown, limit = 200): Array<{ pointer: string; value: number | boolean }> {
  const out: Array<{ pointer: string; value: number | boolean }> = [];
  const walk = (node: unknown, pointer: string, depth: number) => {
    if (out.length >= limit || depth > 8) return;
    if (typeof node === 'number' && Number.isFinite(node) || typeof node === 'boolean') { out.push({ pointer, value: node }); return; }
    if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${pointer}/${index}`, depth + 1));
    else if (node && typeof node === 'object') for (const [key, item] of Object.entries(node)) walk(item, `${pointer}/${escapePointer(key)}`, depth + 1);
  };
  walk(value, '', 0);
  return out;
}

/** D2: the candidates a card offers, or 'none' (menu item disabled). Pure. */
export function inferConstraintTarget(card: ConstraintCard): ConstraintTargetCandidate[] | 'none' {
  if (card.document) {
    const resource = card.document.resource, source: AnchorSourceRef | undefined = resource ? { kind: 'resource', resourceRef: { resourceId: resource.resourceId, contentVersion: resource.contentVersion } } : undefined;
    const meta = targetMetadata(card.document.target);
    if (meta && meta.targetKind !== 'Rhino') return 'none';
    return [
      { kind: 'metric', target: { type: 'rhino.objectCount', query: { selected: true } }, valueType: 'number', label: constraintText.targets.count, ...(source ? { source } : {}) },
      { kind: 'selection', target: { type: 'rhino.objects', query: { selected: true } }, valueType: 'number', label: constraintText.targets.selected, ...(source ? { source } : {}) },
      ...ifcConstraintCandidates(card.document.ifcClasses ?? [], source),
      { kind: 'view', target: { type: 'rhino.openViewport', viewportName: 'Perspective' }, valueType: 'string', label: constraintText.targets.viewport, ...(source ? { source } : {}) },
    ];
  }
  if (card.artifact && isJsonResult(card.artifact)) {
    const artifactRef = { artifactId: card.artifact.artifactId, version: card.artifact.version };
    const leaves = card.json === undefined ? [] : jsonLeaves(card.json);
    if (!leaves.length) return card.json === undefined ? [] : 'none';
    return leaves.map(leaf => ({
      kind: 'metric' as const, valueType: typeof leaf.value === 'number' ? 'number' as const : 'boolean' as const,
      target: { type: 'artifact.scalar', artifactRef, jsonPointer: leaf.pointer, valueType: typeof leaf.value, unit: null },
      label: constraintText.targets.field(leaf.pointer || '/', String(leaf.value)),
      source: { kind: 'artifact' as const, artifactRef, locator: leaf.pointer },
    }));
  }
  if (card.artifact && isIntentCard(card.artifact)) {
    const artifactRef = { artifactId: card.artifact.artifactId, version: card.artifact.version };
    const source: AnchorSourceRef = { kind: 'artifact', artifactRef };
    const candidates: ConstraintTargetCandidate[] = [{ kind: 'intent', target: { type: 'artifact.whole', artifactRef }, valueType: 'string', label: constraintText.whole, source }];
    if (card.excerpt?.trim()) candidates.unshift(textConstraintCandidate(artifactRef, card.excerpt, card.text));
    else if (['text/plain', 'text/markdown', 'text/html'].includes(card.artifact.mediaType.split(';')[0]!) || /\.(md|txt|html?)$/i.test(card.artifact.name)) candidates.push(textConstraintCandidate(artifactRef, '', card.text));
    for (const mark of card.marks ?? []) {
      if (anchorRefKey(mark.artifactRef) !== anchorRefKey(artifactRef) || card.pageId && mark.pageId !== card.pageId) continue;
      const candidate = markConstraintCandidate(mark); if (candidate) candidates.push(candidate);
      const objects = markConstraintCandidate(mark, true); if (objects) candidates.push(objects);
    }
    return candidates;
  }
  return 'none';
}

/** Source coordinates are copied; editing or deleting the board mark cannot move a persistent target. */
export function markConstraintCandidate(mark: Annotation, objects = false): ConstraintTargetCandidate | undefined {
  if (objects) return mark.objectRefs?.length ? { kind: 'selection', target: { type: 'rhino.objects', query: { ids: mark.objectRefs.map(object => object.id) } }, valueType: 'number', label: objectMarksText.circledObjects(mark.objectRefs.length), source: { kind: 'artifact', artifactRef: { ...mark.artifactRef } }, mark: structuredClone(mark) } : undefined;
  if (mark.kind !== 'stroke' || !mark.points.length) return;
  const xs = mark.points.map(point => point.x), ys = mark.points.map(point => point.y);
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1) return;
  return { kind: 'intent', target: { type: 'artifact.region', artifactRef: { ...mark.artifactRef }, pageId: mark.pageId, box: { x, y, w, h }, annotationId: mark.annotationId },
    valueType: 'string', label: constraintText.markedRegion(mark.text?.slice(0, 40) ?? ''), source: { kind: 'artifact', artifactRef: { ...mark.artifactRef } }, mark: structuredClone(mark), text: mark.text?.slice(0, 120) };
}

export function textConstraintCandidate(artifactRef: ArtifactRef, excerpt: string, original?: string): ConstraintTargetCandidate {
  const text = excerpt.trim().slice(0, 280), start = original?.indexOf(text) ?? -1;
  return { kind: 'intent', target: { type: 'artifact.text', artifactRef: { ...artifactRef }, excerpt: text, ...(start >= 0 ? { start, end: start + text.length } : {}) }, valueType: 'string',
    label: constraintText.textPart, source: { kind: 'artifact', artifactRef: { ...artifactRef } } };
}

/** A box selection is a region, cited to the exact model version that was selected. */
export function regionConstraintCandidate(region: WorldRegion, artifactRef: ArtifactRef): ConstraintTargetCandidate {
  return { kind: 'region', target: { type: 'world.aabb', min: [...region.min], max: [...region.max], unit: region.unit, match: 'intersects' },
    valueType: 'number', label: constraintText.targets.region(region.min.join(', '), region.max.join(', '), region.unit),
    source: { kind: 'artifact', artifactRef } };
}

export function constraintFormDefaults(candidate?: ConstraintTargetCandidate): { title: string; operator: ConstraintOperator | ''; unit: string } {
  return { title: candidate ? candidate.target.type === 'artifact.scalar' ? String(candidate.target.jsonPointer).split('/').at(-1) ?? '' : candidate.label.slice(0, 160) : '',
    operator: candidate?.kind === 'region' || candidate?.kind === 'intent' ? '' : 'lte', unit: candidate?.kind === 'region' ? String(candidate.target.unit) : '' };
}

export interface ConstraintForm { candidate: ConstraintTargetCandidate; title: string; operator: ConstraintOperator | ''; value: string; unit: string; viewportName?: string; text?: string }
/** A first version with no parent, unverified, a placeholder human author the server replaces. */
export function constraintContent(form: ConstraintForm, principalId: string, at = new Date().toISOString(), anchorId = `constraint:${crypto.randomUUID()}`): AnchorV1 | { error: string } {
  const title = form.title.trim();
  if (!title) return { error: constraintText.nameRequired };
  const target = form.candidate.target.type === 'rhino.openViewport' && form.viewportName?.trim() ? { ...form.candidate.target, viewportName: form.viewportName.trim() } : form.candidate.target;
  let constraint: AnchorConstraint | null = null;
  if (form.candidate.kind === 'intent') {
    const text = form.text?.trim() ?? '';
    if (!text || text.length > 120) return { error: constraintText.requirementRequired };
    if (!form.candidate.source) return { error: constraintText.noTarget };
    constraint = { text, sourceRefs: [form.candidate.source] };
  } else if (form.operator) {
    const unit = form.unit.trim() || null, source = form.candidate.source;
    if (!source) return { error: constraintText.noTarget };
    let value: MeasuredAnchorConstraint['value'];
    if (form.operator === 'between') {
      const parts = form.value.split(/[,\uFF0C~\u2013-]/).map(part => Number(part.trim()));
      if (parts.length !== 2 || parts.some(part => !Number.isFinite(part)) || parts[0]! > parts[1]!) return { error: constraintText.invalidValue };
      value = [parts[0]!, parts[1]!];
    } else if (form.candidate.valueType === 'boolean') value = /^(?:true|\u662F|1)$/i.test(form.value.trim());
    else { value = Number(form.value.trim()); if (!form.value.trim() || !Number.isFinite(value)) return { error: constraintText.invalidValue }; }
    if (form.candidate.valueType === 'boolean' && !['eq', 'ne'].includes(form.operator)) return { error: constraintText.invalidValue };
    constraint = { operator: form.operator, value, unit, sourceRefs: [source] };
    // The scalar target carries the unit the observation will report in.
    if (target.type === 'artifact.scalar') (target as Record<string, unknown>).unit = unit;
  }
  const content: AnchorV1 = {
    schemaVersion: ANCHOR_SCHEMA, anchorId, title: title.slice(0, 160), kind: form.candidate.kind, target: { ...target },
    constraint, state: { status: 'unverified', value: null, unit: null, observedAt: null, sourceRunId: null, sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [], error: null },
    projection: null, assetRefs: form.candidate.source && (form.candidate.source.kind === 'resource' || form.candidate.kind === 'region') ? [{ ref: form.candidate.source, purpose: 'context' }] : [],
    shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId, at }],
  };
  const parsed = parseAnchor(JSON.stringify(content));
  return 'error' in parsed ? { error: parsed.error } : parsed.anchor;
}

/** D1: the person's first version through the existing route; the anchor card is placed folded beside its target. */
export async function publishConstraint(controller: DesignCanvasController, content: AnchorV1, besides?: { areaId: string; placement: Pick<CanvasPlacement, 'position' | 'width'> }): Promise<ArtifactRef> {
  controller.assertMutable(besides?.areaId);
  const ref = await controller.api.request<ArtifactRef>('publishAnchor', { params: { id: controller.state.projectId }, body: { content: JSON.stringify({ ...content, parentAnchorRef: null }) } });
  await controller.refreshCanvas();
  if (besides) {
    await controller.addArtifact(ref, besides.areaId, { x: besides.placement.position.x + besides.placement.width + 24, y: besides.placement.position.y });
    const placed = controller.state.areas.find(area => area.areaId === besides.areaId)?.placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === ref.artifactId && value.resourceRef.version === ref.version);
    if (placed) await controller.setPlacementCollapsed(besides.areaId, placed.placementId, true);
  }
  return ref;
}

/** The live document resource a document card stands for, with its current content version. */
export function documentResource(target: TargetAddress, resources: readonly DesignResource[]): { resourceId: string; contentVersion: string } | undefined {
  const meta = targetMetadata(target);
  const documentId = meta && 'documentId' in meta ? meta.documentId : undefined;
  const found = documentId ? resources.find(value => value.kind === 'live_document' && value.liveDocument?.documentId === documentId && value.contentVersion) : undefined;
  return found ? { resourceId: found.resourceId, contentVersion: found.contentVersion! } : undefined;
}

/** Material, result and document cards carry the entry; task, group and workflow cards do not. */
export function constraintMenuItems(controller: DesignCanvasController, area: CanvasTaskArea | undefined, placement: CanvasPlacement | undefined, artifact: Artifact | undefined, frozen: boolean, group: boolean, pageId?: string): ContextMenuItem[] {
  const kind = placement?.resourceRef.kind;
  return !group && (kind === 'artifact' || kind === 'resource' || kind === 'document') ? [constraintMenuItem(controller, area, placement, artifact, frozen, pageId)] : [];
}
/** Capture a card's text selection before focus moves from the context menu into the dialog. */
export function constraintMenuItem(controller: DesignCanvasController, area: CanvasTaskArea | undefined, placement: CanvasPlacement | undefined, artifact: Artifact | undefined, frozen: boolean, pageId?: string): ContextMenuItem {
  const kind = constraintCardKind(placement, artifact);
  const disabled = !area || !placement || kind === 'none' || frozen;
  const selection = typeof window === 'undefined' || typeof window.getSelection !== 'function' ? null : window.getSelection();
  const owner = selection?.anchorNode?.parentElement?.closest('.react-flow__node');
  const excerpt = owner?.getAttribute('data-id') === placement?.placementId ? selection?.toString().trim().slice(0, 280) : undefined;
  return { id: 'set-constraint', label: constraintText.setConstraint, disabled, ...(disabled ? { description: frozen ? constraintText.frozen : constraintText.noTarget } : {}),
    action: () => { if (!disabled) openConstraintForm(controller, area!.areaId, placement!, kind === 'json' || kind === 'intent' ? artifact : undefined, undefined, { excerpt, pageId }); } };
}

/** Shared by the annotation action and the card's target selector. */
export async function openMarkConstraintForm(controller: DesignCanvasController, areaId: string, placement: CanvasPlacement, mark: Annotation): Promise<void> {
  controller.assertMutable(areaId);
  const candidate = markConstraintCandidate(mark) ?? markConstraintCandidate(mark, true);
  if (candidate) openConstraintForm(controller, areaId, placement, undefined, candidate);
}

/** Advice is optional: unavailable contracts, model failures and timeouts all leave the person in control. */
export async function suggestConstraintScope(controller: DesignCanvasController, candidate: ConstraintTargetCandidate, text: string, areaId: string, signal?: AbortSignal): Promise<AnchorScopeSuggestion> {
  try { return await controller.suggestAnchorScope({ kind: 'intent', target: candidate.target as IntentAnchorTarget, text, areaId }, signal); }
  catch { return { scope: 'turn', reason: '', fallback: true, suggestedAt: new Date().toISOString() }; }
}

/** Only persistent choices publish anchors; turn choices reuse the dock's reference and frozen-input path. */
export async function applyConstraintChoice(controller: DesignCanvasController, form: ConstraintForm, scope: 'persistent' | 'turn', besides: { areaId: string; placement: CanvasPlacement }): Promise<void> {
  controller.assertMutable(besides.areaId);
  const content = constraintContent(form, controller.api.session?.principal.principalId ?? 'person');
  if ('error' in content) throw new Error(content.error);
  if (form.candidate.kind !== 'intent' || scope === 'persistent') { await publishConstraint(controller, content, besides); return; }
  const { candidate } = form, target = candidate.target as IntentAnchorTarget, text = form.text!.trim();
  if (candidate.mark) {
    let mark = candidate.mark;
    if (!mark.text?.trim()) {
      await editMark(controller, besides.areaId, mark, text);
      mark = controller.state.board!.annotations.find(value => value.annotationId === mark.annotationId)!;
    }
    await prefillMarkInterjection(controller, besides.areaId, besides.placement.placementId, mark);
  }
  if (controller.active?.areaId !== besides.areaId) controller.selectArea(besides.areaId);
  await prefillDock(controller, besides.areaId, target.type === 'artifact.text' ? constraintText.excerptIntent(target.excerpt, text) : text, {
    cardId: besides.placement.placementId, artifactRef: { ...target.artifactRef }, pageId: target.type === 'artifact.region' ? target.pageId : 'page-1',
    position: { ...besides.placement.position }, width: besides.placement.width, height: besides.placement.height, rotation: besides.placement.rotation ?? 0,
  });
}

let open: (() => void) | undefined;
/** A modal <dialog> outside the canvas tree; closing unmounts it. One at a time. */
export function openConstraintForm(controller: DesignCanvasController, areaId: string, placement: CanvasPlacement, artifact?: Artifact, candidate?: ConstraintTargetCandidate, selection: Pick<ConstraintCard, 'excerpt' | 'pageId'> = {}): void {
  open?.();
  const dialog = document.createElement('dialog');
  dialog.className = 'constraint-form-dialog';
  dialog.setAttribute('aria-label', constraintText.dialog);
  document.body.append(dialog);
  const root = createRoot(dialog);
  const close = () => { if (open !== close) return; open = undefined; root.unmount(); dialog.remove(); };
  open = close;
  dialog.addEventListener('close', close, { once: true });
  const target = placement.resourceRef.kind === 'document' ? placement.resourceRef.target : undefined, live = target && documentResource(target, controller.state.resources);
  const document_: ConstraintCard['document'] = target ? { target, ifcClasses: seenIfcClasses(target, Object.values(controller.state.captureRecords ?? {})), ...(live ? { resource: live } : {}) } : undefined;
  root.render(h(ConstraintFormView, { controller, areaId, placement, artifact, candidate, ...selection, document: document_, onClose: () => dialog.close() }));
  dialog.showModal();
}

export function ConstraintFormView({ controller, areaId, placement, artifact, candidate: preset, excerpt: selectedText, pageId, document: liveDocument, onClose }: { controller: DesignCanvasController; areaId: string; placement: CanvasPlacement; artifact?: Artifact; candidate?: ConstraintTargetCandidate; document?: ConstraintCard['document']; excerpt?: string; pageId?: string; onClose(): void }) {
  const defaults = constraintFormDefaults(preset);
  const [json, setJson] = useState<unknown>(), [originalText, setOriginalText] = useState<string>(), [loading, setLoading] = useState(!!artifact && isJsonResult(artifact));
  const [index, setIndex] = useState(0), [title, setTitle] = useState(defaults.title), [operator, setOperator] = useState<ConstraintOperator | ''>(defaults.operator);
  const [value, setValue] = useState(''), [unit, setUnit] = useState(defaults.unit), [viewportName, setViewportName] = useState('Perspective');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const [text, setText] = useState(preset?.text ?? ''), [excerpt, setExcerpt] = useState(selectedText ?? '');
  const [suggestion, setSuggestion] = useState<AnchorScopeSuggestion>(), [thinking, setThinking] = useState(false), [choice, setChoice] = useState<'persistent' | 'turn'>();
  const saving = useRef(false);
  useEffect(() => {
    if (!artifact || !isJsonResult(artifact) && !['text/plain', 'text/markdown', 'text/html'].includes(artifact.mediaType.split(';')[0]!) && !/\.(md|txt|html?)$/i.test(artifact.name)) return;
    let live = true;
    void controller.previewUrl({ artifactId: artifact.artifactId, version: artifact.version })
      .then(url => fetch(url, { credentials: 'same-origin' })).then(response => { if (!response.ok) throw new Error(String(response.status)); return isJsonResult(artifact) ? response.json() as Promise<unknown> : response.text(); })
      .then(parsed => { if (live) { if (isJsonResult(artifact)) setJson(parsed); else setOriginalText(parsed as string); } }, () => { if (live && isJsonResult(artifact)) setJson(null); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [artifact && anchorRefKey(artifact)]);
  const inferred = preset ? [preset, ...(preset.mark && preset.target.type !== 'rhino.objects' ? [markConstraintCandidate(preset.mark, true)].filter((candidate): candidate is ConstraintTargetCandidate => !!candidate) : [])] : inferConstraintTarget({ ...(artifact ? { artifact } : {}), ...(json !== undefined ? { json } : {}), ...(liveDocument ? { document: liveDocument } : {}), excerpt: selectedText, text: originalText, pageId, marks: controller.state.board?.annotations });
  const candidates = inferred === 'none' ? [] : inferred, selected = candidates[Math.min(index, candidates.length - 1)];
  const candidate = selected?.target.type === 'artifact.text' ? textConstraintCandidate(selected.target.artifactRef as ArtifactRef, excerpt, originalText) : selected;
  const intent = candidate?.kind === 'intent', candidateKey = candidate && JSON.stringify(candidate.target);
  const scope = choice ?? suggestion?.scope ?? 'turn';
  useEffect(() => {
    if (!intent || !candidate || !text.trim()) { setSuggestion(undefined); setThinking(false); return; }
    let live = true;
    const abort = new AbortController(); setThinking(true); setSuggestion(undefined);
    const timeout = setTimeout(() => abort.abort(), 2300);
    const debounce = setTimeout(() => { void suggestConstraintScope(controller, candidate, text.trim(), areaId, abort.signal).then(value => { if (live) { setSuggestion(value); setThinking(false); } }); }, 200);
    return () => { live = false; clearTimeout(timeout); clearTimeout(debounce); abort.abort(); };
  }, [controller, areaId, intent, candidateKey, text]);
  useEffect(() => {
    // A field's name is the most useful default title; the person edits it freely.
    if (candidate && !title) setTitle(candidate.target.type === 'artifact.scalar' ? String(candidate.target.jsonPointer).split('/').at(-1) ?? '' : candidate.label);
  }, [candidate && JSON.stringify(candidate.target)]);
  const submit = async () => {
    if (!candidate || saving.current) return;
    saving.current = true; setBusy(true); setError(undefined);
    try { await applyConstraintChoice(controller, { candidate, title, operator, value, unit, viewportName, text }, scope, { areaId, placement }); onClose(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { saving.current = false; setBusy(false); }
  };
  const field = (label: string, control: React.ReactNode) => h('label', { className: 'constraint-form-field' }, h('span', {}, label), control);
  return h('form', { className: 'constraint-form', method: 'dialog', onSubmit: (event: React.FormEvent) => { event.preventDefault(); void submit(); } },
    h('h2', {}, constraintText.dialog),
    loading ? h('p', { role: 'status' }, constraintText.reading)
      : !candidates.length ? h('p', { role: 'alert' }, constraintText.noFields)
        : field(constraintText.target, h('select', { value: String(index), onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { const next = Number(event.target.value); setIndex(next); setText(candidates[next]?.text ?? text); } },
          ...candidates.map((item, i) => h('option', { key: i, value: String(i) }, item.label)))),
    candidate?.target.type === 'rhino.openViewport' && field(constraintText.viewport, h('input', { value: viewportName, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setViewportName(event.target.value) })),
    field(constraintText.name, h('input', { value: title, maxLength: 160, required: true, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setTitle(event.target.value) })),
    candidate?.target.type === 'artifact.text' && field(constraintText.excerpt, h('textarea', { value: excerpt, maxLength: 280, required: true, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setExcerpt(event.target.value) })),
    intent ? h('div', { className: 'constraint-form-intent' },
      field(constraintText.requirement, h('textarea', { value: text, maxLength: 120, required: true, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setText(event.target.value) })),
      h(IntentScopeFields, { suggestion, thinking, scope, onChange: setChoice })) : h('div', { className: 'constraint-form-condition' },
      field(constraintText.operator, h('select', { value: operator, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setOperator(event.target.value as ConstraintOperator | '') },
        h('option', { value: '' }, constraintText.noCondition),
        ...(['lte', 'lt', 'gte', 'gt', 'eq', 'ne', 'between'] as const).map(op => h('option', { key: op, value: op }, constraintText.operators[op])))),
      operator && field(constraintText.value, h('input', { value, inputMode: candidate?.valueType === 'number' ? 'decimal' : undefined, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.target.value) })),
      operator && candidate?.valueType === 'number' && field(constraintText.unit, h('input', { value: unit, maxLength: 64, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setUnit(event.target.value) }))),
    error && h('p', { role: 'alert', className: 'constraint-form-error' }, error),
    h('div', { className: 'constraint-form-actions' },
      h('button', { type: 'button', onClick: onClose, disabled: busy }, constraintText.cancel),
      h('button', { type: 'submit', className: 'is-primary', disabled: busy || !candidate }, busy ? constraintText.busy : intent && scope === 'turn' ? constraintText.sendToDock : constraintText.submit)));
}

export function IntentScopeFields({ suggestion, thinking, scope, onChange }: { suggestion?: AnchorScopeSuggestion; thinking: boolean; scope: 'persistent' | 'turn'; onChange(scope: 'persistent' | 'turn'): void }) {
  return h('fieldset', { className: 'constraint-scope' }, h('legend', {}, constraintText.scope),
    ...(['persistent', 'turn'] as const).map(value => h('label', { key: value, className: scope === value ? 'is-selected' : undefined }, h('input', { type: 'radio', name: 'constraint-scope', value, checked: scope === value, onChange: () => onChange(value) }), value === 'persistent' ? constraintText.persistent : constraintText.turn)),
    h('p', { className: 'constraint-scope-outcome', role: 'status' }, scope === 'persistent' ? constraintText.persistentHelp : constraintText.turnHelp),
    thinking ? h('p', { className: 'constraint-scope-advice', role: 'status' }, constraintText.thinking)
      : suggestion && !suggestion.fallback && h('details', { className: 'constraint-scope-advice' }, h('summary', {}, constraintText.suggestion(suggestion.scope === 'persistent' ? constraintText.persistent : constraintText.turn, '')), h('p', {}, suggestion.reason)));

}

/** Only classes observed on this exact document can become class-scoped constraints. */
export function seenIfcClasses(target: TargetAddress, records: readonly ViewCaptureRecord[]): string[] {
  const meta = targetMetadata(target);
  if (!meta || !('documentId' in meta)) return [];
  return [...new Set(records.filter(record => record.document.deviceId === target.deviceId && record.document.hostInstanceId === meta?.hostInstanceId && record.document.documentId === meta?.documentId)
    .flatMap(record => record.selection.objects.map(object => object.tags?.['IFC.Class']).filter(isIfcClass)))].slice(0, 5);
}
export function ifcConstraintCandidates(classes: readonly string[], source?: AnchorSourceRef): ConstraintTargetCandidate[] {
  return [...new Set(classes)].filter(isIfcClass).slice(0, 5).flatMap(name => [
    { kind: 'selection' as const, target: { type: 'rhino.objects', query: { userStrings: { 'IFC.Class': name } } }, valueType: 'number' as const, label: objectMarksText.objectsOfClass(name), ...(source ? { source } : {}) },
    { kind: 'metric' as const, target: { type: 'rhino.objectCount', query: { userStrings: { 'IFC.Class': name } } }, valueType: 'number' as const, label: objectMarksText.countOfClass(name), ...(source ? { source } : {}) },
  ]);
}
