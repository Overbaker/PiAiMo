// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import React, { Children, createElement as h, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, ConversationWorkingSet, DesignResource, Device, TargetAddress, TargetList, WorkingSetUpdate } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { TaskScope } from '../src/design-canvas/task-scope.js';
import { targetKey } from '../src/target-presentation.js';

// As in annotation-overlay.test.ts: exercise real handlers without a DOM or effects that poll devices.
function hooks(render: () => ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  assert.ok(internals && 'H' in internals);
  const slots: any[] = []; let cursor = 0;
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect() { cursor++; },
    useMemo(factory: () => unknown) { cursor++; return factory(); },
  };
  return { render() { cursor = 0; const previous = internals.H; try { internals.H = dispatcher; return render(); } finally { internals.H = previous; } } };
}
type Element = ReactElement<any>;
const find = (tree: ReactNode, predicate: (node: Element) => boolean): Element[] => Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as Element) ? [child as Element] : []), ...find((child.props as any).children, predicate)]);
const one = (tree: ReactNode, predicate: (node: Element) => boolean): Element => { const nodes = find(tree, predicate); assert.equal(nodes.length, 1); return nodes[0]!; };
const button = (tree: ReactNode, label: string) => one(tree, node => node.type === 'button' && node.props.children === label);
const row = (tree: ReactNode) => one(tree, node => node.type === 'article' && node.props.className?.includes('design-scope-entry'));
const menuItems = (view: ReturnType<typeof hooks>) => {
  row(view.render()).props.onContextMenu({ preventDefault() {}, clientX: 0, clientY: 0 });
  const menu = one(view.render(), node => typeof node.type === 'function' && node.type.name === 'ContextMenu');
  return menu.props.state.groups.flatMap((group: any) => group.items) as any[];
};
const rolePicker = (view: ReturnType<typeof hooks>) => {
  const items = menuItems(view).filter(item => ['read', 'edit', 'output'].includes(item.id));
  return { props: { value: items.find(item => item.checked)?.id, disabled: items.every(item => item.disabled), onChange: (event: any) => items.find(item => item.id === event.target.value).action() } };
};
const textOf = (tree: ReactNode): string => Children.toArray(tree).map(child => !isValidElement(child) ? String(child) : textOf((child.props as any).children)).join('');

const hostId = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const target = (kind: 'Rhino' | 'Grasshopper' = 'Rhino'): TargetAddress => ({ kind: 'host_selector', deviceId: 'device', hostInstanceId: hostId, targetKind: kind, scope: kind === 'Rhino' ? 'RhinoDocument' : 'GhDocument', documentId });
const area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 1, boardRevision: 1, title: 'Scope', workflowRefs: [], discussionRefs: ['discussion'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-10-14T00:00:00Z', updatedAt: '2026-10-14T00:00:00Z' };
function fixture({ role = 'read', connection = 'online', saved = true, revision = 4, kind = 'Rhino', extra = 0, activeRun = false, empty = false }: { role?: 'read' | 'edit' | 'output'; connection?: Device['connectionState']; saved?: boolean; revision?: number; kind?: 'Rhino' | 'Grasshopper'; extra?: number; activeRun?: boolean; empty?: boolean } = {}) {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token' } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  const address = target(kind), timestamp = new Date().toISOString();
  const device: Device = { deviceId: 'device', displayName: 'Lab', connectionState: connection, connectorVersion: '1', observedAt: timestamp, ownerPrincipalId: 'owner' };
  const list: TargetList = { deviceId: 'device', observedAt: timestamp, completeness: 'complete', targets: [{ target: address, displayName: kind === 'Rhino' ? 'B.3dm' : 'B.gh', availability: 'Ready', observation: { state: 'available', observedAt: timestamp }, ...(saved ? { filePath: kind === 'Rhino' ? 'D:\\Models\\B.3dm' : 'D:\\Models\\B.gh' } : {}), modified: false }] };
  let scope: ConversationWorkingSet = { conversationId: 'discussion', revision, routingMode: 'auto', deliveryMode: 'rhino_geometry', updatedAt: timestamp, entries: empty ? [] : [
    { entryId: 'document', target: address, role, label: 'B', provenance: 'user', ...(kind === 'Grasshopper' ? { outputTarget: target('Rhino') } : {}) },
    ...Array.from({ length: extra }, (_, i) => ({ entryId: `ref-${i}`, artifactRef: { artifactId: `artifact-${i}`, version: 1 }, role: 'reference' as const, label: `Reference ${i}` })),
  ] };
  controller.state.areas = [structuredClone(area)]; controller.state.activeAreaId = 'area'; controller.state.devices = [device]; controller.state.targetLists = [list];
  controller.acceptScope('area', scope);
  const writes: Array<{ conversationId: string; body: WorkingSetUpdate }> = [];
  let reject: ApiFailure | undefined;
  api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }) => {
    if (operation === 'listDevices') return { devices: [device] } as T;
    if (operation === 'listTargets') return list as T;
    if (operation === 'getWorkingSet') { assert.equal(options?.params?.id, 'discussion'); return structuredClone(scope) as T; }
    assert.equal(operation, 'updateWorkingSet');
    const body = assertContract<WorkingSetUpdate>('WorkingSetUpdate', options?.body);
    writes.push({ conversationId: options!.params!.id!, body: structuredClone(body) });
    if (reject) throw reject;
    assert.equal(body.expectedRevision, scope.revision);
    scope = { ...scope, ...body, revision: scope.revision + 1 };
    return structuredClone(scope) as T;
  };
  const view = hooks(() => TaskScope({ controller, areaId: 'area', activeRun, openRequest: 1 }));
  return { controller, address, device, list, view, writes, scope: () => structuredClone(scope), conflict(code: string) { scope.revision += 2; reject = new ApiFailure(code === 'working_set_duplicate' ? 400 : 409, { code, category: 'conflict', message: code, retryPolicy: 'never', traceId: 'test' }); }, resolve() { reject = undefined; } };
}

