// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Journal, JournalRecord } from './journal.js';

/**
 * Declared Connector storage (H7, task 5.7). Every bound here either refuses new work when reached
 * or removes only content that is no longer evidence. Execution identities, request digests,
 * RunIds, raw Router responses and upload receipts live in the journal and are never deleted.
 */
export const connectorStorageDeclaration = Object.freeze({
  journal: Object.freeze({ maxExecutions: 100_000, onLimit: 'journal_capacity: new admission is refused; no identity is deleted' }),
  diagnostics: Object.freeze({ maxRecords: 10_000, retention: 'oldest first; never a record of an unsettled execution' }),
  transfer: Object.freeze({ maxFileBytes: 128 * 1024 * 1024, onLimit: 'artifact_too_large: the transfer is refused before bytes are written' }),
  workspace: Object.freeze({
    retentionMs: 7 * 24 * 60 * 60 * 1000,
    retention: 'per-run input/output files of settled executions older than the retention age; unsettled, unknown or unmapped directories are kept',
  }),
  volume: Object.freeze({ onMissing: 'journal_missing: startup refuses; an empty journal is never created in place of an initialized one', onCorrupt: 'journal_corrupt: integrity check fails closed' }),
});

/** Result delivered, acknowledged and complete (or explicitly closed): its local files are no longer evidence. */
export function settled(row: JournalRecord): boolean {
  if (row.transferClosed) return true;
  return !!row.result && row.snapshot.dispatchState === 'terminal' && row.snapshot.outcome !== 'unknown'
    && row.snapshot.resultCompleteness === 'complete' && row.acknowledgedRevision >= row.snapshot.revision;
}

export interface WorkspacePruneResult { removed: string[]; kept: number; unmapped: number }

/**
 * Removes the per-run workspace directories of settled executions received before `now - retentionMs`.
 * Only real directories directly under the workspace that are named by a journal RunId are candidates;
 * links and unknown names are never followed or removed. The journal itself is not modified, so a
 * repeated submission of an old executionId still resolves to its original record.
 */
export function pruneWorkspace(journal: Journal, workspace: string, options: { now?: number; retentionMs?: number } = {}): WorkspacePruneResult {
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? connectorStorageDeclaration.workspace.retentionMs;
  const byRunId = new Map<string, JournalRecord>();
  for (const row of journal.all()) if (row.snapshot.routerRunId) byRunId.set(row.snapshot.routerRunId.toLowerCase(), row);
  const result: WorkspacePruneResult = { removed: [], kept: 0, unmapped: 0 };
  let names: string[];
  try { names = readdirSync(workspace); } catch { return result; }
  for (const name of names) {
    const path = join(workspace, name);
    let directory = false;
    try { const stat = lstatSync(path); directory = stat.isDirectory() && !stat.isSymbolicLink(); } catch { continue; }
    const row = byRunId.get(name.toLowerCase());
    if (!directory || !row) { result.unmapped++; continue; }
    if (!settled(row) || now - Date.parse(row.receivedAt) < retentionMs) { result.kept++; continue; }
    rmSync(path, { recursive: true, force: true });
    result.removed.push(name);
  }
  return result;
}
