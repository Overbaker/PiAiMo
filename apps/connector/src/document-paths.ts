// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { parseJson } from '@aimo/contracts/executor';

/** Same rule as the contract `DeviceFilePath`: absolute drive, UNC or POSIX path without control characters. */
const absolute = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]|\/)/;
const control = /[\u0000-\u001f\u007f]/;
const MAX_ENTRIES = 1024;

export function savedDocumentPath(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 4096 && absolute.test(value) && !control.test(value) && !/[\\/]$/.test(value) ? value : undefined;
}

/** Windows compares paths case-insensitively and accepts either separator. */
function key(path: string): string {
  return /^(?:[A-Za-z]:|\\\\)/.test(path) ? path.replace(/\//g, '\\').toLowerCase() : path;
}

/**
 * Saved document paths that this device's own hosts reported through discovery (design-workflow 8.4,
 * path source option 1). The Cloud may only bind a device path into a file parameter when it is one of
 * these: it can reopen a document the user has had open, never name an arbitrary local file. The ledger
 * is local and bounded; the Cloud cannot write it.
 */
export class DocumentPathLedger {
  private readonly entries = new Map<string, { path: string; seenAt: string }>();
  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    try {
      const stored = parseJson<{ paths?: { path?: unknown; seenAt?: unknown }[] }>(readFileSync(file, 'utf8'));
      for (const entry of Array.isArray(stored.paths) ? stored.paths.slice(-MAX_ENTRIES) : []) {
        const path = savedDocumentPath(entry.path);
        if (path && typeof entry.seenAt === 'string') this.entries.set(key(path), { path, seenAt: entry.seenAt });
      }
    } catch { this.entries.clear(); }
  }

  /** Records paths from one discovery pass; persists only when something new was seen. */
  observe(paths: readonly string[]): void {
    let changed = false;
    const seenAt = new Date().toISOString();
    for (const path of paths) {
      const id = key(path);
      if (!this.entries.has(id)) changed = true;
      this.entries.delete(id); this.entries.set(id, { path, seenAt });
    }
    while (this.entries.size > MAX_ENTRIES) { this.entries.delete(this.entries.keys().next().value!); changed = true; }
    if (changed) this.persist();
  }

  /** The locally reported spelling of `path`, when this device has reported it as a saved document. */
  reported(path: string): string | undefined {
    const valid = savedDocumentPath(path);
    return valid ? this.entries.get(key(valid))?.path : undefined;
  }

  private persist(): void {
    if (!this.file) return;
    try {
      const temporary = this.file + '.tmp';
      writeFileSync(temporary, JSON.stringify({ paths: [...this.entries.values()] }), { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch { /* The in-memory ledger still authorizes this session; persistence only survives restarts. */ }
  }
}
