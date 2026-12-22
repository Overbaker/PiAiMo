// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, sep } from 'node:path';
import { homedir, userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ConnectorFailure } from './errors.js';

export function windowsSystemExecutable(relativePath: string): string {
  const root = (process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows').replaceAll('/', '\\').replace(/[\\/]+$/, '');
  if (!/^[A-Za-z]:\\[^\0]*$/.test(root))
    throw new ConnectorFailure('system_directory_unavailable', 'Windows system directory is unavailable.', 'storage');
  return root + '\\System32\\' + relativePath;
}

export function ownerIdentity(): string {
  if (process.platform !== 'win32') return String(userInfo().uid);
  let text: string;
  try {
    text = execFileSync(windowsSystemExecutable('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  } catch (error) {
    if (error instanceof ConnectorFailure) throw error;
    throw new ConnectorFailure('owner_unavailable', 'Cannot identify the current Windows owner.', 'auth');
  }
  const sid = /S-1-[0-9-]+/.exec(text)?.[0];
  if (!sid) throw new ConnectorFailure('owner_unavailable', 'Cannot identify the current Windows owner.', 'auth');
  return sid;
}
export function protectOwner(path: string, directory = false): void {
  if (lstatSync(path).isSymbolicLink()) throw new ConnectorFailure('unsafe_storage_path', 'Connector storage cannot be a symbolic link.', 'storage');
  if (process.platform === 'win32') {
    // Persist ONLY a fresh DACL. Windows PowerShell Set-Acl can request audit
    // privileges on repeated writes, even when the user owns the object.
    // Owner, group and SACL must remain untouched; ordinary startup needs no UAC.
    const script = `$ErrorActionPreference='Stop'; $p=$env:AIMO_ACL_TARGET; $sid=New-Object System.Security.Principal.SecurityIdentifier($env:AIMO_ACL_OWNER); $acl=New-Object System.Security.AccessControl.${directory ? 'DirectorySecurity' : 'FileSecurity'}; $acl.SetAccessRuleProtection($true,$false); $inherit=${directory ? "'ContainerInherit,ObjectInherit'" : "'None'"}; $rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl',$inherit,'None','Allow'); $acl.AddAccessRule($rule); [System.IO.${directory ? 'Directory' : 'File'}]::SetAccessControl($p,$acl);`;
    // Arguments and task-specific environment carry paths; no shell interpolation of filenames.
    try {
      execFileSync(windowsSystemExecutable('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'pipe', windowsHide: true, timeout: 15_000, env: { ...process.env, AIMO_ACL_TARGET: path, AIMO_ACL_OWNER: ownerIdentity() } });
    } catch (error) {
      if (error instanceof ConnectorFailure) throw error;
      throw new ConnectorFailure('storage_acl_failed', 'Connector storage could not be protected for the current Windows owner.', 'storage');
    }
  } else {
    if (lstatSync(path).uid !== userInfo().uid) throw new ConnectorFailure('storage_owner_mismatch', 'Connector storage belongs to another user.', 'auth');
    chmodSync(path, directory ? 0o700 : 0o600);
  }
}
export function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  protectOwner(path, true);
  return realpathSync(path);
}
export function privateWrite(path: string, text: string): void {
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
  protectOwner(temporary);
  renameSync(temporary, path);
  protectOwner(path);
}
export function confinedPath(root: string, ...parts: string[]): string {
  const base = realpathSync(root);
  const target = resolve(base, ...parts);
  if (target === base || !target.startsWith(base + sep)) throw new ConnectorFailure('artifact_path_invalid', 'Artifact path must stay inside the execution workspace.');
  if (existsSync(target) && (lstatSync(target).isSymbolicLink() || !realpathSync(target).startsWith(base + sep))) throw new ConnectorFailure('artifact_path_invalid', 'Artifact file resolves outside the execution workspace.');
  return target;
}
/** One owner lock irrespective of --data-dir. A reused PID conservatively blocks startup. */
export function acquireOwnerLock(root = join(homedir(), '.aimo')): () => void {
  const directory = privateDirectory(root);
  const lock = join(directory, 'connector.lock');
  const token = randomUUID();
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const recoveryLock = lock + '.recovery';
    try { mkdirSync(recoveryLock, { mode: 0o700 }); }
    catch { throw new ConnectorFailure('connector_lock_recovery_busy', 'Another process is resolving Connector owner state; inspect a stale recovery lock locally.', 'busy'); }
    try {
      let prior: { pid: number };
      try { prior = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')) as { pid: number }; }
      catch { throw new ConnectorFailure('connector_lock_unknown', 'Connector lock has no trustworthy owner record; inspect it locally before restart.', 'storage'); }
      if (!Number.isSafeInteger(prior.pid) || prior.pid < 1) throw new ConnectorFailure('connector_lock_unknown', 'Connector owner PID is invalid; inspect local storage.', 'storage');
      let absent = false;
      try { process.kill(prior.pid, 0); } catch (cause) { absent = (cause as NodeJS.ErrnoException).code === 'ESRCH'; }
      if (!absent) throw new ConnectorFailure('connector_already_running', 'A Connector instance for this user is already active.', 'busy');
      rmSync(lock, { recursive: true });
      mkdirSync(lock, { mode: 0o700 });
    } finally { rmSync(recoveryLock, { recursive: true }); }
  }
  protectOwner(lock, true);
  privateWrite(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, token }));
  return () => {
    try {
      const current = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')) as { token: string };
      if (current.token === token) rmSync(lock, { recursive: true });
    } catch { /* Another process must never have its lock removed. */ }
  };
}

export function secureUrl(value: string, base?: string): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new ConnectorFailure('insecure_endpoint', 'Connector HTTP endpoints require HTTPS without embedded credentials.');
  if (base && url.origin !== new URL(base).origin) throw new ConnectorFailure('endpoint_origin_mismatch', 'Artifact endpoints must use the paired cloud origin.', 'auth');
  return url;
}
