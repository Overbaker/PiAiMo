// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Mirrors Pi 1.5.0 tools/path-utils.resolveToCwd and utils/paths: neither is a package export. */
export function resolvePiPath(input: string, cwd: string, windows = process.platform === 'win32', home = homedir()): string {
  const paths = windows ? win32 : posix;
  let path = input.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  if (path.startsWith('@')) path = path.slice(1);
  if (windows && path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')) {
    const match = path.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (match) path = `${match[1]!.toUpperCase()}:\\${match[2]?.replaceAll('/', '\\') ?? ''}`;
  }
  if (path === '~') path = home;
  else if (path.startsWith('~/') || (windows && path.startsWith('~\\'))) path = paths.join(home, path.slice(2));
  else if (/^file:\/\//.test(path)) path = fileURLToPath(path, { windows });
  return paths.resolve(cwd, path);
}

export function mutationPathKey(input: string, workspace: string, docker: boolean): string | undefined {
  let path: string;
  if (docker) {
    // Docker workers use Linux paths, cwd=/workspace and HOME=/tmp, even on Windows hosts.
    const containerPath = resolvePiPath(input, '/workspace', false, '/tmp');
    if (containerPath !== '/workspace' && !containerPath.startsWith('/workspace/')) return;
    const hostPaths = process.platform === 'win32' ? win32 : posix;
    path = hostPaths.resolve(workspace, posix.relative('/workspace', containerPath));
  } else path = resolvePiPath(input, workspace);
  try { path = realpathSync(path); } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || !['ENOENT', 'ENOTDIR'].includes(String(error.code))) throw error;
  }
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
