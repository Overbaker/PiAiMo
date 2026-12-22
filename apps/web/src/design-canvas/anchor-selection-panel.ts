// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
import type { Artifact, ArtifactRef, CanvasPlacement } from '@aimo/contracts/web';
import { createElement as h, useRef, useState } from 'react';
import { prefillDock } from './dialogue-dock.js';
import type { DesignCanvasController } from './controller.js';
import { AnchorCardBody, anchorTime, useAnchorCollection } from './anchor-card.js';
import { anchorAssetRefs, anchorRefKey, anchorSourceKey, parseAnchor, type AnchorEntry, type AnchorSourceRef, type AnchorV1 } from './anchor-model.js';
import { stillHoldsContent } from './constraint-badges.js';

const anchorPanelZh = {
  target: '代指查询', resolution: '解析结果', shared: '共享', requirementSources: '要求来源', stateSources: '现状来源', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  projection: '投影选项', projections: ['表格', '平面', '剖切', '立面着色'], history: '版本历史', assets: '关联资产', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  none: '暂无', count: '数量', observed: '观察于', confidence: '置信', truncated: '截断', yes: '是', no: '否', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  confirm: '确认', edit: '修改代指/要求', save: '保存', cancel: '取消', targetJson: '代指 JSON', constraintJson: '要求 JSON', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  busy: '保存中…', saved: '已保存新版本', invalidJson: '请输入有效 JSON', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  input: '+ 作为本次输入', absent: '不在画布上', current: '当前', preview: '预览此版', resetPreview: '返回当前版', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  more: '更多版本', branch: '旁支', pending: '读取锚点…', // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  purposes: { input: '输入', requirement: '要求', recipe: '配方', output: '输出', context: '背景', projection: '投影', evidence: '现状' }, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  projectionIntent: (title: string, kind: string) => `把 ${title} 换成 ${kind} 投影`, // han-allow: lane-scoped inline zh/en copy table, required at file head by anchor/web instructions
  version: (entry: AnchorEntry) => `${entry.ref.artifactId.slice(0, 8)} · v${entry.ref.version} · ${anchorTime(entry.createdAt)}`,
};
const anchorPanelEn: typeof anchorPanelZh = {
  target: 'Target query', resolution: 'Resolution', shared: 'Shared', requirementSources: 'Requirement sources', stateSources: 'Observation sources',
  projection: 'Projection options', projections: ['Table', 'Plan', 'Section', 'Colored elevation'], history: 'Version history', assets: 'Linked assets',
  none: 'None', count: 'Count', observed: 'Observed at', confidence: 'Confidence', truncated: 'Truncated', yes: 'Yes', no: 'No',
  confirm: 'Confirm', edit: 'Edit target / requirement', save: 'Save', cancel: 'Cancel', targetJson: 'Target JSON', constraintJson: 'Requirement JSON',
  busy: 'Saving…', saved: 'New version saved', invalidJson: 'Enter valid JSON',
  input: '+ Use as input', absent: 'Not on canvas', current: 'Current', preview: 'Preview this version', resetPreview: 'Return to current',
  more: 'More versions', branch: 'Side branch', pending: 'Reading anchor…',
  purposes: { input: 'Input', requirement: 'Requirement', recipe: 'Recipe', output: 'Output', context: 'Context', projection: 'Projection', evidence: 'Observation' },
  projectionIntent: (title, kind) => `Change ${title} to a ${kind} projection`,
  version: entry => `${entry.ref.artifactId.slice(0, 8)} · v${entry.ref.version} · ${anchorTime(entry.createdAt)}`,
};
export const anchorPanelText = pick<typeof anchorPanelZh>({ zh: anchorPanelZh, en: anchorPanelEn });

