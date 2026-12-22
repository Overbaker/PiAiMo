// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  pixiUnavailable: '海量 2D 渲染器（PixiJS）尚未提供，此卡片仅显示预览图。',
  noRenderer: '此场景类型没有可用的渲染器。',
  previewFailed: '3D 预览无法启动，可重试。',
  startFailed: '场景无法启动，可重试。',
  displayFailed: '场景无法显示，可重试。',
};

export const en: typeof zh = {
  pixiUnavailable: 'The large-scale 2D renderer (PixiJS) is not available yet. This card shows only a preview image.',
  noRenderer: 'No renderer is available for this scene type.',
  previewFailed: 'Could not start the 3D preview. Try again.',
  startFailed: 'Could not start the scene. Try again.',
  displayFailed: 'Could not display the scene. Try again.',
};

export const sceneRendererText = pick<typeof zh>({ zh, en });
