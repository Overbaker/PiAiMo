// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  invalidImage: '图像内容无效',
  readFailed: '内容读取失败，请重试。',
  syntaxError: (message: string | number) => `流程图语法有误：${message}`,
  unavailable: '预览暂不可用。',
  loading: '正在载入…',
  tooLarge: '文件超过 1 MiB 预览上限，可下载查看。',
  formatSvg: 'SVG',
  formatHtml: 'HTML',
  formatMermaid: 'Mermaid 流程图',
};

export const en: typeof zh = {
  invalidImage: 'Invalid image content',
  readFailed: 'Could not read the content. Try again.',
  syntaxError: (message: string | number) => `Flowchart syntax error: ${message}`,
  unavailable: 'Preview temporarily unavailable.',
  loading: 'Loading…',
  tooLarge: 'File exceeds the 1 MiB preview limit. Download it to view.',
  formatSvg: 'SVG',
  formatHtml: 'HTML',
  formatMermaid: 'Mermaid diagram',
};

export const visualPreviewText = pick<typeof zh>({ zh, en });
