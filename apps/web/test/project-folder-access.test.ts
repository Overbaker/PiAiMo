// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentExecutionContext, AuthSession, FolderAuthorizationRequest, LocalAgentInventory, ProjectFolderBinding, ProjectFolderList, ScopedMcpServer } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { ProjectFolderAccess, folderKey } from '../src/design-canvas/project-folder-access.js';
import { projectFolderAccessMessages } from '../src/design-canvas/project-folder-access.text.js';

const folder = (workspaceId = 'folder-a', deviceId = 'computer-a'): ProjectFolderBinding => ({ workspaceId, deviceId, projectId: 'project-a', principalId: 'owner', grantRevision: 1, readOnly: true, label: 'Design', enabled: true, availability: 'available', authorizationId: 'auth-a', state: 'authorized' });
function fixture(saved?: AgentExecutionContext) {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  let list: ProjectFolderList = { projectId: 'project-a', principalId: 'owner', revision: 0, folders: [], devices: [{ deviceId: 'computer-a', displayName: 'Office', connectionState: 'online', supportsProjectFolderAuthorization: true }], requests: [] };
  const calls: Array<{ name: string; options: any }> = [];
  const servers: ScopedMcpServer[] = [{ serverId: 'cloud', name: 'Cloud', location: 'cloud', revision: 1, enabled: true, status: 'connected' }, { serverId: 'local', name: 'Local', location: 'connector', deviceId: 'computer-a', revision: 1, enabled: true, status: 'connected' }];
  let failure: ApiFailure | undefined, waiting: Promise<unknown> | undefined;
  api.request = async <T>(name: any, options: any): Promise<T> => {
    calls.push({ name, options: structuredClone(options) });
    assert.equal(options.params.id, 'project-a');
    if (name === 'listProjectFolders') return structuredClone(list) as T;
    if (name === 'getAgentWorkspaces') return {
      deviceId: options.query.deviceId,
      runtime: { available: true, sandbox: 'srt-windows', protocolVersion: 2, mode: 'tool-executor', operations: ['read', 'write', 'edit', 'powershell', 'bash'] },
      workspaces: list.folders.filter(value => value.deviceId === options.query.deviceId).map(value => ({ workspaceId: value.workspaceId, deviceId: value.deviceId, label: value.label, revision: value.grantRevision, readOnly: value.readOnly, enabled: value.enabled, availability: value.availability })),
      servers: [],
    } as T;
    if (name === 'listScopedMcpServers') return { servers: servers.filter(server => server.location === 'cloud' || options.query?.workspaceId) } as T;
    if (failure) throw failure;
    if (waiting) return await waiting as T;
    if (name === 'createProjectFolderAuthorization') {
      const request: FolderAuthorizationRequest = { authorizationId: options.body.requestId, projectId: 'project-a', principalId: 'owner', projectName: 'A', deviceId: options.body.deviceId, readOnly: options.body.readOnly, connectionEpoch: 'epoch', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(), status: 'awaiting_local_confirmation' };
      list.requests = [request]; return structuredClone(request) as T;
    }
    if (name === 'cancelProjectFolderAuthorization') { list.requests[0]!.status = 'cancelled'; return structuredClone(list.requests[0]) as T; }
    if (name === 'setProjectDefaultFolder') { assert.equal(options.body.expectedRevision, list.revision); list = { ...list, revision: list.revision + 1, defaultWorkspaceId: options.body.workspaceId ?? undefined }; return structuredClone(list) as T; }
    if (name === 'revokeProjectFolder') { assert.equal(options.body.expectedRevision, list.revision); list.folders = list.folders.map(value => value.workspaceId === options.params.workspaceId ? { ...value, state: 'revoking', enabled: false } : value); return structuredClone(list) as T; }
    throw new Error(`Unexpected ${name}`);
  };
  const persisted: AgentExecutionContext[] = [];
  const model = new ProjectFolderAccess(api, 'project-a', saved, async context => { persisted.push(context); });
  return { model, persisted, api, calls, servers, list: () => list, fail: (value?: ApiFailure) => { failure = value; }, wait: (value: Promise<unknown>) => { waiting = value; } };
}

