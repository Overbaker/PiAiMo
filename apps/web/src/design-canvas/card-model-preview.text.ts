// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  selectRegion: '框选区域设为约束',
  selectSurface: '约束区域框选',
  selecting: '拖动框选区域；Esc 取消。深度取模型范围，区域可能包含空白。',
  cancelRegion: '取消框选',
  emptyRegion: '框选未覆盖模型范围，请重新框选。',
  downloadFailed: '模型下载失败。',
  released: '已让出 3D 名额，显示上次画面。',
  lastFrame: (name: string | number) => `${name} 上次预览画面`,
  retryOrbit: '重试旋转预览',
  orbit: '旋转预览',
  largeModel: (size: string | number) => `模型 ${size}，首次加载较慢`,
  stopNamed: (name: string | number) => `${name} 停止预览`,
  stop: '停止预览',
  kilobytes: (size: string | number) => `${size} KB`,
  megabytes: (size: string | number) => `${size} MB`,
  orbitNamed: (name: string | number, action: string | number) => `${name} ${action}`,
};

export const en: typeof zh = {
  selectRegion: 'Constrain a box region',
  selectSurface: 'Constraint region selection',
  selecting: 'Drag a rectangle; Esc cancels. Depth follows model bounds; the region may include empty space.',
  cancelRegion: 'Cancel box selection',
  emptyRegion: 'The box misses the model bounds. Select another region.',
  downloadFailed: 'Model download failed.',
  released: '3D slot released. Showing the last frame.',
  lastFrame: (name: string | number) => `${name} last preview frame`,
  retryOrbit: 'Retry orbit preview',
  orbit: 'Orbit preview',
  largeModel: (size: string | number) => `Model ${size}; the first load may take longer`,
  stopNamed: (name: string | number) => `${name} stop preview`,
  stop: 'Stop preview',
  kilobytes: (size: string | number) => `${size} KB`,
  megabytes: (size: string | number) => `${size} MB`,
  orbitNamed: (name: string | number, action: string | number) => `${name} ${action}`,
};

export const cardModelPreviewText = pick<typeof zh>({ zh, en });
