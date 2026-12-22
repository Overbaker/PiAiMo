// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  invalid: '模块创建恢复记录无效。',
  unconfirmed: '这份快照已有未确认的模块创建，请先核查原请求。',
  checkFirst: '请先核查尚未确认的模块创建。',
};

export const en: typeof zh = {
  invalid: 'Invalid module creation recovery record.',
  unconfirmed: 'This snapshot already has an unconfirmed module creation. Check the original request first.',
  checkFirst: 'Check unconfirmed module creations first.',
};

export const nativeCreateJournalText = pick<typeof zh>({ zh, en });
