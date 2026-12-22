// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workbenchLocationText as text } from './workbench-location.text.js';
export interface WorkbenchLocation { projectId: string; boardId: string; cardId?: string; runId?: string }
const validId = (id: string | null): id is string => !!id && /^[A-Za-z0-9._:-]{1,128}$/.test(id);
export function readWorkbenchLocation(hash: string): WorkbenchLocation | null {
  const parts = new URLSearchParams(hash.replace(/^#/, '')); const projectId = parts.get('project'); const boardId = parts.get('board');
  if (!projectId && !boardId) return null;
  const cardId = parts.get('card'), runId = parts.get('run');
  if (!validId(projectId) || !validId(boardId) || cardId && !validId(cardId) || runId && !validId(runId) || cardId && runId) throw new Error(text.invalidLink);
  return { projectId, boardId, ...(cardId ? { cardId } : {}), ...(runId ? { runId } : {}) };
}
export function workbenchUrl(base: string, value: WorkbenchLocation): string {
  const url = new URL(base); const parts = new URLSearchParams({ project: value.projectId, board: value.boardId });
  if (value.cardId) parts.set('card', value.cardId); if (value.runId) parts.set('run', value.runId);
  url.hash = parts.toString(); return url.href;
}