function sourceArtifact(ref: AnchorSourceRef, artifacts: Artifact[]): Artifact | undefined {
  return ref.kind === 'artifact' ? artifacts.find(a => a.artifactId === ref.artifactRef.artifactId && a.version === ref.artifactRef.version) : undefined;
}
export function anchorSourceName(ref: AnchorSourceRef, artifacts: Artifact[]): string {
  const name = sourceArtifact(ref, artifacts)?.name ?? (ref.kind === 'artifact' ? `${ref.artifactRef.artifactId} · v${ref.artifactRef.version}` : `${ref.resourceRef.resourceId} · ${ref.resourceRef.contentVersion}`);
  return `${name}${ref.locator ? ` · ${ref.locator}` : ''}`;
}
export function anchorAssetPlacement(controller: DesignCanvasController, ref: AnchorSourceRef): { areaId: string; placement: CanvasPlacement } | undefined {
  const areas = [...controller.state.areas].sort((a, b) => Number(b.areaId === controller.active?.areaId) - Number(a.areaId === controller.active?.areaId));
  for (const area of areas) {
    const placement = area.placements.find(p => {
      const r = p.resourceRef;
      if (ref.kind === 'resource') return r.kind === 'resource' && r.resourceId === ref.resourceRef.resourceId;
      const resolved = controller.placementReference(p)?.artifactRef;
      return resolved?.artifactId === ref.artifactRef.artifactId && resolved.version === ref.artifactRef.version;
    });
    if (placement) return { areaId: area.areaId, placement };
  }
  return undefined;
}
export function prefillAnchorProjection(controller: DesignCanvasController, title: string, kind: string): Promise<void> | undefined {
  const area = controller.active; if (!area) return;
  controller.assertMutable(area.areaId);
  return prefillDock(controller, area.areaId, anchorPanelText.projectionIntent(title, kind));
}
export function anchorDefinitionContent(anchor: AnchorV1, target: unknown, constraint: unknown): AnchorV1 {
  return { ...anchor, target, constraint: constraint as AnchorV1['constraint'], state: { status: 'unverified', value: null, unit: null, observedAt: null, sourceRunId: null, sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [], error: null } };
}
export async function publishAnchorVersion(controller: DesignCanvasController, parentAnchorRef: ArtifactRef, content: AnchorV1): Promise<void> {
  const areaId = controller.active?.areaId; controller.assertMutable(areaId);
  await controller.api.request('publishAnchor', { params: { id: controller.state.projectId }, body: { parentAnchorRef, content: JSON.stringify({ ...content, parentAnchorRef }) } });
  await controller.refreshCanvas();
}

