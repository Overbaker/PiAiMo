// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hybridResultCardText } from './hybrid-result-card.text.js';
import { createElement as h, useEffect, useState, type ReactNode } from 'react';
import { hybridFullyParametric, parseJson, validateHybridResult } from '@aimo/contracts/web';
import type { Artifact, ArtifactRef, DownloadTicket, HybridPart, HybridRepresentation, HybridResult } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import { CardModelPreview } from './card-model-preview.js';
import type { DesignCanvasController } from './controller.js';

const STAGES: { key: HybridRepresentation; label: string }[] = [
  { key: 'mesh', label: hybridResultCardText.mesh }, { key: 'control-structure', label: hybridResultCardText.controlStructure }, { key: 'parameter-program', label: hybridResultCardText.parameterProgram }, { key: 'differentiable', label: hybridResultCardText.differentiable },
];
const DERIVATIVE: Record<HybridPart['derivative'], string> = { analytic: hybridResultCardText.analytic, autodiff: hybridResultCardText.autodiff, finite_difference: hybridResultCardText.finiteDifference, none: hybridResultCardText.noDerivative };
const results = new Map<string, Promise<HybridResult>>();

/**
 * The completeness label is recomputed from the parts, never taken from the producer: a result is "fully editable"
 * only when every required part has tested controls, nothing is unmet and independent evaluation passed.
 */
export function hybridStatus(result: HybridResult): { tone: 'complete' | 'partial' | 'failed'; label: string } {
  if (hybridFullyParametric(result)) return { tone: 'complete', label: hybridResultCardText.complete };
  const editable = result.parts.filter(p => p.representation !== 'mesh' && p.parameters.length > 0).length;
  return editable > 0 ? { tone: 'partial', label: hybridResultCardText.partial(editable, result.parts.length, result.unmet.length) } : { tone: 'failed', label: hybridResultCardText.noEditable(result.unmet.length) };
}
const format = (value: number) => Math.abs(value) >= 100 ? value.toFixed(0) : Math.abs(value) >= 1 ? value.toFixed(2) : value.toPrecision(2);

function MetricBar({ metric }: { metric: HybridPart['metrics'][number] }) {
  const ratio = metric.threshold && metric.threshold > 0 ? Math.min(1, Math.abs(metric.value) / (metric.threshold * 2)) : 0;
  const state = metric.passed === false ? 'is-failed' : metric.passed === true ? 'is-passed' : 'is-info';
  return h('li', { className: 'hybrid-metric ' + state, title: metric.passed === null ? hybridResultCardText.reportOnly : undefined },
    h('span', { className: 'hybrid-metric-name' }, metric.id),
    h('span', { className: 'hybrid-metric-bar', 'aria-hidden': true }, h('span', { style: { width: `${Math.round(ratio * 100)}%` } }), metric.threshold !== null ? h('i', { className: 'hybrid-metric-threshold' }) : null),
    h('span', { className: 'hybrid-metric-value' }, hybridResultCardText.metric(format(metric.value), metric.threshold !== null ? hybridResultCardText.threshold(format(metric.threshold)) : '', metric.unit), metric.passed === false ? hybridResultCardText.failedSuffix : ''));
}
function Convergence({ points }: { points: HybridResult['convergence'] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points.map(p => p.score)), min = Math.min(...points.map(p => p.score)), span = max - min || 1;
  const path = points.map((p, i) => `${(i / (points.length - 1) * 100).toFixed(1)},${(30 - (p.score - min) / span * 28 - 1).toFixed(1)}`).join(' ');
  return h('figure', { className: 'hybrid-convergence' }, h('svg', { viewBox: '0 0 100 30', preserveAspectRatio: 'none', role: 'img', 'aria-label': hybridResultCardText.convergenceLabel(points.length, format(points[0]!.score), format(points.at(-1)!.score)) },
    h('polyline', { points: path, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, vectorEffect: 'non-scaling-stroke' })), h('figcaption', {}, hybridResultCardText.convergence(points.length, format(points[0]!.score), format(points.at(-1)!.score))));
}
function PartRow({ part }: { part: HybridPart }) {
  const stage = STAGES.findIndex(s => s.key === part.representation), approximate = part.residualMesh || part.representation === 'mesh';
  return h('article', { className: 'hybrid-part' + (approximate ? ' is-approximate' : ''), 'aria-label': hybridResultCardText.part(part.label) },
    h('header', {}, h('strong', {}, part.label), part.required ? h('span', { className: 'hybrid-chip' }, hybridResultCardText.required) : null,
      approximate ? h('span', { className: 'hybrid-chip is-approximate' }, part.representation === 'mesh' ? hybridResultCardText.approximate : hybridResultCardText.residualMesh) : null,
      h('span', { className: 'hybrid-chip' }, DERIVATIVE[part.derivative])),
    h('ol', { className: 'hybrid-stages', 'aria-label': hybridResultCardText.stage(STAGES[stage]?.label ?? part.representation) }, ...STAGES.map((s, i) => h('li', { key: s.key, className: i <= stage ? 'is-reached' : '' }, s.label))),
    part.parameters.length ? h('ul', { className: 'hybrid-parameters', 'aria-label': hybridResultCardText.editableParameters(part.label) }, ...part.parameters.map(p => h('li', { key: p.name },
      h('span', {}, p.name), h('span', {}, hybridResultCardText.parameterValue(format(p.value), p.unit)), h('span', { className: 'hybrid-muted' }, hybridResultCardText.range(format(p.min), format(p.max), p.affects.join(hybridResultCardText.listSeparator) || part.label)))))
      : h('p', { className: 'hybrid-muted' }, hybridResultCardText.noParameters),
    part.metrics.length ? h('ul', { className: 'hybrid-metrics' }, ...part.metrics.map(m => h(MetricBar, { key: m.id, metric: m }))) : null,
    part.unmet.length ? h('ul', { className: 'hybrid-unmet' }, ...part.unmet.map(u => h('li', { key: u }, u))) : null);
}

