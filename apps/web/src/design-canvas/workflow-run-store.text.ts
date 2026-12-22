// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  stepLimit: (title: string, limits: string) => `${title}：${limits}`,
  separator: '；',
  noBinding: '此运行没有冻结的文档绑定记录',
  readFailed: '工作流状态暂时不可读取，已保留上次状态。',
  definitionUnread: '无法读取此运行的流程定义。',
  freezeFailed: '冻结未完成，请重试。',
  runUnread: '工作流运行尚未读取',
  notFrozen: '新定义尚未冻结，不能重跑。',
  bindingRequired: '此运行没有冻结的文档绑定记录，不能重跑。',
  freezing: '正在冻结新定义…',
  definitionFailed: '新定义冻结未通过，请修改后重新冻结。',
  noPanel: '没有打开的工作流运行',
  chooseStepsOrInputs: '请选择要重跑的步骤，或修改流程输入',
  chooseSteps: '请选择要重跑的步骤',
  inputError: (title: string | undefined, error: string | undefined) => `输入「${title}」：${error}`,
  previewRequired: '请先预览受影响的步骤',
  notRunnable: '当前不能执行',
  definitionSuffix: (definition: string) => `，使用${definition}`,
  frozenDraft: '重新冻结的草稿',
  publishedVersion: (version: number) => `已发布版本 v${version}`,
  accepted: (ordinal: number | string, definition: string) => `已受理重跑（第 ${ordinal} 次运行${definition}）；受影响步骤在新结果核验前标为待更新。`,
  uncertain: (message: string) => `${message} 结果尚未确认；再次提交会用同一请求核对，不会重复受理。`,
  adopted: (ordinal: number | string, title: string) => `已采用第 ${ordinal} 次运行的结果作为「${title}」的后续基准；旧结果与宿主文档不变。`,
  unconfirmed: '操作结果尚未确认。',
};
const en: typeof zh = {
  stepLimit: (title: string, limits: string) => `${title}: ${limits}`,
  separator: '; ',
  noBinding: 'This run has no frozen document binding record',
  readFailed: 'Workflow status is temporarily unavailable. The last status is kept.',
  definitionUnread: 'Could not read this run\'s workflow definition.',
  freezeFailed: 'Freezing did not complete. Try again.',
  runUnread: 'Workflow run has not been read',
  notFrozen: 'The new definition has not been frozen and cannot be rerun.',
  bindingRequired: 'This run has no frozen document binding record and cannot be rerun.',
  freezing: 'Freezing the new definition…',
  definitionFailed: 'The new definition could not be frozen. Edit it, then freeze again.',
  noPanel: 'No workflow run is open',
  chooseStepsOrInputs: 'Choose steps to rerun or change the workflow inputs',
  chooseSteps: 'Choose steps to rerun',
  inputError: (title: string | undefined, error: string | undefined) => `Input “${title}”: ${error}`,
  previewRequired: 'Preview affected steps first',
  notRunnable: 'Cannot run now',
  definitionSuffix: (definition: string) => `, using ${definition}`,
  frozenDraft: 'the newly frozen draft',
  publishedVersion: (version: number) => `published version v${version}`,
  accepted: (ordinal: number | string, definition: string) => `Rerun accepted (run ${ordinal}${definition}); affected steps need updating until the new results are verified.`,
  uncertain: (message: string) => `${message} The result is unconfirmed. Submitting again checks the same request without accepting it twice.`,
  adopted: (ordinal: number | string, title: string) => `Results from run ${ordinal} adopted as the future baseline for “${title}”. Old results and host documents stay unchanged.`,
  unconfirmed: 'The result is unconfirmed.',
};

export const workflowRunStoreTextByLocale = { zh, en };
export const workflowRunStoreText = pick<typeof zh>({ zh, en });
