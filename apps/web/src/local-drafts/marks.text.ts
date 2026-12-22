// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  editHere: '修改此处',
};
const en: typeof zh = {
  editHere: 'Edit here',
};
export const marksTextByLocale = { zh, en };
export const marksText = pick<typeof zh>(marksTextByLocale);
