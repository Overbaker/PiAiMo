// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, createElement as h, isValidElement } from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { MiniMap } from '@xyflow/react';
import type { Artifact, AuthSession, CanvasPlacement, CanvasTaskArea, Run, TargetAddress } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { DocumentLifecycle, TaskPanel, ProjectExecutionSettings, Workspace } from '../src/design-canvas/root.js';
import { DialogueDock } from '../src/design-canvas/dialogue-dock.js';
import { LibraryCard, type LibraryItem } from '../src/design-canvas/library-drawer.js';
import { TooltipProvider } from '../src/ui/tooltip.js';
import { duplicatePlacementTree } from '../src/design-canvas/group-model.js';
import { applyCanvasEdit, stepCanvasHistory } from '../src/design-canvas/canvas-history.js';
import { relationKindChangeable } from '../src/design-canvas/relation-panel.js';
import { sketchBackdrop, sketchImageBox, sketchRegionText, withSketchRegion } from '../src/design-canvas/sketch-pad.js';
import { moveView, resolveCanvasShortcut } from '../src/design-canvas/keyboard-shortcuts.js';
import { placeNoteVersion } from '../src/design-canvas/canvas-note.js';
import { retargetDraftReference } from '../src/design-canvas/remove-reference.js';
import { minimapShown } from '../src/design-canvas/run-status.js';
import { uploadQueueFor } from '../src/design-canvas/upload-queue.js';
import type { ContextMenuState } from '../src/design-canvas/context-menu.js';

const now = '2026-10-06T00:00:00Z';
export const settle = () => new Promise<void>(resolve => setImmediate(resolve));

/** Browser globals the workspace reads while rendering, restored after the test. */
export function globals(t: TestContext): Map<string, string> {
  const storage = new Map<string, string>();
  const values: Record<string, unknown> = {
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
    location: { href: 'https://aimo.test/projects/p/canvas' },
    window: { innerWidth: 1200, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} },
    requestAnimationFrame: (callback: () => void) => { setImmediate(callback); return 0; },
  };
  for (const [key, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  return storage;
}

/**
 * The repository has no DOM; like stale-target-dock.test.ts this narrow hook driver keeps component state between
 * renders so the real handlers can be called. Effects are recorded, never run: nothing here loads from the service.
 */
export function hooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  assert.ok(internals && 'H' in internals, 'Update the hook driver when upgrading React');
  const slots: any[] = []; let cursor = 0;
  const changed = (i: number, deps?: unknown[]) => !slots[i] || !deps || deps.length !== slots[i].deps.length || deps.some((value, j) => !Object.is(value, slots[i].deps[j]));
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(_effect: () => void, _deps?: unknown[]) { cursor++; },
    useLayoutEffect(_effect: () => void, _deps?: unknown[]) { cursor++; },
    useMemo(factory: () => unknown, deps?: unknown[]) { const i = cursor++; if (changed(i, deps)) slots[i] = { deps: deps ?? [], value: factory() }; return slots[i].value; },
    useCallback(callback: unknown, deps?: unknown[]) { const i = cursor++; if (changed(i, deps)) slots[i] = { deps: deps ?? [], value: callback }; return slots[i].value; },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { cursor++; return snapshot(); },
  };
  return { render() { cursor = 0; const previous = internals.H; try { internals.H = dispatcher; return render(); } finally { internals.H = previous; } } };
}
type Element = React.ReactElement<any>;
export function find(tree: React.ReactNode, predicate: (node: Element) => boolean): Element[] {
  return Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as Element) ? [child as Element] : []), ...find((child.props as any).children, predicate)]);
}
const one = (tree: React.ReactNode, predicate: (node: Element) => boolean): Element => { const found = find(tree, predicate); assert.equal(found.length, 1); return found[0]!; };
const named = (name: string) => (node: Element) => typeof node.type === 'function' && node.type.name === name;
const text = (tree: React.ReactNode): string => Children.toArray(tree).map(child => isValidElement(child) ? text((child.props as any).children) : String(child)).join('');
/** A menu as text: one line per group, disabled items marked. */
export const menuText = (menu: ContextMenuState | undefined): string[] => (menu?.groups ?? []).filter(group => group.items.length).map(group => `${group.title ?? group.id}: ${group.items.map(item => `${item.label}${item.disabled ? ' (disabled)' : ''}`).join(' | ')}`);

