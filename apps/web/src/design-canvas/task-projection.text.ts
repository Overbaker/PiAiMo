// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  pending: '待开始',
  running: '进行中',
  verifying: '待核验',
  completed: '已核验完成',
  blocked: '任务受阻',
  waitingInput: '等待补充',
  cancelled: '已取消',
  unknown: '结果待核查',
  skipped: '已跳过',
  failed: '任务失败',
  blockedOutcome: '已受阻',
  abandoned: '已关闭跟踪',
  cancelling: '正在取消，等待确认',
  interrupted: '运行已中断',
  finalVerification: '等待最终核验',
  beforeCancel: (message: string) => `取消前已出现：${message}`,
};

const en: typeof zh = {
  pending: 'Not started',
  running: 'In progress',
  verifying: 'Awaiting verification',
  completed: 'Verified complete',
  blocked: 'Task blocked',
  waitingInput: 'Waiting for input',
  cancelled: 'Cancelled',
  unknown: 'Result needs checking',
  skipped: 'Skipped',
  failed: 'Task failed',
  blockedOutcome: 'Blocked',
  abandoned: 'Tracking closed',
  cancelling: 'Cancelling, awaiting confirmation',
  interrupted: 'Run interrupted',
  finalVerification: 'Awaiting final verification',
  beforeCancel: (message: string) => `Reported before cancellation: ${message}`,
};

export const taskProjectionTextByLocale = { zh, en };
export const taskProjectionText = pick<typeof zh>({ zh, en });
