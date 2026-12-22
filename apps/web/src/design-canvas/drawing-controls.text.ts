// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  penSettings: '画笔设置',
  shapeSettings: '图形设置',
  shape: '图形',
  color: '颜色',
  width: '粗细',
  noteFailed: '备注未保存，请重试。',
  newMark: '刚画的标注',
  noteSaved: '备注已保存',
  marked: '已标注',
  addedInput: '已加入本次输入 · 可撤销',
  close: '关闭',
  notePlaceholder: '加备注（可选），如：这里改成落地窗',
  noteLabel: '标注备注（可选）',
  saving: '保存中…',
  save: '保存',
};
const en: typeof zh = {
  penSettings: 'Pen settings',
  shapeSettings: 'Shape settings',
  shape: 'Shape',
  color: 'Color',
  width: 'Width',
  noteFailed: 'The note was not saved. Try again.',
  newMark: 'New mark',
  noteSaved: 'Note saved',
  marked: 'Marked',
  addedInput: 'Added to this input · Undo available',
  close: 'Close',
  notePlaceholder: 'Add a note (optional), e.g. change this to a floor-to-ceiling window',
  noteLabel: 'Mark note (optional)',
  saving: 'Saving…',
  save: 'Save',
};

export const drawingControlsText = pick<typeof zh>({ zh, en });
export const drawingControlsTextByLocale = { zh, en };