const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'rhino-doc' } as TargetAddress;
const artifact = (artifactId: string, extra: Partial<Artifact> = {}): Artifact => ({ artifactId, version: 1, projectId: 'p', name: `${artifactId}.png`, kind: 'image', mediaType: 'image/png', size: 10, availability: 'available', createdAt: now, previewRefs: [], parentRefs: [], ...extra } as unknown as Artifact);
const run = (runId: string): Run => ({ runId, conversationId: 'c', phase: 'terminal', outcome: 'succeeded', acceptedAt: now, revision: 1, eventCursor: 1, frozenInput: { intent: `任务 ${runId}`, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, executionSummaries: [], artifactRefs: [], deliverableRefs: [{ artifactId: 'img2', version: 1 }], frozenInputRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] } } as unknown as Run);
export const card = (placementId: string, resourceRef: CanvasPlacement['resourceRef'], extra: Partial<CanvasPlacement> = {}): CanvasPlacement => ({ placementId, resourceRef, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false, ...extra });

/** A canvas with an image, a PDF, a Rhino document, a finished task and a group holding two cards. */
export function fixture(t: TestContext, placements?: CanvasPlacement[]) {
  globals(t);
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const c = new DesignCanvasController(api, 'p', 'b'); t.after(() => c.dispose());
  c.state.projectExtensionProfile = { revision: 0, extensions: ['aimo-core', 'workers', 'design-workflows', 'advisory-sidecar', 'aimo-experience'] };
  let area: CanvasTaskArea = { areaId: 'a', projectId: 'p', boardId: 'b', revision: 1, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['c'], runRefs: ['r1'], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: now, updatedAt: now,
    placements: placements ?? [
      card('image', { kind: 'artifact', resourceId: 'img', version: 1, pageId: 'page-1' }),
      card('pdf', { kind: 'artifact', resourceId: 'doc', version: 1, pageId: 'page-1' }, { position: { x: 400, y: 0 }, height: 380 }),
      card('rhino', { kind: 'document', resourceId: 'document-1', label: '模型.3dm', target: rhino } as CanvasPlacement['resourceRef'], { position: { x: 800, y: 0 } }),
      card('task', { kind: 'task', resourceId: 'r1' }, { position: { x: 0, y: 400 } }),
      card('group', { kind: 'group', resourceId: 'group', label: '立面' }, { position: { x: 0, y: 800 }, width: 800, height: 400 }),
      card('member-1', { kind: 'artifact', resourceId: 'img', version: 1, pageId: 'page-1' }, { parentPlacementId: 'group', position: { x: 24, y: 48 } }),
      card('member-2', { kind: 'artifact', resourceId: 'img2', version: 1, pageId: 'page-1' }, { parentPlacementId: 'group', position: { x: 400, y: 48 } }),
    ] };
  c.state.areas = [area]; c.state.activeAreaId = 'a';
  c.state.artifacts = [artifact('img'), artifact('img2'), artifact('doc', { name: 'plan.pdf', kind: 'pdf', mediaType: 'application/pdf' })];
  c.state.runs = [run('r1')];
  const requests: Array<{ operation: string; body?: any }> = [];
  const handlers = new Map<string, (body: any) => unknown>();
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    requests.push({ operation, body: options?.body });
    const handler = handlers.get(operation); if (handler) return await handler(options?.body) as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...c.state.areas.find(value => value.areaId === 'a')!, ...options.body, revision: area.revision + 1 }; return structuredClone(area) as T; }
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    throw Error(`Unexpected API operation: ${operation}`);
  };
  let view = hooks(() => Workspace({ controller: c }));
  let tree = view.render();
  const self = {
    c, api, requests, handlers,
    get tree() { return tree; },
    render() { tree = view.render(); return tree; },
    /** A fresh workspace on the same controller and storage, as after a page reload. */
    reload() { view = hooks(() => Workspace({ controller: c })); tree = view.render(); return tree; },
    get area() { return c.state.areas.find(value => value.areaId === 'a')!; },
    async flush() { for (let i = 0; i < 12; i++) { await settle(); await c.flush(); } self.render(); },
    get menu(): ContextMenuState | undefined { return find(tree, named('ContextMenu'))[0]?.props.state; },
    flow(): Element { return one(tree, node => typeof node.type === 'function' && node.type.name === 'FlowSurface'); },
    node(id: string) { const found = self.flow().props.nodes.find((node: any) => node.id === id); assert.ok(found, id); return found; },
    openNodeMenu(id: string) { self.node(id).data.onOpenContextMenu(10, 20); return self.render(); },
    openCanvasMenu() { one(tree, node => node.props.className === 'design-stage').props.onContextMenu({ target: { closest: () => null }, altKey: false, preventDefault() {}, clientX: 5, clientY: 5 }); return self.render(); },
    item(label: string) { const item = self.menu?.groups.flatMap(group => group.items).find(entry => entry.label === label); assert.ok(item, label); return item; },
  };
  return self;
}

