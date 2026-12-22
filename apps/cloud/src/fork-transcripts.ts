// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { branchPath, endMarkerIndex, lastCompleteTurn, parseTranscript, pendingToolCallsAt, runSegment, type ParsedTranscript, type TranscriptEntry } from './transcript-boundaries.js';
import { CloudError, fail } from './store.js';

export const FORK_SNAPSHOT_LIMIT = 64 * 1024 * 1024;
const STAGING_PREFIX = '.fork-';

/** The entry a fork copies up to: the sealed end of a finished run, otherwise the latest complete turn. */
export function selectForkLeaf(path: readonly TranscriptEntry[], runId: string, terminal: boolean): number {
  const segment = runSegment(path, runId);
  if (terminal) {
    const end = endMarkerIndex(path, runId);
    if (end < 0) fail(409, 'fork_boundary_unknown', 'conflict', 'This task has no recorded transcript boundary. Continue it as the latest task or choose another task.');
    if (pendingToolCallsAt(path, end) > 0) fail(409, 'fork_boundary_incomplete', 'conflict', 'The selected task ended with unresolved tool calls. Reconcile it before branching.');
    return end;
  }
  const own = segment ? lastCompleteTurn(path, segment.end, segment.start) : -1;
  const leaf = own >= 0 ? own : lastCompleteTurn(path, segment?.start ?? path.length);
  if (leaf < 0) fail(409, 'fork_no_complete_turn', 'conflict', 'No complete conversation turn is available to branch from yet.');
  return leaf;
}

/** Reads the source once through a read-only descriptor; the source is never written, repaired or opened by Pi. */
export function readSourceSnapshot(file: string): ParsedTranscript {
  const fd = openSync(file, 'r');
  try {
    const before = fstatSync(fd);
    if (before.size > FORK_SNAPSHOT_LIMIT) fail(413, 'fork_snapshot_too_large', 'validation', 'The source conversation exceeds the 64 MiB branch limit.');
    const buffer = Buffer.alloc(before.size);
    for (let offset = 0; offset < before.size;) {
      const read = readSync(fd, buffer, offset, before.size - offset, offset);
      if (!read) break;
      offset += read;
    }
    const after = statSync(file);
    if (after.ino !== before.ino || after.dev !== before.dev || after.size < before.size) fail(409, 'fork_snapshot_changed', 'conflict', 'The source conversation changed while it was read. Retry the request.');
    return invalidAs503(() => parseTranscript(buffer.toString('utf8')));
  } finally { closeSync(fd); }
}

/** The source's current root-to-leaf path; a damaged transcript is a storage failure, not a missing boundary. */
export function snapshotPath(snapshot: ParsedTranscript, leafId?: string): TranscriptEntry[] { return invalidAs503(() => branchPath(snapshot.entries, leafId ?? snapshot.entries.at(-1)?.id)); }

function invalidAs503<T>(work: () => T): T {
  try { return work(); }
  catch (error) { if (error instanceof CloudError) throw error; return fail(503, 'fork_transcript_invalid', 'storage', 'The source conversation transcript cannot be read as a Pi session.'); }
}

export interface ForkOrigin { sourceConversationId: string; sourceRunId: string; boundaryEntryId: string; destinationConversationId: string }

const durable = (file: string, contents: string) => {
  const fd = openSync(file, 'wx');
  try { writeFileSync(fd, contents); fsyncSync(fd); } finally { closeSync(fd); }
};
const syncDirectory = (directory: string) => { const fd = openSync(directory, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };

/**
 * Pi-style fork: the selected root-to-leaf path goes through Pi's own createBranchedSession on a private
 * staging copy, gets an `aimo.fork` provenance entry, and is installed atomically at `destination`.
 */
export function installFork(sourcePath: string, snapshot: ParsedTranscript, leafId: string, destination: string, workingDirectory: string, origin: ForkOrigin): void {
  const directory = dirname(destination);
  if (existsSync(destination)) fail(503, 'fork_persistence_failed', 'storage', 'The branch transcript destination already exists.');
  mkdirSync(directory, { recursive: true });
  const staging = mkdtempSync(join(directory, STAGING_PREFIX));
  let installed = false;
  try {
    const path = branchPath(snapshot.entries, leafId);
    const copy = join(staging, 'source.jsonl');
    durable(copy, [snapshot.header, ...path].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const manager = SessionManager.open(copy, staging, workingDirectory);
    const branched = manager.createBranchedSession(leafId);
    if (!branched) fail(503, 'fork_transcript_invalid', 'storage', 'Pi did not produce a branched transcript.');
    manager.appendCustomEntry('aimo.fork', origin);
    // Pi defers writing a session until it holds an assistant message; such a branch is written from Pi's own entries.
    const lines = existsSync(branched) ? readFileSync(branched, 'utf8').split('\n').filter(line => line.trim()) : [manager.getHeader(), ...manager.getEntries()].map(entry => JSON.stringify(entry));
    const [header, ...entries] = lines;
    const parsedHeader = JSON.parse(header!) as Record<string, unknown>;
    if (parsedHeader.type !== 'session' || typeof parsedHeader.id !== 'string' || !parsedHeader.id) fail(503, 'fork_transcript_invalid', 'storage', 'The branched transcript header is invalid.');
    const pending = `${destination}.tmp`;
    durable(pending, [JSON.stringify({ ...parsedHeader, parentSession: sourcePath }), ...entries].join('\n') + '\n');
    renameSync(pending, destination); installed = true;
    syncDirectory(directory);
  } catch (error) {
    rmSync(`${destination}.tmp`, { force: true });
    if (installed) rmSync(destination, { force: true });
    throw error;
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

/** Only unpublished staging output is removed; an installed transcript is never deleted here. */
export function cleanupForkStaging(directory: string): void {
  let names: string[];
  try { names = readdirSync(directory); } catch { return; }
  for (const name of names) if (name.startsWith(STAGING_PREFIX) || name.endsWith('.jsonl.tmp')) rmSync(join(directory, basename(name)), { recursive: true, force: true });
}
