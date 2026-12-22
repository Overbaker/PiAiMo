// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionNotice } from '@aimo/contracts/web';
import { executionNoticesText } from './execution-notices.text.js';

const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

export function executionNoticeHeadline(notice: ExecutionNotice, text = executionNoticesText): string {
  if (!notice.messageCode) return notice.kind === 'unknown' ? text.unknown : notice.headline;
  const f = notice.headlineFacts;
  if (!f || (f.subject !== 'script' && f.subject !== 'operation') || typeof f.timedOut !== 'boolean' || (notice.kind !== 'failed' && notice.kind !== 'unexpected_effects')) return notice.headline;
  const verb = text.executionVerb(text[f.subject], f.timedOut, notice.kind === 'unexpected_effects');
  if (notice.messageCode === 'execution_failed_unchanged' && f.changeState === 'unchanged') return text.execution_failed_unchanged(verb);
  if (notice.messageCode === 'execution_changes_unobserved' && (f.changeState === 'unobserved' || f.changeState === 'unconfirmed')) return text.execution_changes_unobserved(verb, f.changeState === 'unconfirmed');
  const rolledBack = notice.messageCode === 'execution_rolled_back' && f.remedy === 'rolled_back';
  if (rolledBack && (f.changeState === 'unchanged' || f.changeState === 'unconfirmed')) return text.execution_rolled_back(verb, '');
  if (!rolledBack && !(notice.messageCode === 'execution_changes_uncounted' && f.changeState === 'uncounted') && !(notice.messageCode === 'execution_changes_observed' && f.changeState === 'observed')) return notice.headline;
  const where = f.documentName || text.targetDocument;
  let detail: string;
  if (f.changeState === 'uncounted') detail = text.uncountedDetail(where);
  else if (f.changeState === 'observed' && count(f.createdCount) && count(f.deletedCount) && (f.modifiedCount === undefined || count(f.modifiedCount))) {
    const parts = [f.createdCount ? text.created(f.createdCount) : '', f.deletedCount ? text.deleted(f.deletedCount) : '', f.modifiedCount ? text.modified(f.modifiedCount) : ''].filter(Boolean);
    if (!parts.length) return notice.headline;
    detail = text.observedDetail(where, parts.join(text.countSeparator));
  } else return notice.headline;
  if (rolledBack) return text.execution_rolled_back(verb, detail);
  const remedy = f.remedy === 'undo' ? text.undoRemedy : f.remedy === 'check' ? text.checkRemedy : undefined;
  if (!remedy) return notice.headline;
  return notice.messageCode === 'execution_changes_uncounted' ? text.execution_changes_uncounted(verb, detail, remedy) : text.execution_changes_observed(verb, detail, remedy);
}