test('multi-selection and context menus always expose grouping for host cards and mixed local selections', t => {
  const f = fixture(t, [card('rhino', { kind: 'document', resourceId: 'document-r', target: rhino, label: '模型.3dm' }), card('gh', { kind: 'document', resourceId: 'document-gh', target: gh, label: '方案.gh' })]);
  f.c.state.localDrafts = [{ draftId: 'pending', areaId: 'a', name: '本机.png', kind: 'image', mediaType: 'image/png', size: 10, state: 'local', revision: 1, page: 1, position: { x: 800, y: 0 }, width: 340, height: 250, rotation: 0, selected: false, promoted: false }] as never;
  f.render();
  const select = (ids: string[]) => { f.flow().props.onNodesChange([{ type: 'select', id: 'rhino', selected: ids.includes('rhino') }, { type: 'select', id: 'gh', selected: ids.includes('gh') }, { type: 'select', id: 'local-pending', selected: ids.includes('local-pending') }]); f.render(); };
  select(['rhino', 'gh', 'local-pending']);
  const panel = find(f.tree, named('MultiSelectionPanel'))[0]!;
  assert.equal(typeof panel.props.group, 'function'); assert.equal(panel.props.groupReason, undefined);
  // Local drafts group like any card; their membership stays on this browser.
  f.openNodeMenu('rhino'); assert.equal(f.item('建组…').disabled, false); assert.equal(f.item('建组…').description, undefined);
  select(['rhino', 'local-pending']);
  assert.equal(find(f.tree, named('MultiSelectionPanel'))[0]!.props.groupReason, undefined);
  f.c.state.areas[0]!.placements[0]!.locked = true; f.render();
  const disabled = find(f.tree, named('MultiSelectionPanel'))[0]!;
  assert.match(disabled.props.groupReason, /锁定/);
  f.openNodeMenu('rhino'); assert.equal(f.item('建组…').disabled, true); assert.match(f.item('建组…').description!, /锁定/);
});


const gh: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'gh-doc' } as TargetAddress;
const event = () => { const calls: string[] = []; return { calls, clientX: 30, clientY: 40, shiftKey: false, metaKey: false, ctrlKey: false, preventDefault: () => calls.push('preventDefault'), stopPropagation: () => calls.push('stopPropagation') }; };

test('6.1 a host without a close operation, an unavailable GH focus and a missing advisor show no control', t => {
  const f = fixture(t);
  const buttons = (tree: React.ReactNode) => find(tree, node => node.type === 'button').map(node => text(node.props.children));
  assert.equal(buttons(hooks(() => DocumentLifecycle({ controller: f.c, target: rhino })).render()).includes('关闭实时文档'), false, 'the Rhino adapter has no close operation');
  assert.equal(buttons(hooks(() => DocumentLifecycle({ controller: f.c, target: gh })).render()).includes('关闭实时文档'), true, 'GH can close once another GH document is open, so it stays with its reason');
  assert.doesNotMatch(readFileSync(new URL('../src/design-canvas/native-exact-open.ts', import.meta.url), 'utf8'), /在 GH 中聚焦/, 'native GH focus is never available, so it is not offered');
  f.c.state.advisorEnabled = true;
  const dock = () => renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller: f.c, area: f.area })));
  const panel = () => text(hooks(() => TaskPanel({ controller: f.c, area: f.area, runs: [] })).render());
  assert.doesNotMatch(dock(), /获取操作建议/); assert.doesNotMatch(panel(), /实验性操作建议/);
  Object.assign(f.c.integration, { intentAdvisor: { advise: async () => null } });
  assert.doesNotMatch(dock(), /获取操作建议/); assert.doesNotMatch(panel(), /实验性操作建议/);
  assert.match(text(hooks(() => ProjectExecutionSettings({ controller: f.c, area: f.area })).render()), /实验性操作建议/);
});

