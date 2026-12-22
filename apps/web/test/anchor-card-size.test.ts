// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { AnchorBack } from '../src/design-canvas/anchor-selection-panel.js';
import type { Artifact } from '@aimo/contracts/web';
import { AnchorCardBody, anchorTargetLabel } from '../src/design-canvas/anchor-card.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, type AnchorV1 } from '../src/design-canvas/anchor-model.js';
import { FIT_TOLERANCE, naturalHeight, shownHeight } from '../src/design-canvas/card-size.js';
import { historyFor } from '../src/design-canvas/canvas-history.js';
import { zoomLevel, type ZoomLevel } from '../src/design-canvas/run-status.js';

const anchor = (): AnchorV1 => ({ schemaVersion: ANCHOR_SCHEMA, anchorId: 'a', title: '幕墙造价', kind: 'metric', target: { type: 'rhino.objectCount', query: { layers: ['幕墙'] } }, constraint: { operator: 'lte', value: 2.5, unit: null, sourceRefs: [{ kind: 'artifact', artifactRef: { artifactId: 'brief', version: 1 } }] }, state: { status: 'observed', value: 2.62, unit: null, observedAt: '2026-10-14T16:40:00Z', sourceRunId: 'r', sourceExecutionId: null, documentVersion: null, resolvedCount: 3, truncated: false, confidence: 1, evidenceRefs: [], error: null }, projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'agent', runId: 'r', toolCallId: 't', at: '2026-10-14T16:40:00Z' }] });
const artifact = { artifactId: 'a', version: 1, name: 'a.anchor.json', mediaType: ANCHOR_MEDIA_TYPE } as Artifact;
const render = (zoom: ZoomLevel, a = anchor(), heads = 1) => renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: a, heads, previewUrl: async () => '/preview', zoom }));

test('semantic zoom renders header only, projection/verdict, or the complete front', () => {
  const far = render('overview'), middle = render('preview'), near = render('detail');
  for (const markup of [far, middle, near]) { assert.match(markup, /幕墙造价/); assert.match(markup, /锚点 · 指标/); assert.match(markup, /design-anchor-card-dot/); }
  assert.doesNotMatch(far, /design-anchor-card-projection|design-anchor-card-strips|design-anchor-card-footer|design-anchor-card-verdict/);
  assert.doesNotMatch(middle, /未生成投影/); assert.match(middle, /≤ 2.5 · 现状 2.62/); assert.match(middle, /张力 · 超 0.12/); assert.doesNotMatch(middle, /design-anchor-card-strips|design-anchor-card-footer/);
  assert.match(near, /<dt>要求<\/dt>/); assert.match(near, /<dt>现状<\/dt>/); assert.match(near, /<dt>代指<\/dt>/); assert.match(near, /观察于/); assert.match(near, /共享 0/);
});

test('four front classes, satisfied folding, author chips and parallel ends are visible', () => {
  const a = anchor(); assert.match(render('detail', a, 2), /is-tension/); assert.match(render('detail', a, 2), /并行版本 2/); assert.match(render('detail', a), /AI 起草 · 待确认/);
  a.state.value = 2.48; const satisfied = render('detail', a); assert.match(satisfied, /is-satisfied/); assert.match(satisfied, /要求 ≤ 2.5 · 现状 2.48 · 满足/); assert.doesNotMatch(satisfied, /<dt>/);
  a.state.unit = 'm'; assert.match(render('detail', a), /is-unverified/); assert.match(render('detail', a), /单位不一致/);
  a.state.status = 'failed'; a.state.error = { code: 'no_objects', message: '对象不存在' }; assert.match(render('detail', a), /is-failed/); assert.match(render('detail', a), /对象不存在/); assert.match(render('detail', a), /≤ 2.5/);
  a.authors.push({ kind: 'human', principalId: 'principal-long', at: '2026-10-14T17:00:00Z' }); const confirmed = render('detail', a); assert.doesNotMatch(confirmed, /AI 起草/); assert.match(confirmed, /principa/);
});

