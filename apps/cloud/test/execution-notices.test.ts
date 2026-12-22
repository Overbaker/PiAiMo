// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { DiscoveryResult, ExecutionNotice, ExecutionResult, OperationCapability, TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';
import { Store, digest, id, now } from '../src/store.js';
import { ExecutionNotices, noticeHeadline, noticeKind, provenUnchanged, VIEW_ID_LIMIT } from '../src/execution-notices.js';

/** Deterministic PRNG so every counterexample is reproducible from its seed. */
function rng(seed: number) { return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }
const pick = <T>(r: () => number, values: readonly T[]): T => values[Math.floor(r() * values.length)]!;

const deviceId = 'device', host = id(), rhinoDoc = id();
const rhino = (documentId = rhinoDoc, targetGeneration?: number): TargetAddress => ({ kind: 'host_selector', deviceId, hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId, ...(targetGeneration !== undefined ? { targetGeneration } : {}) } as TargetAddress);
const select: OperationCapability = { name: 'select_objects', version: '1.1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: 'read_only', parameterSchema: { type: 'object' }, fileParameterPointers: [], description: 'select' } as OperationCapability;
function discovery(generation?: number, operations: OperationCapability[] = [select]): DiscoveryResult {
  return { targets: { deviceId, observedAt: now(), completeness: 'complete', targets: [{ target: rhino(rhinoDoc, generation), availability: 'Ready', displayName: 'wall.3dm', observation: { state: 'available', observedAt: now() } }] },
    capabilities: { deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest(operations.map(o => o.name)), routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode'], supportsHostContinuation: false } } as DiscoveryResult;
}
let clock = Date.parse('2026-09-25T00:00:00Z');
interface Shape { outcome?: 'failed' | 'succeeded' | 'unknown' | 'timed_out'; evidence?: ExecutionResult['sourceEvidence']; effects?: Record<string, unknown> | null; code?: boolean; readOnly?: boolean; target?: TargetAddress; reportedGeneration?: number; toolCallId?: string; compile?: boolean }
function execution(shape: Shape = {}): ExecutionRecord {
  const executionId = id(), outcome = shape.outcome ?? 'failed', target = shape.target ?? rhino();
  const terminal = outcome !== 'unknown';
  const snapshot = { executionId, revision: 2, dispatchState: terminal ? 'terminal' : 'observed_running', cancelState: 'none', outcome, resultCompleteness: terminal ? 'complete' : 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] } as ExecutionResult['snapshot'];
  const evidence = shape.evidence ?? (terminal ? 'router_response' : 'unresolved');
  const report = evidence === 'unresolved' || evidence === 'not_dispatched' ? null : {
    success: outcome === 'succeeded', status: outcome === 'unknown' ? 'failed' : outcome, code: outcome === 'succeeded' ? '' : shape.compile ? 'CompileFailed' : 'RuntimeException', summary: 'fixture',
    compilation: shape.compile ? { phase: 'Failed', succeeded: false, diagnostics: ['x'] } : { phase: 'Succeeded', succeeded: true, diagnostics: [] },
    effects: shape.effects === undefined ? null : shape.effects, target: shape.reportedGeneration !== undefined ? rhino(rhinoDoc, shape.reportedGeneration) : null, warnings: [] };
  clock += 1000;
  return { submit: { executionId, projectId: 'p', runId: 'run', conversationId: 'c', agentId: 'a', deadlineUtc: new Date(clock).toISOString(), target,
    operationOrCode: shape.code === false ? { kind: 'operation', name: 'wall', version: '1.0.0', parameters: {} } : { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: id(), version: 1 } }, inputBindings: [], requestDigest: 'sha256:' + 'a'.repeat(64) },
  snapshot, toolCallId: shape.toolCallId ?? id(), toolDigest: 'd', sent: evidence !== 'not_dispatched', cancelRequested: false, readOnlySteps: shape.readOnly ? [0] : [],
  result: { snapshot: structuredClone(snapshot), report, sourceEvidence: evidence } as ExecutionResult } as unknown as ExecutionRecord;
}
const effects = (created: number, deleted = 0, extra: Record<string, unknown> = {}) => ({ countsReliable: true, createdCount: created, deletedCount: deleted, createdIds: Array.from({ length: Math.min(created, 256) }, () => id()), deletedIds: Array.from({ length: deleted }, () => id()), createdIdsTruncated: created > 256, deletedIdsTruncated: false, ...extra });

function harness(t: { after(fn: () => void): void }, observed: () => DiscoveryResult = () => discovery(5), admissible = () => true, delivering = () => true) {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-notices-')); const store = new Store(dir, true);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, notices: new ExecutionNotices({ store, observed, viewAdmissible: () => admissible(), delivering: () => delivering() }) };
}
const complete = (extra: Record<string, unknown> = {}) => ({ modifiedCount: 0, modifiedIds: [], modifiedIdsTruncated: false, unobservedKinds: [], ...extra });

test('headlines state concrete changes with Ctrl+Z; missing or legacy effects are never read as unchanged', () => {
  const created = execution({ effects: effects(3, 0, { undoRecordComplete: true }) });
  assert.equal(noticeKind(created), 'failed');
  assert.equal(noticeHeadline(created, 'failed', 'wall.3dm'), '脚本执行失败，执行期间 wall.3dm 新增 3 个对象，可在 Rhino 中按 Ctrl+Z 撤销');
  // Legacy created/deleted zeros without modifiedCount/unobservedKinds are not complete observation.
  assert.equal(provenUnchanged(execution({ effects: effects(0) })), false); assert.equal(noticeHeadline(execution({ effects: effects(0) }), 'failed'), '脚本执行失败，未能确认模型是否被修改');
  const none = execution({ effects: effects(0, 0, complete()) });
  assert.equal(provenUnchanged(none), true); assert.equal(noticeHeadline(none, 'failed'), '脚本执行失败，模型未被修改');
  assert.equal(noticeHeadline(execution({ effects: effects(0, 0, complete({ unobservedKinds: ['layers'] })) }), 'failed'), '脚本执行失败，模型未被修改', 'a non-object kind does not hide object changes');
  for (const kind of ['modified', 'Created', 'ModifyAttributes', 'replace']) assert.equal(provenUnchanged(execution({ effects: effects(0, 0, complete({ unobservedKinds: [kind] })) })), false, kind);
  assert.equal(noticeHeadline(execution({ effects: effects(0, 0, complete()), evidence: 'router_query' }), 'failed'), '脚本执行失败，未能确认模型是否被修改');
  assert.equal(noticeHeadline(execution({ effects: null }), 'failed'), '脚本执行失败，未能观测模型是否被修改');
  // A compile failure the report proves never reached the document did not change it.
  assert.equal(noticeHeadline(execution({ effects: null, compile: true }), 'failed'), '脚本执行失败，模型未被修改');
  assert.equal(noticeHeadline(execution({ effects: effects(1, 2, { modifiedCount: 4, undoRecordComplete: true }), code: false, outcome: 'timed_out' }), 'failed', 'a.3dm'), '操作执行超时，执行期间 a.3dm 新增 1 个对象、删除 2 个对象、修改 4 个对象，可在 Rhino 中按 Ctrl+Z 撤销');
  // An incomplete observation never yields an exact count or 「模型未被修改」.
  const unreliable = execution({ effects: effects(0, 0, { modifiedCount: 0, unobservedKinds: [], countsReliable: false, undoRecordComplete: true }) });
  assert.equal(noticeHeadline(unreliable, 'failed', 'a.3dm'), '脚本执行失败，执行期间 a.3dm 有变化但数量无法可靠统计，可在 Rhino 中按 Ctrl+Z 撤销');
  assert.equal(provenUnchanged(unreliable), false);
  // Ctrl+Z is suggested only when it reverts exactly this execution.
  assert.equal(noticeHeadline(execution({ effects: effects(2) }), 'failed', 'a.3dm'), '脚本执行失败，执行期间 a.3dm 新增 2 个对象，请在 Rhino 中检查这些变化');
  assert.equal(noticeHeadline(execution({ effects: effects(2, 0, { undoRecordComplete: true, rolledBack: true }) }), 'failed', 'a.3dm'), '脚本执行失败，执行期间 a.3dm 新增 2 个对象；已在 Rhino 中自动回滚，请确认模型状态');
  const unknown = execution({ outcome: 'unknown' });
  assert.equal(noticeKind(unknown), 'unknown'); assert.equal(noticeHeadline(unknown, 'unknown'), '连接中断，无法确认这次写入是否生效，将先读取模型状态再继续');
  assert.equal(noticeKind(execution({ outcome: 'succeeded', readOnly: true, effects: effects(2) })), 'unexpected_effects');
  assert.equal(noticeKind(execution({ outcome: 'succeeded', effects: effects(2) })), undefined, 'an intended write is not a notice');
  assert.equal(noticeKind(execution({ outcome: 'failed', readOnly: true })), undefined, 'a failed read cannot change a document');
  assert.equal(noticeKind(execution({ evidence: 'not_dispatched' })), undefined);
  assert.equal(noticeKind(execution({ effects: effects(1) }), Date.now(), true), undefined, 'a user action reports on its own notice');
});

test('PBT: 「模型未被修改」 iff a direct report explicitly covers every object kind with zero changes, or proves the document was never reached', () => {
  const r = rng(20260925); const seen = new Set<boolean>();
  for (let i = 0; i < 600; i++) {
    const c = { evidence: pick(r, ['router_response', 'router_query'] as const), present: r() > 0.15, created: pick(r, [0, 0, 1]), deleted: pick(r, [0, 0, 2]), modified: pick(r, [undefined, 0, 0, 3]),
      kinds: pick(r, [undefined, [], ['layers'], ['views', 'layers'], ['modified'], ['Deleted'], ['objects']] as const), compile: r() > 0.7 };
    const reported = c.present ? effects(c.created, c.deleted, { ...(c.modified !== undefined ? { modifiedCount: c.modified } : {}), ...(c.kinds ? { unobservedKinds: c.kinds } : {}) }) : null;
    const e = execution({ effects: reported, evidence: c.evidence, compile: c.compile });
    const oracle = c.evidence === 'router_response' && (c.present
      ? c.modified !== undefined && c.kinds !== undefined && c.kinds.every(k => ['layers', 'views'].includes(k)) && c.created + c.deleted + c.modified === 0
      : c.compile);
    assert.equal(provenUnchanged(e), oracle, JSON.stringify({ i, c })); seen.add(oracle);
    assert.equal(noticeHeadline(e, 'failed').includes('模型未被修改'), oracle);
  }
  assert.deepEqual([...seen].sort(), [false, true], 'the generator reaches both verdicts');
});

test('a notice is contract-valid, emitted as execution.notice, offers no automated undo, and does not change the run', t => {
  const { store, notices } = harness(t);
  const e = execution({ effects: effects(3, 0, { undoRecordComplete: true }), reportedGeneration: 5 }); store.put('execution', e.submit.executionId, e);
  const notice = notices.changed(e)!;
  assertContract('ExecutionNotice', notice);
  assert.equal(notice.headline, '脚本执行失败，执行期间 wall.3dm 新增 3 个对象，可在 Rhino 中按 Ctrl+Z 撤销');
  assert.deepEqual(notice.actions.map(a => a.label), ['查看变化']);
  assert.equal(notices.changed(e), undefined, 'an unchanged execution emits nothing new');
  const events = store.replay('c', 0); assert.equal(events.length, 1); assert.equal(events[0]!.type, 'execution.notice');
  assertContract('ProductEvent', events[0]);
});

test('查看变化 selects reported ids only within the limit and only when execute() would admit the select call', t => {
  const cases: [string, boolean, Record<string, unknown> | null, boolean][] = [
    ['ids known', true, effects(3), true],
    ['not admissible (capability, target, auth, working set or run)', false, effects(3), false],
    ['count only above the limit', true, effects(VIEW_ID_LIMIT + 1), false],
    ['truncated ids', true, { ...effects(2), createdIds: [id()], createdIdsTruncated: true }, false],
    ['only deletions', true, effects(0, 2), false],
    ['modified ids incomplete', true, effects(1, 0, { modifiedCount: 2, modifiedIds: [id()] }), false],
    ['unobserved', true, null, false],
  ];
  for (const [name, admissible, reported, offered] of cases) {
    const { store, notices } = harness(t, () => discovery(5), () => admissible);
    const e = execution({ effects: reported }); store.put('execution', e.submit.executionId, e);
    notices.changed(e);
    assert.equal(notices.forRun('run')[0]!.actions.some(a => a.action === 'view_changes'), offered, name);
  }
});

test('an action result comes from the execution ledger, survives a crash, and reports whether the model received it', t => {
  let delivering = true;
  const { store, notices } = harness(t, () => discovery(5), () => true, () => delivering);
  const failed = execution({ effects: effects(2) }); store.put('execution', failed.submit.executionId, failed); notices.changed(failed);
  const link = (clientRequestId: string) => { const value = { runId: 'run', toolCallId: 'user:view:' + failed.submit.executionId + ':' + clientRequestId, noticeExecutionId: failed.submit.executionId, clientRequestId, action: 'view_changes' as const, requestedAt: now() };
    store.put('notice_action_call', 'run:' + value.toolCallId, value); notices.actionResult(failed.submit.executionId, { action: 'view_changes', clientRequestId, state: 'running', message: '正在 Rhino 中选中变化的对象…', requestedAt: value.requestedAt }); return value; };
  const result = (clientRequestId: string) => notices.record(failed.submit.executionId)!.notice.actionResults!.find(r => r.clientRequestId === clientRequestId)!;
  // Crash before the execution existed, and crash while its outcome was still unknown.
  const lost = link(id()), pending = link(id());
  const selection = execution({ outcome: 'unknown', toolCallId: pending.toolCallId }); store.put('execution', selection.submit.executionId, selection); store.put('tool_call', 'run:' + pending.toolCallId, selection.submit.executionId);
  assert.equal(notices.userAction(selection), true);
  assert.equal(notices.changed(selection), undefined, 'the user action never raises its own notice');
  delivering = false; notices.recover();
  assert.equal(result(lost.clientRequestId).state, 'failed'); assert.equal(result(lost.clientRequestId).message, '服务重启前这个操作未执行');
  assert.equal(result(pending.clientRequestId).state, 'unknown'); assert.equal(result(pending.clientRequestId).modelDelivery, 'undelivered');
  // The execution settles later (reconciliation): the ledger drives the action result.
  const settled = { ...selection, snapshot: { ...selection.snapshot, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' } } as ExecutionRecord;
  delivering = true; notices.actionExecutionChanged(settled);
  assert.equal(result(pending.clientRequestId).state, 'succeeded'); assert.equal(result(pending.clientRequestId).modelDelivery, 'pending');
  const item = notices.modelItems('run').find(value => value.id.startsWith('user-action:' + pending.clientRequestId + ':succeeded'))!;
  notices.delivered([item.id]); assert.equal(result(pending.clientRequestId).modelDelivery, 'delivered');
  notices.undelivered('run');
  assert.equal(result(pending.clientRequestId).modelDelivery, 'delivered'); assert.equal(result(lost.clientRequestId).modelDelivery, 'undelivered');
  assert.ok(!notices.record(failed.submit.executionId)!.notice.actionResults!.some(r => r.state === 'running'));
  // A model-chosen call id with the user prefix is not a user action without the durable association.
  assert.equal(notices.userAction(execution({ toolCallId: 'user:view:forged' })), false);
});

test('model notice items carry modifiedCount when the host reports it', t => {
  const { store, notices } = harness(t);
  const e = execution({ effects: effects(1, 0, { modifiedCount: 5 }) }); store.put('execution', e.submit.executionId, e); notices.changed(e);
  assert.deepEqual(JSON.parse(notices.modelItems('run')[0]!.content).effects, { createdCount: 1, deletedCount: 0, modifiedCount: 5 });
});

test('PBT: model notice items are append-only; a delivered item is never rewritten', t => {
  const r = rng(7);
  for (let round = 0; round < 40; round++) {
    const { store, notices } = harness({ after: fn => t.after(fn) });
    const delivered = new Map<string, string>(); const transcript: string[] = [];
    const executions: ExecutionRecord[] = [];
    for (let step = 0; step < 12; step++) {
      const move = pick(r, ['new', 'evolve', 'action', 'deliver'] as const);
      if (move === 'new' || !executions.length) {
        const e = execution({ outcome: pick(r, ['failed', 'unknown', 'timed_out'] as const), effects: pick(r, [null, effects(0), effects(2)]) });
        executions.push(e); store.put('execution', e.submit.executionId, e); notices.changed(e);
      } else if (move === 'evolve') {
        // Later evidence for the same execution (reconcile, a fuller report) changes its notice.
        const e = pick(r, executions); const next = execution({ outcome: 'failed', effects: pick(r, [null, effects(1), effects(4)]) });
        next.submit = e.submit; next.toolCallId = e.toolCallId; store.put('execution', e.submit.executionId, next); notices.changed(next);
      } else if (move === 'action') {
        const e = pick(r, executions); if (!notices.record(e.submit.executionId)) continue;
        const clientRequestId = id();
        notices.actionResult(e.submit.executionId, { action: 'view_changes', clientRequestId, state: 'running', message: '正在 Rhino 中选中变化的对象…', requestedAt: now() });
        notices.actionResult(e.submit.executionId, { action: 'view_changes', clientRequestId, state: pick(r, ['succeeded', 'failed'] as const), message: '已在 Rhino 中选中变化的对象', requestedAt: now(), completedAt: now() });
      }
      // Delivery: exactly what pi.ts does, appending only ids never delivered before.
      for (const item of notices.modelItems('run')) {
        if (delivered.has(item.id)) { assert.equal(delivered.get(item.id), item.content, 'an id always names the same content'); continue; }
        delivered.set(item.id, item.content); transcript.push(item.content);
      }
      const before = [...transcript];
      assert.deepEqual(transcript.slice(0, before.length), before);
    }
    for (const content of transcript) { const value = JSON.parse(content); assert.ok(value.id && (value.kind || value.initiatedBy === 'user')); }
    assert.ok(!transcript.some(content => /running/.test(JSON.parse(content).state ?? '')), 'only finished user actions reach the model');
  }
});

test('notice records never touch run phase or ask for input (notices never pause)', t => {
  const { store, notices } = harness(t);
  store.put('run', 'run', { run: { runId: 'run', phase: 'running' } });
  for (const shape of [{ effects: effects(3) }, { outcome: 'unknown' as const }, { effects: null }, { outcome: 'succeeded' as const, readOnly: true, effects: effects(1) }]) {
    const e = execution(shape); store.put('execution', e.submit.executionId, e); notices.changed(e);
  }
  assert.equal(store.require<{ run: { phase: string } }>('run', 'run').run.phase, 'running');
  const types = store.replay('c', 0).map(event => event.type);
  assert.deepEqual([...new Set(types)], ['execution.notice']); assert.equal(types.length, 4);
  assert.ok(!types.includes('input.requested'));
  const shown: ExecutionNotice[] = notices.forRun('run');
  assert.deepEqual(shown.map(n => n.kind).sort(), ['failed', 'failed', 'unexpected_effects', 'unknown']);
});

test('PBT: Ctrl+Z requires a complete non-rolled-back undo record independently of counts', () => {
  const r = rng(3104); const values = [true, false, undefined];
  for (const undoRecordComplete of values) for (const countsReliable of values) for (const rolledBack of values) {
    for (let i = 0; i < 12; i++) {
      const e = execution({ effects: effects(1 + Math.floor(r() * 100), 0, { undoRecordComplete, countsReliable, rolledBack }) });
      const before = JSON.stringify(e); const text = noticeHeadline(e, 'failed');
      assert.equal(text.includes('Ctrl+Z'), undoRecordComplete === true && rolledBack !== true);
      assert.equal(/新增 \d+/.test(text), countsReliable === true);
      if (rolledBack === true) assert.ok(text.includes('已在 Rhino 中自动回滚'));
      assert.equal(JSON.stringify(e), before);
    }
  }
});

test('a host rollback is stated even when it left zero observed object changes', () => {
  for (const extra of [{}, complete()]) {
    const text = noticeHeadline(execution({ effects: effects(0, 0, { ...extra, rolledBack: true, undoRecordComplete: true, countsReliable: true }) }), 'failed');
    assert.ok(text.includes('已在 Rhino 中自动回滚')); assert.ok(!text.includes('Ctrl+Z'));
  }
});
