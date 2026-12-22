// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, type TaskActionDecision, type InputAnswer } from '@aimo/contracts/web';
import { canvasAuthor, type CanvasAuthorKind } from './annotation-layer.js';
import { rowsText, textIntentPattern } from './rows.text.js';
import { lexer, type Token } from 'marked';
import type { Artifact, Message } from '@aimo/contracts/web';
import { taskOutputsText } from './task-outputs.text.js';
import { createElement as h, useEffect, useState } from 'react';
import type { ArtifactRef, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { sideHandle } from './intent-links.js';
import { projectTasks, type ProjectedTask } from './task-projection.js';
import { targetMetadata } from '../target-presentation.js';

export interface SourceChip { runId: string; label: string; title: string }
/** Source information is derived from the accepted run; it never enters saved canvas state. */
export function sourceChip(run: Run, artifact: Artifact | undefined, area: CanvasTaskArea): SourceChip | undefined {
  const index = area.runRefs.indexOf(run.runId); if (index < 0) return undefined;
  const accepted = run.acceptedAt || artifact?.createdAt;
  const time = accepted ? new Date(accepted).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const input = run.frozenInput, program = input.programArtifactRef;
  const target = input.selectedTarget && targetMetadata(input.selectedTarget);
  const observedAt = run.executionSummaries.map(value => value.targetObservation.observedAt).filter((value): value is string => !!value).sort().at(-1);
  const document = target && 'documentId' in target ? target.displayName || target.documentId : undefined;
  const intent = input.intent.trim().split(/\r?\n|(?<=[.!?\u3002\uFF01\uFF1F])\s*/)[0] ?? '';
  const title = [intent, program && rowsText.sourceProgram(program.artifactId, program.version),
    document && rowsText.sourceDocument(document, observedAt),
    run.skillBundleHash && rowsText.sourceSkill(run.skillBundleHash.replace(/^sha256:/, '').slice(0, 7))].filter(Boolean).join(' · ');
  return { runId: run.runId, label: rowsText.sourceTurn(index + 1, time), title };
}

export function ResultSourceChip({ source, onOpen }: { source: SourceChip; onOpen(): void }) {
  return h('button', { type: 'button', className: 'result-source-chip nodrag nopan', title: source.title, 'data-source-run-id': source.runId,
    onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); onOpen(); } }, source.label);
}

type Placement = CanvasTaskArea['placements'][number];
export type Box = { x: number; y: number; width: number; height: number };

/** One run's results as its task card sees them: which are already cards and which are not. */
export interface TaskOutputs { taskPlacementId: string; runId: string; placed: Array<{ ref: ArtifactRef; placementId: string }>; unplaced: ArtifactRef[] }

/** Presentation-only link from a task card to one of its result cards; never a stored relation. */
export interface OutputLink { id: string; source: string; target: string; sourceHandle: string; targetHandle: string }

const refKey = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;

/** The first card showing each exact artifact version, whether placed by artifact or as a project resource. */
export function placedArtifacts(placements: readonly Placement[], resources: readonly DesignResource[]): Map<string, string> {
  const byResource = new Map(resources.map(resource => [resource.resourceId, resource]));
  const placed = new Map<string, string>();
  for (const placement of placements) {
    const ref = placement.resourceRef;
    const artifact = ref.kind === 'artifact' && ref.version !== undefined ? { artifactId: ref.resourceId, version: ref.version } : ref.kind === 'resource' ? byResource.get(ref.resourceId)?.artifactRef : undefined;
    if (artifact && !placed.has(refKey(artifact))) placed.set(refKey(artifact), placement.placementId);
  }
  return placed;
}

/**
 * Delivered results always belong to their run's card; other run artifacts (process files, code)
 * only when someone already placed them. Inputs the run read are never its outputs.
 */
