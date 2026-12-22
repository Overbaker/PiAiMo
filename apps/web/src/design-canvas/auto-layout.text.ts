// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  foldFlows: '请折叠部分流程后再整理布局。',
  timeout: '布局计算超时，请缩小范围。',
  unavailable: (message: string) => `布局计算暂不可用：${message}`,
  workerFailed: 'Worker启动失败',
  invalidData: '布局返回的数据无效。',
};
const en: typeof zh = {
  foldFlows: 'Fold some workflows before arranging the layout.',
  timeout: 'Layout calculation timed out. Select a smaller area.',
  unavailable: (message: string) => `Layout calculation is unavailable: ${message}`,
  workerFailed: 'Worker failed to start',
  invalidData: 'The layout returned invalid data.',
};

export const autoLayoutText = pick<typeof zh>({ zh, en });
export const autoLayoutTextByLocale = { zh, en };
