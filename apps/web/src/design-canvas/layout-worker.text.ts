// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  limit: '布局规模超出当前限制。',
  invalidNodes: '布局节点无效。',
  failed: '布局失败。',
};
const en: typeof zh = {
  limit: 'The layout exceeds the current size limit.',
  invalidNodes: 'Invalid layout nodes.',
  failed: 'Layout failed.',
};

export const layoutWorkerText = pick<typeof zh>({ zh, en });
export const layoutWorkerTextByLocale = { zh, en };
