// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { artifactViewerText } from './artifact-viewer.text.js';
import { assertContract, materializeCode, METRICS_MEDIA_TYPE, parseJson, PROGRAM_MEDIA_TYPE, validateProgram } from '@aimo/contracts/web';
import { closesOnDoubleClick } from './view-toggle.js';
import type { Artifact, ArtifactRef, DownloadTicket, KnowledgeJob, KnowledgeList, ModelMetricsDocument, ParameterDefinition, UploadCompleteResponse, UploadTicket } from '@aimo/contracts/web';
import { safeTicketUrl } from '../api.js';
import { artifactKey } from '../board-model.js';
import { artifactPreviewRef } from '../artifact-preview.js';
import { presentationLabel } from '../artifact-presentation.js';
import { button, element, field, option, showDialog } from '../dom.js';
import { sourceEditorToggle } from '../source-editor-toggle.js';
import { openCodeSource } from './code-source.js';
import type { DesignCanvasController } from './controller.js';
import { createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TooltipProvider } from '../ui/tooltip.js';
import { pageMarks } from './annotation-layer.js';
import { AnnotatedPreview } from './annotation-overlay.js';
import { VisualPreview, visualFormat } from './visual-preview.js';

const MAX_CODE_BYTES = 262144;
const MAX_MODEL_BYTES = 32 * 1024 * 1024;
const asRef = (value: ArtifactRef): ArtifactRef => ({ artifactId: value.artifactId, version: value.version });

export function isGlb(artifact: Artifact): boolean { return artifact.mediaType === 'model/gltf-binary' || /\.glb$/i.test(artifact.name); }
function formatSize(size: number): string { return size >= 1048576 ? artifactViewerText.megabytes((size / 1048576).toFixed(1)) : size >= 1024 ? artifactViewerText.kilobytes(Math.ceil(size / 1024)) : artifactViewerText.bytes(size); }
function failure(error: unknown, fallback: string): string { return interfaceError(error, fallback); }

async function ticket(controller: DesignCanvasController, ref: ArtifactRef, purpose: 'preview' | 'download', signal?: AbortSignal): Promise<string> {
  const value = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: ref.artifactId }, body: { version: ref.version, purpose }, signal });
  return safeTicketUrl(value.downloadUrl);
}
async function bytes(controller: DesignCanvasController, artifact: Artifact, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(await ticket(controller, artifact, 'preview', signal), { credentials: 'same-origin', signal });
  if (!response.ok) throw new Error(artifactViewerText.readFailed);
  return response.arrayBuffer();
}
export async function downloadArtifact(controller: DesignCanvasController, artifact: Artifact): Promise<void> {
  const link = element('a'); link.href = await ticket(controller, artifact, 'download'); link.download = artifact.name; link.rel = 'noopener';
  document.body.append(link); link.click(); link.remove();
}

/** The exact file of a canvas resource: preview, download, placement and the file-specific actions. */
export function openArtifactViewer(controller: DesignCanvasController, artifact: Artifact): HTMLDialogElement {
  const report = (error: unknown) => controller.report(error);
  const guard = (action: () => Promise<void>) => () => { void action().catch(report); };
  const dialog = showDialog(artifact.name, (content, close) => {
    const metadata = element('p', 'artifact-metadata', artifactViewerText.metadata(presentationLabel(artifact), artifact.version, artifact.mediaType, formatSize(artifact.size)));
    const preview = element('div', 'artifact-preview');
    content.append(metadata, preview);
    mountPreview(controller, preview, artifact);
    const actions = element('div', 'dialog-actions');
    actions.append(
      button(artifactViewerText.place, guard(async () => { await controller.addArtifact(asRef(artifact)); close(); }), 'button subtle'),
      button(artifactViewerText.download, guard(() => downloadArtifact(controller, artifact)), 'button primary'),
    );
    mountKnowledgeAction(controller, artifact, actions);
    if (artifact.kind === 'code') actions.append(button(artifactViewerText.viewSource, () => { close(); openCodeSource(controller, artifact); }, 'button subtle'), button(artifactViewerText.saveNode, () => { close(); createProgramFromCode(controller, artifact); }, 'button subtle'));
    content.append(actions, element('p', 'hash-label', artifactViewerText.contentHash(artifact.contentHash)));
  });
  dialog.classList.add('artifact-dialog', isGlb(artifact) ? 'is-model' : 'is-reader');
  if (!isGlb(artifact)) mountFullView(dialog);
  // Double-click on the viewer's background closes it, as the double-click on the card opened it.
  dialog.addEventListener('dblclick', event => { if (closesOnDoubleClick(event.target)) dialog.close(); });
  // A click outside the viewer (on the dimmed canvas) closes it too.
  dialog.addEventListener('click', event => { const box = dialog.getBoundingClientRect(); if (event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) dialog.close(); });
  return dialog;
}

