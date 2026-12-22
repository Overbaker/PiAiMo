// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { constraintTextByLocale } from './constraint-authoring.text.js';
import { pick } from '../i18n.js';
import type { Artifact, ArtifactRef } from '@aimo/contracts/web';
import { createElement as h, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { anchorText, anchorTension, isAnchorArtifact, collectAnchors, anchorResultsSnapshot, subscribeAnchorResults, isUnverifiedAnchorUpload, latestHumanAt, readAnchorWithRetry, tensionDetail, tensionLabel, type AnchorEntry, type AnchorCollection, type AnchorKind, type AnchorTension, type AnchorV1 } from './anchor-model.js';
import { VisualPreview, visualFormat } from './visual-preview.js';
import type { ZoomLevel } from './run-status.js';
import { attentionText } from './attention.text.js';
import { rowsText } from './rows.text.js';

const anchorCardZh = {
  kinds: { metric: '指标', selection: '构件集', region: '区域', view: '视图', intent: constraintTextByLocale.zh.intent } satisfies Record<AnchorKind, string>, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  kind: (kind: AnchorKind) => `锚点 · ${anchorCardText.kinds[kind]}`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  upload: '上传 · 未核验来源', historical: '历史版本', draft: 'AI 起草 · 待确认', ai: 'AI', parallel: (n: number) => `并行版本 ${n}`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  emptyProjection: '未生成投影 · 右键换投影', missingProjection: '投影暂不可用', table: '表格', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  targetTypes: { whole: '整张卡', region: '标注区域', text: '文字选段', scalar: '字段', objects: 'Rhino 对象', count: 'Rhino 对象数量', viewport: 'Rhino 视角', world: '模型区域', unknown: '查看目标详情' }, // han-allow: localized target descriptions
  requirement: '要求', current: '现状', target: '代指', observed: (at: string) => `观察于 ${at}`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  shared: (count: number) => `共享 ${count}`, tension: (detail: string) => `张力 · ${detail}`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  loading: '读取锚点…', failed: '解析失败', absent: '未设要求', unknown: '未验证', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  operators: { eq: '=', ne: '≠', lt: '<', lte: '≤', gt: '>', gte: '≥', between: '区间' }, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
};
const anchorCardEn: typeof anchorCardZh = {
  kinds: { metric: 'Metric', selection: 'Selection', region: 'Region', view: 'View', intent: constraintTextByLocale.en.intent },
  kind: kind => `Anchor · ${anchorCardText.kinds[kind]}`,
  upload: 'Uploaded · Unverified source', historical: 'Historical version', draft: 'AI draft · Awaiting confirmation', ai: 'AI', parallel: n => `Parallel versions ${n}`,
  emptyProjection: 'No projection · Right-click to change', missingProjection: 'Projection unavailable', table: 'Table',
  targetTypes: { whole: 'Whole card', region: 'Marked region', text: 'Text selection', scalar: 'Field', objects: 'Rhino objects', count: 'Rhino object count', viewport: 'Rhino viewpoint', world: 'Model region', unknown: 'See target details' },
  requirement: 'Requirement', current: 'Current', target: 'Target', observed: at => `Observed at ${at}`,
  shared: count => `Shared ${count}`, tension: detail => `Tension · ${detail}`,
  loading: 'Reading anchor…', failed: 'Resolution failed', absent: 'No requirement', unknown: 'Unverified',
  operators: { eq: '=', ne: '≠', lt: '<', lte: '≤', gt: '>', gte: '≥', between: 'Between' },
};
export const anchorCardText = pick<typeof anchorCardZh>({ zh: anchorCardZh, en: anchorCardEn });

export const anchorStateClass: Record<AnchorTension, string> = { has_tension: 'is-tension', satisfied: 'is-satisfied', unverified: 'is-unverified', resolution_failed: 'is-failed' };
export function anchorTime(value: string): string { return value.replace('T', ' ').replace(/:\d{2}(?:\.\d+)?Z$/, ' UTC'); }
export function anchorRequirement(anchor: AnchorV1): string {
  const c = anchor.constraint; if (c?.text !== undefined) return c.text; return c ? `${anchorCardText.operators[c.operator]} ${Array.isArray(c.value) ? c.value.join(' – ') : String(c.value)}${c.unit ? ` ${c.unit}` : ''}` : anchorCardText.absent;
}
export function anchorTarget(anchor: AnchorV1): string { return JSON.stringify(anchor.target); }
/** Human-readable identity first; exact query remains available in the inspection panel. */
export function anchorTargetLabel(anchor: AnchorV1, artifacts: readonly Artifact[] = []): string {
  if (!anchor.target || typeof anchor.target !== 'object') return anchorCardText.targetTypes.unknown;
  const target = anchor.target as Record<string, unknown>, labels = anchorCardText.targetTypes;
  const types: Record<string, string> = { 'artifact.whole': labels.whole, 'artifact.region': labels.region, 'artifact.text': labels.text, 'artifact.scalar': labels.scalar, 'rhino.objects': labels.objects, 'rhino.objectCount': labels.count, 'rhino.openViewport': labels.viewport, 'world.aabb': labels.world };
  const kind = types[String(target.type)] ?? labels.unknown;
  const ref = target.artifactRef as ArtifactRef | undefined;
  const source = ref && typeof ref.artifactId === 'string' ? `${artifacts.find(item => item.artifactId === ref.artifactId && item.version === ref.version)?.name ?? ref.artifactId} · v${ref.version}` : '';
  const locator = target.type === 'artifact.scalar' && typeof target.jsonPointer === 'string' ? target.jsonPointer : target.type === 'rhino.openViewport' && typeof target.viewportName === 'string' ? target.viewportName : '';
  return [kind, source, locator].filter(Boolean).join(' · ');
}


export type { AnchorCollection } from './anchor-model.js';
/** Shared immutable results aggregate eligible project revisions without patching placements. */
export function useAnchorCollection(artifacts: Artifact[], previewUrl: (ref: ArtifactRef) => Promise<string>): AnchorCollection {
  const results = useSyncExternalStore(subscribeAnchorResults, anchorResultsSnapshot, anchorResultsSnapshot);
  const reader = useRef(previewUrl); reader.current = previewUrl;
  const identity = JSON.stringify(artifacts.filter(isAnchorArtifact).map(a => [a.artifactId, a.version, a.size, a.availability, a.origin, a.presentation, a.mediaType]));
  useEffect(() => {
    const anchors = artifacts.filter(isAnchorArtifact);
    for (const artifact of anchors) if (artifact.availability === 'available') void readAnchorWithRetry(artifact, ref => reader.current(ref));
  }, [identity]);
  return useMemo(() => collectAnchors(artifacts, results), [artifacts, results]);
}

/** The surface changes its tier class without rerendering the canvas. Only the front and constraint badges subscribe to it. */
export function useAnchorZoom() {
  const element = useRef<HTMLDivElement>(null), [zoom, setZoom] = useState<ZoomLevel>('detail');
  useEffect(() => {
    const surface = element.current?.closest('.design-flow-surface'); if (!surface) return;
    const update = () => setZoom(surface.classList.contains('zoom-overview') ? 'overview' : surface.classList.contains('zoom-preview') ? 'preview' : 'detail');
    update(); const observer = new MutationObserver(update); observer.observe(surface, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  return { element, zoom };
}
function Projection({ projection, artifacts, previewUrl, title }: { projection: ArtifactRef; artifacts: Artifact[]; previewUrl: (ref: ArtifactRef) => Promise<string>; title: string }) {
  const artifact = artifacts.find(a => a.artifactId === projection.artifactId && a.version === projection.version);
  const [image, setImage] = useState<string>();
  const format = artifact && visualFormat(artifact), imageArtifact = artifact?.mediaType.startsWith('image/') && format !== 'svg';
  useEffect(() => {
    let live = true; setImage(undefined);
    if (imageArtifact) void previewUrl(projection).then(url => { if (live) setImage(url); }).catch(() => {});
    return () => { live = false; };
  }, [projection.artifactId, projection.version, imageArtifact]);
  if (!artifact || artifact.availability !== 'available') return h('p', { className: 'design-anchor-card-placeholder' }, anchorCardText.missingProjection);
  if (format === 'svg' || format === 'html') return h(VisualPreview, { artifact, previewUrl, alt: title });
  if (imageArtifact) return image ? h('img', { src: image, alt: title, draggable: false }) : h('p', {}, anchorCardText.loading);
  return h('p', { className: 'design-anchor-card-placeholder' }, anchorCardText.missingProjection);
}
export interface AnchorCardProps {
  artifact: Artifact; anchor?: AnchorV1; tension?: AnchorTension; previewUrl: (ref: ArtifactRef) => Promise<string>; heads?: number; historical?: boolean;
  sourceChip?: React.ReactNode;
  /** Derived "needs review": the basis was replaced. The reason line opens the turn that replaced it. */
  stale?: { reason: string; open?: () => void };
  /** A compare-group result: the outer card header is hidden for anchors, so the action lives in this header. */
  juxtapose?: () => void;
  artifacts?: Artifact[]; chain?: AnchorEntry[]; error?: string; /** Static rendering / property tests may supply a tier. */ zoom?: ZoomLevel;
  /** The composition gate's suggested representation, absent once a person chose one: "table" shows the requirement table in place of the projection. */
  representation?: string;
}
export function AnchorCardBody({ artifact, anchor, tension, previewUrl, heads = 1, historical = false, artifacts = [], chain = [], error, zoom: fixedZoom, sourceChip, juxtapose, stale, representation }: AnchorCardProps) {
  const juxtaposeButton = juxtapose && h('button', { type: 'button', className: 'row-juxtapose nodrag nopan',
    onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); juxtapose(); } }, rowsText.juxtapose);
  const { element, zoom: surfaceZoom } = useAnchorZoom(), zoom = fixedZoom ?? surfaceZoom;
  if (!anchor) return h('div', { ref: element, className: `design-anchor-card ${error ? 'is-failed' : 'is-unverified'}`, role: error ? 'alert' : 'status' },
    h('header', { className: 'design-anchor-card-header card-drag-handle' }, h('strong', {}, artifact.name), h('span', {}, error ? anchorCardText.failed : anchorCardText.loading), sourceChip, juxtaposeButton),
    zoom === 'detail' && error && h('p', {}, error));
  const status = tension ?? anchorTension(anchor), detail = tensionDetail(anchor), author = anchor.authors.at(-1);
  const uploaded = isUnverifiedAnchorUpload(artifact);
  const confirmed = !uploaded && latestHumanAt({ ref: artifact, anchor, createdAt: artifact.createdAt, trustedAuthors: true }, chain) > -Infinity;
  const current = status === 'unverified' ? anchorCardText.unknown : anchor.state.value === null ? anchorCardText.unknown : `${anchor.state.value}${anchor.state.unit ? ` ${anchor.state.unit}` : ''}`;
  const shared = anchor.shared.reduce((sum, entry) => sum + entry.count, 0);
  // Needs review is a derived label of the unverified family: no new state, no new colour beyond secondary.
  const label = stale ? attentionText.stale : tensionLabel(status);
  const verdict = stale ? attentionText.stale : status === 'has_tension' ? anchorCardText.tension(detail) : `${label}${detail !== label ? ` · ${detail}` : ''}`;
  const reason = stale && h('button', { type: 'button', className: 'design-anchor-card-reason nodrag', title: stale.open ? attentionText.openReason(stale.reason) : stale.reason, disabled: !stale.open,
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); stale.open?.(); } }, stale.reason);
  const table = representation === 'table', requirementOnly = !anchor.projection;
  const strips = h('section', { className: 'design-anchor-card-strips', ...(table ? { 'data-representation': 'table', title: rowsText.aiRecommendedSuffix(anchorCardText.table) } : {}) },
    status === 'satisfied' ? h('p', { className: 'design-anchor-card-summary' }, `${anchorCardText.requirement} ${anchorRequirement(anchor)} · ${anchorCardText.current} ${current} · ${label}`, anchor.state.observedAt && h('small', {}, anchorCardText.observed(anchorTime(anchor.state.observedAt)))) : h('dl', {},
      h('dt', {}, anchorCardText.requirement), h('dd', {}, anchorRequirement(anchor)),
      h('dt', {}, anchorCardText.current), h('dd', { className: status === 'has_tension' ? 'design-anchor-card-current is-tension' : 'design-anchor-card-current' }, current, anchor.state.observedAt && h('small', {}, anchorCardText.observed(anchorTime(anchor.state.observedAt))), detail === anchorText.unitMismatch && h('small', {}, detail)),
      h('dt', {}, anchorCardText.target), h('dd', {}, status === 'resolution_failed' ? anchor.state.error?.message : anchorTargetLabel(anchor, artifacts))));
  return h('div', { ref: element, className: `design-anchor-card ${anchorStateClass[status]}${stale ? ' is-stale' : ''}`, 'data-anchor-id': anchor.anchorId, 'data-zoom': zoom },
    h('header', { className: 'design-anchor-card-header card-drag-handle' },
      h('span', { className: 'design-anchor-card-kind' }, anchorCardText.kind(anchor.kind)),
      h('span', { className: 'design-anchor-card-dot', title: verdict, 'aria-label': verdict }),
      h('strong', { title: anchor.title }, anchor.title),
      !uploaded && h('span', { className: 'design-anchor-card-chip', title: author?.kind === 'human' ? author.principalId : anchorCardText.ai }, author?.kind === 'human' ? author.principalId.slice(0, 8) : anchorCardText.ai),
      sourceChip,
      juxtaposeButton,
      uploaded && h('span', { className: 'design-anchor-card-chip' }, anchorCardText.upload),
      historical && h('span', { className: 'design-anchor-card-chip' }, anchorCardText.historical),
      !uploaded && !confirmed && h('span', { className: 'design-anchor-card-chip' }, anchorCardText.draft),
      !historical && heads > 1 && h('span', { className: 'design-anchor-card-chip' }, anchorCardText.parallel(heads)),
      stale && h('span', { className: 'design-anchor-card-chip design-anchor-card-stale' }, attentionText.stale)),
    zoom !== 'detail' && reason,
    // The suggested table replaces the projection as the card's default representation; otherwise the projection leads.
    zoom === 'preview' && table ? strips : requirementOnly ? zoom === 'preview' && h('p', { className: 'design-anchor-card-requirement' }, anchor.kind === 'intent' ? anchorRequirement(anchor) : `${anchorRequirement(anchor)} · ${anchorCardText.current} ${current}`) : zoom !== 'overview' && h('div', { className: 'design-anchor-card-projection' }, anchor.projection ? h(Projection, { projection: anchor.projection, artifacts, previewUrl, title: anchor.title }) : h('p', { className: 'design-anchor-card-placeholder' }, anchorCardText.emptyProjection)),
    zoom === 'preview' && h('p', { className: 'design-anchor-card-verdict' }, verdict),
    zoom === 'detail' && reason,
    zoom === 'detail' && strips,
    zoom === 'detail' && h('footer', { className: 'design-anchor-card-footer' }, h('span', {}, verdict), h('span', {}, anchorCardText.shared(shared))));
}
