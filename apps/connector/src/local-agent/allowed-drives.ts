// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import { windowsSystemExecutable } from '../security.js';

export function parseAllowedDrives(text: string | undefined): string[] {
  const letters = (text ?? '').split(',').map(value => value.trim());
  return letters.every(value => /^[A-Za-z]$/.test(value)) ? [...new Set(letters.map(value => value.toUpperCase()))] : ['C', 'D'];
}

export function workspaceDriveAllowed(path: string, drives: readonly string[]): boolean {
  const root = win32.parse(path).root;
  return /^[A-Za-z]:\\$/.test(root) && drives.some(drive => drive.toUpperCase() === root[0]!.toUpperCase());
}

export function allowedDrivesFromRegOutput(output: string): string | undefined {
  const lines = output.split(/\r?\n/);
  const index = lines.findIndex(line => /^[ \t]*AllowedWorkspaceDrives[ \t]+REG_SZ\b/i.test(line));
  if (index < 0) return undefined;
  // A continuation line means the value itself spans lines: invalid as a whole, never a partial policy.
  if (lines.slice(index + 1).some(line => line.trim() && !/^HKEY_/i.test(line.trim()))) return '';
  return /^[ \t]*AllowedWorkspaceDrives[ \t]+REG_SZ(?:[ \t]+(.*))?$/i.exec(lines[index]!)?.[1] ?? '';
}
function readAllowedDrives(): string | undefined {
  return allowedDrivesFromRegOutput(execFileSync(windowsSystemExecutable('reg.exe'),
    ['query', 'HKLM\\SOFTWARE\\AiMoOutput', '/v', 'AllowedWorkspaceDrives'],
    { windowsHide: true, timeout: 5000 }).toString('utf8'));
}

export function createAllowedDrivesReader({
  platform = process.platform, clock = Date.now, reader = readAllowedDrives,
}: { platform?: NodeJS.Platform; clock?: () => number; reader?: () => string | undefined } = {}): () => readonly string[] {
  let cached: readonly string[] | undefined, readAt = 0;
  return () => {
    if (platform !== 'win32') return ['C', 'D'];
    const now = clock();
    if (cached && now >= readAt && now - readAt < 60_000) return cached;
    let value: string | undefined;
    try { value = reader(); } catch { /* Missing or unreadable policy uses the installer default. */ }
    cached = Object.freeze(parseAllowedDrives(value)); readAt = clock();
    return cached;
  };
}

export const allowedWorkspaceDrives = createAllowedDrivesReader();
