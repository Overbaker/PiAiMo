// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  versionTitle: (title: string, version: number) => `${title} · v${version}`,
  workflow: '工作流',
  noPanel: '没有打开的流程',
  freezeFailed: '流程冻结未通过，请按提示修改后重新冻结。',
  freezing: '正在冻结流程…',
  inputError: (title: string | undefined, error: string | undefined) => `输入「${title}」：${error}`,
  accepted: '服务已受理运行；任务卡会出现在流程卡片旁，状态随任务刷新。',
  submitUnconfirmed: '提交结果尚未确认。',
  uncertain: (message: string) => `${message} 结果尚未确认；再次提交会用同一请求核对，不会重复受理。`,
  attachFailed: (reason: string) => `运行已受理，但放入任务区失败：${reason}`,
  retry: '请重试',
  operationFailed: '操作未完成，请重试。',
};
const en: typeof zh = {
  versionTitle: (title: string, version: number) => `${title} · v${version}`,
  workflow: 'Workflow',
  noPanel: 'No workflow is open',
  freezeFailed: 'Workflow freezing failed. Follow the guidance, then freeze again.',
  freezing: 'Freezing workflow…',
  inputError: (title: string | undefined, error: string | undefined) => `Input “${title}”: ${error}`,
  accepted: 'The service accepted the run. A task card will appear beside the workflow card; its status follows task refreshes.',
  submitUnconfirmed: 'Submission is unconfirmed.',
  uncertain: (message: string) => `${message} The result is unconfirmed. Submitting again checks the same request without accepting it twice.`,
  attachFailed: (reason: string) => `The run was accepted, but could not be added to the task area: ${reason}`,
  retry: 'Try again',
  operationFailed: 'Operation did not complete. Try again.',
};

export const workflowLaunchStoreTextByLocale = { zh, en };
export const workflowLaunchStoreText = pick<typeof zh>({ zh, en });
