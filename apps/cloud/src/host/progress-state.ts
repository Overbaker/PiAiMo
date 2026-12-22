// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from 'node:sqlite';
import type { ExecutionProgress, HostContext } from '@aimo/host-api';

export interface ProgressExecution {
  executionId: string;
  context: HostContext;
  admittedAt: number;
  progress: ExecutionProgress;
  settlementRevision?: number;
}
export interface PersistedProgress extends ProgressExecution { sequence: number }

export function installProgressSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS host_execution_progress (
    execution_id TEXT PRIMARY KEY NOT NULL,
    tenant TEXT NOT NULL,
    project_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    admitted_at INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    progress_json TEXT NOT NULL
  )`);
  if (!db.prepare("PRAGMA table_info(host_execution_progress)").all().some(row => row.name === 'settlement_revision')) {
    db.exec('ALTER TABLE host_execution_progress ADD COLUMN settlement_revision INTEGER');
  }
}

export function readProgress(db: DatabaseSync, executionId: string): PersistedProgress | undefined {
  const row = db.prepare('SELECT * FROM host_execution_progress WHERE execution_id=?').get(executionId);
  if (!row) return undefined;
  return { executionId, context: {
    tenant: row.tenant as string, principalId: '', projectId: row.project_id as string, conversationId: row.conversation_id as string,
  }, admittedAt: row.admitted_at as number, sequence: row.sequence as number,
  progress: JSON.parse(row.progress_json as string) as ExecutionProgress,
    ...(row.settlement_revision == null ? {} : { settlementRevision: row.settlement_revision as number }) };
}

export function saveProgress(db: DatabaseSync, state: PersistedProgress): void {
  if (!db.isTransaction) throw new Error('Progress requires an event transaction.');
  db.prepare(`INSERT INTO host_execution_progress VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(execution_id) DO UPDATE SET sequence=excluded.sequence, progress_json=excluded.progress_json, settlement_revision=excluded.settlement_revision`)
    .run(state.executionId, state.context.tenant, state.context.projectId, state.context.conversationId,
      state.admittedAt, state.sequence, JSON.stringify(state.progress), state.settlementRevision ?? null);
}

const stageOrder: Record<ExecutionProgress['stage'], number> = {
  admitted: 0, dispatched: 1, running: 2, returning: 3,
  succeeded: 4, failed: 4, cancelled: 4, timed_out: 4, unknown: 4,
};
export function terminalProgress(progress: ExecutionProgress): boolean { return stageOrder[progress.stage] === 4; }

export function mergeProgress(previous: ExecutionProgress | undefined, incoming: ExecutionProgress, elapsedMs: number, previousRevision?: number, incomingRevision?: number): ExecutionProgress {
  const authoritative = incomingRevision !== undefined && incomingRevision > (previousRevision ?? -1);
  const refinesUnknown = previous?.stage === 'unknown' && terminalProgress(incoming) && incoming.stage !== 'unknown' && authoritative;
  if (previous && terminalProgress(previous) && !refinesUnknown) return { ...previous };
  if (incomingRevision !== undefined && previousRevision !== undefined && incomingRevision < previousRevision) return { ...previous! };
  if (!Number.isFinite(incoming.elapsedMs) || incoming.elapsedMs < 0 || !Number.isFinite(Date.parse(incoming.lastObservedAt))) {
    throw new Error('Execution progress has invalid timing.');
  }
  const newerObservation = !previous || Date.parse(incoming.lastObservedAt) > Date.parse(previous.lastObservedAt);
  const stale = previous && Date.parse(incoming.lastObservedAt) < Date.parse(previous.lastObservedAt) && !authoritative;
  const stage = previous && (stale || stageOrder[previous.stage] > stageOrder[incoming.stage]) ? previous.stage : incoming.stage;
  return {
    stage, ...(stageOrder[stage] === 4 ? { outcome: stage as NonNullable<ExecutionProgress['outcome']> } : {}),
    elapsedMs: Math.floor(Math.max(0, elapsedMs, incoming.elapsedMs, previous?.elapsedMs ?? 0)),
    lastObservedAt: newerObservation ? incoming.lastObservedAt : previous!.lastObservedAt,
    uiThread: newerObservation ? incoming.uiThread : previous!.uiThread,
  };
}