export function projectTaskOutputs(placements: readonly Placement[], runs: readonly Run[], resources: readonly DesignResource[]): TaskOutputs[] {
  const placed = placedArtifacts(placements, resources), byRun = new Map(runs.map(run => [run.runId, run])), seen = new Set<string>();
  const result: TaskOutputs[] = [];
  for (const placement of placements) {
    const ref = placement.resourceRef, run = ref.kind === 'task' ? byRun.get(ref.resourceId) : undefined;
    if (!run || seen.has(run.runId)) continue;
    seen.add(run.runId);
    const inputs = new Set(run.frozenInput.inputArtifactRefs.map(refKey)), keys = new Set<string>();
    const entry: TaskOutputs = { taskPlacementId: placement.placementId, runId: run.runId, placed: [], unplaced: [] };
    for (const [value, delivered] of [...(run.deliverableRefs ?? []).map(value => [value, true] as const), ...run.artifactRefs.map(value => [value, false] as const)]) {
      const key = refKey(value); if (keys.has(key) || inputs.has(key)) continue;
      const placementId = placed.get(key);
      if (placementId && placementId !== placement.placementId) { keys.add(key); entry.placed.push({ ref: { artifactId: value.artifactId, version: value.version }, placementId }); }
      else if (!placementId && delivered) { keys.add(key); entry.unplaced.push({ artifactId: value.artifactId, version: value.version }); }
    }
    if (entry.placed.length || entry.unplaced.length) result.push(entry);
  }
  return result;
}

/** Output links leave the task card's bottom and enter the result card on the side facing it. */
export function outputLinkSides(task: Box, child: Box): { sourceHandle: string; targetHandle: string } {
  if (child.y >= task.y + task.height) return { sourceHandle: sideHandle('bottom'), targetHandle: sideHandle('top') };
  return { sourceHandle: sideHandle('bottom'), targetHandle: sideHandle(child.x + child.width / 2 >= task.x + task.width / 2 ? 'left' : 'right') };
}

export function outputLinks(outputs: readonly TaskOutputs[], boxes: ReadonlyMap<string, Box>): OutputLink[] {
  return outputs.flatMap(entry => {
    const task = boxes.get(entry.taskPlacementId); if (!task) return [];
    return entry.placed.flatMap(({ placementId }) => {
      const child = boxes.get(placementId); if (!child) return [];
      return [{ id: `output:${entry.taskPlacementId}:${placementId}`, source: entry.taskPlacementId, target: placementId, ...outputLinkSides(task, child) }];
    });
  });
}

/** Free slots in rows under the task card, so newly placed results sit beneath the run that made them. */
export function outputSlots(task: Box, occupied: readonly Box[], count: number, size = { width: 340, height: 250 }, gap = 30): Array<{ x: number; y: number }> {
  const taken: Box[] = [...occupied], slots: Array<{ x: number; y: number }> = [];
  const overlaps = (box: Box) => taken.some(other => box.x < other.x + other.width && box.x + box.width > other.x && box.y < other.y + other.height && box.y + box.height > other.y);
  for (let slot = 0; slots.length < count && slot < 400; slot++) {
    const box = { x: task.x + task.width + gap + slot * (size.width + gap), y: task.y, ...size };
    if (overlaps(box)) continue;
    taken.push(box); slots.push({ x: box.x, y: box.y });
  }
  return slots;
}

/** The whole run as one detail entry: every step's explanations and all results, not one step's. */
export function runDetailTask(run: Run): ProjectedTask {
  const projected = projectTasks([run]), summary = projected.find(task => !task.step) ?? projected.at(-1)!;
  return { key: run.runId, run, group: summary.group, title: run.taskPlan?.goal ?? run.frozenInput.intent.slice(0, 80), status: summary.status, ...(summary.detail ? { detail: summary.detail } : {}) };
}

/** Results chip at the foot of a task card; expanding lives in the card's ⋯ menu. */
export function TaskOutputBar({ outputs, onShowOutputs }: { outputs?: TaskOutputs; onShowOutputs(): void }) {
  const total = (outputs?.placed.length ?? 0) + (outputs?.unplaced.length ?? 0), unplaced = outputs?.unplaced.length ?? 0;
  if (!total) return null;
  return h('button', {
    type: 'button', className: `task-output-chip${unplaced ? ' is-unplaced' : ''}`,
    title: unplaced ? taskOutputsText.unplacedHint(unplaced) : taskOutputsText.locate,
    'aria-label': unplaced ? taskOutputsText.placeLabel(total, unplaced) : taskOutputsText.locateLabel(total),
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); onShowOutputs(); },
  }, taskOutputsText.count(total));
}

