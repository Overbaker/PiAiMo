// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  geometryLimit: '压缩几何超过预览限制。',
  decodeFailed: '模型解码失败',
};
const en: typeof zh = {
  geometryLimit: 'The compressed geometry exceeds the preview limit.',
  decodeFailed: 'Model decoding failed',
};
export const meshoptWorkerTextByLocale = { zh, en };
export const meshoptWorkerText = pick<typeof zh>(meshoptWorkerTextByLocale);