test('P8 read → edit → output → read preserves entries and target identity, with increasing expectedRevision', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 8 }), fc.constantFrom('Rhino' as const, 'Grasshopper' as const), async (revision, extra, kind) => {
    const f = fixture({ revision, extra, kind });
    try {
      const before = f.scope();
      for (const role of ['edit', 'output', 'read']) {
        await rolePicker(f.view).props.onChange({ target: { value: role } });
        const write = f.writes.at(-1)!;
        assert.equal(write.conversationId, 'discussion');
        assert.equal(write.body.entries.length, before.entries.length);
        assert.equal(targetKey(write.body.entries[0]!.target!), targetKey(f.address));
        assert.equal(write.body.entries[0]!.entryId, 'document');
        assert.equal(write.body.entries[0]!.role, role);
        assert.equal(write.body.deliveryMode, before.deliveryMode);
        assert.deepEqual(write.body.entries[0]!.outputTarget, before.entries[0]!.outputTarget);
        assert.deepEqual(write.body.entries.slice(1), before.entries.slice(1));
        assert.match(row(f.view.render()).props.className, new RegExp(`is-${role}`));
      }
      assert.deepEqual(f.writes.map(value => value.body.expectedRevision), [revision, revision + 1, revision + 2]);
      assert.equal(f.scope().revision, revision + 3);
    } finally { f.controller.dispose(); }
  }), { seed: 20261014, numRuns: 40 });
});

for (const scenario of [
  { name: 'read', setup: { role: 'read' as const }, guidance: '只读取几何与图层，不改动原文件', badge: '已同步' },
  { name: 'edit', setup: { role: 'edit' as const }, guidance: '模型可修改所选对象、图层与参数', badge: '已同步' },
  { name: 'output', setup: { role: 'output' as const }, guidance: '新生成的几何将保存到此文件', badge: '已同步' },
  { name: 'offline', setup: { connection: 'offline' as const, role: 'edit' as const }, guidance: '设备离线；选择保留，重连后恢复', badge: '设备离线' },
  { name: 'unsaved', setup: { saved: false, role: 'output' as const }, guidance: '先在宿主保存，再登记路径', badge: '尚未保存为文件' },
  { name: 'revoked', setup: { connection: 'revoked' as const }, guidance: '在设备面板重新配对', badge: '权限已撤销' },
]) test(`${scenario.name} maps to its one-line guidance and document status`, () => {
  const f = fixture(scenario.setup);
  try {
    const tree = f.view.render(), entry = row(tree);
    assert.equal(textOf(one(entry, node => node.props.className === 'design-scope-guidance')), scenario.guidance);
    assert.equal(textOf(one(entry, node => node.props.className?.startsWith('design-scope-badge'))), scenario.badge);
    assert.match(textOf(entry), /B\.3dm/); assert.doesNotMatch(textOf(entry), /11111111\/22222222/);
    if (scenario.name === 'offline' || scenario.name === 'revoked') {
      assert.equal(rolePicker(f.view).props.disabled, true);
      assert.equal(menuItems(f.view).find(item => item.id === 'remove').disabled, false);
      assert.ok(menuItems(f.view).find(item => item.id === 'place'));
    }
    assert.equal(f.writes.length, 0, 'rendering never expands task permissions');
  } finally { f.controller.dispose(); }
});