test('folder authorization is read-only by request and waits for binding, without consulting runtime availability', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true);
  assert.equal(f.model.state.request?.status, 'awaiting_local_confirmation');
  assert.equal(f.model.selectedFolder, undefined);
  assert.equal(f.calls.some(call => call.name === 'getAgentWorkspaces'), false);
  f.list().requests[0]!.status = 'confirmed_pending_binding'; await f.model.load(); assert.equal(f.model.selectedFolder, undefined);
  f.list().requests[0] = { ...f.list().requests[0]!, status: 'authorized', workspace: folder() }; f.list().folders = [folder()];
  await f.model.load(); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.model.context.location, 'connector'); assert.equal(f.model.canSave, true);
  assert.equal(f.calls.find(call => call.name === 'createProjectFolderAuthorization')!.options.body.readOnly, true);
  let saved: unknown; await f.model.save(async context => { saved = context; });
  assert.deepEqual(saved, { location: 'connector', deviceId: 'computer-a', workspaceId: 'folder-a', grantRevision: 1, mcpServerIds: [] });
});

test('default selection only initializes an absent draft, never replaces explicit no-folder or an existing choice', async () => {
  const absent = fixture(), explicit = fixture({ location: 'cloud', mcpServerIds: ['cloud'] });
  for (const f of [absent, explicit]) { f.list().folders = [folder(), folder('other')]; f.list().defaultWorkspaceId = 'folder-a'; await f.model.load(); }
  assert.equal(absent.model.selectedFolder?.workspaceId, 'folder-a'); assert.equal(explicit.model.state.selected, '');
  absent.list().defaultWorkspaceId = 'other'; await absent.model.load(); assert.equal(absent.model.selectedFolder?.workspaceId, 'folder-a');
  absent.model.select('', false); await absent.model.load(); assert.equal(absent.model.state.selected, '');
});

test('refresh restores the same pending receipt and cancellation does not create another native prompt', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true);
  const restored = new ProjectFolderAccess(f.api, 'project-a'); await restored.load();
  assert.equal(restored.state.request?.authorizationId, f.model.state.request?.authorizationId);
  await restored.cancel(); assert.equal(restored.state.request?.status, 'cancelled');
  assert.equal(f.calls.filter(call => call.name === 'createProjectFolderAuthorization').length, 1);
});

test('uncertain create retries the same identity and double clicks cannot create concurrent requests', async () => {
  const f = fixture(); await f.model.load();
  f.fail(new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'lost', retryPolicy: 'retry_same_request', traceId: 'test' }));
  await f.model.create('computer-a', true); f.fail();
  await Promise.all([f.model.retry(), f.model.retry()]);
  const creates = f.calls.filter(call => call.name === 'createProjectFolderAuthorization'); assert.equal(creates.length, 2); assert.deepEqual(creates[0]!.options.body, creates[1]!.options.body);
});

test('project change disposes late receipt; a changed task selection also wins over the pending receipt', async () => {
  const f = fixture(); await f.model.load(); let resolve!: (value: unknown) => void;
  f.wait(new Promise(value => { resolve = value; })); const action = f.model.create('computer-a', true); f.model.dispose();
  resolve({ authorizationId: 'late', projectId: 'project-a', principalId: 'owner', status: 'authorized', workspace: folder() }); await action; assert.equal(f.model.selectedFolder, undefined);
  const second = fixture(); await second.model.load(); await second.model.create('computer-a', true); second.model.select(folderKey('computer-b', 'different'), false);
  second.list().folders = [folder()]; second.list().requests[0] = { ...second.list().requests[0]!, status: 'authorized', workspace: folder() };
  await second.model.load(); assert.equal(second.model.state.selected, folderKey('computer-b', 'different'));
});

test('explicitly choosing no folder while confirmation is pending wins even if its value is unchanged', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true); f.model.select('', false);
  f.list().folders = [folder()]; f.list().requests[0] = { ...f.list().requests[0]!, status: 'authorized', workspace: folder() };
  await f.model.load(); assert.equal(f.model.state.selected, '');
});

