// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  region: (left: string, top: string, width: string, height: string) => `草图区域：左 ${left}，上 ${top}，宽 ${width}，高 ${height}（相对卡片所示画面）`,
  regionPrefix: '草图区域：',
  imageFailed: '卡片图片载入失败，可在空白画布上画。',
  exportFailed: '草图导出失败。',
  saveFailed: '草图保存失败',
  close: '关闭草图',
  drawLabel: (title: string) => `${title}，在此拖动绘制`,
  undoStroke: '撤销一笔',
  clear: '清除',
  saving: '正在保存…',
  save: '保存草图',
};
const en: typeof zh = {
  region: (left: string, top: string, width: string, height: string) => `Sketch region: left ${left}, top ${top}, width ${width}, height ${height} (relative to the image shown on the card)`,
  regionPrefix: 'Sketch region:',
  imageFailed: 'The card image could not be loaded. You can draw on the blank canvas.',
  exportFailed: 'The sketch could not be exported.',
  saveFailed: 'The sketch could not be saved',
  close: 'Close sketch',
  drawLabel: (title: string) => `${title}, drag here to draw`,
  undoStroke: 'Undo stroke',
  clear: 'Clear',
  saving: 'Saving…',
  save: 'Save sketch',
};

export const sketchPadText = pick<typeof zh>({ zh, en });
export const sketchPadTextByLocale = { zh, en };
