// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  markLimit: '本页标注过多（超过 255 处），无法在保持编号的前提下修改；请先删除部分标注。',
  saving: '分组与连线正在保存，请稍后再试。',
  annotationUndo: '标注无法在此撤销。',
  relationUndo: '连线无法在此撤销。',
  localUndo: '本机资料无法在此撤销。',
  localMarkUndo: '本机标注无法在此撤销。',
  restoreFailed: '分组与连线未能完整恢复，请刷新后查看。',
};
const en: typeof zh = {
  markLimit: 'This page has more than 255 marks. Delete some marks before editing to preserve their numbering.',
  saving: 'Groups and links are being saved. Try again shortly.',
  annotationUndo: 'Marks cannot be undone here.',
  relationUndo: 'Links cannot be undone here.',
  localUndo: 'Local files cannot be undone here.',
  localMarkUndo: 'Local marks cannot be undone here.',
  restoreFailed: 'Groups and links could not be fully restored. Refresh to check.',
};

export const canvasHistoryText = pick<typeof zh>({ zh, en });
export const canvasHistoryTextByLocale = { zh, en };
