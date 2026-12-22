// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, ArtifactRef, CanvasPlacement, DesignResource } from '@aimo/contracts/web';
import { pick } from '../i18n.js';

const anchorZh = {
  invalidJson: '锚点 JSON 无效', tooLarge: '锚点内容过大', invalid: '锚点字段无效', unknown: '含未知字段', missing: '缺少字段', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  unitMismatch: '单位不一致', noConstraint: '未设要求', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  tooLargeRead: '锚点内容超过 1 MiB', readFailed: '无法读取锚点', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  tensions: { has_tension: '有张力', satisfied: '满足', unverified: '未验证', resolution_failed: '解析失败' }, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  over: (value: string) => `超 ${value}`, under: (value: string) => `差 ${value}`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
};
const anchorEn: typeof anchorZh = {
  invalidJson: 'Invalid anchor JSON', tooLarge: 'Anchor content is too large', invalid: 'Invalid anchor field', unknown: 'Unknown field', missing: 'Missing field',
  unitMismatch: 'Units differ', noConstraint: 'No requirement', tooLargeRead: 'Anchor content exceeds 1 MiB', readFailed: 'Could not read anchor',
  tensions: { has_tension: 'Tension', satisfied: 'Satisfied', unverified: 'Unverified', resolution_failed: 'Resolution failed' },
  over: value => `Over by ${value}`, under: value => `Short by ${value}`,
};
export const anchorText = pick<typeof anchorZh>({ zh: anchorZh, en: anchorEn });

export const ANCHOR_MEDIA_TYPE = 'application/vnd.aimo.anchor+json';
export const ANCHOR_SCHEMA = 'aimo/anchor-entity/v1';
export type AnchorKind = 'metric' | 'selection' | 'region' | 'view' | 'intent';
export type AnchorTension = 'has_tension' | 'satisfied' | 'unverified' | 'resolution_failed';
export interface AnchorV1 { schemaVersion: typeof ANCHOR_SCHEMA; anchorId: string; title: string; kind: AnchorKind; target: unknown; constraint: AnchorConstraint | null; state: AnchorState; projection: ArtifactRef | null; assetRefs: AnchorAssetRef[]; shared: Array<{ anchorId: string; count: number }>; parentAnchorRef: ArtifactRef | null; authors: AnchorAuthor[] }
export interface MeasuredAnchorConstraint { text?: never; operator: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'between'; value: number | boolean | string | [number, number]; unit: string | null; sourceRefs: AnchorSourceRef[] }
export interface IntentAnchorConstraint { text: string; sourceRefs: AnchorSourceRef[]; operator?: never; value?: never; unit?: never }
export type AnchorConstraint = MeasuredAnchorConstraint | IntentAnchorConstraint;
export type IntentAnchorTarget =
  | { type: 'artifact.region'; artifactRef: ArtifactRef; pageId: string; box: { x: number; y: number; w: number; h: number }; annotationId?: string }
  | { type: 'artifact.text'; artifactRef: ArtifactRef; excerpt: string; start?: number; end?: number }
  | { type: 'artifact.whole'; artifactRef: ArtifactRef };
export interface AnchorScopeSuggestionRequest { kind: 'intent'; target: IntentAnchorTarget; text: string; areaId?: string }
export interface AnchorScopeSuggestion { scope: 'persistent' | 'turn'; reason: string; confidence?: number; fallback: boolean; reasonCode?: string; suggestedAt: string }
export interface AnchorState { status: 'unverified' | 'observed' | 'failed'; value: number | boolean | string | null; unit: string | null; observedAt: string | null; sourceRunId: string | null; sourceExecutionId: string | null; documentVersion: unknown; resolvedCount: number | null; truncated: boolean; confidence: number | null; evidenceRefs: AnchorSourceRef[]; error: { code: string; message: string } | null }
export type AnchorSourceRef = { kind: 'artifact'; artifactRef: ArtifactRef; locator?: string } | { kind: 'resource'; resourceRef: { resourceId: string; contentVersion: string }; locator?: string };
export interface AnchorAssetRef { ref: AnchorSourceRef; purpose: 'input' | 'requirement' | 'recipe' | 'output' | 'context' }
export type AnchorAuthor = { kind: 'human'; principalId: string; at: string } | { kind: 'agent'; runId: string; toolCallId: string; at: string };
export type AnchorEntry = { ref: ArtifactRef; anchor: AnchorV1; createdAt: string; trustedAuthors?: boolean };
export type AnchorGroup = { head: AnchorEntry; heads: number; chain: AnchorEntry[]; activeHeads: AnchorEntry[] };
export type AnchorParseResult = { anchor: AnchorV1 } | { error: string; retryable?: boolean };

