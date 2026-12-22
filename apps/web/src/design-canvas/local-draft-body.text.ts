// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  text: '文本',
  markdown: 'Markdown',
  model: '3D 模型',
};

export const en: typeof zh = {
  text: 'Text',
  markdown: 'Markdown',
  model: '3D model',
};

export const localDraftBodyText = pick<typeof zh>({ zh, en });