test('6.2 the minimap follows only the stored choice, which survives a reload', t => {
  // D16 4: the minimap starts collapsed whatever the card count; only the stored choice shows it.
  assert.equal(minimapShown(undefined, 100), false); assert.equal(minimapShown(undefined, 101), false); assert.equal(minimapShown(true, 500), true);
  const f = fixture(t, Array.from({ length: 20 }, (_, index) => card(`c${index}`, { kind: 'artifact', resourceId: 'img', version: 1, pageId: 'page-1' }, { position: { x: index * 400, y: 0 } })));
  const minimap = () => find(f.tree, node => node.type === MiniMap).length;
  assert.equal(minimap(), 0);
  f.openCanvasMenu(); f.item('显示小地图').action(); f.render(); assert.equal(minimap(), 1);
  f.openCanvasMenu(); f.item('隐藏小地图').action(); f.render();
  assert.equal(minimap(), 0);
  f.reload(); assert.equal(minimap(), 0, 'the choice is stored');
  f.openCanvasMenu(); assert.ok(f.item('显示小地图'));
  f.item('显示小地图').action(); f.render(); assert.equal(minimap(), 1);
});

test('6.3 the library opened from the dock adds the picked drawing as an input of the next message', async t => {
  const f = fixture(t);
  const resource = { resourceId: 'artifact:plan:v1', projectId: 'p', kind: 'artifact', title: 'plan.png', artifactRef: { artifactId: 'plan', version: 1 }, revision: 1, createdAt: now, updatedAt: now } as any;
  f.c.state.artifacts.push(artifact('plan')); f.c.state.resources = [resource];
  const item: LibraryItem = { key: 'resource:plan', title: 'plan.png', category: 'image', resource, artifact: f.c.state.artifacts.at(-1)!, updatedAt: now, placed: false, input: false, trashed: false };
  const html = (value: LibraryItem, asInput: boolean) => renderToStaticMarkup(h(TooltipProvider, {}, h(LibraryCard, { controller: f.c, item: value, tabbable: true, onFocus() {}, report() {}, asInput })));
  assert.match(html(item, true), /作为输入/); assert.doesNotMatch(html(item, true), /添加为输入/); assert.match(html(item, false), /放到画布/);
  assert.match(html({ ...item, placed: true, input: true }, true), /已是输入/);
  // The dock opens the library in this mode; the canvas menu opens it to place only.
  find(f.tree, node => typeof node.type === 'function' && node.type.name === 'DialogueDock')[0]!.props.onOpenLibrary(); f.render();
  const drawer = () => find(f.tree, node => typeof node.type === 'function' && node.type.name === 'LibraryDrawer')[0]!.props;
  assert.equal(drawer().isOpen, true); assert.equal(drawer().asInput, true);
  f.openCanvasMenu(); f.item('从资料库添加…').action(); f.render(); assert.equal(drawer().asInput, false);
  const reports: string[] = [];
  const view = hooks(() => LibraryCard({ controller: f.c, item, tabbable: true, onFocus() {}, report: message => reports.push(message), asInput: true }));
  const primary = find(view.render(), node => node.props.className === 'design-library-primary')[0]!;
  primary.props.onClick(); await f.flush();
  const placed = f.area.placements.find(value => value.resourceRef.kind === 'resource' && value.resourceRef.resourceId === resource.resourceId);
  assert.ok(placed, 'the drawing is placed');
  assert.deepEqual(f.area.draft.references.map(value => [value.cardId, value.artifactRef.artifactId, value.pageId]), [[placed.placementId, 'plan', 'page-1']]);
  assert.equal(reports.at(-1), '已将“plan.png”放到画布并作为输入。');
});

