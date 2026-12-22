// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { DiscoveryResult, ExecutionNotice, ExecutionResult } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';
import { ExecutionNotices, noticeCopy, noticeHeadline } from '../src/execution-notices.js';
import { Store, id } from '../src/store.js';
import { executionNoticeHeadline } from '../../web/src/design-canvas/execution-notice-copy.js';
import { executionNoticesTextByLocale } from '../../web/src/design-canvas/execution-notices.text.js';

const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() } as const;
const at = '2026-10-13T00:00:00Z';
function execution(effects: Record<string, unknown> | null, timedOut = false, script = true): ExecutionRecord {
  const executionId = id();
  const snapshot = { executionId, revision: 0, dispatchState: 'terminal', cancelState: 'none', outcome: timedOut ? 'timed_out' : 'failed', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] };
  return { submit: { executionId, runId: 'run', conversationId: 'conversation', projectId: 'project', target, deadlineUtc: at, operationOrCode: script ? { kind: 'code' } : { kind: 'operation' } }, snapshot,
    result: { sourceEvidence: 'router_response', snapshot, report: { effects, code: 'HostRefused', compilation: { phase: 'Succeeded', succeeded: true, diagnostics: [] } } }, sent: true, toolCallId: id(), readOnlySteps: [] } as unknown as ExecutionRecord;
}
const noticeOf = (e: ExecutionRecord, kind: ExecutionNotice['kind'], name?: string): ExecutionNotice => ({ executionId: e.submit.executionId, runId: 'run', target, kind, headline: noticeHeadline(e, kind, name), ...noticeCopy(e, kind, name), actions: [], revision: 0, createdAt: at });

test('headline facts preserve every Chinese branch and complete English counts and remedies', () => {
  const codes = new Set<string>();
  for (const script of [true, false]) for (const timedOut of [true, false]) for (const kind of ['failed', 'unexpected_effects'] as const) {
    for (const createdCount of [0, 1]) for (const deletedCount of [0, 2]) for (const modifiedCount of [undefined, 0, 3]) {
      for (const countsReliable of [true, false, undefined]) for (const rolledBack of [true, false]) for (const undoRecordComplete of [true, false, undefined]) {
        const effects = { createdCount, deletedCount, createdIds: [], deletedIds: [], createdIdsTruncated: createdCount > 0, deletedIdsTruncated: deletedCount > 0, countsReliable, rolledBack, undoRecordComplete, unobservedKinds: [], ...(modifiedCount !== undefined ? { modifiedCount } : {}) };
        const e = execution(effects, timedOut, script), notice = noticeOf(e, kind, 'wall.3dm');
        assertContract('ExecutionNotice', notice);
        codes.add(notice.messageCode!);
        assert.equal(executionNoticeHeadline(notice, executionNoticesTextByLocale.zh), notice.headline);
        const english = executionNoticeHeadline(notice, executionNoticesTextByLocale.en);
        assert.doesNotMatch(english, /\p{Script=Han}/u);
        assert.equal(english.includes('Ctrl+Z'), notice.headline.includes('Ctrl+Z'));
        assert.equal(english.includes('rolled back'), notice.headline.includes('自动回滚'));
        if (notice.headlineFacts?.changeState === 'observed') {
          assert.match(english, /wall\.3dm/);
          if (createdCount) assert.match(english, /1 object was added/);
          if (deletedCount) assert.match(english, /2 objects were deleted/);
          if (modifiedCount) assert.match(english, /3 objects were modified/);
        }
      }
    }
  }
  for (const e of [execution(null), execution({ createdCount: 0, deletedCount: 0, countsReliable: true })]) {
    const notice = noticeOf(e, 'failed'); codes.add(notice.messageCode!);
    assert.equal(executionNoticeHeadline(notice, executionNoticesTextByLocale.zh), notice.headline);
    assert.doesNotMatch(executionNoticeHeadline(notice, executionNoticesTextByLocale.en), /\p{Script=Han}/u);
  }
  assert.deepEqual([...codes].sort(), ['execution_changes_observed', 'execution_changes_uncounted', 'execution_changes_unobserved', 'execution_failed_unchanged', 'execution_rolled_back']);
  const longName = 'a'.repeat(130), notice = noticeOf(execution({ createdCount: 1, deletedCount: 0, countsReliable: true, undoRecordComplete: true }), 'failed', longName);
  assert.equal(notice.headlineFacts!.documentName, longName.slice(0, 120));
  assert.equal(executionNoticeHeadline(notice, executionNoticesTextByLocale.zh), notice.headline);
});

