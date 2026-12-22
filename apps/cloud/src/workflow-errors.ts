// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionSnapshot } from '@aimo/contracts';
import { CloudError } from './store.js';

export type CompletionBlocker = Pick<ExecutionSnapshot, 'executionId' | 'outcome' | 'resultCompleteness'> & { code?: string; nextAction: string };

/** Internal tool detail, kept separate from the public ApiError schema. */
export class CompletionBlockedError extends CloudError {
  constructor(readonly blockers: CompletionBlocker[]) {
    super(409, 'completion_unverified', 'execution', 'Original execution results remain incomplete. Call aimo_reconcile for each blocker. Changing summary or artifactRefs cannot resolve this; if recovery stays blocked, report the incomplete delivery.', { executionId: blockers[0]?.executionId }, 'reconcile_first');
  }
}
