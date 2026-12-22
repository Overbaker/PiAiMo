// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { RunIntent } from '@aimo/contracts/web';

export const REFERENCE_ONLY_INTENT = '请分析所选参考资料，概括主要设计信息并指出需要确认的问题。仅做分析，不修改模型。'; // han-allow: model-only default intent; interface language must not change model instructions

export function composerIntent(text: string, hasReferences: boolean): string | null {
  return text.trim() || (hasReferences ? REFERENCE_ONLY_INTENT : null);
}

export function shouldSubmitComposer(event: { key: string; shiftKey?: boolean; altKey?: boolean; isComposing?: boolean; defaultPrevented?: boolean; keyCode?: number }, composing: boolean, compositionEndedAt: number | null, now: number): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.defaultPrevented && !event.isComposing && !composing && event.keyCode !== 229 && (compositionEndedAt === null || now - compositionEndedAt >= 120);
}

/** The server revision changes on save; the user's intended inputs must not change with it. */
export function sameSubmissionInput(before: RunIntent, after: RunIntent): boolean {
  return JSON.stringify({ ...before, clientRequestId: '', expectedBoardRevision: 0 }) === JSON.stringify({ ...after, clientRequestId: '', expectedBoardRevision: 0 });
}
