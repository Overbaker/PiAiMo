// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  readOnly: '只读会话：此会话已冻结，无法修改或执行。',
  back: '返回项目列表',
  browse: '浏览任务区',
};

const en: typeof zh = {
  readOnly: 'Read-only conversation: this conversation is frozen. Editing and execution are disabled.',
  back: 'Back to projects',
  browse: 'Browse task areas',
};

export const frozenWorkspaceTextByLocale = { zh, en };
export const frozenWorkspaceText = pick<typeof zh>({ zh, en });
