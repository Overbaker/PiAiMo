// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  close: '关闭专注模式 (Esc)',
};
const en: typeof zh = {
  close: 'Close focus mode (Esc)',
};

export const focusModeText = pick<typeof zh>({ zh, en });
export const focusModeTextByLocale = { zh, en };