test('6.4 menu builders: canvas, resource, document, task and group menus with unified labels', async t => {
  const f = fixture(t);
  f.openCanvasMenu();
  assert.deepEqual(menuText(f.menu), [
    '添加: 上传文件… | 从资料库添加… | 添加 Rhino / Grasshopper 实时文档… | 空白草图… | 新建工作流…',
    '任务区: 用 AI 整理… | 新建任务区… | 重命名当前任务区… | 折叠任务区',
    '视图: 显示全部卡片 | 隐藏连线 | 查找与关系… | 撤销 (disabled) | 重做 (disabled) | 显示小地图',
    'more: 导出… | 我的设备… | 快捷键',
  ]);
  // The live-document item opens the task drawer's live-document picker.
  f.item('添加 Rhino / Grasshopper 实时文档…').action(); f.render();
  assert.equal(find(f.tree, node => typeof node.type === 'function' && node.type.name === 'TaskPanel')[0]!.props.scopeRequest, 1);
  assert.match(find(f.tree, node => node.props['aria-label'] === '任务与文件')[0]!.props.className, /is-open/);
  f.openNodeMenu('image');
  assert.deepEqual(menuText(f.menu), [
    'open: 查看 | 聚焦',
    '设计: 设为约束 | 交接 | 添加引用 | 新方向 | 方案版本对比',
    '页面: 旋转 90°（当前 0°）',
    '项目资源: 重命名… | 创建项目副本… | 下载文件 | 复制版本链接 | 移入项目回收站',
    '卡片: 用 AI 整理… | 折叠卡片 | 创建卡片副本 | 移出当前任务区…',
  ]);
  f.item('添加引用').action(); await f.flush(); f.openNodeMenu('image');
  assert.deepEqual(menuText(f.menu)[1], '设计: 设为约束 | 交接 | 新方向 | 移出引用 | 方案版本对比', 'the same action carries the same label on every surface');
  f.openNodeMenu('pdf');
  assert.deepEqual(menuText(f.menu)[2], '页面: 上一页 (disabled) | 下一页 | 旋转 90°（当前 0°）');
  f.openNodeMenu('rhino');
  assert.deepEqual(menuText(f.menu), ['open: 查看 | 聚焦', '设计: 设为约束 | 添加引用 | 新方向', '卡片: 用 AI 整理… | 折叠卡片 | 创建卡片副本 | 移出当前任务区…']);
  f.openNodeMenu('task');
  assert.deepEqual(menuText(f.menu), ['open: 展开 | 聚焦', '设计: 交接 | 说 | 新方向 | 写入经验…', '卡片: 用 AI 整理… | 折叠卡片 | 创建卡片副本 | 移出当前任务区…']);
  f.openNodeMenu('group');
  assert.deepEqual(menuText(f.menu), ['open: 聚焦', '设计: 交接 | 添加引用 | 新方向', '分组: 重命名分组… | 解除分组', '卡片: 用 AI 整理… | 创建卡片副本 | 移出当前任务区…']);
  const source = (name: string) => readFileSync(new URL(`../src/design-canvas/${name}`, import.meta.url), 'utf8');
  assert.match(source('shortcuts-modal.ts'), /keys: \[shift, 'P'\], description: shortcutsModalText\.preview/);
  assert.match(source('shortcuts-modal.text.ts'), /preview: '预览'/);
  assert.match(source('shortcuts-modal.ts'), /keys: \[alt, 'C'\], description: shortcutsModalText\.useInput/);
  assert.match(source('shortcuts-modal.text.ts'), /useInput: '作为输入'/);
  assert.match(source('compare-results.text.ts'), /setBaseline: '设为唯一设计基准'/);
  assert.match(source('workflow-run-panel.text.ts'), /adopt: '采用此变体'/);
});