/** Pure view of a hybrid-modeling result (testable without a canvas). */
export function HybridResultView({ result, preview, adopt }: { result: HybridResult; preview(ref: ArtifactRef | null, role: string): ReactNode; adopt?: { run(): void; pending: boolean; done: boolean; error?: string } }) {
  const status = hybridStatus(result);
  return h('section', { className: 'hybrid-result-card', 'aria-label': hybridResultCardText.result(result.title) },
    h('header', { className: 'hybrid-result-head' }, h('strong', {}, result.title), h('span', { className: 'hybrid-status is-' + status.tone }, status.label)),
    h('div', { className: 'hybrid-previews' }, ...([hybridResultCardText.reference, hybridResultCardText.current] as const).map(role => h('figure', { key: role, className: 'hybrid-preview' },
      preview(role === hybridResultCardText.reference ? result.previews.reference : result.previews.current, role), h('figcaption', {}, role === hybridResultCardText.reference ? hybridResultCardText.reference : hybridResultCardText.currentRevision(result.assemblyRevision))))),
    h('p', { className: 'hybrid-muted' }, hybridResultCardText.evaluation(result.profile.id, result.profile.version, result.evaluationPassed ? hybridResultCardText.geometryPassed : hybridResultCardText.geometryFailed, result.provenance.bypass ? hybridResultCardText.existingMesh : result.provenance.generator ? hybridResultCardText.generatorPrefix + result.provenance.generator : '')),
    result.metrics.length ? h('ul', { className: 'hybrid-metrics', 'aria-label': hybridResultCardText.overallError }, ...result.metrics.map(m => h(MetricBar, { key: m.id, metric: m }))) : null,
    h('div', { className: 'hybrid-parts' }, ...result.parts.map(part => h(PartRow, { key: part.partId, part }))),
    result.unmet.length ? h('section', { className: 'hybrid-unmet-all', 'aria-label': hybridResultCardText.unmet }, h('strong', {}, hybridResultCardText.unmetCount(result.unmet.length)), h('ul', {}, ...result.unmet.map(u => h('li', { key: u }, u)))) : null,
    h(Convergence, { points: result.convergence }),
    result.candidates.length ? h('ul', { className: 'hybrid-candidates', 'aria-label': hybridResultCardText.candidates }, ...result.candidates.map(c => h('li', { key: c.id, className: c.accepted ? 'is-accepted' : '' }, hybridResultCardText.candidate(c.label, c.score === null ? '' : hybridResultCardText.score(format(c.score)), c.accepted ? hybridResultCardText.acceptedSuffix : '')))) : null,
    result.stop ? h('p', { className: 'hybrid-muted' }, hybridResultCardText.stopped(result.stop.reason, Object.entries(result.stop.usage).map(([k, v]) => hybridResultCardText.usage(k, v)).join(hybridResultCardText.separator))) : null,
    adopt && result.previews.current ? h('footer', { className: 'hybrid-adopt' },
      h('button', { type: 'button', className: 'nodrag', disabled: adopt.pending || adopt.done, onClick: adopt.run, title: hybridResultCardText.adoptHint }, adopt.done ? hybridResultCardText.adopted : adopt.pending ? hybridResultCardText.adopting : hybridResultCardText.adopt),
      adopt.error ? h('small', { role: 'alert' }, adopt.error) : null) : null);
}

