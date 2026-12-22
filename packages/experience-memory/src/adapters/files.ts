// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { closeSync, openSync, writeFileSync, fsyncSync, renameSync, unlinkSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MemoryError } from '../contracts/index.js';
import { holdExclusive } from './exclusive-lock.js';

export function atomicFile(path: string, content: string): void {
  const temporary = path + '.' + randomUUID(); const fd = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
  try { renameSync(temporary, path); } catch (error) { try { unlinkSync(temporary); } catch {} throw error; }
  const directory = openSync(dirname(path), 'r'); try { fsyncSync(directory); } finally { closeSync(directory); }
}
/**
 * Runs `work` while this process holds the exclusive lock beside `path` (`<path>.sqlite`, kept: deleting a lock
 * file lets two processes lock different files); file_busy when another holder has it. The operating system holds
 * the lock, so one left by a crash is free at once. Older releases used `path` itself as a PID file; holding the
 * lock proves any such file stale.
 */
export function fileLock<T>(path: string, work: () => T): T {
  const lock = holdExclusive(path + '.sqlite'); if (!lock) throw new MemoryError('file_busy');
  try { rmSync(path, { force: true }); return work(); } finally { lock.release(); }
}