export interface RowDelivery { deliverable?: 'text' | 'cards'; expectedCount: number; summary: string; requestedText: boolean }
/** Closed wire grammar shared with Cloud pi.ts parseDeliverySummary. Invalid declarations are ignored atomically. */
export function parseDeliverySummary(summary: string): { declaration: { deliverable?: 'text' | 'cards'; expected?: number }; text: string } {
  const lines = summary.split(/\r?\n/), declaration: { deliverable?: 'text' | 'cards'; expected?: number } = {};
  while (lines.length) {
    const line = lines[0]!;
    if (/^deliverable:\s*(text|cards)\s*$/.test(line)) declaration.deliverable = /^deliverable:\s*text/.test(line) ? 'text' : 'cards';
    else if (/^expected:\s*\d+\s*$/.test(line)) {
      const count = Number(line.slice(line.indexOf(':') + 1));
      if (!Number.isSafeInteger(count) || count < 1 || count > 128) return { declaration: {}, text: summary };
      declaration.expected = count;
    } else break;
    lines.shift();
  }
  if (Object.keys(declaration).length && lines[0] === '') lines.shift();
  return { declaration, text: Object.keys(declaration).length ? lines.join('\n') : summary };
}
export function rowDelivery(run: Run, messages: readonly Message[] = []): RowDelivery {
  let declaration: { deliverable?: 'text' | 'cards'; expected?: number } = {}, summary = '', deliveredSummary: string | undefined;
  for (const message of [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (message.runId !== run.runId || message.incomplete || message.taskPlan || message.visualObligation) continue;
    if (message.tool?.name === 'aimo_delivery') {
      const parsed = parseDeliverySummary(message.text);
      declaration = { ...declaration, ...parsed.declaration };
      if (message.tool.status === 'succeeded') deliveredSummary = parsed.text.trim();
    } else if (message.role === 'assistant' && !message.tool && run.phase === 'terminal') summary = message.text.trim();
  }
  return { ...declaration, expectedCount: declaration.expected ?? 1, summary: deliveredSummary ?? summary,
    requestedText: declaration.deliverable === 'text' || declaration.deliverable !== 'cards' && textIntentPattern.test(run.frozenInput.intent) };
}

export function isTextOutput(artifact: Artifact | undefined): boolean {
  return !!artifact && (['text/plain', 'text/markdown', 'text/html'].includes(artifact.mediaType.split(';')[0]!) || /\.(md|txt|html?)$/i.test(artifact.name));
}

/** A text request protects only that run's delivered exact versions, never incidental process notes. */
export function isRequestedTextDeliverable(run: Run, delivery: RowDelivery, artifact: Artifact | undefined): boolean {
  return delivery.requestedText && isTextOutput(artifact) && !!artifact && (run.deliverableRefs ?? []).some(ref => ref.artifactId === artifact.artifactId && ref.version === artifact.version);
}

export interface RowSlot { id: string; runId: string; index: number; kind: 'pending' | 'failed' | 'text'; title: string; text?: string; position: { x: number; y: number }; width: number; height: number }
/** Missing slots use their final slot indices; a delivery replaces exactly that box. */
export function rowSlots(run: Run, task: Box, deliveredCount: number, delivery: RowDelivery, textOutputs: readonly Artifact[] = [], outputWidths: readonly number[] = []): RowSlot[] {
  const hasTextOutput = textOutputs.some(artifact => isRequestedTextDeliverable(run, delivery, artifact));
  const hasText = !!delivery.summary && run.phase === 'terminal' && delivery.requestedText && !hasTextOutput;
  const count = Math.max(deliveredCount + (hasText ? 1 : 0), delivery.expectedCount);
  return Array.from({ length: Math.max(0, count - deliveredCount) }, (_, offset) => {
    const index = deliveredCount + offset, kind = hasText && index === deliveredCount ? 'text' : run.phase === 'terminal' ? 'failed' : 'pending';
    return { id: `row-slot:${run.runId}:${index}`, runId: run.runId, index, kind,
      title: kind === 'text' ? rowsText.textResult : kind === 'failed' ? rowsText.missingOutput(run.error?.message || rowsText.noOutputReason) : rowsText.pendingOutput,
      ...(kind === 'text' ? { text: delivery.summary } : {}), position: { x: task.x + task.width + 30 + Array.from({ length: index }, (_, i) => (outputWidths[i] ?? 360) + 30).reduce((a, b) => a + b, 0), y: task.y }, width: 360, height: 260 };
  });
}

/** Marked supplies syntax; React escapes text/HTML and the closed renderer never emits active content. */
export function markdownNodes(tokens: readonly Token[]): React.ReactNode[] {
  return tokens.map((token, key): React.ReactNode => {
    const children = 'tokens' in token && Array.isArray(token.tokens) ? markdownNodes(token.tokens) : 'text' in token ? String(token.text) : '';
    switch (token.type) {
      case 'space': return null;
      case 'heading': return h(`h${Math.max(1, Math.min(6, token.depth))}`, { key }, children);
      case 'paragraph': return h('p', { key }, children);
      case 'strong': return h('strong', { key }, children);
      case 'em': return h('em', { key }, children);
      case 'del': return h('del', { key }, children);
      case 'blockquote': return h('blockquote', { key }, children);
      case 'code': return h('pre', { key }, h('code', {}, token.text));
      case 'codespan': return h('code', { key }, token.text);
      case 'br': return h('br', { key });
      case 'hr': return h('hr', { key });
      case 'list': return h(token.ordered ? 'ol' : 'ul', { key }, ...token.items.map((item: { tokens: Token[] }, i: number) => h('li', { key: i }, ...markdownNodes(item.tokens))));
      case 'link': return /^(https?:|mailto:)/i.test(token.href) ? h('a', { key, href: token.href, target: '_blank', rel: 'noopener noreferrer' }, children) : children;
      case 'table': return h('table', { key }, h('thead', {}, h('tr', {}, ...token.header.map((cell: { tokens: Token[] }, i: number) => h('th', { key: i }, ...markdownNodes(cell.tokens))))), h('tbody', {}, ...token.rows.map((row: Array<{ tokens: Token[] }>, i: number) => h('tr', { key: i }, ...row.map((cell, j) => h('td', { key: j }, ...markdownNodes(cell.tokens)))))));
      default: return h('span', { key }, children);
    }
  });
}
export function TextResult({ text }: { text: string }) {
  return h('div', { className: 'row-text-result', 'aria-label': rowsText.textResult }, ...markdownNodes(lexer(text)));
}
/** The card header carries the first line; the body continues from the second when there is one. */
export function textResultBody(text: string): string {
  const lines = text.split(/\r?\n/), first = lines.findIndex(line => line.trim()), rest = lines.slice(first + 1).join('\n');
  return first >= 0 && rest.trim() ? rest.trim() : text;
}
/** A text result on the canvas: clamped body and one quiet "expand" that opens the full text (D16 3.2). */
export function TextResultCard({ text, onExpand, titled = true }: { text: string; onExpand?: () => void; titled?: boolean }) {
  return h('div', { className: 'row-text-card-body' },
    h(TextResult, { text: titled ? textResultBody(text) : text }),
    onExpand && h('button', { type: 'button', className: 'row-text-expand nodrag', onClick: (event: React.MouseEvent) => { event.stopPropagation(); onExpand(); } }, `${rowsText.expandText} ↗`));
}
/** Incidental notes of a row fold into one strip ("n notes") that opens in place. */
export function RowNotes({ notes }: { notes: React.ReactNode[] }) {
  return h('details', { className: 'row-notes-strip nodrag' }, h('summary', {}, rowsText.notesCount(notes.length)), h('div', { className: 'row-notes-list' }, ...notes));
}
export function ResultNote({ text }: { text: string }) {
  return h('aside', { className: 'row-result-note', tabIndex: 0, 'aria-label': rowsText.note }, text);
}

/** Text files remain immutable; this view exposes no note editor. */
export function ArtifactText({ artifact, previewUrl, note = false, onExpand }: { artifact: Artifact; previewUrl(ref: ArtifactRef): Promise<string>; note?: boolean; onExpand?: (text: string) => void }) {
  const [text, setText] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    if (artifact.size > 1024 * 1024) return;
    void previewUrl({ artifactId: artifact.artifactId, version: artifact.version }).then(url => fetch(url, { signal: abort.signal })).then(response => {
      if (!response.ok) throw new Error(rowsText.failure); return response.text();
    }).then(value => { if (!abort.signal.aborted) setText(value); }, () => undefined);
    return () => abort.abort();
  }, [artifact.artifactId, artifact.version]);
  return note ? h(ResultNote, { text: text || artifact.name }) : onExpand ? h(TextResultCard, { text, titled: false, onExpand: () => onExpand(text) }) : h(TextResult, { text });
}

