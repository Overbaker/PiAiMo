// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  cancelled: '资料准备已取消。',
  failed: '文件校验失败，请重试。',
};
const en: typeof zh = {
  cancelled: 'File preparation was cancelled.',
  failed: 'File verification failed. Try again.',
};
export const hashTextByLocale = { zh, en };
export const hashText = pick<typeof zh>(hashTextByLocale);