test('live producers emit additive failure/restart codes without changing legacy text or model items', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-notice-copy-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const observed = { targets: { targets: [{ target, displayName: 'wall.3dm' }] } } as DiscoveryResult;
  const notices = new ExecutionNotices({ store, observed: () => observed, viewAdmissible: () => false, delivering: () => true });
  const e = execution(null); store.put('execution', e.submit.executionId, e);
  assert.equal(notices.changed(e)!.messageCode, 'execution_changes_unobserved');
  const link = (clientRequestId: string) => ({ runId: 'run', toolCallId: clientRequestId, noticeExecutionId: e.submit.executionId, clientRequestId, action: 'view_changes' as const, requestedAt: at });
  const refused = link('refused'); notices.actionRefused(refused, 'CapabilityMissing');
  const empty = link('empty'); notices.actionRefused(empty, '');
  const failed = link('failed'); store.put('notice_action_call', 'run:failed', failed);
  const selection = execution(null); selection.toolCallId = failed.toolCallId; notices.actionExecutionChanged(selection);
  const noCode = link('no-code'); store.put('notice_action_call', 'run:no-code', noCode);
  const noCodeSelection = execution(null); noCodeSelection.toolCallId = noCode.toolCallId; noCodeSelection.result!.report!.code = ''; notices.actionExecutionChanged(noCodeSelection);
  const lost = link('lost'); store.put('notice_action_call', 'run:lost', lost);
  notices.actionResult(e.submit.executionId, { action: 'view_changes', clientRequestId: lost.clientRequestId, state: 'running', message: 'Selecting', requestedAt: at }); notices.recover();
  const record = notices.record(e.submit.executionId)!;
  const results = record.notice.actionResults!;
  assert.deepEqual(results.map(r => [r.messageCode, r.errorCode, r.message]), [
    ['notice_view_changes_failed', 'CapabilityMissing', '未能选中对象：CapabilityMissing'],
    ['notice_view_changes_failed', '', '未能选中对象：'],
    ['notice_view_changes_failed', 'HostRefused', '未能选中对象：HostRefused'],
    ['notice_view_changes_failed', undefined, '未能选中对象'],
    ['notice_action_not_dispatched_after_restart', undefined, '服务重启前这个操作未执行'],
  ]);
  const withCopy = notices.modelItems('run');
  const { messageCode: _code, headlineFacts: _facts, ...legacy } = record.notice;
  record.notice = { ...legacy, actionResults: results.map(({ messageCode: _resultCode, errorCode: _errorCode, ...result }) => result) };
  store.put('execution_notice', e.submit.executionId, record);
  assert.deepEqual(notices.modelItems('run'), withCopy);
  assert.equal(JSON.parse(withCopy[0]!.content).shownToUser, noticeHeadline(e, 'failed', 'wall.3dm'));
});

test('changed execution evidence removes stale copy facts when the write becomes unknown', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-notice-copy-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const notices = new ExecutionNotices({ store, observed: () => ({ targets: { targets: [] } }) as unknown as DiscoveryResult, viewAdmissible: () => false, delivering: () => true });
  const e = execution(null); store.put('execution', e.submit.executionId, e); notices.changed(e);
  e.snapshot.outcome = 'unknown'; e.result = { ...e.result!, sourceEvidence: 'unresolved' } as ExecutionResult;
  store.put('execution', e.submit.executionId, e);
  const unknown = notices.changed(e)!;
  assert.equal(unknown.kind, 'unknown'); assert.equal(unknown.messageCode, undefined); assert.equal(unknown.headlineFacts, undefined);
});
