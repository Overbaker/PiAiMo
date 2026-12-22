// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  stylesFailed: '源码编辑器样式加载失败，请重新打开。',
};
const en: typeof zh = {
  stylesFailed: 'The source editor styles could not load. Open it again.',
};
export const sourceEditorLoaderTextByLocale = { zh, en };
export const sourceEditorLoaderText = pick<typeof zh>(sourceEditorLoaderTextByLocale);
