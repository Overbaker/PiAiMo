// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  group: '分组',
  cardCount: (title: string, count: number) => `${title} · ${count} 张`,
};
const en: typeof zh = {
  group: 'Group',
  cardCount: (title: string, count: number) => `${title} · ${count} ${count === 1 ? 'card' : 'cards'}`,
};

export const referenceSelectionText = pick<typeof zh>({ zh, en });
export const referenceSelectionTextByLocale = { zh, en };
