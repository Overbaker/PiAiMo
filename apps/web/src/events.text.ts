// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  succeeded: '已完成',
  failed: '任务失败',
  blocked: '已受阻',
  cancelled: '已取消',
  abandoned: '已关闭跟踪',
  accepted: '已受理',
  running: '正在处理',
  waitingInput: '等待补充',
  cancelling: '取消处理中',
  interrupted: '运行已中断',
  recoveryRequired: '执行结果待核查',
  ended: '实时连接已结束，正在恢复同一会话。',
  expiredCursor: '事件游标已过期，需要重新读取会话。',
  disconnected: '实时连接中断，正在恢复同一会话。',
  incompleteMessage: '实时连接包含未完成消息，需要重新同步。',
  messageLimit: '事件消息超限。',
};
const en: typeof zh = {
  succeeded: 'Completed',
  failed: 'Task failed',
  blocked: 'Blocked',
  cancelled: 'Cancelled',
  abandoned: 'Tracking closed',
  accepted: 'Accepted',
  running: 'Running',
  waitingInput: 'Waiting for input',
  cancelling: 'Cancelling',
  interrupted: 'Run interrupted',
  recoveryRequired: 'Execution result needs review',
  ended: 'The live connection ended. Reconnecting to the same conversation.',
  expiredCursor: 'The event cursor expired. Reload the conversation.',
  disconnected: 'The live connection was interrupted. Reconnecting to the same conversation.',
  incompleteMessage: 'The live connection contains an incomplete message. Sync again.',
  messageLimit: 'The event message exceeds the size limit.',
};
export const eventsTextByLocale = { zh, en };
export const eventsText = pick<typeof zh>(eventsTextByLocale);
