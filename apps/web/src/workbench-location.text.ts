// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from './i18n.js';

const zh = {
  invalidLink: '工作台链接无效。',
};
const en: typeof zh = {
  invalidLink: 'The workbench link is invalid.',
};
export const workbenchLocationTextByLocale = { zh, en };
export const workbenchLocationText = pick<typeof zh>(workbenchLocationTextByLocale);
