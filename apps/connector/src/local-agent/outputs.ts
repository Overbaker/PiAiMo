// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { assertContract, type LocalAgentOutput } from '@aimo/contracts/executor';
export function outputDirectory(jobId: string): string { return 'aimo-outputs/' + createHash('sha256').update(jobId).digest('hex').slice(0, 24); }
/** Read only final regular files, never a project-supplied absolute path or symlink. */
export function collectOutputs(workspace: string, jobId: string): LocalAgentOutput[] {
  const root = join(workspace, outputDirectory(jobId)); if (!existsSync(root)) return [];
  const outputs: LocalAgentOutput[] = []; let total = 0;
  function walk(path: string, depth: number): void {
    if (depth > 8 || outputs.length >= 128) throw new Error('output_capacity');
    const stat = lstatSync(path); if (stat.isSymbolicLink() || !realpathSync(path).startsWith(realpathSync(workspace) + sep)) throw new Error('output_path_unsafe');
    if (stat.isDirectory()) { for (const name of readdirSync(path)) walk(join(path, name), depth + 1); }
    else if (stat.isFile()) {
      if (stat.nlink !== 1 || stat.size > 16 * 1024 * 1024 || (total += stat.size) > 128 * 1024 * 1024) throw new Error('output_capacity');
      const bytes = readFileSync(path); outputs.push(assertContract<LocalAgentOutput>('LocalAgentOutput', { relativePath: relative(workspace, path).split(sep).join('/'), sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), size: bytes.length }));
    } else throw new Error('output_path_unsafe');
  }
  walk(root, 0); return outputs;
}
