// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  change: '修改',
  reference: '参考',
  highlight: '高亮',
  thin: '细',
  medium: '中',
  thick: '粗',
  rectangle: '矩形',
  ellipse: '椭圆',
  arrow: '箭头',
  line: '直线',
};
const en: typeof zh = {
  change: 'Change',
  reference: 'Reference',
  highlight: 'Highlight',
  thin: 'Thin',
  medium: 'Medium',
  thick: 'Thick',
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  arrow: 'Arrow',
  line: 'Line',
};

export const drawingText = pick<typeof zh>({ zh, en });
export const drawingTextByLocale = { zh, en };
