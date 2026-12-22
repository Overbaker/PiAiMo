// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  select: '选择',
  dragEmptySpaceToBoxSelectDrag: '拖动空白处框选；按住卡片拖动；空格拖动或中键平移',
  pen: '画笔',
  drawOnAnImageOrPdfCard: '在任何卡片上画即标注，在空白处画即手绘；Shift+拖动框选',
  shapes: '图形',
  dragOnAnImageOrPdfCard: '在任何卡片上或空白处拖出图形；Shift+拖动框选',
  note: '便签',
  capture: '截取 Rhino 视图',
  capturing: '正在截取 Rhino 视图…',
  captureUnavailable: '连接 Rhino 并打开文档后可截图；也可在 Rhino 运行时按 Ctrl+Shift+C，再在画布 Ctrl+V 粘贴',
  clickEmptyCanvasSpaceToPlaceA: '点击画布空白处放置便签',
};

const en: typeof zh = {
  select: 'Select',
  dragEmptySpaceToBoxSelectDrag: 'Drag empty space to box-select; drag a card to move it; use space-drag or the middle button to pan',
  pen: 'Pen',
  drawOnAnImageOrPdfCard: 'Draw on any card to annotate it, or on empty space to sketch; Shift-drag to box-select',
  shapes: 'Shapes',
  dragOnAnImageOrPdfCard: 'Drag on any card or empty space to draw a shape; Shift-drag to box-select',
  note: 'Note',
  capture: 'Capture Rhino view',
  capturing: 'Capturing Rhino view…',
  captureUnavailable: 'Connect Rhino and open a document to capture a view; or, with Rhino running, press Ctrl+Shift+C and paste on the canvas with Ctrl+V',
  clickEmptyCanvasSpaceToPlaceA: 'Click empty canvas space to place a note',
};

export const canvasToolsTextByLocale = { zh, en };
export const canvasToolsText = pick<typeof zh>(canvasToolsTextByLocale);