test('folder changes retain valid cloud MCP, drop local MCP and send exact grant identity for revalidation', async () => {
  const f = fixture({ location: 'connector', deviceId: 'computer-a', workspaceId: 'folder-a', grantRevision: 1, mcpServerIds: ['cloud', 'local'] }); f.list().folders = [folder(), folder('folder-b')];
  await f.model.load(); f.model.select(folderKey('computer-a', 'folder-b'), false); await f.model.load();
  assert.deepEqual(f.model.state.serverIds, ['cloud']);
  assert.deepEqual(f.calls.filter(call => call.name === 'listScopedMcpServers').at(-1)!.options.query, { deviceId: 'computer-a', workspaceId: 'folder-b' });
  f.model.select('', false); await f.model.load(); assert.deepEqual(f.model.state.serverIds, ['cloud']); assert.equal(f.model.state.servers.some(server => server.location === 'connector'), false);
});

test('CAS conflicts refresh project revision while preserving choice; replacement does not revoke and offline revocation remains pending', async () => {
  const f = fixture(); f.list().folders = [folder(), folder('other')]; await f.model.load(); f.model.select(folderKey('computer-a', 'other'), false);
  f.list().revision = 2; f.fail(new ApiFailure(409, { code: 'project_folder_revision_conflict', category: 'conflict', message: 'conflict', retryPolicy: 'reconcile_first', traceId: 'test' }));
  await f.model.setDefault(); assert.match(f.model.state.error, /其他页面/); assert.equal(f.model.selectedFolder?.workspaceId, 'other');
  f.fail(); await f.model.setDefault(); assert.equal(f.model.state.list?.defaultWorkspaceId, 'other'); assert.equal(f.calls.some(call => call.name === 'revokeProjectFolder'), false);
  await f.model.revoke(); assert.equal(f.model.selectedFolder?.state, 'revoking'); assert.equal(f.model.canSave, false);
});

test('same labels on different devices do not conflate grants; revoked or stale project data cannot save', async () => {
  const f = fixture(); f.list().folders = [folder(), folder('folder-b', 'computer-b')]; await f.model.load();
  f.model.select(folderKey('computer-b', 'folder-b'), false); assert.equal(f.model.canSave, false);
  f.list().devices.push({ ...f.list().devices[0]!, deviceId: 'computer-b' }); await f.model.load(); assert.equal(f.model.canSave, true);
  f.list().folders[1]!.state = 'revoked'; await f.model.load(); assert.equal(f.model.canSave, false);
  f.list().projectId = 'project-b'; await f.model.load(); assert.ok(f.model.state.error); assert.equal(f.model.canSave, false);
});

test('English folder copy has no Chinese interface text and includes actionable interactive-session recovery', () => {
  for (const value of Object.values(projectFolderAccessMessages.en)) assert.doesNotMatch(typeof value === 'function' ? value('Office') : value, /\p{Script=Han}/u);
  assert.match(projectFolderAccessMessages.en.noSession, /Sign in/);
});

// Drive the real React element handlers with the same hook dispatcher pattern used by TaskScope tests.
import React, { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { AgentExecutionScope } from '../src/design-canvas/agent-execution-scope.js';
import type { DesignCanvasController } from '../src/design-canvas/controller.js';
function component(f: ReturnType<typeof fixture>) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0; let session!: ProjectFolderAccess;
  const state = { projectId: 'project-a', areas: [{ areaId: 'area', draft: {} }] };
  const edits: any[] = [];
  const controller = { api: f.api, subscribe: () => () => {}, snapshot: () => state, edit: async (_: string, update: any) => { edits.push(update(state.areas[0])); } } as unknown as DesignCanvasController;
  const dispatcher = {
    useSyncExternalStore(_: unknown, snapshot: () => unknown) { cursor++; return snapshot(); },
    useMemo(factory: () => any) { const index = cursor++; if (!(index in slots)) { slots[index] = factory(); if (slots[index] instanceof ProjectFolderAccess) session = slots[index]; } return slots[index]; },
    useState(initial: unknown) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (next: any) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef(initial: unknown) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useEffect() { cursor++; },
  };
  return { session: () => session, edits, render() { cursor = 0; const previous = internals.H; try { internals.H = dispatcher; return AgentExecutionScope({ controller, areaId: 'area' }); } finally { internals.H = previous; } } };
}
const elements = (tree: ReactNode, predicate: (value: ReactElement<any>) => boolean): ReactElement<any>[] => Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child) ? [child] : []), ...elements((child.props as any).children, predicate)]);
const click = (tree: ReactNode, name: string) => { const buttons = elements(tree, value => value.type === 'button' && value.props.children === name); assert.equal(buttons.length, 1); assert.equal(!!buttons[0]!.props.disabled, false); return buttons[0]!.props.onClick(); };
const select = (tree: ReactNode, name: string) => { const nodes = elements(tree, value => value.type === 'select' && value.props['aria-label'] === name); assert.equal(nodes.length, 1); return nodes[0]!; };
const textOf = (tree: ReactNode): string => Children.toArray(tree).map(child => isValidElement(child) ? textOf((child.props as any).children) : String(child)).join(' ');

