// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@earendil-works/chord';
import { err, ok, FileError, type FileWatcher, type Result, type FileChange, type WatchTarget } from '@earendil-works/pi-durable/env';
import type { ResolvedContainerPath } from './contract.js';

interface LocalWatchOptions {
  readonly virtualPath: (path: string) => string;
  readonly resolvePath: (path: string, followFinalLink: boolean, context: Context) => Promise<Result<ResolvedContainerPath, FileError>>;
  readonly exclusive: <T>(operation: () => Promise<T>) => Promise<T>;
}

export async function localWatch(
  targets: readonly WatchTarget[], onChange: (change: FileChange) => void, context: Context, options: LocalWatchOptions,
): Promise<Result<FileWatcher, FileError>> {
  if (context.abortSignal?.aborted) return err(new FileError('aborted', 'aborted'));
  const snapshot = async () => {
    const entries = new Map<string, string>();
    const visit = async (native: string, reported: string, target: WatchTarget, recurse: boolean) => {
      let info;
      try { info = await lstat(native); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      entries.set(reported, `${info.ino}:${info.mode}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`);
      if (entries.size > 10_000) throw new FileError('invalid', 'Watch entry limit exceeded');
      if (!info.isDirectory() || !recurse) return;
      for (const name of await readdir(native)) {
        if ((target.exclude?.hidden && name.startsWith('.')) || target.exclude?.names?.includes(name)) continue;
        await visit(join(native, name), join(reported, name), target, target.recursive === true);
      }
    };
    for (const target of targets) {
      const resolved = await options.resolvePath(options.virtualPath(target.path), true, context);
      if (!resolved.ok) throw resolved.error;
      await visit(resolved.value.path, target.path, target, true);
    }
    return entries;
  };
  let previous: Map<string, string>;
  try { previous = await snapshot(); }
  catch (error) { return err(error instanceof FileError ? error : new FileError('unknown', String(error))); }
  let closed = false;
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout;
  const deliver = (change: FileChange) => {
    if (closed) return;
    try { onChange(change); } catch { /* Callbacks do not own watcher coverage. */ }
  };
  const poll = async () => {
    try {
      const next = await options.exclusive(snapshot);
      const paths = new Set<string>();
      for (const [path, value] of next) if (previous.get(path) !== value) paths.add(path);
      for (const path of previous.keys()) if (!next.has(path)) paths.add(path);
      previous = next;
      if (paths.size) deliver({ kind: 'paths', paths: [...paths] });
    } catch (error) {
      deliver({ kind: 'failed', error: error instanceof FileError ? error : new FileError('unknown', String(error)) });
      closed = true;
    } finally {
      running = undefined;
      if (!closed) schedule();
    }
  };
  const schedule = () => {
    timer = setTimeout(() => { running = poll(); }, 50);
    timer.unref();
  };
  schedule();
  return ok({
    mode: 'polling',
    stop: async (_context: Context) => { closed = true; clearTimeout(timer); await running; },
  });
}
