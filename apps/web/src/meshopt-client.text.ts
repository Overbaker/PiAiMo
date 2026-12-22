// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  loadFailed: 'Meshopt 模型解码器无法载入。',
  closed: '模型预览已关闭',
};
const en: typeof zh = {
  loadFailed: 'The Meshopt model decoder could not load.',
  closed: 'The model preview is closed',
};
export const meshoptClientTextByLocale = { zh, en };
export const meshoptClientText = pick<typeof zh>(meshoptClientTextByLocale);