/** A reading view fills the window: the toggle sits before the close button and keeps its label in step. */
function mountFullView(dialog: HTMLDialogElement): void {
  const toggle = button('⤢', () => show(!dialog.classList.contains('is-full')), 'icon-button full-view-button');
  const show = (full: boolean) => {
    dialog.classList.toggle('is-full', full);
    const label = full ? artifactViewerText.exitFullView : artifactViewerText.fullView;
    toggle.title = label; toggle.setAttribute('aria-label', label); toggle.setAttribute('aria-pressed', String(full));
  };
  show(false);
  dialog.querySelector('.close-button')?.before(toggle);
}

function mountPreview(controller: DesignCanvasController, container: HTMLElement, artifact: Artifact): void {
  if (isGlb(artifact)) { mountModel(controller, container, artifact); return; }
  if (visualFormat(artifact) && artifact.availability === 'available') {
    const host = element('div', 'artifact-visual-preview'); container.append(host);
    const root = createRoot(host); root.render(h(VisualPreview, { artifact, previewUrl: ref => controller.previewUrl(ref), alt: artifact.name }));
    container.closest('dialog')?.addEventListener('close', () => root.unmount(), { once: true });
    return;
  }
  if (artifact.kind === 'code' || artifact.mediaType === PROGRAM_MEDIA_TYPE) {
    const pre = element('pre', 'program-code-preview', artifactViewerText.loading); container.append(pre);
    if (artifact.mediaType === PROGRAM_MEDIA_TYPE) container.append(element('p', 'muted', artifactViewerText.parameterHint));
    if (artifact.size > MAX_CODE_BYTES) { pre.textContent = artifactViewerText.fileTooLarge; return; }
    void bytes(controller, artifact).then(value => { if (pre.isConnected) pre.textContent = new TextDecoder().decode(value); }).catch(() => { pre.textContent = artifactViewerText.unreadable; });
    return;
  }
  const ref = artifactPreviewRef(artifact);
  const picture = element('div', 'preview-picture'); container.append(picture);
  let page = 1, pageCount = 1, marked: Root | undefined;
  const release = () => { marked?.unmount(); marked = undefined; };
  container.closest('dialog')?.addEventListener('close', release, { once: true });
  const pageLabel = element('span', 'muted');
  const next = button(artifactViewerText.nextPage, () => { page++; void draw(); }, 'button compact');
  const previous = button(artifactViewerText.previousPage, () => { if (page > 1) page--; void draw(); }, 'button compact');
  const draw = async (): Promise<void> => {
    release(); previous.disabled = true; next.disabled = true; picture.replaceChildren(element('p', 'muted', artifactViewerText.loadingPreview));
    try {
      if (!ref || artifact.availability !== 'available') { picture.replaceChildren(element('p', 'muted', artifactViewerText.noPreview)); return; }
      let url = await ticket(controller, ref, 'preview');
      if (artifact.kind === 'pdf') { const { renderPdfPage } = await import('../pdf-preview.js'); const rendered = await renderPdfPage(artifactKey(ref), url, page); url = rendered.url; pageCount = rendered.pageCount; }
      if (!picture.isConnected) return;
      // A page with saved marks is drawn through the same display box as the cards, with its numbered marks.
      const marks = artifact.kind === 'pdf' || artifact.mediaType.startsWith('image/') ? pageMarks(controller.snapshot().board?.annotations, asRef(artifact), `page-${page}`) : [];
      if (marks.length) {
        const host = element('div', 'artifact-marked-picture'); picture.replaceChildren(host);
        marked = createRoot(host); marked.render(h(TooltipProvider, { children: h(AnnotatedPreview, { src: url, alt: artifactViewerText.pageAlt(artifact.name, page), rotation: 0, marks }) }));
      } else { const image = element('img'); image.src = url; image.alt = artifactViewerText.pageAlt(artifact.name, page); picture.replaceChildren(image); }
      pageLabel.textContent = artifactViewerText.pageLabel(page, pageCount); previous.disabled = page <= 1; next.disabled = page >= pageCount;
    } catch (error) { picture.replaceChildren(element('p', 'form-error', failure(error, artifactViewerText.previewFailed))); previous.disabled = page <= 1; }
  };
  if (artifact.kind === 'pdf') { const controls = element('div', 'pdf-preview-controls'); controls.append(previous, pageLabel, next); container.append(controls); }
  void draw();
}