/** Representations a card already has (anchor projections, saved model representation kinds); mirrors the Cloud gate. */
export const projectionViews = ['table', 'plan', 'section', 'elevation', 'sheet', 'model_view'] as const;
export type ProjectionView = typeof projectionViews[number];
/** The `link_purpose` vocabulary without `unspecified`: no entry keeps the fixed reference label. */
export const compositionInputPurposes = ['reference', 'constraint', 'input_data', 'iterated_from', 'compare'] as const;
export type CompositionInputPurpose = typeof compositionInputPurposes[number];

export interface RowComposition {
  primary: ArtifactRef[]; supporting: ArtifactRef[]; notes: ArtifactRef[];
  compare: Array<{ artifactRefs: ArtifactRef[]; view?: string }>;
  /** Keyed by a delivered `artifactId@version`, or by an anchorId (older answers and anchors). */
  projection?: Record<string, ProjectionView>;
  /** Keyed by a frozen input `artifactId@version`; the derived reference edge's purpose. */
  inputPurposes?: Record<string, CompositionInputPurpose>;
  groups?: Array<{ title: string; members: ArtifactRef[]; collapsed?: boolean }>;
  collapse?: { rows: string[] };
  areaOverview?: { title: string; turns: number; adopted: ArtifactRef[] };
}