export function isAnchorArtifact(artifact: Pick<Artifact, 'mediaType' | 'name'>): boolean {
  return artifact.mediaType === ANCHOR_MEDIA_TYPE || /\.anchor\.json$/i.test(artifact.name);
}

const fail = (path: string, reason = anchorText.invalid): never => { throw new Error(`${reason}: ${path}`); };
const object = (value: unknown, path: string): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(path);
function fields(value: unknown, path: string, required: string[], optional: string[] = []): Record<string, unknown> {
  const obj = object(value, path);
  for (const key of Object.keys(obj)) if (!required.includes(key) && !optional.includes(key)) fail(`${path}.${key}`, anchorText.unknown);
  for (const key of required) if (!Object.hasOwn(obj, key)) fail(`${path}.${key}`, anchorText.missing);
  return obj;
}
const string = (v: unknown, p: string, max = 4096): void => { if (typeof v !== 'string' || !v.trim() || v.length > max) fail(p); };
const nullableString = (v: unknown, p: string): void => { if (v !== null) string(v, p); };
const number = (v: unknown, p: string): void => { if (typeof v !== 'number' || !Number.isFinite(v)) fail(p); };
const integer = (v: unknown, p: string, min = 0): void => { number(v, p); if (!Number.isSafeInteger(v) || (v as number) < min) fail(p); };
const boolean = (v: unknown, p: string): void => { if (typeof v !== 'boolean') fail(p); };
const enumValue = (v: unknown, p: string, choices: readonly string[]): void => { if (typeof v !== 'string' || !choices.includes(v)) fail(p); };
function array(v: unknown, p: string, min: number, max: number, validate: (v: unknown, p: string) => void): void {
  if (!Array.isArray(v) || v.length < min || v.length > max) fail(p);
  (v as unknown[]).forEach((item, i) => validate(item, `${p}[${i}]`));
}
function artifactRef(v: unknown, p: string): void { const r = fields(v, p, ['artifactId', 'version']); string(r.artifactId, `${p}.artifactId`); integer(r.version, `${p}.version`, 1); }
function sourceRef(v: unknown, p: string): void {
  const r = object(v, p);
  if (r.kind === 'artifact') { fields(v, p, ['kind', 'artifactRef'], ['locator']); artifactRef(r.artifactRef, `${p}.artifactRef`); }
  else if (r.kind === 'resource') {
    fields(v, p, ['kind', 'resourceRef'], ['locator']); const ref = fields(r.resourceRef, `${p}.resourceRef`, ['resourceId', 'contentVersion']);
    string(ref.resourceId, `${p}.resourceRef.resourceId`); string(ref.contentVersion, `${p}.resourceRef.contentVersion`);
  } else fail(`${p}.kind`);
  if (r.locator !== undefined && typeof r.locator !== 'string') fail(`${p}.locator`);
}
function query(v: unknown, p: string): void {
  const q = fields(v, p, [], ['ids', 'names', 'objectTypes', 'layers', 'userStrings', 'visible', 'selected']);
  let predicates = 0;
  for (const [k, value] of Object.entries(q)) {
    if (k === 'visible' || k === 'selected') { boolean(value, `${p}.${k}`); predicates++; }
    else if (k === 'userStrings') { const entries = object(value, `${p}.${k}`); for (const [key, item] of Object.entries(entries)) { string(key, `${p}.${k}`); if (typeof item !== 'string') fail(`${p}.${k}.${key}`); predicates++; } }
    else { array(value, `${p}.${k}`, 0, 10000, string); predicates += (value as unknown[]).length; }
  }
  if (!predicates) fail(p);
}
function target(v: unknown, kind: unknown): void {
  const p = 'target', t = object(v, p);
  if (kind === 'intent' && ['artifact.region', 'artifact.text', 'artifact.whole'].includes(t.type as string)) {
    if (t.type === 'artifact.region') {
      fields(v, p, ['type', 'artifactRef', 'pageId', 'box'], ['annotationId']); string(t.pageId, `${p}.pageId`);
      const box = fields(t.box, `${p}.box`, ['x', 'y', 'w', 'h']);
      for (const key of ['x', 'y', 'w', 'h']) { number(box[key], `${p}.box.${key}`); if ((box[key] as number) < 0 || (box[key] as number) > 1) fail(`${p}.box.${key}`); }
      if (!(box.w as number > 0) || !(box.h as number > 0) || (box.x as number) + (box.w as number) > 1 || (box.y as number) + (box.h as number) > 1) fail(`${p}.box`);
      if (t.annotationId !== undefined) string(t.annotationId, `${p}.annotationId`);
    } else if (t.type === 'artifact.text') {
      fields(v, p, ['type', 'artifactRef', 'excerpt'], ['start', 'end']); string(t.excerpt, `${p}.excerpt`, 280);
      if ((t.start === undefined) !== (t.end === undefined)) fail(p);
      if (t.start !== undefined) { integer(t.start, `${p}.start`); integer(t.end, `${p}.end`); if ((t.end as number) <= (t.start as number)) fail(`${p}.end`); }
    } else fields(v, p, ['type', 'artifactRef']);
    artifactRef(t.artifactRef, `${p}.artifactRef`);
  } else if (kind === 'metric' && t.type === 'artifact.scalar') {
    fields(v, p, ['type', 'artifactRef', 'jsonPointer', 'valueType', 'unit']); artifactRef(t.artifactRef, `${p}.artifactRef`);
    if (typeof t.jsonPointer !== 'string' || !/^(?:\/(?:[^~]|~[01])*)*$/.test(t.jsonPointer)) fail(`${p}.jsonPointer`);
    enumValue(t.valueType, `${p}.valueType`, ['number', 'boolean', 'string']); nullableString(t.unit, `${p}.unit`);
  } else if (kind === 'metric' && t.type === 'rhino.objectCount' || kind === 'selection' && t.type === 'rhino.objects') {
    fields(v, p, ['type', 'query']); query(t.query, `${p}.query`);
  } else if (kind === 'region' && t.type === 'world.aabb') {
    fields(v, p, ['type', 'min', 'max', 'unit', 'match']); array(t.min, `${p}.min`, 3, 3, number); array(t.max, `${p}.max`, 3, 3, number);
    if ((t.min as number[]).some((n, i) => n > (t.max as number[])[i]!)) fail(p);
    string(t.unit, `${p}.unit`); enumValue(t.match, `${p}.match`, ['intersects', 'contains']);
  } else if (kind === 'view' && t.type === 'rhino.openViewport') { fields(v, p, ['type', 'viewportName']); string(t.viewportName, `${p}.viewportName`); }
  else fail(`${p}.type`);
}
const scalar = (v: unknown, p: string): void => { if (typeof v === 'number') number(v, p); else if (typeof v !== 'boolean' && typeof v !== 'string') fail(p); };
function constraint(v: unknown, kind: unknown): void {
  if (kind === 'intent') {
    const c = fields(v, 'constraint', ['text', 'sourceRefs']); string(c.text, 'constraint.text', 120); array(c.sourceRefs, 'constraint.sourceRefs', 1, 16, sourceRef); return;
  }
  if (v === null) return;
  const p = 'constraint', c = fields(v, p, ['operator', 'value', 'unit', 'sourceRefs']);
  enumValue(c.operator, `${p}.operator`, ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between']); nullableString(c.unit, `${p}.unit`);
  array(c.sourceRefs, `${p}.sourceRefs`, 1, 16, sourceRef);
  if (c.operator === 'between') { array(c.value, `${p}.value`, 2, 2, number); if ((c.value as number[])[0]! > (c.value as number[])[1]!) fail(`${p}.value`); }
  else if (c.operator === 'eq' || c.operator === 'ne') scalar(c.value, `${p}.value`);
  else number(c.value, `${p}.value`);
}
function state(v: unknown, constraint: unknown): void {
  const p = 'state', s = fields(v, p, ['status', 'value', 'unit', 'observedAt', 'sourceRunId', 'sourceExecutionId', 'documentVersion', 'resolvedCount', 'truncated', 'confidence', 'evidenceRefs', 'error']);
  enumValue(s.status, `${p}.status`, ['unverified', 'observed', 'failed']);
  if (s.value !== null) scalar(s.value, `${p}.value`);
  for (const key of ['unit', 'observedAt', 'sourceRunId', 'sourceExecutionId']) nullableString(s[key], `${p}.${key}`);
  if (s.observedAt !== null && !Number.isFinite(Date.parse(s.observedAt as string))) fail(`${p}.observedAt`);
  if (s.resolvedCount !== null) integer(s.resolvedCount, `${p}.resolvedCount`);
  boolean(s.truncated, `${p}.truncated`);
  if (s.confidence !== null) { number(s.confidence, `${p}.confidence`); if ((s.confidence as number) < 0 || (s.confidence as number) > 1) fail(`${p}.confidence`); }
  array(s.evidenceRefs, `${p}.evidenceRefs`, 0, 16, sourceRef);
  if (s.error !== null) { const e = fields(s.error, `${p}.error`, ['code', 'message']); string(e.code, `${p}.error.code`); string(e.message, `${p}.error.message`); }
  if (s.status === 'failed' ? s.error === null || s.value !== null || s.observedAt === null : s.error !== null) fail(`${p}.error`);
  if (s.status === 'unverified' && (['value', 'unit', 'observedAt', 'sourceRunId', 'sourceExecutionId', 'documentVersion', 'resolvedCount', 'confidence', 'error'].some(key => s[key] !== null) || s.truncated || (s.evidenceRefs as unknown[]).length)) fail(p);
  if (s.status === 'observed' && (s.value === null && constraint !== null || s.observedAt === null || s.sourceRunId === null || !(s.evidenceRefs as unknown[]).length) || s.status === 'unverified' && (s.value !== null || s.observedAt !== null)) fail(`${p}.value`);
}

/** The server enforces bounded parsing and project authorization; the front rejects structural drift. */
export function parseAnchor(text: string): AnchorParseResult {
  let v: unknown;
  if (text.length > 524288) return { error: anchorText.tooLarge };
  try { v = JSON.parse(text); } catch { return { error: anchorText.invalidJson }; }
  try {
    const a = fields(v, 'anchor', ['schemaVersion', 'anchorId', 'title', 'kind', 'target', 'constraint', 'state', 'projection', 'assetRefs', 'shared', 'parentAnchorRef', 'authors']);
    if (a.schemaVersion !== ANCHOR_SCHEMA) fail('schemaVersion'); string(a.anchorId, 'anchorId'); string(a.title, 'title', 160);
    enumValue(a.kind, 'kind', ['metric', 'selection', 'region', 'view', 'intent']); target(a.target, a.kind); constraint(a.constraint, a.kind); state(a.state, a.constraint);
    if (a.projection !== null) artifactRef(a.projection, 'projection'); if (a.parentAnchorRef !== null) artifactRef(a.parentAnchorRef, 'parentAnchorRef');
    array(a.assetRefs, 'assetRefs', 0, 128, (v, p) => { const r = fields(v, p, ['ref', 'purpose']); sourceRef(r.ref, `${p}.ref`); enumValue(r.purpose, `${p}.purpose`, ['input', 'requirement', 'recipe', 'output', 'context']); });
    array(a.shared, 'shared', 0, 128, (v, p) => { const s = fields(v, p, ['anchorId', 'count']); string(s.anchorId, `${p}.anchorId`); integer(s.count, `${p}.count`); });
    array(a.authors, 'authors', 1, 16, (v, p) => { const a = object(v, p); if (a.kind === 'human') { fields(v, p, ['kind', 'principalId', 'at']); string(a.principalId, `${p}.principalId`); } else if (a.kind === 'agent') { fields(v, p, ['kind', 'runId', 'toolCallId', 'at']); string(a.runId, `${p}.runId`); string(a.toolCallId, `${p}.toolCallId`); } else fail(`${p}.kind`); string(a.at, `${p}.at`); if (!Number.isFinite(Date.parse(a.at as string))) fail(`${p}.at`); });
    const parsed = v as AnchorV1, t = object(parsed.target, 'target');
    const expected = t.type === 'artifact.scalar' ? t.valueType : ['rhino.objects', 'rhino.objectCount'].includes(t.type as string) ? 'number' : undefined;
    if (parsed.constraint && expected && (Array.isArray(parsed.constraint.value) ? 'number' : typeof parsed.constraint.value) !== expected) fail('constraint.value');
    if (parsed.kind === 'intent' && parsed.state.status === 'observed' && (typeof parsed.state.value !== 'boolean' || parsed.state.unit !== null)) fail('state.value');
    if (parsed.kind !== 'intent' && parsed.state.status === 'observed' && parsed.state.value !== null && (expected && typeof parsed.state.value !== expected || parsed.constraint && typeof parsed.state.value !== (Array.isArray(parsed.constraint.value) ? 'number' : typeof parsed.constraint.value))) fail('state.value');
    if (parsed.shared.length) fail('shared');
    // documentVersion is opaque JSON, but it still cannot carry non-finite numeric values.
    const pending = [parsed.state.documentVersion];
    while (pending.length) { const value = pending.pop(); if (typeof value === 'number') number(value, 'state.documentVersion'); else if (value && typeof value === 'object') pending.push(...Object.values(value)); }
    return { anchor: parsed };
  } catch (error) { return { error: error instanceof Error ? error.message : anchorText.invalid }; }
}

export function anchorTension(anchor: AnchorV1): AnchorTension {
  const { constraint: c, state: s } = anchor;
  if (s.status === 'failed') return 'resolution_failed';
  if (c?.text !== undefined) return s.status === 'observed' && typeof s.value === 'boolean' ? s.value ? 'satisfied' : 'has_tension' : 'unverified';
  if (!c || s.status !== 'observed' || s.value === null || c.unit !== s.unit) return 'unverified';
  const value = s.value;
  if (c.operator === 'eq' || c.operator === 'ne') {
    if (typeof value !== typeof c.value) return 'unverified';
    return (c.operator === 'eq' ? value === c.value : value !== c.value) ? 'satisfied' : 'has_tension';
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unverified';
  const expected = c.value;
  const pass = c.operator === 'between' && Array.isArray(expected) ? value >= expected[0] && value <= expected[1]
    : typeof expected !== 'number' ? undefined : c.operator === 'lt' ? value < expected : c.operator === 'lte' ? value <= expected : c.operator === 'gt' ? value > expected : c.operator === 'gte' ? value >= expected : undefined;
  return pass === undefined ? 'unverified' : pass ? 'satisfied' : 'has_tension';
}
export function tensionLabel(t: AnchorTension): string { return anchorText.tensions[t]; }
export function tensionDetail(anchor: AnchorV1): string {
  const t = anchorTension(anchor), c = anchor.constraint, s = anchor.state;
  if (t === 'resolution_failed') return s.error?.message ?? tensionLabel(t);
  if (!c) return anchorText.noConstraint;
  if (c.text !== undefined) return tensionLabel(t);
  if (s.status === 'observed' && c.unit !== s.unit) return anchorText.unitMismatch;
  if (t !== 'has_tension') return tensionLabel(t);
  if (typeof s.value === 'number') {
    const threshold = typeof c.value === 'number' ? c.value : Array.isArray(c.value) ? s.value < c.value[0] ? c.value[0] : c.value[1] : undefined;
    if (threshold !== undefined && s.value !== threshold) { const delta = String(Number(Math.abs(s.value - threshold).toPrecision(12))); return s.value > threshold ? anchorText.over(delta) : anchorText.under(delta); }
  }
  return tensionLabel(t);
}
export const anchorRefKey = (ref: ArtifactRef): string => JSON.stringify([ref.artifactId, ref.version]);
export function anchorSourceKey(ref: AnchorSourceRef): string {
  return JSON.stringify(ref.kind === 'artifact' ? ['artifact', ref.artifactRef.artifactId, ref.artifactRef.version, ref.locator ?? ''] : ['resource', ref.resourceRef.resourceId, ref.resourceRef.contentVersion, ref.locator ?? '']);
}
export function anchorAssetRefs(anchor: AnchorV1): AnchorSourceRef[] {
  const refs = [...anchor.assetRefs.map(a => a.ref), ...(anchor.constraint?.sourceRefs ?? []), ...anchor.state.evidenceRefs, ...(anchor.projection ? [{ kind: 'artifact' as const, artifactRef: anchor.projection }] : [])];
  return [...new Map(refs.map(ref => [anchorSourceKey(ref), ref])).values()];
}
/** Unverified uploads cannot attest to authorship, even if their JSON claims a human author. */
export function isUnverifiedAnchorUpload(artifact: Pick<Artifact, 'mediaType'>): boolean {
  return artifact.mediaType !== ANCHOR_MEDIA_TYPE;
}
function latestHumanConfirmation(entry: AnchorEntry, chain: readonly AnchorEntry[]): { entry: AnchorEntry; at: number } | undefined {
  const byRef = new Map(chain.map(value => [anchorRefKey(value.ref), value]));
  let cursor: AnchorEntry | undefined = entry, latest: { entry: AnchorEntry; at: number } | undefined;
  const visited = new Set<string>();
  while (cursor && !visited.has(anchorRefKey(cursor.ref))) {
    visited.add(anchorRefKey(cursor.ref));
    if (cursor.trustedAuthors !== false) for (const author of cursor.anchor.authors) if (author.kind === 'human') {
      const at = Date.parse(author.at);
      if (!latest || at > latest.at || at === latest.at && Date.parse(cursor.createdAt) > Date.parse(latest.entry.createdAt)) latest = { entry: cursor, at };
    }
    cursor = cursor.anchor.parentAnchorRef ? byRef.get(anchorRefKey(cursor.anchor.parentAnchorRef)) : undefined;
  }
  return latest;
}
export function latestHumanAt(entry: AnchorEntry, chain: readonly AnchorEntry[]): number {
  return latestHumanConfirmation(entry, chain)?.at ?? -Infinity;
}

export function latestByAnchorId(entries: AnchorEntry[]): Map<string, AnchorGroup> {
  const grouped = new Map<string, AnchorEntry[]>();
  for (const entry of entries) { const group = grouped.get(entry.anchor.anchorId) ?? []; group.push(entry); grouped.set(entry.anchor.anchorId, group); }
  const latest = new Map<string, AnchorGroup>();
  for (const [id, values] of grouped) {
    const chain = [...new Map(values.map(v => [anchorRefKey(v.ref), v])).values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || anchorRefKey(a.ref).localeCompare(anchorRefKey(b.ref)));
    const parents = new Set(chain.flatMap(v => v.anchor.parentAnchorRef ? [anchorRefKey(v.anchor.parentAnchorRef)] : []));
    const ends = chain.filter(v => !parents.has(anchorRefKey(v.ref)));
    const confirmations = new Map(ends.map(entry => [anchorRefKey(entry.ref), latestHumanConfirmation(entry, chain)]));
    const confirmed = [...confirmations.values()].filter(value => value !== undefined)
      .sort((a, b) => a.at - b.at || Date.parse(a.entry.createdAt) - Date.parse(b.entry.createdAt) || anchorRefKey(a.entry.ref).localeCompare(anchorRefKey(b.entry.ref))).at(-1);
    // Descendant forks of the same confirmation remain parallel until a new human revision chooses a branch.
    const activeHeads = ends.filter(entry => !confirmed || anchorRefKey(confirmations.get(anchorRefKey(entry.ref))?.entry.ref ?? entry.ref) === anchorRefKey(confirmed.entry.ref));
    // Invalid cycles cannot be created by the server; retain a visible entry for damaged uploads.
    latest.set(id, { head: (activeHeads.at(-1) ?? chain.at(-1))!, heads: activeHeads.length, chain, activeHeads });
  }
  return latest;
}

export type AnchorCollection = { entries: AnchorEntry[]; latest: Map<string, AnchorGroup>; results: ReadonlyMap<string, AnchorParseResult> };
export function collectAnchors(artifacts: readonly Artifact[], results: ReadonlyMap<string, AnchorParseResult>): AnchorCollection {
  const availableResults = new Map(artifacts.filter(isAnchorArtifact).flatMap(artifact => {
    const result = artifact.availability === 'available' ? results.get(anchorRefKey(artifact)) : { error: anchorText.readFailed };
    return result ? [[anchorRefKey(artifact), result] as const] : [];
  }));
  const entries = artifacts.flatMap(artifact => {
    const result = availableResults.get(anchorRefKey(artifact));
    if (!isAnchorArtifact(artifact) || artifact.availability !== 'available' || !result || 'error' in result) return [];
    const trustedAuthors = !isUnverifiedAnchorUpload(artifact);
    // Generated output without a classification is intermediate, as in Artifacts.present.
    const visible = artifact.origin === 'uploaded' || artifact.presentation && artifact.presentation !== 'intermediate'
      || trustedAuthors && result.anchor.authors.some(author => author.kind === 'human');
    return visible ? [{ ref: { artifactId: artifact.artifactId, version: artifact.version }, anchor: result.anchor, createdAt: artifact.createdAt, trustedAuthors }] : [];
  });
  return { results: availableResults, entries, latest: latestByAnchorId(entries) };
}
export function storedPlacementArtifact(placement: CanvasPlacement, artifacts: readonly Artifact[], resources: readonly DesignResource[]): Artifact | undefined {
  const ref = placement.resourceRef;
  const resource = ref.kind === 'resource' ? resources.find(value => value.resourceId === ref.resourceId) : undefined;
  const artifactRef = ref.kind === 'artifact' && ref.version ? { artifactId: ref.resourceId, version: ref.version }
    : resource?.artifactRef ?? (resource?.location && 'upload' in resource.location ? resource.location.upload : undefined);
  return artifactRef ? artifacts.find(value => anchorRefKey(value) === anchorRefKey(artifactRef)) : undefined;
}
/** One placement per logical anchor follows the head; the others retain their exact stored versions. */
export function resolveAnchorPlacement(placement: CanvasPlacement, placements: readonly CanvasPlacement[], artifacts: readonly Artifact[], resources: readonly DesignResource[], collection = cachedAnchorCollection(artifacts)): { artifact?: Artifact; anchor?: AnchorV1; group?: AnchorGroup; historical: boolean } {
  const original = storedPlacementArtifact(placement, artifacts, resources);
  const result = original && isAnchorArtifact(original) ? collection.results.get(anchorRefKey(original)) : undefined;
  if (!result || 'error' in result) return { artifact: original, historical: false };
  const group = collection.latest.get(result.anchor.anchorId);
  if (!group) return { artifact: original, anchor: result.anchor, historical: false };
  const placed = placements.flatMap(value => {
    const artifact = storedPlacementArtifact(value, artifacts, resources);
    const entry = artifact && group.chain.find(entry => anchorRefKey(entry.ref) === anchorRefKey(artifact));
    return entry ? [{ placement: value, entry }] : [];
  });
  const placedRefs = new Set(placed.map(value => anchorRefKey(value.entry.ref)));
  const placedHead = group.chain.filter(entry => placedRefs.has(anchorRefKey(entry.ref))).at(-1);
  const follower = placed.filter(value => placedHead && anchorRefKey(value.entry.ref) === anchorRefKey(placedHead.ref))
    .sort((a, b) => a.placement.placementId.localeCompare(b.placement.placementId))[0]?.placement.placementId;
  const historical = follower !== placement.placementId;
  return historical ? { artifact: original, anchor: result.anchor, group, historical }
    : { artifact: artifacts.find(value => anchorRefKey(value) === anchorRefKey(group.head.ref)) ?? original, anchor: group.head.anchor, group, historical };
}

let anchorResults: ReadonlyMap<string, AnchorParseResult> = new Map();
const anchorResultListeners = new Set<() => void>();
export const anchorResultsSnapshot = (): ReadonlyMap<string, AnchorParseResult> => anchorResults;
export function subscribeAnchorResults(listener: () => void): () => void {
  anchorResultListeners.add(listener); return () => { anchorResultListeners.delete(listener); };
}
function cacheAnchorResult(key: string, result: AnchorParseResult): AnchorParseResult {
  anchorResults = new Map(anchorResults).set(key, result);
  for (const listener of anchorResultListeners) listener();
  return result;
}
export const cachedAnchorCollection = (artifacts: readonly Artifact[]): AnchorCollection => collectAnchors(artifacts, anchorResults);
const anchorContent = new Map<string, Promise<AnchorParseResult>>();
/** Immutable contents share an in-flight read across cards and the back panel. Failed transport is retryable. */
export function readAnchorArtifact(artifact: Artifact, previewUrl: (ref: ArtifactRef) => Promise<string>): Promise<AnchorParseResult> {
  const ref = { artifactId: artifact.artifactId, version: artifact.version }, key = anchorRefKey(ref);
  const cached = anchorContent.get(key); if (cached) return cached;
  const promise = (async (): Promise<AnchorParseResult> => {
    const limit = 1024 * 1024;
    if (artifact.size > limit) return { error: anchorText.tooLargeRead };
    const response = await fetch(await previewUrl(ref), { credentials: 'same-origin' });
    if (!response.ok) throw new Error(anchorText.readFailed);
    if (Number(response.headers.get('Content-Length')) > limit) { await response.body?.cancel(); return { error: anchorText.tooLargeRead }; }
    const reader = response.body?.getReader();
    if (!reader) { const text = await response.text(); return new TextEncoder().encode(text).byteLength > limit ? { error: anchorText.tooLargeRead } : parseAnchor(text); }
    const chunks: Uint8Array[] = []; let total = 0;
    try {
      while (true) { const { value, done } = await reader.read(); if (done) break; total += value.byteLength; if (total > limit) { await reader.cancel(); return { error: anchorText.tooLargeRead }; } chunks.push(value); }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return parseAnchor(new TextDecoder().decode(bytes));
  })().then(result => cacheAnchorResult(key, result)).catch(error => { anchorContent.delete(key); return cacheAnchorResult(key, { error: error instanceof Error ? error.message : anchorText.readFailed, retryable: true }); });
  anchorContent.set(key, promise); return promise;
}

/** Bounded retries share each in-flight attempt and the same immutable cache across all consumers. */
export async function readAnchorWithRetry(artifact: Artifact, previewUrl: (ref: ArtifactRef) => Promise<string>): Promise<AnchorParseResult> {
  let result = await readAnchorArtifact(artifact, previewUrl);
  for (let attempt = 1; attempt < 3 && 'error' in result && result.retryable; attempt++) result = await readAnchorArtifact(artifact, previewUrl);
  return result;
}

/** Intent identity ignores mutable display hints and includes the protected requirement text. */
export function constraintTargetKey(kind: AnchorKind, target: unknown, text?: string): string {
  const t = structuredClone(target) as Record<string, unknown>;
  if (kind === 'intent' && t) { delete t.annotationId; delete t.start; delete t.end; }
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, canonical(value)])) : v;
  return JSON.stringify(canonical({ kind, target: t, ...(kind === 'intent' ? { text } : {}) }));
}
