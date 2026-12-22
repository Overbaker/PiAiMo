// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm, rmdir, stat, utimes, chown } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from '@earendil-works/pi-ai';

export class FileModelCredentials implements CredentialStore {
  private tail: Promise<unknown> = Promise.resolve();
  readonly path: string;
  constructor(path: string) { this.path = resolve(path); }
  private async data(): Promise<Record<string, Credential>> {
    try { return JSON.parse((await readFile(this.path, 'utf8')).replace(/^\uFEFF/, '')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new Error('Model credential store cannot be read.'); }
  }
  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted(); return (await this.data())[providerId];
  }
  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted(); return Object.entries(await this.data()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work); this.tail = next.catch(() => {}); return next;
  }
  private async locked<T>(work: (check: () => Promise<void>) => Promise<T>, signal?: AbortSignal): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const lock = this.path + '.lock';
    const deadline = Date.now() + 30_000;
    for (;;) {
      signal?.throwIfAborted();
      try { await mkdir(lock, { mode: 0o700 }); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        try { if (Date.now() - (await stat(lock)).mtimeMs > 10_000) await rmdir(lock); }
        catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
        if (Date.now() >= deadline) throw new Error('Model credential store is locked.');
        await delay(25, undefined, { signal });
      }
    }
    let compromised = false;
    let mtime = (await stat(lock)).mtimeMs;
    let heartbeat: Promise<void> = Promise.resolve();
    const check = async () => {
      await heartbeat;
      if (compromised || (await stat(lock)).mtimeMs !== mtime) throw new Error('Model credential lock was lost.');
    };
    const update = setInterval(() => {
      heartbeat = heartbeat.then(async () => {
        if ((await stat(lock)).mtimeMs !== mtime) throw new Error('Model credential lock was lost.');
        const at = new Date(); await utimes(lock, at, at); mtime = (await stat(lock)).mtimeMs;
      }).catch(() => { compromised = true; });
    }, 2_000);
    update.unref();
    try { const result = await work(check); await check(); return result; }
    finally {
      clearInterval(update); await heartbeat;
      if (!compromised && (await stat(lock).catch(() => undefined))?.mtimeMs === mtime) await rmdir(lock);
    }
  }
  private async change(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, remove: boolean, options?: AuthOperationOptions): Promise<Credential | undefined> {
    return this.serialize(() => this.locked(async check => {
      const data = await this.data();
      const next = await fn(data[providerId]);
      options?.signal?.throwIfAborted();
      if (!remove && next === undefined) return data[providerId];
      if (remove) delete data[providerId]; else data[providerId] = next!;
      await check();
      const temporary = this.path + '.' + randomUUID();
      try {
        const previous = await stat(this.path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
        await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: previous ? previous.mode & 0o777 : 0o600 });
        if (previous) await chown(temporary, previous.uid, previous.gid);
        await check();
        await rename(temporary, this.path);
      } finally { await rm(temporary, { force: true }); }
      return data[providerId];
    }, options?.signal));
  }
  modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined> {
    return this.change(providerId, fn, false, options);
  }
  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> { await this.change(providerId, async () => undefined, true, options); }
}