test('P7: repeated detail → preview → overview → detail preserves natural height within 2px and adds no history patch (seeded property)', () => {
  // Match the canvas measurement gate: layout pixels are sampled only in detail, never at CSS-hidden tiers.
  // SSR asserts tier content; source assertions below bind this deterministic layout model to root.ts.
  let seed = 707; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const history = historyFor({}), before = history.snapshot();
  for (let sample = 0; sample < 240; sample++) {
    const outside = 20 + Math.floor(random() * 40), paddingY = 4 + Math.floor(random() * 16), innerHeight = 150 + Math.floor(random() * 600);
    let measured = naturalHeight({ offsetHeight: 400 }, { clientHeight: 400 - outside, paddingY }, { offsetHeight: innerHeight });
    const first = measured; let tier: ZoomLevel = 'detail';
    for (let cycle = 0; cycle < 5; cycle++) for (const zoom of [.6, .2, 1]) {
      tier = zoomLevel(zoom, tier); const stored = 200 + Math.floor(random() * 400);
      const box = shownHeight(stored, undefined, true, measured);
      const renderedInner = tier === 'detail' ? innerHeight : tier === 'preview' ? 90 : 35;
      const next = naturalHeight({ offsetHeight: box }, { clientHeight: box - outside, paddingY }, { offsetHeight: renderedInner });
      if (tier === 'detail' && Math.abs(next - measured) > FIT_TOLERANCE) measured = next;
      assert.ok(Math.abs(measured - first) <= 2, `seed ${sample}, cycle ${cycle}, ${tier}`);
    }
  }
  assert.equal(history.snapshot(), before, 'zoom has no edit/patch side effects');
  assert.equal(history.peek('area', 'undo'), undefined);
});

test('P7 integration: fronts use the fitting region and overview/preview/legibility gate without publication or placement edits', () => {
  const root = readFileSync(new URL('../src/design-canvas/root.ts', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../src/design-canvas/anchor-card.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/design-canvas.css', import.meta.url), 'utf8');
  assert.match(root, /article\.closest\(FIT_PAUSED_SELECTOR\)/);
  assert.match(root, /const FIT_PAUSED_SELECTOR = `\.zoom-overview, \.zoom-preview, \$\{LEGIBILITY_HIDDEN_SELECTOR\}`/);
  assert.match(root, /const fits = !placement\.collapsed && \(!!taskRun \|\| !!body && !model && !visual\)/);
  assert.match(root, /ref: fitContent, className: 'card-fit-content'/);
  assert.doesNotMatch(card, /recordCanvasEdit|resizePatch|controller\.edit|publishAnchor/);
  // Legibility hides card bodies by paint only, and never an anchor's front (its own tiers decide what it shows).
  assert.match(css, /\.design-card-body:not\(:has\(\.visual-preview, \.card-model-preview, \.design-anchor-card\)\)/);
});


test('human authors are inherited along parents, not unrelated fork versions', () => {
  const a = anchor(), human = { ...anchor(), authors: [{ kind: 'human' as const, principalId: 'Han', at: '2026-10-14T17:00:00Z' }] };
  const ancestor = { ref: { artifactId: 'parent', version: 1 }, anchor: human, createdAt: '2026-10-14T17:00:00Z' };
  const unrelated = renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: a, previewUrl: async () => '/preview', chain: [ancestor], zoom: 'detail' }));
  assert.match(unrelated, /AI 起草/);
  a.parentAnchorRef = ancestor.ref;
  const confirmed = renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: a, previewUrl: async () => '/preview', chain: [ancestor], zoom: 'detail' }));
  assert.doesNotMatch(confirmed, /AI 起草/);
});

