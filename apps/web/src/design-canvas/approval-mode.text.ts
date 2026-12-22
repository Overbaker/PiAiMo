// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  auto: '自动执行',
  operation: '优先领域操作',
  csharp: '使用 C#',
  python: '使用 Python',
  yolo: 'YOLO（自动确认）',
};

const en: typeof zh = {
  auto: 'Run automatically',
  operation: 'Prefer domain operations',
  csharp: 'Use C#',
  python: 'Use Python',
  yolo: 'YOLO (auto-confirm)',
};

export const approvalModeTextByLocale = { zh, en };
export const approvalModeText = pick<typeof zh>({ zh, en });
