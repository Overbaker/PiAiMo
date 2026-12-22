// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import { parseJson } from '@aimo/contracts';
import type { Account, Auth } from './auth.js';

export function readAccounts(path: string): Account[] { return parseJson<Account[]>(readFileSync(path, 'utf8')); }

export interface AccountConfigurationCallbacks {
  reloaded?: (count: number) => void;
  rejected?: (error: unknown) => void;
}

/** Watches the protected administrator account file and atomically publishes valid replacements. */
export class AccountConfigurationReloader {
  private watcher?: FSWatcher;
  private pending?: NodeJS.Timeout;
  constructor(readonly path: string, private readonly auth: Pick<Auth, 'replaceAccounts'>, private readonly callbacks: AccountConfigurationCallbacks = {}) {}
  reload(): boolean {
    try {
      const accounts = readAccounts(this.path);
      this.auth.replaceAccounts(accounts);
      this.callbacks.reloaded?.(accounts.length);
      return true;
    } catch (error) {
      this.callbacks.rejected?.(error);
      return false;
    }
  }
  start(): void {
    if (this.watcher) return;
    const name = basename(this.path);
    this.watcher = watch(dirname(this.path), { persistent: true }, (_event, changed) => {
      if (changed && changed.toString() !== name) return;
      if (this.pending) clearTimeout(this.pending);
      this.pending = setTimeout(() => { this.pending = undefined; this.reload(); }, 50);
    });
    this.watcher.on('error', error => this.callbacks.rejected?.(error));
  }
  close(): void {
    if (this.pending) clearTimeout(this.pending);
    this.pending = undefined;
    this.watcher?.close();
    this.watcher = undefined;
  }
}
