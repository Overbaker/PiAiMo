// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  readonlyLinks: '这个分组还有只读连线，无法解除分组。',
};
const en: typeof zh = {
  readonlyLinks: 'This group still has read-only links and cannot be ungrouped.',
};

export const groupRelationsText = pick<typeof zh>({ zh, en });
export const groupRelationsTextByLocale = { zh, en };