/** A GLB preview with its embedded and linked metrics; the viewer is released when the dialog closes. */
function mountModel(controller: DesignCanvasController, container: HTMLElement, artifact: Artifact): void {
  if (artifact.size > MAX_MODEL_BYTES) { container.append(element('p', 'form-error', artifactViewerText.modelTooLarge)); return; }
  let disposed = false, cleanup: (() => void) | undefined;
  const dispose = () => { disposed = true; cleanup?.(); };
  container.closest('dialog')?.addEventListener('close', dispose, { once: true });
  const stage = element('div', 'model-workspace-preview'); container.append(stage);
  const metrics = element('section', 'model-metrics'); const heading = element('h3', '', artifactViewerText.metrics); const count = element('span', 'inspector-count', artifactViewerText.metricCount(0)); heading.append(' ', count);
  metrics.append(heading, element('p', 'muted', artifactViewerText.noDomainMetrics));
  const geometry = element('section', 'geometry-section'); geometry.append(element('h3', 'geometry-heading', artifactViewerText.geometry));
  container.append(metrics, geometry);
  let metricCount = 0;
  const showMetrics = (doc: ModelMetricsDocument, source: Artifact, label = source.name) => {
    if (disposed || !container.isConnected || !doc.metrics.length) return;
    metricCount += doc.metrics.length; count.textContent = artifactViewerText.metricCount(metricCount); metrics.querySelector('.muted')?.remove();
    const list = element('dl', 'metric-values');
    for (const metric of doc.metrics) list.append(element('dt', '', metric.label), element('dd', '', metric.value.toLocaleString('zh-CN') + ' ' + metric.unit));
    metrics.append(list, element('p', 'metric-source', artifactViewerText.metricSource(label, source.version, artifact.version)));
  };
  void import('../glb-viewer.js').then(({ mountGlbViewer }) => {
    if (disposed || !stage.isConnected) return;
    cleanup = mountGlbViewer(stage, signal => bytes(controller, artifact, signal), value => {
      try { showMetrics(assertContract<ModelMetricsDocument>('ModelMetricsDocument', { ...(value && typeof value === 'object' ? value : {}), modelRef: asRef(artifact) }), artifact, artifactViewerText.embeddedMetrics); }
      catch { metrics.append(element('p', 'form-error', artifactViewerText.invalidEmbeddedMetrics)); }
    }, geometry);
  }).catch(error => { if (!disposed) stage.append(element('p', 'form-error', interfaceError(error, String(error)))); });
  const sources = controller.snapshot().artifacts.filter(value => (value.mediaType === METRICS_MEDIA_TYPE || value.kind === 'json') && value.parentRefs.some(ref => artifactKey(ref) === artifactKey(artifact)));
  for (const source of sources) void (async () => {
    if (source.size > 524288) throw new Error(artifactViewerText.metricsTooLarge);
    const value = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(await bytes(controller, source)), { maxBytes: 524288, maxStringLength: 262144 });
    if (source.mediaType !== METRICS_MEDIA_TYPE && (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 'aimo/model-metrics/v1')) return;
    const doc = assertContract<ModelMetricsDocument>('ModelMetricsDocument', value);
    if (artifactKey(doc.modelRef) === artifactKey(artifact)) showMetrics(doc, source);
  })().catch(() => { if (!disposed) metrics.append(element('p', 'form-error', artifactViewerText.invalidLinkedMetrics)); });
}