/** Latest declaration wins, including a malformed latest message (which resets the row to its default). */
export function latestCompositionMessage(run: Pick<Run, 'runId'>, messages: readonly Message[]): Message | undefined {
  let latest: Message | undefined;
  for (const message of messages) {
    if (message.runId !== run.runId || message.tool?.name !== 'aimo_composition') continue;
    if (!latest || Date.parse(message.createdAt) >= Date.parse(latest.createdAt)) latest = message;
  }
  return latest;
}

/** Composition is transported in the run's message stream, never an optional Run property. */
export function rowComposition(run: Run, messages: readonly Message[] = []): RowComposition | undefined {
  const message = latestCompositionMessage(run, messages);
  if (!message || message.incomplete || message.text.length > 65536) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(message.text); } catch { return undefined; }
  const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!record(raw) || Object.keys(raw).some(key => !['primary', 'supporting', 'notes', 'compare', 'projection', 'inputPurposes', 'groups', 'collapse', 'areaOverview'].includes(key))) return undefined;
  const allowed = new Set((run.deliverableRefs ?? []).map(refKey));
  const refs = (value: unknown): value is ArtifactRef[] => Array.isArray(value) && value.length <= 128 && value.every(ref => record(ref)
    && Object.keys(ref).every(key => key === 'artifactId' || key === 'version')
    && typeof ref.artifactId === 'string' && Number.isInteger(ref.version) && allowed.has(`${ref.artifactId}@${ref.version}`))
    && new Set(value.map(refKey)).size === value.length;
  if (!refs(raw.primary) || raw.primary.length > 2 || !refs(raw.supporting) || !refs(raw.notes) || !Array.isArray(raw.compare) || raw.compare.length > 16) return undefined;
  const roles = [...raw.primary, ...raw.supporting, ...raw.notes].map(refKey);
  if (new Set(roles).size !== roles.length) return undefined;
  const compare: RowComposition['compare'] = [];
  for (const group of raw.compare) {
    if (!record(group) || Object.keys(group).some(key => key !== 'artifactRefs' && key !== 'view') || !refs(group.artifactRefs) || group.artifactRefs.length < 2
      || group.view !== undefined && (typeof group.view !== 'string' || !group.view.trim() || group.view.length > 128)) return undefined;
    compare.push({ artifactRefs: group.artifactRefs, ...(typeof group.view === 'string' ? { view: group.view } : {}) });
  }
  if (raw.projection !== undefined && (!record(raw.projection) || Object.keys(raw.projection).length > 128 || Object.entries(raw.projection).some(([key, value]) => !key || key.length > 256 || typeof value !== 'string' || !(projectionViews as readonly string[]).includes(value)))) return undefined;
  const frozen = new Set((run.frozenInput.inputArtifactRefs ?? []).map(refKey));
  if (raw.inputPurposes !== undefined && (!record(raw.inputPurposes) || Object.entries(raw.inputPurposes).some(([key, value]) => !frozen.has(key) || typeof value !== 'string' || !(compositionInputPurposes as readonly string[]).includes(value)))) return undefined;
  const title = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.trim().length <= 256 && Array.from(value).length <= 160;
  const artifactRefs = (value: unknown): value is ArtifactRef[] => Array.isArray(value) && value.length <= 128 && value.every(ref => record(ref) && Object.keys(ref).every(key => ['artifactId', 'version'].includes(key)) && typeof ref.artifactId === 'string' && !!ref.artifactId && ref.artifactId.length <= 256 && Number.isSafeInteger(ref.version) && Number(ref.version) > 0) && new Set(value.map(refKey)).size === value.length;
  const owned = new Set([...(run.deliverableRefs ?? []), ...run.artifactRefs].map(refKey)), inputs = new Set(run.frozenInput.inputArtifactRefs.map(refKey));
  const grouped = new Set<string>();
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups) || raw.groups.length > 2) return undefined;
    for (const group of raw.groups) {
      if (!record(group) || Object.keys(group).some(key => !['title', 'members', 'collapsed'].includes(key)) || !title(group.title) || !artifactRefs(group.members) || group.members.length < 2 || group.collapsed !== undefined && typeof group.collapsed !== 'boolean') return undefined;
      for (const ref of group.members) { const key = refKey(ref); if (!owned.has(key) || inputs.has(key) || grouped.has(key)) return undefined; grouped.add(key); }
    }
  }
  if (raw.collapse !== undefined && (!record(raw.collapse) || Object.keys(raw.collapse).some(key => key !== 'rows') || !Array.isArray(raw.collapse.rows) || raw.collapse.rows.length > 3 || raw.collapse.rows.some(id => typeof id !== 'string' || !id.trim() || id.length > 256) || new Set(raw.collapse.rows).size !== raw.collapse.rows.length)) return undefined;
  if (raw.areaOverview !== undefined && (!record(raw.areaOverview) || Object.keys(raw.areaOverview).some(key => !['title', 'turns', 'adopted'].includes(key)) || !title(raw.areaOverview.title) || !Number.isSafeInteger(raw.areaOverview.turns) || Number(raw.areaOverview.turns) < 1 || Number(raw.areaOverview.turns) > 10000 || !artifactRefs(raw.areaOverview.adopted))) return undefined;
  return { primary: raw.primary, supporting: raw.supporting, notes: raw.notes, compare,
    ...(raw.projection ? { projection: raw.projection as NonNullable<RowComposition['projection']> } : {}),
    ...(raw.inputPurposes ? { inputPurposes: raw.inputPurposes as NonNullable<RowComposition['inputPurposes']> } : {}),
    ...(raw.groups ? { groups: (raw.groups as NonNullable<RowComposition['groups']>).map(group => ({ ...group, title: group.title.trim() })) } : {}), ...(raw.collapse ? { collapse: raw.collapse as RowComposition['collapse'] } : {}), ...(raw.areaOverview ? { areaOverview: raw.areaOverview as RowComposition['areaOverview'] } : {}) };
}
/**
 * The gate's representation suggestion for one exact card version, shown as the "AI recommended" marker. It never
 * changes the card: once a person changed the projection (a newer version) or the model view, it is no longer shown.
 */
