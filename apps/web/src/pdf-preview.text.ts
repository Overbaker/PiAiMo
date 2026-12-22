// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  cannotDraw: '当前浏览器无法绘制 PDF 页面。',
  previewFailed: 'PDF 页面预览生成失败。',
  pageLimit: (n: number) => `PDF 只有 ${n} 页。`,
};
const en: typeof zh = {
  cannotDraw: 'This browser cannot render PDF pages.',
  previewFailed: 'The PDF page preview could not be created.',
  pageLimit: (n: number) => `The PDF has only ${n} ${n === 1 ? 'page' : 'pages'}.`,
};
export const pdfPreviewTextByLocale = { zh, en };
export const pdfPreviewText = pick<typeof zh>(pdfPreviewTextByLocale);
