// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  released: '3D 视图已释放给其他预览，可重新展开。',
  saved: '视角与备注已保存。',
  saveFailed: '保存失败，备注仍保留。',
  referenced: '这个视角与备注已加入本次输入。',
  referenceFailed: '引用未保存。',
  modelView: '模型视角',
  collapse: '收起模型视图',
  expand: '展开模型视图',
  regionReplay: '模型标记区域回放',
  regionMark: '模型视图区域标记',
  marked: '区域已标记，引用时将携带标记时的视角。',
  cancelMark: '取消区域标记',
  mark: '标记视图区域',
  clearMark: '清除区域标记',
  replay: '回放标记区域',
  savedRegion: '已保存视图区域',
  region: (x: string | number, y: string | number, width: string | number, height: string | number) => `视图区域：${x}%, ${y}% · ${width}% × ${height}%`,
  referenceNote: '视图参考：当前模型没有已验证的宿主构件映射。',
  note: '模型视图备注',
  save: '保存当前视角',
  reference: '引用这个视角',
  restore: '恢复已存视角',
};

export const en: typeof zh = {
  released: '3D view released for another preview. You can expand it again.',
  saved: 'View and note saved.',
  saveFailed: 'Save failed. Your note is retained.',
  referenced: 'This view and note have been added to the current input.',
  referenceFailed: 'Reference was not saved.',
  modelView: 'Model view',
  collapse: 'Collapse model view',
  expand: 'Expand model view',
  regionReplay: 'Model marked region replay',
  regionMark: 'Mark a model view region',
  marked: 'Region marked. The reference will include the view used when marking it.',
  cancelMark: 'Cancel region mark',
  mark: 'Mark view region',
  clearMark: 'Clear region mark',
  replay: 'Replay marked region',
  savedRegion: 'Saved view region',
  region: (x: string | number, y: string | number, width: string | number, height: string | number) => `View region: ${x}%, ${y}% · ${width}% × ${height}%`,
  referenceNote: 'View reference: this model has no verified host component mapping.',
  note: 'Model view note',
  save: 'Save current view',
  reference: 'Reference this view',
  restore: 'Restore saved view',
};

export const modelViewText = pick<typeof zh>({ zh, en });
