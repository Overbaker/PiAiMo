// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  failed: '文件校验失败。',
};
const en: typeof zh = {
  failed: 'File verification failed.',
};
export const workerTextByLocale = { zh, en };
export const workerText = pick<typeof zh>(workerTextByLocale);
