// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  refresh: '刷新宿主',
  refreshing: '正在刷新宿主…',
  snapshot: '宿主快照更新时间',
  absent: '尚未收到快照时间',
  awaiting: '等待快照事件确认时间',
  progress: '宿主执行进度',
  elapsed: '已用时',
  observed: '最后观察',
  thread: 'UI 线程',
  cancel: '取消执行',
  requested: '已请求取消执行',
  settled: '执行已结束',
  stages: { admitted: '已受理', dispatched: '已发送', running: '运行中', returning: '返回中', succeeded: '成功', failed: '失败', cancelled: '已取消', timed_out: '超时', unknown: '结果未知' },
  states: { busy: '忙碌', idle: '空闲', unknown: '未知' },
  legacy: 'legacy',
  snapshotLabel: () => `${zh.snapshot}: `,
  elapsedLine: (seconds: number) => `${zh.elapsed}: ${seconds} s`,
  observedLabel: () => `${zh.observed}: `,
  threadLine: (state: string) => `${zh.thread}: ${state}`,
};

const en: typeof zh = {
  refresh: 'Refresh host',
  refreshing: 'Refreshing host…',
  snapshot: 'Host snapshot update time',
  absent: 'Snapshot time not reported',
  awaiting: 'Waiting for snapshot event time',
  progress: 'Host execution progress',
  elapsed: 'Elapsed',
  observed: 'Last observation',
  thread: 'UI thread',
  cancel: 'Cancel execution',
  requested: 'Execution cancellation requested',
  settled: 'Execution settled',
  stages: { admitted: 'Admitted', dispatched: 'Dispatched', running: 'Running', returning: 'Returning', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', timed_out: 'Timed out', unknown: 'Unknown outcome' },
  states: { busy: 'Busy', idle: 'Idle', unknown: 'Unknown' },
  legacy: 'legacy',
  snapshotLabel: () => `${en.snapshot}: `,
  elapsedLine: (seconds: number) => `${en.elapsed}: ${seconds} s`,
  observedLabel: () => `${en.observed}: `,
  threadLine: (state: string) => `${en.thread}: ${state}`,
};

export const conversationControlsTextByLocale = { zh, en };
export const conversationControlsText = pick<typeof zh>({ zh, en });
