// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface NativeFolderRequest {
  requestId: string; principalId: string; projectId: string; projectName: string;
  deviceId: string; deviceName: string; permission: 'read' | 'write'; expiresAt: number; pathHint?: string;
}
export type NativeFolderResult = { status: 'confirmed'; canonicalRoot: string; permission: 'read' | 'write' }
  | { status: 'cancelled' } | { status: 'unavailable'; reason: string };

export function validateNativeFolderRequest(request: NativeFolderRequest, now = Date.now()): void {
  for (const name of ['requestId', 'principalId', 'projectId', 'projectName', 'deviceId', 'deviceName'] as const) {
    if (typeof request[name] !== 'string' || !request[name] || request[name].length > 200 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(request[name])) throw new Error('invalid_native_request');
  }
  if (request.pathHint !== undefined && (typeof request.pathHint !== 'string' || request.pathHint.length > 4096
    || !win32.isAbsolute(request.pathHint) || win32.parse(request.pathHint).root.length < 3
    || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(request.pathHint))) throw new Error('invalid_native_path_hint');
  if (!['read', 'write'].includes(request.permission) || !Number.isSafeInteger(request.expiresAt)
    || request.expiresAt <= now || request.expiresAt > now + 300_000) throw new Error('invalid_native_request');
}

// Fixed layout: lib/connector/app/apps/connector/dist/folder-authorization/native-picker.js.
// A source checkout cannot advertise this capability, and no Cloud argument selects a binary.
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
export function trustedFolderHelper(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  try {
    const helper = join(packageRoot, 'AiMo.FolderAccess.exe');
    const identityFile = join(packageRoot, 'folder-access.identity.json');
    for (const path of [packageRoot, helper, identityFile]) {
      if (lstatSync(path).isSymbolicLink() || resolve(realpathSync(path)).toLowerCase() !== resolve(path).toLowerCase()) return undefined;
    }
    const identity = JSON.parse(readFileSync(identityFile, 'utf8')) as Record<string, unknown>;
    const bytes = readFileSync(helper);
    if (identity.schemaVersion !== 'aimo.folder-access/v1' || identity.file !== 'AiMo.FolderAccess.exe'
      || bytes[0] !== 0x4d || bytes[1] !== 0x5a || identity.sha256 !== createHash('sha256').update(bytes).digest('hex')) return undefined;
    return helper;
  } catch { return undefined; }
}
export function isNativeFolderPickerAvailable(): boolean { return trustedFolderHelper() !== undefined; }

export async function pickProjectFolder(request: NativeFolderRequest, options: { signal?: AbortSignal } = {}): Promise<NativeFolderResult> {
  validateNativeFolderRequest(request);
  if (options.signal?.aborted) return { status: 'cancelled' };
  const helper = trustedFolderHelper();
  if (!helper) return { status: 'unavailable', reason: 'native_helper_unavailable' };
  const nonce = randomBytes(32).toString('hex');
  return new Promise(resolveResult => {
    // Inherited anonymous pipe handles are scoped to this child: no TCP/named-pipe listener,
    // filesystem request, command arguments, or credentials are exposed to another OS owner.
    const child = spawn(helper, [], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = ''; let settled = false;
    const finish = (result: NativeFolderResult) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); options.signal?.removeEventListener('abort', cancel);
      child.kill(); resolveResult(result);
    };
    const cancel = () => finish({ status: 'cancelled' });
    const timeout = setTimeout(() => finish({ status: 'unavailable', reason: 'native_confirmation_expired' }), Math.max(1, request.expiresAt - Date.now()));
    options.signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', () => finish({ status: 'unavailable', reason: 'native_picker_failed' }));
    child.stdin.on('error', () => finish({ status: 'unavailable', reason: 'native_picker_failed' }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (Buffer.byteLength(output) > 16_384) finish({ status: 'unavailable', reason: 'invalid_native_receipt' });
    });
    child.once('close', () => {
      if (settled) return;
      try {
        const receipt = JSON.parse(output) as Record<string, unknown>;
        if (receipt.nonce !== nonce || receipt.requestId !== request.requestId || Date.now() >= request.expiresAt) throw new Error();
        if (receipt.status === 'cancelled') return finish({ status: 'cancelled' });
        if (receipt.status === 'unavailable') return finish({ status: 'unavailable', reason: receipt.reason === 'interactive_session_unavailable' ? receipt.reason : 'native_picker_failed' });
        if (receipt.status !== 'confirmed' || typeof receipt.canonicalRoot !== 'string' || !receipt.canonicalRoot || receipt.canonicalRoot.length > 4096 || receipt.canonicalRoot.includes('\0')) throw new Error();
        // The broker must canonicalize, reject protected/reparse roots and persist scope again.
        finish({ status: 'confirmed', canonicalRoot: receipt.canonicalRoot, permission: request.permission });
      } catch { finish({ status: 'unavailable', reason: 'invalid_native_receipt' }); }
    });
    child.stdin.end(JSON.stringify({ ...request, nonce, parentPid: process.pid }) + '\n');
  });
}