test('component one-click Add folder defaults read-only, opens the window on that computer, keeps TaskScope guidance and saves an exact folder', async () => {
  const f = fixture(), view = component(f); view.render(); await view.session().load();
  assert.equal(select(view.render(), '文件夹权限').props.value, 'read');
  assert.equal(elements(view.render(), node => node.type === 'input' && node.props.type === 'text').length, 0);
  click(view.render(), '添加文件夹'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.find(call => call.name === 'createProjectFolderAuthorization')!.options.body.readOnly, true);
  assert.match(textOf(view.render()), /已在「Office」上打开授权窗口/); assert.match(textOf(view.render()), /单个文件可在下方添加并授权/);
  assert.doesNotMatch(textOf(view.render()), /Launcher|执行环境|短任务|长任务/);
  f.list().folders = [folder()]; f.list().requests[0] = { ...f.list().requests[0]!, status: 'authorized', workspace: folder() }; await view.session().load();
  // The authorized folder is saved to the task without clicking Save; Save stays available for later changes.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.edits.length, 1); assert.equal(view.edits[0]!.draft.executionContext.workspaceId, 'folder-a');
  click(view.render(), '保存授权'); await new Promise(resolve => setImmediate(resolve)); assert.equal(view.edits.length, 2);
  click(view.render(), '撤销授权'); assert.match(textOf(view.render()), /运行中任务将停止/);
  click(view.render(), '保留授权'); assert.equal(f.calls.some(call => call.name === 'revokeProjectFolder'), false);
});

test('component asks which computer only for multiple capable devices; cancel, old Connector and no-computer states are actionable', async () => {
  const f = fixture(); f.list().devices.push({ ...f.list().devices[0]!, deviceId: 'computer-b', displayName: 'Home' });
  const view = component(f); view.render(); await view.session().load();
  assert.equal(elements(view.render(), node => node.type === 'button' && node.props.children === '添加文件夹')[0]!.props.disabled, true);
  select(view.render(), '选择电脑').props.onChange({ target: { value: 'computer-b' } });
  select(view.render(), '文件夹权限').props.onChange({ target: { value: 'write' } }); click(view.render(), '添加文件夹'); await new Promise(resolve => setImmediate(resolve));
  const create = f.calls.find(call => call.name === 'createProjectFolderAuthorization')!;
  assert.equal(create.options.body.deviceId, 'computer-b'); assert.equal(create.options.body.readOnly, false);
  click(view.render(), '取消请求'); await new Promise(resolve => setImmediate(resolve)); assert.match(textOf(view.render()), /已取消文件夹选择/);
  f.list().devices = [{ ...f.list().devices[0]!, supportsProjectFolderAuthorization: false }]; await view.session().load(); assert.match(textOf(view.render()), /更新 Connector/);
  f.list().devices = []; await view.session().load(); assert.match(textOf(view.render()), /请先连接一台电脑/);
});


test('typed path is an untrusted create hint only; blank browse omits it and cancellation permits a new candidate identity', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true, 'D:\\Designs\\Project A');
  const first = f.calls.find(call => call.name === 'createProjectFolderAuthorization')!.options.body;
  assert.equal(first.pathHint, 'D:\\Designs\\Project A');
  assert.equal('pathHint' in f.model.state.request!, false); assert.equal(f.model.state.list!.folders.length, 0);
  await f.model.cancel(); await f.model.create('computer-a', true, '');
  const second = f.calls.filter(call => call.name === 'createProjectFolderAuthorization').at(-1)!.options.body;
  assert.equal('pathHint' in second, false); assert.notEqual(first.requestId, second.requestId);
});

