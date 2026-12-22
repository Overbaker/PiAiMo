// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasDocumentActionReceipt, CapabilityCatalog, DesignGhInterface, DesignNativeModuleBinding, DesignNativeOpenPlan, Device, TargetAddress, TargetList } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { bindOpenedDocument, exactOpenHosts, latestExactOpen, ModuleFactsCache, nativeRefusalMessage, newerVersion, presentGhInterface, presentOpenPlan } from '../src/design-canvas/native-exact-open-model.js';

const failure = (code: string, message = 'service text') => new ApiFailure(409, { code, category: 'conflict', message, retryPolicy: 'never', traceId: 't' } as never);
const host = (deviceId: string, hostInstanceId: string): TargetAddress => ({ kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Grasshopper', scope: 'Host' });
const doc: TargetAddress = { kind: 'host_selector', deviceId: 'device-a', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '33333333-3333-4333-8333-333333333333', targetGeneration: 2 };
const exactOp = { name: 'gh_open_exact_definition', version: '1.0.0', source: 'host', targetKind: 'Grasshopper', scope: 'Host', mutability: 'mutating', parameterSchema: {}, fileParameterPointers: ['/Path'], description: '' } as const;
const catalog = (deviceId: string, operations: unknown[] = [exactOp]): CapabilityCatalog => ({ deviceId, catalogHash: 'sha256:' + '0'.repeat(64), observedAt: null, completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false } as unknown as CapabilityCatalog);
const device = (deviceId: string, connectionState: Device['connectionState'] = 'online'): Device => ({ deviceId, displayName: `PC ${deviceId}`, connectionState, connectorVersion: '1', observedAt: null, ownerPrincipalId: null });
const list = (deviceId: string, target: TargetAddress, availability: 'Ready' | 'Unknown' = 'Ready'): TargetList => ({ deviceId, observedAt: null, completeness: 'complete', targets: [{ target, availability, displayName: 'Grasshopper', observation: {} as never }] });

test('every exact-open, binding and publish refusal reads as a specific Chinese message', () => {
  for (const code of ['document_target_stale', 'document_capability_unavailable', 'document_action_unresolved', 'document_identity_unconfirmed', 'native_open_adapter_unavailable', 'module_source_changed', 'native_open_receipt_invalid', 'native_open_effects_unverified', 'native_rebind_content_mismatch', 'native_rebind_target_mismatch', 'native_return_format_mismatch', 'native_return_target_changed', 'native_return_baseline_unverified', 'native_return_stale'])
    assert.doesNotMatch(nativeRefusalMessage(failure(code)), /service text|[A-Za-z]{6,} [a-z]/, code);
  assert.match(nativeRefusalMessage(failure('document_capability_unavailable')), /gh_open_exact_definition@1\.0\.0/);
  assert.match(nativeRefusalMessage(failure('document_action_unresolved')), /不要重复打开/);
  assert.match(nativeRefusalMessage(failure('document_action_failed', 'Missing plugin: Kangaroo')), /宿主拒绝了此次打开。宿主说明：Missing plugin: Kangaroo/);
  assert.equal(nativeRefusalMessage(failure('brand_new_code', 'raw')), '服务或宿主拒绝（brand_new_code）：raw');
  assert.equal(nativeRefusalMessage(new Error('local')), 'local');
});

const iface = (overrides: Partial<DesignGhInterface['report']> = {}, reasons: string[] = []): DesignGhInterface => ({
  moduleRef: { moduleId: 'm', version: 1 }, entry: 'definition.gh', availability: { archived: true, viewable: true, runnable: false, reasons },
  report: { verified: true, format: 'gh', objectCount: 12, parameters: [{ id: 'p1', name: 'Height', nickname: 'H', minimum: 0, maximum: 10, value: 3 }], portCount: { input: 1, output: 2 }, trees: [], plugins: [{ id: 'k', name: 'Kangaroo', version: '2.5', status: 'unobserved' }, { id: 'l', name: 'Ladybug', version: '1.6', status: 'observed' }], objectTypesWithoutLibrary: 0, dependenciesComplete: true, ...overrides },
});

test('archived GH interface becomes a compact card line and full public parameter and limit lists', () => {
  const view = presentGhInterface(iface({}, ['execution_context_required']));
  assert.equal(view.summary, '1 个公开参数 · 1 入 / 2 出 · 2 个插件（1 个待确认）');
  assert.deepEqual(view.parameters, [{ id: 'p1', label: 'Height（H）', range: '0 – 10 · 当前 3' }]);
  assert.deepEqual(view.plugins.map(plugin => [plugin.label, plugin.status, plugin.attention]), [['Kangaroo 2.5', '未观测', true], ['Ladybug 1.6', '宿主已加载', false]]);
  assert.deepEqual(view.limits, ['运行前需确认执行文档与宿主环境']);
  const unverified = presentGhInterface(iface({ verified: false, reason: 'gh_archive_reader_unavailable', parameters: [], plugins: [], dependenciesComplete: false }));
  assert.equal(unverified.verified, false);
  assert.match(unverified.summary, /^接口未核验 · 服务端 GH 归档读取器不可用/);
  assert.equal(unverified.ports, '端口未核验');
  assert.deepEqual(unverified.limits, [], 'the unverified reason stays in the summary, not repeated as a limit');
});

test('only observed Grasshopper hosts are offered, each with its truthful blockers', () => {
  const a = host('device-a', '11111111-1111-4111-8111-111111111111'), b = host('device-b', '22222222-2222-4222-8222-222222222222');
  const hosts = exactOpenHosts([device('device-a'), device('device-b', 'offline')], [list('device-a', a), list('device-b', b, 'Unknown'), list('device-a', doc)], [catalog('device-a'), catalog('device-b', [])]);
  assert.equal(hosts.length, 2);
  assert.deepEqual(hosts[0]!.blockers, []);
  assert.match(hosts[0]!.label, /^PC device-a · Grasshopper 11111111$/);
  assert.deepEqual(hosts[1]!.blockers, ['设备不在线', 'Grasshopper 宿主未就绪', '宿主未提供 gh_open_exact_definition@1.0.0']);
  assert.deepEqual(exactOpenHosts([device('device-a')], [list('device-a', a)], [])[0]!.blockers, ['宿主能力尚未观测']);
});

const plan: DesignNativeOpenPlan = {
  moduleRef: { moduleId: 'm', version: 1 },
  entry: { path: 'definition.gh', artifactRef: { artifactId: 'art', version: 1 }, contentHash: 'sha256:' + 'ab'.repeat(32), byteLength: 20480, format: 'gh' },
  call: { kind: 'operation', name: 'gh_open_exact_definition', version: '1.0.0', parameters: {} } as never,
  inputBindings: [{ artifactRef: { artifactId: 'art', version: 1 }, slot: { kind: 'parameter', pointer: '/Path' } }] as never,
  target: { targetKind: 'Grasshopper', scope: 'Host' },
  effects: { mutability: 'mutating', declared: ['adds_gh_document_to_session', 'loads_component_types'], excluded: ['solve', 'save', 'file_path', 'canvas_focus'] },
  focus: { capability: 'focus_native_ui', available: false, reason: 'gh_canvas_focus_schedules_solution' },
};

test('an open plan shows effects, the disabled native focus, binding state and blocks without a ready host', () => {
  const ready = exactOpenHosts([device('device-a')], [list('device-a', host('device-a', '11111111-1111-4111-8111-111111111111'))], [catalog('device-a')])[0];
  const view = presentOpenPlan(plan, ready, null, presentGhInterface(iface()));
  assert.equal(view.canOpen, true);
  assert.match(view.entry, /^definition\.gh · GH · 20,480 字节 · SHA-256 abababababab…$/);
  assert.deepEqual(view.will, ['在所选 Grasshopper 会话中新增一个文档', '加载定义所需的组件类型（插件的构造代码会运行）']);
  assert.equal(view.wont, '不会解算、保存、关联本地文件路径、切换 GH 画布');
  assert.match(view.focus, /不可用/);
  assert.ok(view.preconditions.some(item => /当前绑定：无/.test(item.text)));
  assert.ok(view.preconditions.some(item => /插件 Kangaroo 2\.5：未观测/.test(item.text)));
  const bound = { sourceTarget: doc, documentId: '33333333-3333-4333-8333-333333333333', generation: 2 } as DesignNativeModuleBinding;
  assert.ok(presentOpenPlan(plan, ready, bound).preconditions.some(item => /当前绑定：设备 device-a 上的文档 33333333 · 第 2 代/.test(item.text)));
  const blocked = presentOpenPlan(plan, undefined, undefined);
  assert.equal(blocked.canOpen, false);
  assert.deepEqual(blocked.blockers, ['请选择一个在线且就绪的 Grasshopper 宿主']);
  assert.equal(blocked.preconditions[0]!.level, 'blocked');
  assert.ok(view.preconditions.filter(item => /^(插件|环境限制)/.test(item.text)).every(item => item.level === 'note'));
});

test('a newer module version is reported but never adopted', () => {
  assert.equal(newerVersion({ moduleId: 'm', version: 1 }, { versions: [1, 2, 3] }), 3);
  assert.equal(newerVersion({ moduleId: 'm', version: 3 }, { versions: [1, 2, 3] }), undefined);
  assert.equal(newerVersion({ moduleId: 'm', version: 1 }, undefined), undefined);
});

const storage = () => { const values = new Map<string, string>(); return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }; };

test('binding reuses the persisted snapshot and bind identities after an interruption', async () => {
  const store = storage(), api = new ApiClient(), ref = { moduleId: 'm', version: 1 };
  const records = [
    { clientRequestId: 'older', moduleRef: ref, executionId: 'open-0', target: doc, confirmedAt: '2026-09-24T00:00:00.000Z' },
    { clientRequestId: 'other', moduleRef: { moduleId: 'm', version: 2 }, executionId: 'open-9', target: doc, confirmedAt: '2026-09-24T00:00:02.000Z' },
    { clientRequestId: 'latest', moduleRef: ref, executionId: 'open-1', target: doc, confirmedAt: '2026-09-24T00:00:01.000Z' },
  ];
  const opened = latestExactOpen(records, ref)!;
  assert.equal(opened.openExecutionId, 'open-1'); assert.deepEqual(opened.target, doc);
  assert.equal(latestExactOpen(records, { moduleId: 'm', version: 3 }), undefined);
  const captures: string[] = [], binds: any[] = []; let lose = true;
  api.request = async <T>(operation: string, options?: any) => { assert.equal(operation, 'rebindDesignNativeModule'); assert.deepEqual(options.params, { id: 'm', version: '1' }); binds.push(options.body); if (lose) { lose = false; throw failure('network_unavailable'); } return { moduleRef: ref } as T; };
  const capture = async (target: TargetAddress, id: string) => { assert.deepEqual(target, doc); captures.push(id); return { action: 'snapshot', executionId: 'snap-1', artifactRefs: [{ artifactId: 'snapshot', version: 1 }] } as unknown as CanvasDocumentActionReceipt; };
  await assert.rejects(bindOpenedDocument({ api, storage: store, key: 'key', opened, capture, check: () => {} }), ApiFailure);
  await bindOpenedDocument({ api, storage: store, key: 'key', opened, capture, check: () => {} });
  assert.equal(captures.length, 1, 'the snapshot is not captured twice');
  assert.equal(binds.length, 2); assert.deepEqual(binds[1], binds[0]);
  assert.deepEqual(binds[0], { clientRequestId: binds[0].clientRequestId, openExecutionId: 'open-1', snapshotExecutionId: 'snap-1', snapshotRef: { artifactId: 'snapshot', version: 1 } });
  assert.equal(store.values.has('key'), false);
});

test('module facts are shared per version and refreshed after a publish', async () => {
  const cache = new ModuleFactsCache(), api = new ApiClient(); const calls: string[] = []; let versions = [1];
  api.request = async <T>(operation: string) => {
    calls.push(operation);
    if (operation === 'getDesignModuleVersion') return { manifest: { kind: 'gh_definition', title: 'Facade' } } as T;
    if (operation === 'getDesignModule') return { module: { versions } } as T;
    return iface() as T;
  };
  let notified = 0; cache.subscribe(() => { notified++; });
  const [first, second] = await Promise.all([cache.load(api, 'scope', { moduleId: 'm', version: 1 }), cache.load(api, 'scope', { moduleId: 'm', version: 1 })]);
  assert.equal(first, second); assert.equal(calls.length, 3); assert.equal(first.iface?.report.parameters.length, 1);
  versions = [1, 2]; cache.invalidate('m');
  assert.equal(notified, 1); assert.equal(cache.revision(), 1);
  const refreshed = await cache.load(api, 'scope', { moduleId: 'm', version: 1 });
  assert.equal(newerVersion({ moduleId: 'm', version: 1 }, refreshed.record), 2);
});
