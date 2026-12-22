// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
export const workerPickerText = pick({
  zh: { label: '子任务模型', automatic: '自动选择', hint: '仅影响子 agent；主对话模型保持不变。', busy: '当前任务的子模型已固定；下次任务可更改。' },
  en: { label: 'Worker model', automatic: 'Automatic', hint: 'Applies to subagents; the main conversation model stays the same.', busy: 'The active task keeps its selected worker models. Change this for the next task.' },
});