export function suggestedRepresentation(composition: RowComposition | undefined, ref: ArtifactRef, options: { anchorId?: string; overridden?: boolean } = {}): ProjectionView | undefined {
  if (!composition?.projection || options.overridden) return undefined;
  return composition.projection[refKey(ref)] ?? (options.anchorId ? composition.projection[options.anchorId] : undefined);
}

/**
 * Whether a person already chose how this card is shown, so the gate's suggestion no longer applies: a saved model
 * view on the placement, a newer version of the artifact (a changed projection), or an anchor head a person published.
 */
export function representationOverridden(ref: ArtifactRef, artifacts: readonly Pick<Artifact, 'artifactId' | 'version'>[], options: { modelView?: unknown; anchor?: { authors: readonly { kind: string }[] } } = {}): boolean {
  return !!options.modelView || options.anchor?.authors.at(-1)?.kind === 'human' || artifacts.some(value => value.artifactId === ref.artifactId && value.version > ref.version);
}

/** Why the run read one exact input, when the gate said so; absent keeps the fixed reference label. */
export function inputPurposeOf(composition: RowComposition | undefined, ref: ArtifactRef): CompositionInputPurpose | undefined {
  return composition?.inputPurposes?.[refKey(ref)];
}

/** A menu item label with the quiet "AI recommended" suffix when it is the suggested representation. */
export const recommendedLabel = (label: string, recommended: boolean): string => recommended ? rowsText.aiRecommendedSuffix(label) : label;