function mountKnowledgeAction(controller: DesignCanvasController, artifact: Artifact, actions: HTMLElement): void {
  if (!(artifact.mediaType.startsWith('text/') || ['json', 'code'].includes(artifact.kind))) return;
  const api = controller.api;
  void api.request<KnowledgeList>('listKnowledge', { params: { id: artifact.projectId } }).then(list => {
    if (!list.enabled || !actions.isConnected) return;
    const source = list.sources.find(value => artifactKey(value.sourceRef) === artifactKey(artifact));
    const message = element('span', 'muted', source ? artifactViewerText.inKnowledge : '');
    const add = button(artifactViewerText.addKnowledge, () => { void (async () => {
      add.disabled = true;
      try {
        let job = await api.request<KnowledgeJob>('enqueueKnowledge', { params: { id: artifact.projectId }, body: { clientRequestId: crypto.randomUUID(), sourceRef: asRef(artifact) } });
        while (actions.isConnected && ['queued', 'running'].includes(job.state)) {
          message.textContent = job.state === 'queued' ? artifactViewerText.knowledgeQueued : artifactViewerText.knowledgeIndexing;
          await new Promise(resolve => setTimeout(resolve, 750));
          if (!actions.isConnected) break;
          job = await api.request<KnowledgeJob>('getKnowledgeJob', { params: { id: job.jobId } });
        }
        message.textContent = job.state === 'indexed' ? artifactViewerText.indexed(job.chunks ?? 0, artifact.version) : artifactViewerText.indexState(job.state === 'failed', job.errorCode);
      } catch (error) { message.textContent = failure(error, artifactViewerText.knowledgeIncomplete); }
      finally { add.disabled = false; }
    })(); }, 'button subtle');
    actions.append(add, message);
    if (source) actions.append(button(artifactViewerText.removeKnowledge, () => { void api.request('removeKnowledge', { params: { id: artifact.projectId, sourceId: source.sourceId } }).then(() => { message.textContent = artifactViewerText.knowledgeRemoved; }).catch(error => { message.textContent = failure(error, artifactViewerText.removeIncomplete); }); }, 'button subtle'));
  }).catch(() => undefined);
}

