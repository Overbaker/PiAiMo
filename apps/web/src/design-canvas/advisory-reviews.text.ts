// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  title: '复核义务',
  refresh: '刷新复核',
  reason: '豁免理由',
  waive: '附理由豁免',
  waived: '已豁免',
  pending: '待复核',
  pass: '通过',
  fail: '未通过',
  unknown: '未知',
  obligationLabel: (id: string, state: string) => `${id}: ${state}`,
  reasonLabel: (id: string) => `${zh.reason}: ${id}`,
};

const en: typeof zh = {
  title: 'Review obligations',
  refresh: 'Refresh reviews',
  reason: 'Waiver reason',
  waive: 'Waive with reason',
  waived: 'Waived',
  pending: 'Pending',
  pass: 'Passed',
  fail: 'Failed',
  unknown: 'Unknown',
  obligationLabel: (id: string, state: string) => `${id}: ${state}`,
  reasonLabel: (id: string) => `${en.reason}: ${id}`,
};

export const advisoryReviewsTextByLocale = { zh, en };
export const advisoryReviewsText = pick<typeof zh>({ zh, en });
