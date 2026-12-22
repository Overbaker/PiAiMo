// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  rhinoDocument: 'Rhino 文档',
  captureMarked: (suffix: string) => `截取 Rhino 视图（在截图上标出选中对象）${suffix}`,
  capturePlain: (suffix: string) => `截取 Rhino 视图（不标出选中对象）${suffix}`,
  otherViews: '截取其他 Rhino 视图…',
  incomplete: '截图回执不完整，未放置卡片。',
  captured: '已放置 Rhino 视图截图；可标注后作为输入',
  done: '文档操作已完成',
  readFailed: '视角记录读取失败，请重试。',
  restored: (count: number, missing: string) => `已在 Rhino 中恢复此视角，选中 ${count} 个对象${missing}`,
  missing: (count: number) => `；${count} 个拍摄时选中的对象已不存在`,
  closed: '拍摄时的 Rhino 文档当前未打开；未做任何更改。',
};
const en: typeof zh = {
  rhinoDocument: 'Rhino document',
  captureMarked: (suffix: string) => `Capture Rhino view (mark selected objects)${suffix}`,
  capturePlain: (suffix: string) => `Capture Rhino view (without selection marks)${suffix}`,
  otherViews: 'Capture other Rhino views…',
  incomplete: 'The capture receipt is incomplete. No card was placed.',
  captured: 'Rhino view capture placed; annotate it to use as input',
  done: 'Document action completed',
  readFailed: 'The view record could not be read. Try again.',
  restored: (count: number, missing: string) => `View restored in Rhino with ${count} ${count === 1 ? 'object' : 'objects'} selected${missing}`,
  missing: (count: number) => `; ${count} ${count === 1 ? 'object selected in the capture no longer exists' : 'objects selected in the capture no longer exist'}`,
  closed: 'The Rhino document used for this capture is closed. Nothing was changed.',
};

export const viewCaptureText = pick<typeof zh>({ zh, en });
export const viewCaptureTextByLocale = { zh, en };