async function writeArtifact(controller: DesignCanvasController, name: string, content: string, mediaType: string, kind: Artifact['kind'], parentRefs: ArtifactRef[], sourceRunId?: string): Promise<Artifact> {
  const projectId = controller.snapshot().projectId, file = new File([content], name, { type: mediaType });
  const upload = await controller.api.request<UploadTicket>('createUpload', { params: { id: projectId }, body: { name, mediaType, kind, purpose: kind === 'code' ? 'code' : 'reference', size: file.size, parentRefs: parentRefs.map(asRef), ...(sourceRunId ? { sourceRunId } : {}) } });
  await controller.api.uploadContent(upload.uploadUrl, upload.uploadToken, file);
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const contentHash = 'sha256:' + [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
  return (await controller.api.request<UploadCompleteResponse>('completeUpload', { params: { id: upload.uploadId }, body: { size: file.size, contentHash } })).artifact;
}

/** Declares parameters over a code artifact and places the saved program on the canvas; saving never runs code. */
export function createProgramFromCode(controller: DesignCanvasController, artifact: Artifact): void {
  if (artifact.size > MAX_CODE_BYTES) { controller.report(new Error(artifactViewerText.codeTooLarge)); return; }
  const projectId = controller.snapshot().projectId;
  showDialog(artifactViewerText.saveNode, (content, close) => {
    content.classList.add('parameter-create-inspector');
    const template = element('textarea', 'input program-template'); template.setAttribute('aria-label', artifactViewerText.codeTemplate); template.disabled = true;
    const templateField = field(artifactViewerText.codeTemplate, template); content.append(templateField);
    const sourceEditor = sourceEditorToggle(template, artifact.name);
    const title = element('input', 'input'); title.value = artifact.name.replace(/\.cs$/i, '');
    const lane = element('select', 'input'); lane.append(option('CSharpCode', artifactViewerText.rhinoCsharp), option('GhCode', artifactViewerText.grasshopperCsharp));
    const rows = element('div', 'parameter-definition-list'); const error = element('p', 'form-error'); error.setAttribute('role', 'alert');
    const definitions: (() => ParameterDefinition)[] = [];
    const add = () => {
      const index = definitions.length + 1; const row = element('div', 'parameter-definition');
      const name = element('input', 'input'); name.value = 'value' + index; name.setAttribute('aria-label', artifactViewerText.parameterNameLabel(index));
      const label = element('input', 'input'); label.value = artifactViewerText.parameterLabel(index); label.setAttribute('aria-label', artifactViewerText.parameterDisplayLabel(index));
      const type = element('select', 'input'); type.append(...(['number', 'integer', 'boolean', 'string', 'enum'] as const).map(value => option(value, { number: artifactViewerText.number, integer: artifactViewerText.integer, boolean: artifactViewerText.boolean, string: artifactViewerText.string, enum: artifactViewerText.enum }[value]))); type.setAttribute('aria-label', artifactViewerText.parameterTypeLabel(index));
      const value = element('input', 'input'); value.value = '1'; value.setAttribute('aria-label', artifactViewerText.defaultValueLabel(index));
      const unit = element('input', 'input'); unit.setAttribute('aria-label', artifactViewerText.unitLabel(index));
      const min = element('input', 'input'); min.type = 'number'; min.setAttribute('aria-label', artifactViewerText.minimumLabel(index));
      const max = element('input', 'input'); max.type = 'number'; max.setAttribute('aria-label', artifactViewerText.maximumLabel(index));
      const step = element('input', 'input'); step.type = 'number'; step.setAttribute('aria-label', artifactViewerText.stepLabel(index));
      const choices = element('input', 'input'); choices.setAttribute('aria-label', artifactViewerText.enumOptionsLabel(index)); choices.placeholder = artifactViewerText.commaSeparated;
      for (const [text, input] of [[artifactViewerText.parameterName, name], [artifactViewerText.displayName, label], [artifactViewerText.type, type], [artifactViewerText.defaultValue, value], [artifactViewerText.unit, unit], [artifactViewerText.minimum, min], [artifactViewerText.maximum, max], [artifactViewerText.step, step], [artifactViewerText.enumOptions, choices]] as const) row.append(field(text, input));
      row.append(button(artifactViewerText.insertMark, () => { sourceEditor.insert('{{aimo:' + name.value + '}}'); }, 'button compact'));
      definitions.push(() => ({ name: name.value, label: label.value, type: type.value as ParameterDefinition['type'], default: ['number', 'integer'].includes(type.value) ? Number(value.value) : type.value === 'boolean' ? value.value === 'true' : value.value, ...(unit.value ? { unit: unit.value } : {}), ...(min.value ? { minimum: Number(min.value) } : {}), ...(max.value ? { maximum: Number(max.value) } : {}), ...(step.value ? { step: Number(step.value) } : {}), ...(type.value === 'enum' ? { options: choices.value.split(',').map(s => s.trim()) } : {}) }));
      rows.append(row);
    };
    let busy = false;
    const save = button(artifactViewerText.createNode, () => { void (async () => {
      if (busy) return; busy = true; save.disabled = true; error.textContent = '';
      try {
        if (controller.snapshot().projectId !== projectId) throw new Error(artifactViewerText.projectChanged);
        const parameters = definitions.map(read => read());
        const program = validateProgram({ schemaVersion: 'aimo/parameter-program/v1', title: title.value, execution: { kind: 'code', lane: lane.value, templateRef: asRef(artifact) }, parameters, values: Object.fromEntries(parameters.map(def => [def.name, def.default])), inputBindings: [] });
        materializeCode(template.value, program);
        const code = await writeArtifact(controller, title.value + '.template.cs', template.value, 'text/plain', 'code', [artifact], artifact.sourceRunId);
        program.execution = { kind: 'code', lane: lane.value as 'CSharpCode' | 'GhCode', templateRef: asRef(code) };
        const saved = await writeArtifact(controller, title.value, JSON.stringify(program), PROGRAM_MEDIA_TYPE, 'json', [code], artifact.sourceRunId);
        await controller.addArtifact(asRef(saved)); await controller.flush();
        close();
      } catch (e) { error.textContent = failure(e, artifactViewerText.createFailed); }
      finally { busy = false; save.disabled = false; }
    })(); }, 'button primary');
    content.append(field(artifactViewerText.name, title), field(artifactViewerText.environment, lane), element('p', 'muted', artifactViewerText.declareHint), rows, button(artifactViewerText.addParameter, add, 'button subtle'), templateField, sourceEditor.element, error, save);
    save.disabled = true;
    void bytes(controller, artifact).then(value => { if (!template.isConnected) return; template.value = new TextDecoder().decode(value); template.disabled = false; save.disabled = false; sourceEditor.ready(); }).catch(e => { error.textContent = failure(e, artifactViewerText.codeUnreadable); });
  });
}
