// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

export type ProcessTableObservation =
  | { state: 'alive'; processId: number; processStartUtc: string; imagePath?: string }
  | { state: 'exited'; processId: number }
  | { state: 'unknown'; processId: number };
export type ProcessTableProbe = (processId: number) => Promise<ProcessTableObservation>;
interface QueryOptions { timeout: number; maxBuffer: number; windowsHide: boolean; encoding: 'utf8' }
type QueryRunner = (file: string, args: string[], options: QueryOptions) => Promise<{ stdout: string; stderr: string }>;
const runFile = promisify(execFile);

/** A successful empty OS query proves exit; failure/timeout/malformed output never does. */
export function createProcessTableProbe(options: { platform?: string; systemRoot?: string; run?: QueryRunner } = {}): ProcessTableProbe {
  const platform = options.platform ?? process.platform;
  const systemRoot = options.systemRoot ?? process.env.SystemRoot ?? process.env.WINDIR;
  const run: QueryRunner = options.run ?? ((file, args, limits) => runFile(file, args, limits));
  return async processId => {
    const unknown = { state: 'unknown' as const, processId };
    if (platform !== 'win32' || !systemRoot || !win32.isAbsolute(systemRoot)
      || !Number.isSafeInteger(processId) || processId <= 0 || processId > 0xffffffff) return unknown;
    // No script file, profile, ExecutionPolicy change, shell interpolation or caller-supplied command.
    const command = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); `
      + `$entries=@(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${processId}' -OperationTimeoutSec 2); `
      + `if($entries.Count -eq 0){[pscustomobject]@{state='exited';processId=${processId}}|ConvertTo-Json -Compress}`
      + `elseif($entries.Count -eq 1){$entry=$entries[0];[pscustomobject]@{state='alive';processId=[int]$entry.ProcessId;processStartUtc=$entry.CreationDate.ToUniversalTime().ToString('o');imagePath=$entry.ExecutablePath}|ConvertTo-Json -Compress}`
      + `else{throw 'Ambiguous process query'}`;
    try {
      const result = await run(win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
        { timeout: 4000, maxBuffer: 16 * 1024, windowsHide: true, encoding: 'utf8' });
      if (result.stderr.trim()) return unknown;
      const value = JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
      if (!value || value.processId !== processId) return unknown;
      if (value.state === 'exited' && value.processStartUtc == null && value.imagePath == null) return { state: 'exited', processId };
      if (value.state !== 'alive' || typeof value.processStartUtc !== 'string'
        || !Number.isFinite(Date.parse(value.processStartUtc)) || Date.parse(value.processStartUtc) <= 0
        || value.imagePath != null && typeof value.imagePath !== 'string') return unknown;
      return { state: 'alive', processId, processStartUtc: new Date(value.processStartUtc).toISOString(),
        ...(value.imagePath ? { imagePath: value.imagePath } : {}) };
    } catch { return unknown; }
  };
}

export const probeProcessTable = createProcessTableProbe();