function loadResult(controller: DesignCanvasController, artifact: Artifact): Promise<HybridResult> {
  const key = `${artifact.artifactId}@${artifact.version}`;
  let pending = results.get(key);
  if (!pending) {
    pending = (async () => {
      if (artifact.size > 524288) throw new Error(hybridResultCardText.tooLarge);
      const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: artifact.artifactId }, body: { version: artifact.version, purpose: 'preview' } });
      const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin' });
      if (!response.ok) throw new Error(hybridResultCardText.readFailed);
      return validateHybridResult(parseJson(await response.text(), { maxBytes: 524288, maxStringLength: 65536 }));
    })();
    pending.catch(() => results.delete(key)); results.set(key, pending);
  }
  return pending;
}

/**
 * Adoption places the current version as an outcome card in the active task area and links it back to the reference
 * with a user-confirmed iterated_from intent link. Existing artifact placements are reused.
 */
export async function adoptHybridCurrent(controller: DesignCanvasController, current: Artifact, reference: Artifact | undefined, result: HybridResult): Promise<void> {
  const placement = (artifact: Artifact) => controller.active?.placements.find(p => p.resourceRef.kind === 'artifact' && p.resourceRef.resourceId === artifact.artifactId && p.resourceRef.version === artifact.version)?.placementId;
  const place = async (artifact: Artifact) => {
    const existing = placement(artifact), resource = await controller.ensureArtifactResource(artifact, existing);
    if (!existing) await controller.addResource(resource);
    return resource;
  };
  const outcome = await place(current);
  if (!reference) return;
  const origin = await place(reference);
  await controller.saveIntentLink({ relationId: crypto.randomUUID(), sourceResourceId: outcome.resourceId, targetResourceId: origin.resourceId, purpose: 'iterated_from', note: hybridResultCardText.adoptionNote(result.title, result.assemblyRevision) });
}

/** Canvas card for a published hybrid-modeling result (media type application/vnd.aimo.hybrid-result+json). */
export function HybridResultCard({ controller, artifact }: { controller: DesignCanvasController; artifact: Artifact }) {
  const [state, setState] = useState<{ result?: HybridResult; error?: string }>({});
  const [adoption, setAdoption] = useState<{ pending: boolean; done: boolean; error?: string }>({ pending: false, done: false });
  useEffect(() => { let live = true; loadResult(controller, artifact).then(result => live && setState({ result }), (error: unknown) => live && setState({ error: error instanceof Error ? error.message : hybridResultCardText.loadFailed })); return () => { live = false; }; }, [artifact.artifactId, artifact.version]);
  if (state.error) return h('p', { className: 'hybrid-result-card is-error', role: 'alert' }, state.error);
  if (!state.result) return h('p', { className: 'hybrid-result-card is-loading' }, hybridResultCardText.loading);
  const known = controller.snapshot().artifacts, result = state.result;
  const find = (ref: ArtifactRef | null) => ref ? known.find(a => a.artifactId === ref.artifactId && a.version === ref.version) : undefined;
  const adopt = { pending: adoption.pending, done: adoption.done, ...(adoption.error ? { error: adoption.error } : {}), run: () => {
    const current = find(result.previews.current), reference = find(result.previews.reference);
    if (!current) { setAdoption({ pending: false, done: false, error: hybridResultCardText.missingCurrent }); return; }
    setAdoption({ pending: true, done: false });
    adoptHybridCurrent(controller, current, reference, result).then(() => setAdoption({ pending: false, done: true }), (error: unknown) => setAdoption({ pending: false, done: false, error: error instanceof Error ? error.message : hybridResultCardText.adoptFailed }));
  } };
  return h(HybridResultView, { result, adopt, preview: (ref, role) => {
    const found = ref ? known.find(a => a.artifactId === ref.artifactId && a.version === ref.version) : undefined;
    if (found && (found.mediaType === 'model/gltf-binary' || /\.glb$/i.test(found.name))) return h(CardModelPreview, { key: role, controller, artifact: found });
    return h('div', { className: 'hybrid-preview-placeholder' }, ref ? found ? found.name : hybridResultCardText.previewUnavailable : role === hybridResultCardText.reference ? hybridResultCardText.noReference : hybridResultCardText.noCurrent);
  } });
}