test('6.5 upload, generation and stage cards and output links open their own menu, never the canvas menu', async t => {
  const f = fixture(t);
  Object.defineProperty(f.c, 'localStagingEnabled', { value: false }); // Explicit legacy/feature-disable transfer path.
  f.handlers.set('createUpload', () => { throw new Error('网络中断'); });
  await uploadQueueFor(f.c).add([new File(['x'], 'site.txt', { type: 'text/plain' })], 'a', [{ x: 0, y: 0 }]);
  f.render();
  const upload = f.flow().props.nodes.find((node: any) => node.type === 'upload');
  const open = (node: unknown) => { const value = event(); f.flow().props.onNodeContextMenu(value, node); f.render(); return value.calls; };
  assert.deepEqual(open(upload), ['preventDefault', 'stopPropagation']);
  assert.deepEqual(menuText(f.menu), ['上传失败 · site.txt: 重试 | 移除']);
  f.item('移除').action(); f.render(); assert.equal(f.flow().props.nodes.some((node: any) => node.type === 'upload'), false);
  const calls: string[] = [];
  open({ id: 'generation-1', type: 'generation', data: { placeholder: { phase: 'failed', text: '额度不足' }, retry: () => calls.push('retry'), remove: () => calls.push('remove') } });
  assert.deepEqual(menuText(f.menu), ['三维生成失败: 重试 | 移除']); f.item('重试').action(); assert.deepEqual(calls, ['retry']);
  open({ id: 'generation-2', type: 'generation', data: { placeholder: { phase: 'running', text: '生成中' }, retry() {}, remove() {} } });
  assert.deepEqual(menuText(f.menu), ['正在生成三维模型: 提交后无法取消；完成后模型卡片会出现在这里 (disabled)']);
  open({ id: 'stage-1', type: 'stage', data: { title: '立面', kindText: '已完成 3 项任务', open: () => calls.push('open'), wrap: () => calls.push('wrap') } });
  assert.deepEqual(menuText(f.menu), ['立面 · 已完成 3 项任务: 放大查看各任务 | 收进容器']);
  assert.deepEqual(open(f.node('image')), [], 'a resource card keeps its own menu path');
  // The canvas menu ignores a right-click that lands on any card, including a stage strip.
  const stage = find(f.tree, node => node.props.className === 'design-stage')[0]!;
  f.openNodeMenu('image'); const before = f.menu;
  stage.props.onContextMenu({ target: { closest: (selector: string) => selector.includes('.stage-strip-card') ? {} : null }, altKey: false, preventDefault() {}, clientX: 1, clientY: 1 }); f.render();
  assert.equal(f.menu, before);
  const output = f.flow().props.edges.find((edge: any) => edge.data?.kind === 'output');
  assert.ok(output, 'the task card is linked to its placed result');
  f.flow().props.onEdgeContextMenu(event(), output); f.render();
  assert.deepEqual(menuText(f.menu), ['任务产出（由运行生成，只读）: 聚焦任务卡片 | 聚焦产出卡片']);
});

test('6.6 copying a group copies its cards with new ids as one undo step', async t => {
  const f = fixture(t);
  let next = 0; const edit = duplicatePlacementTree(f.area, f.area.placements.find(value => value.placementId === 'group')!, 30, () => `copy-${++next}`);
  assert.deepEqual(edit.changes.map(change => [change.placementId, change.after!.parentPlacementId, change.after!.position]), [['copy-1', undefined, { x: 30, y: 830 }], ['copy-2', 'copy-1', { x: 24, y: 48 }], ['copy-3', 'copy-1', { x: 400, y: 48 }]]);
  assert.equal(edit.changes[0]!.after!.resourceRef.resourceId, 'copy-1', 'a group box names itself');
  assert.equal(applyCanvasEdit(applyCanvasEdit(f.area, edit, 'redo'), edit, 'undo').placements.length, f.area.placements.length);
  f.openNodeMenu('group'); f.item('创建卡片副本').action(); await f.flush();
  assert.equal(f.requests.filter(request => request.operation === 'updateCanvasTaskArea').length, 1, 'one edit');
  const copies = f.area.placements.slice(7);
  assert.equal(copies.length, 3); assert.equal(copies[0]!.resourceRef.kind, 'group');
  assert.deepEqual(copies.slice(1).map(value => value.parentPlacementId), [copies[0]!.placementId, copies[0]!.placementId]);
  assert.deepEqual(copies.slice(1).map(value => value.resourceRef.resourceId), ['img', 'img2']);
  await stepCanvasHistory(f.c, 'a', 'undo');
  assert.deepEqual(f.area.placements.map(value => value.placementId), ['image', 'pdf', 'rhino', 'task', 'group', 'member-1', 'member-2'], 'one undo removes the whole copy');
});

