// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

export const zh = {
  acquisitionNote: '最后一张预览不可见或未取景，属证据采集故障，不是几何差异',
  pending: '视觉待复核',
  revise: '需要调整',
  passed: '视觉已复核',
  blocked: '视觉复核受阻',
  waived: '已按用户范围变更解除',
  passDecision: '通过',
  reviseDecision: '需调整',
  blockedDecision: '受阻',
  awaitingReview: '待本轮复核',
  acquisitionBlocked: '视觉证据采集受阻',
  earlier: '上一轮',
  current: '本轮',
  titleStatus: (title: string | number, status: string | number) => `${title} · ${status}`,
  note: (note: string | number) => `（${note}）`,
  review: (decision: string | number, observation: string | number) => ` ${decision}：${observation}`,
};

export const en: typeof zh = {
  acquisitionNote: 'The last preview is invisible or unframed. This is an evidence capture failure, not a geometry difference',
  pending: 'Visual review pending',
  revise: 'Adjustments needed',
  passed: 'Visual review complete',
  blocked: 'Visual review blocked',
  waived: 'Released following a user scope change',
  passDecision: 'Passed',
  reviseDecision: 'Needs adjustment',
  blockedDecision: 'Blocked',
  awaitingReview: 'Awaiting this run’s review',
  acquisitionBlocked: 'Visual evidence capture blocked',
  earlier: 'Previous run',
  current: 'Current run',
  titleStatus: (title: string | number, status: string | number) => `${title} · ${status}`,
  note: (note: string | number) => `(${note})`,
  review: (decision: string | number, observation: string | number) => ` ${decision}: ${observation}`,
};

export const visualObligationText = pick<typeof zh>({ zh, en });
