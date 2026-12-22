// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  namePrefix: '手绘-',
  renderFailed: '浏览器无法绘制手绘图。',
  encodeFailed: '手绘图编码失败。',
  strokeTooLarge: '这一笔超出了一张手绘的大小，请放大画布后再画。',
  clearSketches: (count: number) => `清除草图（${count}）`,
};
const en: typeof zh = {
  namePrefix: 'Sketch-',
  renderFailed: 'The browser could not render the sketch.',
  encodeFailed: 'The sketch could not be encoded.',
  strokeTooLarge: 'This stroke exceeds the size of one sketch. Zoom in before drawing.',
  clearSketches: (count: number) => `Clear sketches (${count})`,
};

export const canvasInkText = pick<typeof zh>({ zh, en });
export const canvasInkTextByLocale = { zh, en };