test('6.8 intent links are not offered a type change and the controller refuses one', async t => {
  assert.equal(relationKindChangeable({ relationId: 'plain', kind: 'references' }, { update: true, readonly: false }), true);
  assert.equal(relationKindChangeable({ relationId: 'intent', kind: 'references' }, { update: true, readonly: false, fixedKindIds: ['intent'] }), false);
  assert.equal(relationKindChangeable({ relationId: 'plain', kind: 'references' }, { update: true, readonly: false, readonlyIds: ['plain'] }), false);
  const f = fixture(t);
  f.c.state.graphRelations = [{ relationId: 'intent', projectId: 'p', kind: 'references', sourceResourceId: 's', targetResourceId: 't', owner: 'user', revision: 1, createdAt: now, updatedAt: now, purpose: 'reference', note: '保留', sketchAnnotationRef: { artifactId: 'sketch', version: 1 } }];
  await assert.rejects(f.c.updateResourceRelation('intent', 'contains'), /意图连线/);
  assert.equal(f.requests.length, 0);
});

test('6.9 a sketch keeps its region in words; a blank sketch from the canvas menu is placed in view', async t => {
  assert.deepEqual(sketchImageBox({ width: 400, height: 200 }, 0), { x: 0, y: 100, width: 1200, height: 600 });
  assert.deepEqual(sketchImageBox({ width: 400, height: 200 }, 90), { x: 400, y: 0, width: 400, height: 800 });
  assert.deepEqual(sketchBackdrop({ availability: 'available', mediaType: 'application/pdf', kind: 'pdf' }, 'blob:page-2'), { page: 'blob:page-2' });
  assert.equal(sketchBackdrop({ availability: 'available', mediaType: 'application/pdf', kind: 'pdf' }, undefined), undefined);
  assert.equal(sketchBackdrop({ availability: 'available', mediaType: 'image/png', kind: 'image' }, undefined), 'file');
  const region = { x: .1, y: .25, width: .5, height: .2 };
  assert.equal(sketchRegionText(region), '草图区域：左 10%，上 25%，宽 50%，高 20%（相对卡片所示画面）');
  assert.equal(withSketchRegion('沿此线开窗\n草图区域：左 1%，上 1%，宽 1%，高 1%（相对卡片所示画面）', region), `沿此线开窗\n${sketchRegionText(region)}`);
  assert.equal(withSketchRegion(`说明\n${sketchRegionText(region)}`, undefined), '说明');
  // On a picture, 画笔 draws straight onto the card; the sketch pad is for drawing without one, from the canvas menu.
  const f = fixture(t);
  f.openCanvasMenu(); f.item('空白草图…').action(); f.render();
  const pad = () => find(f.tree, node => typeof node.type === 'function' && node.type.name === 'SketchPad')[0]!.props;
  assert.equal(pad().title, '空白草图'); assert.equal(pad().background, undefined);
  f.c.stageSketch = async () => { f.c.state.artifacts.push(artifact('sketch')); return { artifactId: 'sketch', version: 1 }; };
  await pad().save(new Blob(['png']), { region }); f.render();
  const toast = () => find(f.tree, node => node.props.className === 'design-toast')[0]?.props.children;
  assert.equal(toast(), '草图已放到画布');
  assert.ok(f.area.placements.some(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === 'sketch'));
});

test('6.10 keyboard zoom saves the viewport; F only focuses visible selections and does not save it', async t => {
  assert.deepEqual(resolveCanvasShortcut({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }, false), { kind: 'zoom-in' });
  assert.deepEqual(resolveCanvasShortcut({ key: '_', code: 'Minus', metaKey: true, shiftKey: true }, false), { kind: 'zoom-out' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }, false), { kind: 'redo' });
  const seen: unknown[] = []; let moved = false;
  await moveView(async () => { moved = true; }, { getViewport: () => ({ x: 1, y: 2, zoom: 3 }) }, { viewportChanged: viewport => seen.push(viewport) });
  assert.equal(moved, true); assert.deepEqual(seen, [{ x: 1, y: 2, zoom: 3 }]);
  const f = fixture(t);
  await f.c.edit('a', area => ({ ...area, placements: area.placements.map(value => value.placementId === 'group' ? { ...value, collapsed: true } : value) })); f.render();
  const fits: any[] = [];
  find(f.tree, node => typeof node.type === 'function' && node.type.name === 'FlowBridge')[0]!.props.flowRef.current = { fitView: async (options: unknown) => { fits.push(options); return true; }, getViewport: () => ({ x: 7, y: 8, zoom: .9 }) };
  f.flow().props.onNodeClick(event(), f.node('member-1')); f.render();
  const handlers = () => find(f.tree, node => typeof node.type === 'function' && node.type.name === 'CanvasKeyboardController')[0]!.props.handlers;
  assert.equal(handlers().focus(), false, 'a hidden member is not a keyboard target');
  await f.flush();
  assert.equal(f.area.placements.find(value => value.placementId === 'group')!.collapsed, true);
  assert.equal(fits.length, 0);
  f.flow().props.onNodeClick(event(), f.node('image')); f.render();
  assert.notEqual(handlers().focus(), false); await f.flush(); await f.flush();
  assert.equal(fits.length, 1); assert.equal(fits[0].minZoom, .85, 'F still focuses a visible card');
  assert.notDeepEqual(f.area.viewport, { x: 7, y: 8, zoom: .9 }, 'F, like 聚焦 and search, adds no viewport save');
  handlers().viewportChanged({ x: 1, y: 1, zoom: 2 }); await f.flush();
  assert.deepEqual(f.area.viewport, { x: 1, y: 1, zoom: 2 }, 'keyboard zoom saves like the buttons');
});