test('back shows exact-version sources, current history and unavailable asset hints; frozen workspaces hide human entries', () => {
  const controller = new DesignCanvasController(new ApiClient(), 'p', 'b'), a = anchor();
  controller.state = { ...controller.state, activeAreaId: 'area', artifacts: [{ artifactId: 'brief', version: 1, name: '设计任务书.pdf', kind: 'pdf' } as Artifact], areas: [{ areaId: 'area', placements: [] } as any] };
  const head = { ref: { artifactId: 'anchor', version: 1 }, anchor: a, createdAt: '2026-10-14T17:00:00Z' };
  const props = { controller, artifact, head, chain: [head] };
  const normal = renderToStaticMarkup(h(AnchorBack, props));
  for (const label of ['代指查询', '解析结果', '共享', '要求来源', '现状来源', '投影选项', '版本历史', '关联资产', '设计任务书.pdf', '不在画布上']) assert.ok(normal.includes(label));
  assert.match(normal, /<strong>anchor · v1/); assert.match(normal, />确认<\/button>/); assert.match(normal, />修改代指\/要求<\/button>/);
  controller.conversationFor = () => ({ frozen: true } as any);
  const frozen = renderToStaticMarkup(h(AnchorBack, props));
  assert.doesNotMatch(frozen, />确认<\/button>|>修改代指\/要求<\/button>/);
  assert.match(frozen, /投影选项/);
});


test('filename-only uploads carry an unverified-source chip and cannot claim author confirmation', () => {
  const a = anchor(); a.authors = [{ kind: 'human', principalId: 'spoofed-principal', at: '2026-10-14T17:00:00Z' }];
  const uploaded = { ...artifact, mediaType: 'application/json' };
  const markup = renderToStaticMarkup(h(AnchorCardBody, { artifact: uploaded, anchor: a, previewUrl: async () => '/preview', zoom: 'detail' }));
  assert.match(markup, /上传 · 未核验来源/); assert.doesNotMatch(markup, /spoofed|AI 起草/);
  const child = anchor(); child.parentAnchorRef = { artifactId: 'upload', version: 1 };
  const chain = [{ ref: child.parentAnchorRef, anchor: a, createdAt: '2026-10-14T17:00:00Z', trustedAuthors: false }];
  const managed = renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: child, chain, previewUrl: async () => '/preview', zoom: 'detail' }));
  assert.match(managed, /AI 起草 · 待确认/);
});

test('historical placements show their version chip without a parallel-head count', () => {
  const markup = renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: anchor(), historical: true, heads: 2, previewUrl: async () => '/preview', zoom: 'detail' }));
  assert.match(markup, /历史版本/); assert.doesNotMatch(markup, /并行版本/);
});

test('a compare-group anchor result shows the juxtapose action in its own visible header', () => {
  for (const value of [anchor(), undefined]) {
    const markup = renderToStaticMarkup(h(AnchorCardBody, { artifact, anchor: value, previewUrl: async () => '/preview', zoom: 'overview', juxtapose: () => {} }));
    assert.match(markup, /<header class="design-anchor-card-header card-drag-handle">.*row-juxtapose[^>]*>并置<\/button>.*<\/header>/s);
  }
  assert.doesNotMatch(render('overview'), /row-juxtapose/);
  assert.match(readFileSync(new URL('../src/design-canvas/root.ts', import.meta.url), 'utf8'), /h\(AnchorCardBody, \{[^\n]*juxtapose: \(\) => compareOp\.current\(compareGroup\)/, 'root wires the compare action into the anchor body');
});


test('intent anchors show the requirement without an empty projection or raw target JSON', () => {
  const value: AnchorV1 = { ...anchor(), kind: 'intent', target: { type: 'artifact.whole', artifactRef: { artifactId: 'brief', version: 1 } }, constraint: { text: '保留庭院布局', sourceRefs: [] }, state: { ...anchor().state, status: 'unverified', value: null } };
  for (const zoom of ['preview', 'detail'] as const) {
    const html = render(zoom, value);
    assert.match(html, /保留庭院布局/);
    assert.doesNotMatch(html, /未生成投影|artifactRef|artifact.whole/);
  }
  assert.equal(anchorTargetLabel(value, [{ artifactId: 'brief', version: 2, name: '新版' }, { artifactId: 'brief', version: 1, name: '原始任务书' }] as Artifact[]), '整张卡 · 原始任务书 · v1');
});