export function composedOutputs(run: Run, outputs: readonly { ref: ArtifactRef; placementId: string }[], messages: readonly Message[] = []): Array<{ ref: ArtifactRef; placementId: string; role: 'primary' | 'supporting' | 'notes'; compareGroup?: number }> {
  const composition = rowComposition(run, messages), primary = new Set(composition?.primary.map(refKey)), notes = new Set(composition?.notes.map(refKey));
  const ordered = [...composition?.primary ?? [], ...composition?.compare.flatMap(group => group.artifactRefs) ?? [], ...composition?.supporting ?? []].map(refKey);
  return outputs.map(output => ({ ...output, role: primary.has(refKey(output.ref)) ? 'primary' as const : notes.has(refKey(output.ref)) ? 'notes' as const : 'supporting' as const,
    ...(composition?.compare.findIndex(group => group.artifactRefs.some(ref => refKey(ref) === refKey(output.ref)))! >= 0 ? { compareGroup: composition!.compare.findIndex(group => group.artifactRefs.some(ref => refKey(ref) === refKey(output.ref))) } : {}) })).sort((a, b) => {
      const index = (ref: ArtifactRef) => { const at = ordered.indexOf(refKey(ref)); return at < 0 ? ordered.length : at; }; return index(a.ref) - index(b.ref);
    });
}
export function conclusionFirstLine(text: string): string { return Array.from(text.split(/\r?\n/).find(line => line.trim())?.replace(/^#+\s*/, '').trim() ?? '').slice(0, 60).join(''); }


export type CanvasDecision = { messageId: string; sourceRunId: string; author: CanvasAuthorKind; status: 'suggested' | 'applied' | 'overridden' } & (
  { kind: 'confirm_anchor'; artifactRef: ArtifactRef } |
  { kind: 'decide'; runId: string; actionId: string; decision?: TaskActionDecision; answers: InputAnswer[] }
);
/** Suggestions and applied decisions share one projection regardless of the actor who produced the effect. */
export function canvasDecisions(run: Run, messages: readonly Message[]): CanvasDecision[] {
  const byId = new Map<string, Message>();
  for (const message of [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    if (message.runId === run.runId && message.tool?.name === 'aimo_decision') byId.set(message.messageId, message);
  }
  return [...byId.values()].flatMap<CanvasDecision>(message => {
    if (message.incomplete || message.text.length > 131072) return [];
    try {
      const value = JSON.parse(message.text);
      if (!value || !['suggested', 'applied', 'overridden'].includes(value.status) || !['agent', 'human'].includes(value.author?.kind) || value.status === 'suggested' && value.author.kind !== 'agent') return [];
      const suggestion = value.suggestion ?? value;
      const author = value.status !== 'suggested' && ['human', 'agent'].includes(value.result?.author?.kind) ? canvasAuthor(value.result) : canvasAuthor(value);
      const base = { messageId: message.messageId, sourceRunId: run.runId, author, status: value.status as CanvasDecision['status'] };
      if (suggestion.kind === 'confirm_anchor') return [{ ...base, kind: 'confirm_anchor' as const, artifactRef: assertContract<ArtifactRef>('ArtifactRef', suggestion.artifactRef) }];
      if (suggestion.kind !== 'decide') return [];
      const runId = assertContract<string>('ProtocolId', suggestion.runId), actionId = assertContract<string>('ProtocolId', suggestion.actionId ?? suggestion.inputRequestId);
      const decision = suggestion.decision === undefined ? undefined : assertContract<TaskActionDecision>('TaskActionDecision', suggestion.decision);
      const resultAnswers = value.status === 'overridden' && Array.isArray(value.result?.answers) ? value.result.answers.map((answer: unknown) => assertContract<InputAnswer>('InputAnswer', answer)) : undefined;
      const answers = resultAnswers ?? decision?.answers ?? (Array.isArray(suggestion.answers) && suggestion.answers.length <= 16 ? suggestion.answers.map((answer: unknown) => assertContract<InputAnswer>('InputAnswer', answer)) : []);
      if (value.status === 'suggested' && (!decision || !answers.length)) return [];
      return [{ ...base, kind: 'decide' as const, runId, actionId, ...(decision ? { decision } : {}), answers }];
    } catch { return []; }
  });
}
