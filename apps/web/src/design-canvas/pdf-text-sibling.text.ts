// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';
const zh = {
  'no-text': '此 PDF 没有文本层（可能是扫描件），未生成约束起草文本。',
  'source-limit': 'PDF 超过 20 MiB，未抽取约束起草文本。',
  'page-limit': 'PDF 超过 200 页，未抽取约束起草文本。',
  'text-limit': 'PDF 文本超过 256 KiB，未生成约束起草文本。',
  failed: 'PDF 文本未能提取或同步；原 PDF 已保留。',
};
const en: typeof zh = {
  'no-text': 'This PDF has no text layer (it may be a scan). No text was created for drafting constraints.',
  'source-limit': 'The PDF exceeds 20 MiB. Text was not extracted for drafting constraints.',
  'page-limit': 'The PDF exceeds 200 pages. Text was not extracted for drafting constraints.',
  'text-limit': 'The PDF text exceeds 256 KiB. No text was created for drafting constraints.',
  failed: 'PDF text could not be extracted or synced. The original PDF was kept.',
};
export const pdfTextSiblingTextByLocale = { zh, en };
export const pdfTextSiblingText = pick<typeof zh>({ zh, en });