test('uncertain typed-path create locks candidate, survives polling and retries identical bytes; validation permits correction', async () => {
  const f = fixture(); await f.model.load();
  f.fail(new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'lost', retryPolicy: 'retry_same_request', traceId: 'test' }));
  await f.model.create('computer-a', true, 'D:\\Project'); assert.equal(f.model.hasUnsettledRequest, true);
  await f.model.load(); await f.model.create('computer-a', true, 'D:\\Other');
  assert.match(f.model.state.error, /先完成或取消/); assert.equal(f.calls.filter(call => call.name === 'createProjectFolderAuthorization').length, 1);
  f.fail(); await f.model.retry();
  const creates = f.calls.filter(call => call.name === 'createProjectFolderAuthorization'); assert.deepEqual(creates[0]!.options.body, creates[1]!.options.body);
  await f.model.cancel();
  f.fail(new ApiFailure(400, { code: 'invalid_path_hint', category: 'validation', message: 'invalid', retryPolicy: 'never', traceId: 'test' }));
  await f.model.create('computer-a', true, 'bad-path'); assert.equal(f.model.hasUnsettledRequest, false);
  const failed = f.calls.filter(call => call.name === 'createProjectFolderAuthorization').at(-1)!.options.body;
  f.fail(); await f.model.create('computer-a', true, 'D:\\Corrected');
  assert.notEqual(f.calls.filter(call => call.name === 'createProjectFolderAuthorization').at(-1)!.options.body.requestId, failed.requestId);
});

test('uncertain create keeps Add locked with explicit retry of the same request', async () => {
  const f = fixture(), view = component(f); view.render(); await view.session().load();
  const add = () => elements(view.render(), node => node.type === 'button' && node.props.children === '添加文件夹')[0]!;
  f.fail(new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'lost', retryPolicy: 'retry_same_request', traceId: 'test' }));
  click(view.render(), '添加文件夹'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(add().props.disabled, true); assert.equal(select(view.render(), '文件夹权限').props.disabled, true);
  await view.session().load(); assert.equal(view.session().state.error, ''); assert.match(textOf(view.render()), /请求结果尚未确认/);
  f.fail(); click(view.render(), '重试'); await new Promise(resolve => setImmediate(resolve));
  const creates = f.calls.filter(call => call.name === 'createProjectFolderAuthorization'); assert.deepEqual(creates[0]!.options.body, creates[1]!.options.body);
  assert.match(textOf(view.render()), /上打开授权窗口/);
  click(view.render(), '取消请求'); await new Promise(resolve => setImmediate(resolve)); assert.equal(add().props.disabled, false);
});

test('oversized path draft fails before creating any authorization request', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true, 'x'.repeat(4097));
  assert.match(f.model.state.error, /4096/); assert.equal(f.model.hasUnsettledRequest, false);
  assert.equal(f.calls.some(call => call.name === 'createProjectFolderAuthorization'), false);
});


test('native invalid or unsafe path receipt is explained and Add starts a new request identity', async () => {
  for (const reason of ['folder_path_hint_invalid', 'folder_path_hint_unsafe']) {
    const f = fixture(), view = component(f); view.render(); await view.session().load();
    click(view.render(), '添加文件夹'); await new Promise(resolve => setImmediate(resolve));
    const initial = f.calls.find(call => call.name === 'createProjectFolderAuthorization')!.options.body;
    f.list().requests[0] = { ...f.list().requests[0]!, status: 'unavailable', reason }; await view.session().load();
    assert.match(textOf(view.render()), /此路径不可用或不允许授权/);
    assert.doesNotMatch(textOf(view.render()), /请检查电脑连接后重试/);
    click(view.render(), '添加文件夹'); await new Promise(resolve => setImmediate(resolve));
    const next = f.calls.filter(call => call.name === 'createProjectFolderAuthorization').at(-1)!.options.body;
    assert.notEqual(next.requestId, initial.requestId); assert.equal('pathHint' in next, false);
  }
});

function capabilityView(runtime: Partial<LocalAgentInventory['runtime']> = {}, readOnly = false) {
  const f = fixture();
  f.list().folders = [{ ...folder(), readOnly }];
  f.list().defaultWorkspaceId = 'folder-a';
  const request = f.api.request.bind(f.api);
  f.api.request = async <T>(name: any, options: any): Promise<T> => {
    const result = await request<T>(name, options);
    if (name === 'getAgentWorkspaces') Object.assign((result as LocalAgentInventory).runtime, runtime);
    return result;
  };
  const view = component(f); view.render();
  return { f, view };
}

