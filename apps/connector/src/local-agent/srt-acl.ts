// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join, normalize, win32 } from 'node:path';
import { VENDORED_SRT_WIN_EXE, resolveSrtWin } from '@anthropic-ai/sandbox-runtime';
import { privateWrite } from '../security.js';
import { refusal } from './config.js';

export type AclRelease = 'released' | 'pending' | 'failed';
export function workspaceRootKey(root: string, platform = process.platform): string {
  return platform === 'win32' ? win32.normalize(root).replace(/[\\/]+$/, '').toLowerCase() : normalize(root);
}
export function aclForgetResult(code: number | null, stdout: string): AclRelease {
  if (code !== 0) return 'failed';
  try {
    const rows: unknown = JSON.parse(stdout);
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.path !== 'string' || !['removed', 'absent', 'pending'].includes(row.status))) return 'failed';
    return rows.some(row => row.status === 'pending') ? 'pending' : 'released';
  } catch { return 'failed'; }
}
/** Run as the Connector owner; never elevate or drop unreachable-volume records. */
export async function releaseWindowsWorkspace(root: string): Promise<AclRelease> {
  if (process.platform !== 'win32') return 'failed';
  try {
    const { exe, prependArgs } = resolveSrtWin({ path: VENDORED_SRT_WIN_EXE });
    return await new Promise<AclRelease>(resolve => {
      const child = spawn(exe, [...prependArgs, 'acl', 'forget', root, '--json'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      let stdout = ''; let bytes = 0; let done = false;
      const finish = (result: AclRelease) => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
      const fail = () => { child.kill(); finish('failed'); };
      const timer = setTimeout(fail, 60_000);
      child.once('error', () => finish('failed'));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { bytes += Buffer.byteLength(chunk); if (bytes > 1024 * 1024) fail(); else stdout += chunk; });
      child.once('close', code => finish(aclForgetResult(code, stdout)));
    });
  } catch { return 'failed'; }
}
export class AclCleanup {
  private readonly path: string;
  private readonly pending = new Map<string, Promise<AclRelease>>();
  constructor(directory: string) { this.path = join(directory, 'acl-cleanup.json'); }
  roots(): string[] {
    if (!existsSync(this.path)) return [];
    if (lstatSync(this.path).isSymbolicLink()) refusal('unsafe_storage_path');
    const value = JSON.parse(readFileSync(this.path, 'utf8'));
    if (value?.schemaVersion !== 1 || !Array.isArray(value.roots) || value.roots.some((root: unknown) => typeof root !== 'string' || !isAbsolute(root))) refusal('workspace_acl_journal_invalid');
    return value.roots;
  }
  pendingRelease(key: string): boolean { return this.pending.has(key); }
  has(root: string): boolean { return this.roots().some(value => workspaceRootKey(value) === workspaceRootKey(root)); }
  record(root: string): void {
    const roots = this.roots();
    if (!roots.some(value => workspaceRootKey(value) === workspaceRootKey(root))) this.save([...roots, root]);
  }
  drop(root: string): void {
    const roots = this.roots(); const key = workspaceRootKey(root);
    if (roots.some(value => workspaceRootKey(value) === key)) this.save(roots.filter(value => workspaceRootKey(value) !== key));
  }
  private save(roots: string[]): void { privateWrite(this.path, JSON.stringify({ schemaVersion: 1, roots })); }
  release(root: string, release: (root: string) => Promise<AclRelease>): Promise<AclRelease> {
    const key = workspaceRootKey(root); const existing = this.pending.get(key); if (existing) return existing;
    this.record(root);
    const work = Promise.resolve().then(() => release(root)).catch(() => 'failed' as const).then(result => {
      if (result === 'released') this.save(this.roots().filter(value => workspaceRootKey(value) !== key));
      return result;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, work); return work;
  }
  async retry(release: (root: string) => Promise<AclRelease>): Promise<void> {
    for (const root of this.roots()) await this.release(root, release);
  }
}
