// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  properties: '属性',
  actions: '操作',
};
const en: typeof zh = {
  properties: 'Properties',
  actions: 'Actions',
};

export const cardViewText = pick<typeof zh>({ zh, en });
export const cardViewTextByLocale = { zh, en };