export function AnchorSelectionPanel({ controller, artifact, onFocus }: { controller: DesignCanvasController; artifact: Artifact; onFocus?: (placementId: string, areaId: string) => void }) {
  const collection = useAnchorCollection(controller.state.artifacts, ref => controller.previewUrl(ref));
  const result = collection.results.get(anchorRefKey(artifact));
  if (!result) return h('p', { role: 'status' }, anchorPanelText.pending);
  if ('error' in result) return h('p', { role: 'alert' }, result.error);
  const group = collection.latest.get(result.anchor.anchorId);
  return h(AnchorBack, { key: anchorRefKey(artifact), controller, artifact, head: { anchor: result.anchor, ref: { artifactId: artifact.artifactId, version: artifact.version }, createdAt: artifact.createdAt }, chain: group?.chain ?? [], activeHeads: group?.activeHeads, onFocus });
}
export function AnchorBack({ controller, artifact, head, chain, activeHeads = [head], onFocus }: { controller: DesignCanvasController; artifact: Artifact; head: AnchorEntry; chain: AnchorEntry[]; activeHeads?: AnchorEntry[]; onFocus?: (placementId: string, areaId: string) => void }) {
  const [preview, setPreview] = useState<AnchorEntry>(), [editing, setEditing] = useState(false), [target, setTarget] = useState(JSON.stringify(head.anchor.target, null, 2)), [constraint, setConstraint] = useState(JSON.stringify(head.anchor.constraint, null, 2));
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string>(), [error, setError] = useState<string>(), [limit, setLimit] = useState(200);
  const saving = useRef(false), anchor = preview?.anchor ?? head.anchor, state = anchor.state;
  const frozen = !!controller.conversationFor()?.frozen || !!controller.conversationFor()?.unavailable;
  const section = (title: string, children: React.ReactNode) => title === anchorPanelText.assets
    ? h('section', { className: 'selection-panel-section design-anchor-card-back-section', 'aria-label': title }, h('h3', {}, title), children)
    : h('details', { className: 'selection-panel-section design-anchor-card-back-section', 'aria-label': title }, h('summary', {}, title), children);
  const sources = (refs: AnchorSourceRef[]) => refs.length ? h('ul', {}, ...refs.map((ref, i) => h('li', { key: `${anchorSourceKey(ref)}:${i}` }, anchorSourceName(ref, controller.state.artifacts)))) : h('p', {}, anchorPanelText.none);
  const submit = async (content: AnchorV1) => {
    if (saving.current || frozen) return;
    saving.current = true; setBusy(true); setError(undefined); setMessage(undefined);
    try { await publishAnchorVersion(controller, (preview ?? head).ref, content); setMessage(anchorPanelText.saved); setEditing(false); }
    catch (err) { setError(err instanceof Error ? err.message : anchorPanelText.invalidJson); }
    finally { saving.current = false; setBusy(false); }
  };
  const saveDefinition = () => {
    try {
      const content = anchorDefinitionContent(anchor, JSON.parse(target), JSON.parse(constraint)), parsed = parseAnchor(JSON.stringify(content));
      if ('error' in parsed) { setError(parsed.error); return; }
      void submit(parsed.anchor);
    } catch { setError(anchorPanelText.invalidJson); }
  };
  const activePath = new Set<string>();
  for (const end of activeHeads) {
    let cursor: AnchorEntry | undefined = end;
    while (cursor && !activePath.has(anchorRefKey(cursor.ref))) { activePath.add(anchorRefKey(cursor.ref)); const parent: ArtifactRef | null = cursor.anchor.parentAnchorRef; cursor = parent ? chain.find(e => anchorRefKey(e.ref) === anchorRefKey(parent)) : undefined; }
  }
  const refs = anchorAssetRefs(anchor);
  const purpose = (ref: AnchorSourceRef): string => {
    const key = anchorSourceKey(ref), asset = anchor.assetRefs.find(a => anchorSourceKey(a.ref) === key);
    return asset ? anchorPanelText.purposes[asset.purpose] : anchor.constraint?.sourceRefs.some(r => anchorSourceKey(r) === key) ? anchorPanelText.purposes.requirement : anchor.state.evidenceRefs.some(r => anchorSourceKey(r) === key) ? anchorPanelText.purposes.evidence : anchorPanelText.purposes.projection;
  };
  return h('div', { className: 'design-anchor-card-back' },
    preview && h('div', { className: 'design-anchor-card-history-preview' },
      h('button', { type: 'button', onClick: () => setPreview(undefined) }, anchorPanelText.resetPreview),
      h(AnchorCardBody, { artifact: controller.state.artifacts.find(value => anchorRefKey(value) === anchorRefKey(preview.ref)) ?? artifact, anchor, previewUrl: ref => controller.previewUrl(ref), artifacts: controller.state.artifacts, chain, zoom: 'detail' })),
    !preview && h(AnchorCardBody, { artifact, anchor, previewUrl: ref => controller.previewUrl(ref), artifacts: controller.state.artifacts, chain, zoom: 'detail' }),
    !frozen && h('div', { className: 'selection-panel-row' }, h('button', { type: 'button', disabled: busy, onClick: () => { const area = controller.active; void submit(area ? stillHoldsContent(anchor, { runRefs: area.runRefs, runs: controller.state.runs, artifacts: controller.state.artifacts, resources: controller.state.resources }) : anchor); } }, busy ? anchorPanelText.busy : anchorPanelText.confirm), h('button', { type: 'button', disabled: busy, onClick: () => { setTarget(JSON.stringify(anchor.target, null, 2)); setConstraint(JSON.stringify(anchor.constraint, null, 2)); setEditing(!editing); setError(undefined); } }, anchorPanelText.edit)),
    !frozen && editing && h('form', { className: 'design-anchor-card-form', onSubmit: (event: React.FormEvent) => { event.preventDefault(); saveDefinition(); } },
      h('label', {}, anchorPanelText.targetJson, h('textarea', { autoFocus: true, value: target, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setTarget(event.target.value), rows: 6 })),
      h('label', {}, anchorPanelText.constraintJson, h('textarea', { value: constraint, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setConstraint(event.target.value), rows: 6 })),
      h('div', { className: 'selection-panel-row' }, h('button', { type: 'submit', disabled: busy }, busy ? anchorPanelText.busy : anchorPanelText.save), h('button', { type: 'button', disabled: busy, onClick: () => setEditing(false) }, anchorPanelText.cancel))),
    section(anchorPanelText.target, h('pre', {}, JSON.stringify(anchor.target, null, 2))),
    section(anchorPanelText.resolution, h('dl', {},
      h('dt', {}, anchorPanelText.count), h('dd', {}, state.resolvedCount ?? anchorPanelText.none),
      h('dt', {}, anchorPanelText.observed), h('dd', {}, state.observedAt ? anchorTime(state.observedAt) : anchorPanelText.none),
      h('dt', {}, anchorPanelText.confidence), h('dd', {}, state.confidence === null ? anchorPanelText.none : `${Math.round(state.confidence * 100)}%`),
      h('dt', {}, anchorPanelText.truncated), h('dd', {}, state.truncated ? anchorPanelText.yes : anchorPanelText.no), state.error && h('dd', { role: 'alert' }, state.error.message))),
    section(anchorPanelText.shared, anchor.shared.length ? h('ul', {}, ...anchor.shared.map(s => h('li', { key: s.anchorId }, `${s.anchorId} · ${s.count}`))) : h('p', {}, anchorPanelText.none)),
    section(anchorPanelText.requirementSources, sources(anchor.constraint?.sourceRefs ?? [])),
    section(anchorPanelText.stateSources, sources(state.evidenceRefs)),
    section(anchorPanelText.projection, h('div', { className: 'selection-panel-row' }, ...anchorPanelText.projections.map(kind => h('button', { type: 'button', key: kind, disabled: frozen, onClick: () => { try { void prefillAnchorProjection(controller, anchor.title, kind)?.catch(err => setError(err.message)); } catch (err) { setError(err instanceof Error ? err.message : anchorPanelText.invalidJson); } } }, kind)))),
    section(anchorPanelText.history, h('div', {}, h('ol', {}, ...[...chain].reverse().slice(0, limit).map(entry => {
      const current = anchorRefKey(entry.ref) === anchorRefKey(head.ref);
      return h('li', { key: anchorRefKey(entry.ref) }, h('button', { type: 'button', 'aria-current': current ? 'true' : undefined, title: anchorPanelText.preview, onClick: () => setPreview(current ? undefined : entry) }, h(current ? 'strong' : 'span', {}, anchorPanelText.version(entry)), current ? ` · ${anchorPanelText.current}` : !activePath.has(anchorRefKey(entry.ref)) ? ` · ${anchorPanelText.branch}` : ''));
    })), chain.length > limit && h('button', { type: 'button', onClick: () => setLimit(n => n + 200) }, anchorPanelText.more))),
    section(anchorPanelText.assets, refs.length ? h('ul', { className: 'design-anchor-card-assets' }, ...refs.map(ref => {
      const placed = anchorAssetPlacement(controller, ref), asset = sourceArtifact(ref, controller.state.artifacts);
      return h('li', { key: anchorSourceKey(ref) },
        h('button', { type: 'button', className: 'design-anchor-card-asset', disabled: !placed || !onFocus, title: placed ? anchorSourceName(ref, controller.state.artifacts) : anchorPanelText.absent, onClick: () => { if (placed) onFocus?.(placed.placement.placementId, placed.areaId); } },
          h('span', { 'aria-hidden': true }, asset?.kind === 'image' || asset?.kind === 'drawing2d' ? '▧' : asset?.kind === 'code' ? '⌘' : ref.kind === 'resource' ? '◫' : '▤'),
          h('span', {}, anchorSourceName(ref, controller.state.artifacts)), h('small', {}, purpose(ref))),
        h('button', { type: 'button', disabled: !placed || frozen, title: !placed ? anchorPanelText.absent : undefined, onClick: () => { if (placed) { controller.selectArea(placed.areaId); void controller.referenceMany([placed.placement.placementId]).catch(err => setError(err.message)); } } }, anchorPanelText.input),
        !placed && h('small', {}, anchorPanelText.absent));
    })) : h('p', {}, anchorPanelText.none)),
    message && h('p', { role: 'status' }, message), error && h('p', { role: 'alert', className: 'design-anchor-card-error' }, error));
}