test('component explains missing Windows sandbox and failed self-test without blocking folder save', async () => {
  for (const [reason, expected] of [
    ['sandbox_not_installed', /Windows 沙箱未安装/],
    ['sandbox_selftest_failed:network_refused', /Windows 沙箱自检失败/],
  ] as const) {
    const { f, view } = capabilityView({ available: false, reason });
    await view.session().load();
    const rendered = textOf(view.render());
    assert.match(rendered, expected);
    assert.match(rendered, /管理员批准后重新安装 AiMoOutput/);
    assert.doesNotMatch(rendered, /network_refused|可用 读取/);
    assert.equal(view.session().canSave, true);
    assert.deepEqual(f.calls.find(call => call.name === 'getAgentWorkspaces')!.options, { params: { id: 'project-a' }, query: { deviceId: 'computer-a', workspaceId: 'folder-a' } });
  }
});

test('component lists verified Windows operations and omits missing bash', async () => {
  const { view } = capabilityView({ operations: ['read', 'write', 'edit', 'powershell'] });
  await view.session().load();
  assert.match(textOf(view.render()), /本地工具：Windows 沙箱 · 可用 读取 \/ 写入 \/ 编辑 \/ PowerShell/);
  assert.doesNotMatch(textOf(view.render()), /bash/);
});

test('component intersects operations with read-only grants, including inventory restrictions', async () => {
  for (const readOnly of [true, false]) {
    const { f, view } = capabilityView({ operations: ['read', 'write', 'edit', 'powershell', 'bash', 'mcp_list', 'mcp_call'] }, readOnly);
    if (!readOnly) {
      const request = f.api.request.bind(f.api);
      f.api.request = async <T>(name: any, options: any): Promise<T> => {
        const result = await request<T>(name, options);
        if (name === 'getAgentWorkspaces') (result as LocalAgentInventory).workspaces[0]!.readOnly = true;
        return result;
      };
    }
    await view.session().load();
    const status = elements(view.render(), node => node.type === 'p' && node.props.role === 'status').map(textOf).join(' ');
    assert.equal(status, '本地工具：Windows 沙箱 · 可用 读取 / 列出 MCP 工具');
  }
});

test('sandbox copy is actionable in both languages and Docker retains its legacy operations', async () => {
  for (const messages of Object.values(projectFolderAccessMessages)) {
    for (const reason of ['sandbox_not_installed', 'sandbox_profile_grant_present', 'sandbox_identity_mismatch', 'sandbox_selftest_failed:details']) {
      // Reinstalling cannot remove another program's profile grant (design D11); that case asks an administrator.
      assert.match(messages.runtimeUnavailable(reason, 'srt-windows'), reason === 'sandbox_profile_grant_present' ? /管理员|administrator/ : /AiMoOutput/);
      assert.doesNotMatch(messages.runtimeUnavailable(reason, 'srt-windows'), /sandbox_|details/);
    }
    assert.match(messages.runtimeUnavailable('sandbox_platform_unsupported', 'srt-windows'), /Windows/);
  }
  assert.equal(projectFolderAccessMessages.en.runtimeAvailable('srt-windows', ['read', 'powershell']), 'Local tools: Windows sandbox · Available Read / PowerShell');
  const { view } = capabilityView({ sandbox: 'docker', operations: undefined });
  await view.session().load();
  assert.match(textOf(view.render()), /本地工具：Docker · 可用 读取 \/ 写入 \/ 编辑 \/ bash/);
  assert.doesNotMatch(textOf(view.render()), /PowerShell/);
});

test('inventory refreshes once per load and selection; failed observations do not block saving', async () => {
  const { f, view } = capabilityView();
  await view.session().load(); await view.session().load();
  assert.equal(f.calls.filter(call => call.name === 'getAgentWorkspaces').length, 2);
  f.list().folders.push({ ...folder('other'), readOnly: false });
  view.session().select(folderKey('computer-a', 'other'));
  assert.equal(view.session().state.inventory, undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(call => call.name === 'getAgentWorkspaces').length, 3);
  const request = f.api.request.bind(f.api);
  f.api.request = async <T>(name: any, options: any): Promise<T> => {
    if (name === 'getAgentWorkspaces') throw new Error('offline');
    return request<T>(name, options);
  };
  await view.session().load();
  assert.equal(view.session().state.inventory, undefined);
  assert.match(textOf(view.render()), /本地运行能力尚未确认/);
  assert.equal(view.session().canSave, true);
  view.session().select('');
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(textOf(view.render()), /本地工具：|本地运行能力/);
});

