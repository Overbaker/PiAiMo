// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeSync, existsSync, fsyncSync, openSync, readFileSync } from 'node:fs';
import type { RunTranscriptBoundary } from '@aimo/contracts';
import type { SessionManager } from '@earendil-works/pi-coding-agent';

/** The subset of a Pi JSONL entry that run boundaries depend on. */
export interface TranscriptEntry {
  type: string; id: string; parentId: string | null;
  customType?: string; data?: unknown;
  message?: { role?: string; stopReason?: string; toolCallId?: string; content?: unknown };
}
export interface ParsedTranscript { header: Record<string, unknown>; entries: TranscriptEntry[]; bytes: number }

export const RUN_START = 'aimo.run', RUN_END = 'aimo.run_end';

/** Complete newline-terminated records only; a torn final write is ignored, a malformed complete record is not. */
export function parseTranscript(text: string): ParsedTranscript {
  const complete = text.slice(0, text.lastIndexOf('\n') + 1);
  const lines = complete.split('\n').filter(line => line.trim());
  const [first, ...rest] = lines.map(line => JSON.parse(line) as Record<string, unknown>);
  if (!first || first.type !== 'session') throw new Error('Pi transcript has no session header.');
  return { header: first, entries: rest as unknown as TranscriptEntry[], bytes: Buffer.byteLength(complete) };
}

/** Root-to-leaf entries; by default the current leaf, which is the last appended entry even after a continuation reset. */
export function branchPath(entries: readonly TranscriptEntry[], leafId = entries.at(-1)?.id): TranscriptEntry[] {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const path: TranscriptEntry[] = [];
  for (let entry = leafId ? byId.get(leafId) : undefined; entry; entry = entry.parentId ? byId.get(entry.parentId) : undefined) {
    if (path.length > entries.length) throw new Error('Pi transcript parent chain is cyclic.');
    path.push(entry);
  }
  if (leafId && !path.length) throw new Error(`Pi transcript entry ${leafId} is missing.`);
  if (path.length && path.at(-1)!.parentId !== null) throw new Error('Pi transcript parent chain is incomplete.');
  return path.reverse();
}

const markerRun = (entry: TranscriptEntry, type: string): string | undefined =>
  entry.type === 'custom' && entry.customType === type ? (entry.data as { runId?: unknown } | undefined)?.runId as string | undefined : undefined;

/** A run owns the entries from its first start marker until another run's start marker; resume markers stay inside. */
export function runSegment(path: readonly TranscriptEntry[], runId: string): { start: number; end: number } | undefined {
  const start = path.findIndex(entry => markerRun(entry, RUN_START) === runId);
  if (start < 0) return;
  const next = path.findIndex((entry, index) => index > start && markerRun(entry, RUN_START) !== undefined && markerRun(entry, RUN_START) !== runId);
  return { start, end: next < 0 ? path.length : next };
}

const startsTurn = (entry: TranscriptEntry) => entry.type === 'custom_message' || entry.type === 'message' && entry.message?.role === 'user';
const toolCalls = (entry: TranscriptEntry): string[] => entry.type === 'message' && entry.message?.role === 'assistant' && Array.isArray(entry.message.content)
  ? (entry.message.content as Array<{ type?: string; id?: string }>).filter(part => part.type === 'toolCall' && typeof part.id === 'string').map(part => part.id!) : [];

/**
 * Walks the path and reports, per index, whether the entry is a complete turn: a persisted assistant
 * message that stopped normally after every tool call of its turn received exactly one result. Pairing
 * is scoped to the turn: a call abandoned by an aborted turn does not make every later turn unforkable,
 * just as it does not stop the source conversation from continuing.
 */
function turnState(path: readonly TranscriptEntry[]): { complete: boolean[]; pendingAt: number[] } {
  const complete: boolean[] = [], pendingAt: number[] = [];
  let pending = new Set<string>(), answered = new Set<string>(), broken = false;
  for (const entry of path) {
    if (startsTurn(entry)) { pending = new Set(); answered = new Set(); broken = false; }
    for (const call of toolCalls(entry)) { if (pending.has(call) || answered.has(call)) broken = true; pending.add(call); }
    const result = entry.type === 'message' && entry.message?.role === 'toolResult' ? entry.message.toolCallId : undefined;
    if (result) { if (!pending.delete(result)) broken = true; answered.add(result); }
    complete.push(!broken && entry.type === 'message' && entry.message?.role === 'assistant' && entry.message.stopReason === 'stop' && pending.size === 0);
    pendingAt.push(pending.size + (broken ? 1 : 0));
  }
  return { complete, pendingAt };
}

export function lastCompleteTurn(path: readonly TranscriptEntry[], before = path.length, from = 0): number {
  const { complete } = turnState(path);
  for (let index = Math.min(before, path.length) - 1; index >= from; index--) if (complete[index]) return index;
  return -1;
}

export function pendingToolCallsAt(path: readonly TranscriptEntry[], index: number): number { return turnState(path).pendingAt[index] ?? 0; }

export function endMarkerIndex(path: readonly TranscriptEntry[], runId: string, segment = runSegment(path, runId)): number {
  if (!segment) return -1;
  for (let index = segment.end - 1; index > segment.start; index--) if (markerRun(path[index]!, RUN_END) === runId) return index;
  return -1;
}

/** Derived entirely from in-band markers, so it can be rebuilt after any crash. */
export function rebuildBoundary(path: readonly TranscriptEntry[], runId: string): RunTranscriptBoundary | undefined {
  const segment = runSegment(path, runId); if (!segment) return;
  const attempts = path.slice(segment.start, segment.end).filter(entry => markerRun(entry, RUN_START) === runId).length;
  const turn = lastCompleteTurn(path, segment.end, segment.start), end = endMarkerIndex(path, runId, segment);
  return { startEntryId: path[segment.start]!.id, attempts, ...(turn >= 0 ? { lastCompleteTurnEntryId: path[turn]!.id } : {}), ...(end >= 0 ? { endEntryId: path[end]!.id } : {}) };
}

/** Appends the end marker through the session's own manager, so Pi's in-memory leaf stays the file's leaf. */
export function sealRun(manager: SessionManager, runId: string): string {
  const entryId = manager.appendCustomEntry(RUN_END, { runId });
  const file = manager.getSessionFile();
  if (file) { const fd = openSync(file, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } }
  return entryId;
}

export function readBoundary(file: string, runId: string): RunTranscriptBoundary | undefined {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  return text.trim() ? rebuildBoundary(branchPath(parseTranscript(text).entries), runId) : undefined;
}

/** The run's end marker anywhere in the file, including on a branch that is no longer current. */
export function endMarkerId(entries: readonly TranscriptEntry[], runId: string): string | undefined {
  for (let index = entries.length - 1; index >= 0; index--) if (markerRun(entries[index]!, RUN_END) === runId) return entries[index]!.id;
  return undefined;
}