test('7.1 paging a referenced PDF and editing a referenced note submit what the cards show', async t => {
  const draft = { intent: '', references: [{ cardId: 'n', artifactRef: { artifactId: 'note-1', version: 1 }, pageId: 'page-1', position: { x: 0, y: 0 }, width: 1, height: 1, rotation: 0 as const }] };
  assert.deepEqual(retargetDraftReference(draft, 'other', { artifactId: 'x', version: 1 }, 'page-1'), draft, 'an unreferenced card changes nothing');
  const f = fixture(t, [card('pdf', { kind: 'artifact', resourceId: 'doc', version: 1, pageId: 'page-1' }), card('note', { kind: 'artifact', resourceId: 'note-1', version: 1, pageId: 'page-1' })]);
  f.c.state.artifacts.push(artifact('note-1', { name: '便签.md', kind: 'file', mediaType: 'text/vnd.aimo.note+markdown' }));
  await f.c.reference('pdf', 'a'); await f.c.reference('note', 'a');
  await f.c.setPlacementPage('pdf', 2, 'a'); await f.c.rotatePlacement('pdf', 'a');
  await f.c.edit('a', area => placeNoteVersion(area, 'note', { artifactId: 'note-2', version: 1 }));
  assert.deepEqual(f.area.draft.references.map(value => [value.cardId, value.artifactRef.artifactId, value.pageId]), [['pdf', 'doc', 'page-2'], ['note', 'note-2', 'page-1']]);
  assert.equal(f.area.draft.references[0]!.rotation, 0, 'rotation stays presentation only');
  let submitted: any;
  f.handlers.set('getWorkingSet', () => ({ conversationId: 'c', revision: 1, entries: [], routingMode: 'auto', updatedAt: now }));
  f.handlers.set('submitCanvasVisualAction', body => { submitted = body; throw new Error('stop after capture'); });
  await f.c.submit('按所示内容修改').catch(() => undefined);
  assert.ok(submitted, 'the run was submitted');
  assert.deepEqual(submitted.intent.selectionRefs.map((value: any) => [value.artifactRef.artifactId, value.pageId]), [['doc', 'page-2'], ['note-2', 'page-1']]);
  assert.deepEqual(submitted.intent.inputArtifactRefs, [{ artifactId: 'doc', version: 1 }, { artifactId: 'note-2', version: 1 }]);
});


test('folder authorization mounts outside the log before the first task without delivery settings', t => {
  const f = fixture(t);
  for (const recovery of [undefined, { intent: 'Pending task', phase: 'register' }]) {
    t.mock.method(f.c, 'pendingRowSubmission', () => recovery);
    const tree = hooks(() => TaskPanel({ controller: f.c, area: f.area, runs: [] })).render();
    assert.equal(find(tree, node => typeof node.type === 'function' && node.type.name === 'TaskDeliverySettings').length, 0);
    for (const name of ['AgentExecutionScope']) {
      const matches = find(tree, node => typeof node.type === 'function' && node.type.name === name);
      assert.equal(matches.length, 1, `${name} must exist before a task is admitted`);
      for (const log of find(tree, node => node.type === 'details' && node.props.className === 'design-task-counts')) {
        assert.equal(find(log, node => typeof node.type === 'function' && node.type.name === name).length, 0, `${name} must not hide inside the collapsed log`);
      }
    }
    t.mock.restoreAll();
  }
});