for (const code of ['working_set_stale', 'working_set_duplicate']) test(`${code} keeps the pending role across refresh and retries against the latest revision`, async () => {
  const f = fixture({ extra: 2 });
  try {
    f.conflict(code);
    await rolePicker(f.view).props.onChange({ target: { value: 'edit' } });
    let tree = f.view.render();
    assert.match(textOf(tree), /你的选择仍保留，请核对后重试/);
    assert.equal(rolePicker(f.view).props.value, 'edit');
    assert.equal(f.scope().entries[0]!.role, 'read', 'failed changes are not accepted as scope');
    assert.equal(f.controller.scopeFor('area')!.entries[0]!.role, 'read');
    f.controller.acceptScope('area', f.scope());
    tree = f.view.render();
    assert.equal(rolePicker(f.view).props.value, 'edit');
    assert.match(textOf(tree), /你的选择仍保留，请核对后重试/);
    assert.ok(button(tree, '重试保存'));
    f.resolve();
    await button(tree, '重试保存').props.onClick();
    tree = f.view.render();
    assert.deepEqual(f.writes.map(value => value.body.expectedRevision), [4, 6]);
    assert.equal(f.scope().entries[0]!.role, 'edit');
    assert.equal(f.scope().entries.length, 3);
    assert.equal(find(tree, node => node.props.className === 'design-scope-pending').length, 0);
    assert.equal(find(tree, node => node.props.className === 'design-scope-status is-saved').length, 0);
  } finally { f.controller.dispose(); }
});

test('candidate pool starts collapsed, empty state has a primary add action, and adding defaults to read', async () => {
  const f = fixture({ empty: true });
  try {
    const closed = hooks(() => TaskScope({ controller: f.controller, areaId: 'area', activeRun: false }));
    let tree = closed.render();
    assert.match(textOf(tree), /尚未关联 Rhino 或 Grasshopper 实时文档/);
    assert.equal(find(tree, node => node.type === 'button' && node.props.children === '加入为只读').length, 0);
    const add = button(tree, '添加文件');
    assert.doesNotMatch(add.props.className, /is-primary/, 'adding a file is a secondary (outline) action (D16 5)'); assert.equal(add.props['aria-expanded'], false);
    add.props.onClick(); tree = closed.render();
    await one(tree, node => node.props.className === 'design-scope-candidate').props.onClick();
    assert.equal(f.writes[0]!.body.entries.length, 1);
    assert.equal(f.writes[0]!.body.entries[0]!.role, 'read');
    assert.equal(targetKey(f.writes[0]!.body.entries[0]!.target!), targetKey(f.address));
  } finally { f.controller.dispose(); }
});

test('removing a document keeps other scope entries and active-run copy explains later dispatches', async () => {
  const f = fixture({ extra: 2, activeRun: true });
  try {
    const references = f.scope().entries.slice(1);
    await menuItems(f.view).find(item => item.id === 'remove').action();
    assert.deepEqual(f.writes[0]!.body.entries, references);
    assert.equal(find(f.view.render(), node => node.props.className === 'design-scope-status is-saved').length, 0);
  } finally { f.controller.dispose(); }
});

test('document status projections reuse closed, reattach-ready, modified and unknown vocabulary', () => {
  for (const [state, label] of [['closed', '文档已关闭'], ['reattach_ready', '原路径已重新打开，可继续'], ['modified', '有未保存修改'], ['unknown', '状态未知']] as const) {
    const f = fixture();
    try {
      f.controller.state.resources = [{ resourceId: 'resource', liveDocument: { deviceId: 'device', hostInstanceId: hostId, documentId, targetKind: 'Rhino' }, documentStatus: { state } } as DesignResource];
      const html = renderToStaticMarkup(h(TaskScope, { controller: f.controller, areaId: 'area', activeRun: false }));
      assert.ok(html.includes(label));
    } finally { f.controller.dispose(); }
  }
});

test('candidate hover menu places without joining; the ordinary candidate action still defaults to read', async () => {
  const f = fixture({ empty: true }), placements: any[] = [];
  f.controller.addDocument = async (...args) => { placements.push(args); };
  try {
    let tree = f.view.render(); const candidate = one(tree, node => node.props.className === 'design-scope-candidate-row');
    const trigger = one(candidate, node => node.props.className === 'design-scope-more');
    assert.equal(trigger.props['aria-label'], '文件操作');
    trigger.props.onClick({ currentTarget: { getBoundingClientRect: () => ({ right: 31, bottom: 42 }) } });
    tree = f.view.render(); const menu = one(tree, node => typeof node.type === 'function' && node.type.name === 'ContextMenu');
    assert.deepEqual(menu.props.state.groups[0].items.map((item: any) => item.label), ['放到画布（不加入）']);
    assert.deepEqual([menu.props.state.x, menu.props.state.y], [31, 42]);
    await menu.props.state.groups[0].items[0].action();
    assert.deepEqual(placements[0], [f.address, 'B.3dm · Lab · 11111111/22222222', 'area']);
    assert.equal(f.writes.length, 0); assert.equal(f.scope().entries.length, 0);
    await one(tree, node => node.props.className === 'design-scope-candidate').props.onClick();
    assert.equal(f.writes[0]!.body.entries[0]!.role, 'read');
  } finally { f.controller.dispose(); }
});
