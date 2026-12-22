// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  drawOnCard: (title: string) => `在「${title}」上绘制`,
  markOnCard: (title: string) => `在「${title}」上点击或拖出区域以标注`,
};
const en: typeof zh = {
  drawOnCard: (title: string) => `Draw on “${title}”`,
  markOnCard: (title: string) => `Click or drag a region on “${title}” to annotate`,
};

export const drawSurfaceText = pick<typeof zh>({ zh, en });
export const drawSurfaceTextByLocale = { zh, en };