test('late inventory cannot overwrite another selection or a disposed project session', async () => {
  for (const dispose of [false, true]) {
    const { f, view } = capabilityView();
    await view.session().load();
    const request = f.api.request.bind(f.api);
    let resolve!: (value: LocalAgentInventory) => void;
    let started!: () => void;
    const ready = new Promise<void>(value => { started = value; });
    const deferred = new Promise<LocalAgentInventory>(value => { resolve = value; });
    f.api.request = async <T>(name: any, options: any): Promise<T> => {
      if (name === 'getAgentWorkspaces') { started(); return await deferred as T; }
      return request<T>(name, options);
    };
    const loading = view.session().load(); await ready;
    const old = structuredClone(view.session().state.inventory!);
    if (dispose) view.session().dispose();
    else view.session().select('', false);
    const snapshot = view.session().snapshot();
    resolve({ ...old, runtime: { ...old.runtime, available: false, reason: 'sandbox_not_installed' } });
    await loading;
    assert.equal(view.session().snapshot(), snapshot);
  }
});

test('disallowed drive authorization errors use actionable copy, including conflict responses', async () => {
  for (const status of [400, 409]) {
    const f = fixture(); await f.model.load();
    f.fail(new ApiFailure(status, { code: 'workspace_drive_not_allowed', category: 'validation', message: 'refused', retryPolicy: 'never', traceId: 'test' }));
    await f.model.create('computer-a', true);
    assert.equal(f.model.state.error, projectFolderAccessMessages.zh.workspaceDriveNotAllowed);
  }
  assert.match(projectFolderAccessMessages.zh.workspaceDriveNotAllowed, /默认 C、D 盘.*管理员/);
  assert.match(projectFolderAccessMessages.en.workspaceDriveNotAllowed, /C and D by default.*administrator/);
});

test('disallowed drive receipts render the specific explanation', async () => {
  const f = fixture(), view = component(f); view.render(); await view.session().load();
  await view.session().create('computer-a', true);
  f.list().requests[0] = { ...f.list().requests[0]!, status: 'rejected', reason: 'workspace_drive_not_allowed' };
  await view.session().load();
  assert.ok(textOf(view.render()).includes(projectFolderAccessMessages.zh.workspaceDriveNotAllowed));
  assert.doesNotMatch(textOf(view.render()), /workspace_drive_not_allowed/);
});

test('disallowed existing workspace renders the explanation for either sandbox backend', async () => {
  for (const sandbox of ['docker', 'srt-windows'] as const) {
    const { f, view } = capabilityView({ sandbox });
    const request = f.api.request.bind(f.api);
    f.api.request = async <T>(name: any, options: any): Promise<T> => {
      const result = await request<T>(name, options);
      if (name === 'getAgentWorkspaces') Object.assign((result as LocalAgentInventory).workspaces[0]!, {
        availability: 'unavailable', reason: 'workspace_drive_not_allowed',
      });
      return result;
    };
    await view.session().load();
    assert.ok(textOf(view.render()).includes(projectFolderAccessMessages.zh.workspaceDriveNotAllowed));
    assert.doesNotMatch(textOf(view.render()), /workspace_drive_not_allowed|本地工具：/);
  }
});

test('a folder authorized from the panel becomes the task scope without a separate save', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', false);
  assert.deepEqual(f.persisted, []);
  f.list().requests[0] = { ...f.list().requests[0]!, status: 'authorized', workspace: { ...folder(), readOnly: false } }; f.list().folders = [{ ...folder(), readOnly: false }];
  await f.model.load(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.persisted, [{ location: 'connector', deviceId: 'computer-a', workspaceId: 'folder-a', grantRevision: 1, mcpServerIds: [] }]);
  await f.model.load(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.persisted.length, 1, 'later refreshes do not save again');
});

test('choosing another option while authorization is pending cancels the automatic save', async () => {
  const f = fixture(); await f.model.load(); await f.model.create('computer-a', true);
  f.model.select('', false);
  f.list().requests[0] = { ...f.list().requests[0]!, status: 'authorized', workspace: folder() }; f.list().folders = [folder()];
  await f.model.load(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.persisted, []);
});
