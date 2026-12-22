// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  previewMismatch: '切换预览返回了不匹配的结果。',
  switchIncomplete: '运行时切换尚未完成，请重新预览后重试。',
  operationFailed: '运行时操作失败，请重试。',
};
const en: typeof zh = {
  previewMismatch: 'The switch preview returned a mismatched result.',
  switchIncomplete: 'The runtime switch has not completed. Preview again, then retry.',
  operationFailed: 'Runtime operation failed. Try again.',
};

export const projectRuntimeStateTextByLocale = { zh, en };
export const projectRuntimeStateText = pick<typeof zh>({ zh, en });
