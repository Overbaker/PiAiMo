// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionNotice, Run } from '@aimo/contracts/web';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExecutionNoticeCard, ExecutionNoticeList, mergeNotice, noticeKey, visibleNotices } from '../src/design-canvas/execution-notices.js';
import type { DesignCanvasController } from '../src/design-canvas/controller.js';

const target = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc' } as const;
const notice = (executionId: string, createdAt: string, extra: Partial<ExecutionNotice> = {}): ExecutionNotice => ({ executionId, runId: 'run', target, kind: 'failed', headline: '脚本执行失败，已在 wall.3dm 新增 3 个对象，可在 Rhino 中按 Ctrl+Z 撤销', actions: [], revision: 0, createdAt, ...extra });
const run = (executionNotices: ExecutionNotice[], runId = 'run', acceptedAt = '2026-09-25T00:00:00Z') => ({ runId, acceptedAt, executionNotices }) as unknown as Run;
const controller = {} as DesignCanvasController;
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(match => match[1]);

test('notices are newest first and a dismissal hides only that notice until it changes', () => {
  const first = notice('a', '2026-09-25T00:00:00Z'), second = notice('b', '2026-09-25T00:00:05Z');
  assert.deepEqual(visibleNotices([run([first, second])], new Set()).current.map(value => value.notice.executionId), ['b', 'a']);
  assert.deepEqual(visibleNotices([run([first, second])], new Set([noticeKey(second)])).current.map(value => value.notice.executionId), ['a']);
  const changed = { ...second, kind: 'unknown' as const, headline: '连接中断，无法确认这次写入是否生效，将先读取模型状态再继续' };
  assert.deepEqual(visibleNotices([run([first, changed])], new Set([noticeKey(second)])).current.map(value => value.notice.executionId), ['b', 'a']);
});

test('a continuation shows only its own notices; earlier runs are collapsed, not repeated', () => {
  const earlier = run([notice('old', '2026-09-25T00:00:00Z')], 'first', '2026-09-25T00:00:00Z');
  const current = run([notice('new', '2026-09-25T01:00:01Z', { runId: 'second' })], 'second', '2026-09-25T01:00:00Z');
  const split = visibleNotices([earlier, current], new Set());
  assert.deepEqual(split.current.map(value => value.notice.executionId), ['new']); assert.deepEqual(split.earlier.map(value => value.notice.executionId), ['old']);
  const html = renderToStaticMarkup(h(ExecutionNoticeList, { controller, runs: [earlier, current] }));
  assert.match(html, /<details class="design-execution-notices-earlier"><summary>上一轮的执行通知 · 1<\/summary>/);
  assert.ok(html.indexOf('执行通知 new') < html.indexOf('<details'));
});

test('live notice events replace a card by revision and never regress it', () => {
  const base = run([notice('a', '2026-09-25T00:00:00Z', { revision: 2 })]);
  assert.equal(mergeNotice(base, notice('a', '2026-09-25T00:00:00Z', { revision: 1, headline: 'old' })), base);
  assert.equal(mergeNotice(base, notice('a', '2026-09-25T00:00:00Z', { revision: 3, headline: 'new' })).executionNotices![0]!.headline, 'new');
  assert.equal(mergeNotice(base, notice('b', '2026-09-25T00:00:01Z')).executionNotices!.length, 2);
});

test('the card shows the concrete headline, only offered actions (no automated undo), the latest result, and is dismissible', () => {
  const offered = notice('a', '2026-09-25T00:00:00Z', { actions: [{ action: 'view_changes', label: '查看变化' }] });
  const html = renderToStaticMarkup(h(ExecutionNoticeCard, { controller, run: run([offered]), notice: offered, onDismiss() {} }));
  assert.match(html, /新增 3 个对象，可在 Rhino 中按 Ctrl\+Z 撤销/);
  assert.deepEqual(buttons(html), ['查看变化', '忽略']);
  assert.match(html, /role="status"/, 'a live status, never a modal or a blocking question');
  const running = { ...offered, actionResults: [{ action: 'view_changes' as const, clientRequestId: 'r', state: 'running' as const, message: '正在 Rhino 中选中变化的对象…', requestedAt: '2026-09-25T00:00:01Z' }] };
  const busy = renderToStaticMarkup(h(ExecutionNoticeCard, { controller, run: run([running]), notice: running, onDismiss() {} }));
  assert.match(busy, /正在 Rhino 中选中变化的对象…/); assert.equal([...busy.matchAll(/<button[^>]*disabled=""[^>]*>/g)].length, 1);
  const late = { ...offered, actionResults: [{ ...running.actionResults[0]!, state: 'succeeded' as const, message: '已在 Rhino 中选中变化的对象', modelDelivery: 'undelivered' as const }] };
  assert.match(renderToStaticMarkup(h(ExecutionNoticeCard, { controller, run: run([late]), notice: late, onDismiss() {} })), /助手未收到这次结果/);
  const none = notice('c', '2026-09-25T00:00:00Z', { headline: '脚本执行失败，模型未被修改' });
  assert.deepEqual(buttons(renderToStaticMarkup(h(ExecutionNoticeCard, { controller, run: run([none]), notice: none, onDismiss() {} }))), ['忽略']);
});
