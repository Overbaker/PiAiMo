// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  label: (readOnly: boolean, filename: string) => `${readOnly ? '源码查看' : '源码编辑'} ${filename}`,
};
const en: typeof zh = {
  label: (readOnly: boolean, filename: string) => `${readOnly ? 'View source' : 'Edit source'} ${filename}`,
};
export const sourceEditorTextByLocale = { zh, en };
export const sourceEditorText = pick<typeof zh>(sourceEditorTextByLocale);
