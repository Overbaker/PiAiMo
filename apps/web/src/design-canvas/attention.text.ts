// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  stale: '待复核',
  basisChanged: '依据已变',
  reasonRun: (turn: number, intent: string) => `依据已变 · 第 ${turn} 轮${intent ? `〈${intent}〉` : ''}`,
  reasonOtherRun: '依据已变 · 另一轮的改动',
  reasonHost: '依据已变 · 宿主文档已更新',
  openReason: (reason: string) => `${reason}，查看这一轮`,
  satisfiedCount: (count: number) => `满足 ${count}`,
  satisfiedList: '已确认且未受影响的锚点',
  foldedTurns: (count: number) => `${count} 轮`,
  anchorCounts: (confirmed: number, stale: number, tension: number) => `已确认 ${confirmed} · 待复核 ${stale} · 有张力 ${tension}`,
};
const en: typeof zh = {
  stale: 'Needs review',
  basisChanged: 'Basis changed',
  reasonRun: (turn, intent) => `Basis changed · turn ${turn}${intent ? ` “${intent}”` : ''}`,
  reasonOtherRun: 'Basis changed · another turn changed it',
  reasonHost: 'Basis changed · host document updated',
  openReason: reason => `${reason}; show that turn`,
  satisfiedCount: count => `Satisfied ${count}`,
  satisfiedList: 'Confirmed anchors not affected',
  foldedTurns: count => `${count} turns`,
  anchorCounts: (confirmed, stale, tension) => `Confirmed ${confirmed} · Needs review ${stale} · Tension ${tension}`,
};
export const attentionTextByLocale = { zh, en };
export const attentionText = pick<typeof zh>(attentionTextByLocale);
