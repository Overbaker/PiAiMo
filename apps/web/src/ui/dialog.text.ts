// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  close: '关闭',
};
const en: typeof zh = {
  close: 'Close',
};
export const dialogTextByLocale = { zh, en };
export const dialogText = pick<typeof zh>(dialogTextByLocale);
