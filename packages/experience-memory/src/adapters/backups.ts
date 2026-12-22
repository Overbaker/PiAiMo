// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, scopeKey, MemoryError } from '../contracts/index.js';
import type { BackupData, BackupInfo, BackupPort, Scope } from '../contracts/index.js';
import { atomicFile, fileLock } from './files.js';

/** Encryption key is supplied by the administrator, never written into backup/config files. */
export class FileBackups implements BackupPort {
  constructor(private readonly directory: string, private readonly key: Buffer, private readonly now = Date.now) {
    if (key.length !== 32) throw new MemoryError('backup_key_invalid'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  private epoch(scope: Scope): number {
    const path = join(this.directory, scopeKey(scope) + '.barrier');
    if (!existsSync(path)) return 0;
    const epoch = Number(readFileSync(path, 'utf8'));
    if (!Number.isSafeInteger(epoch) || epoch < 0) throw new MemoryError('backup_barrier_invalid'); return epoch;
  }
  private path(scope: Scope, id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new MemoryError('backup_id_invalid'); return join(this.directory, scopeKey(scope) + '-' + id + '.backup');
  }
  async generation(scope: Scope): Promise<number> { return this.epoch(scope); }
  async write(scope: Scope, data: BackupData, ttlMs: number, generation: number): Promise<BackupInfo> {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 30 * 86400000 || scopeKey(data.scope) !== scopeKey(scope) || data.version !== 1) throw new MemoryError('backup_policy_invalid');
    const body = JSON.stringify(data); if (Buffer.byteLength(body) > 32 * 1024 * 1024) throw new MemoryError('backup_too_large');
    return fileLock(join(this.directory, 'owner.lock'), () => {
      if (generation !== this.epoch(scope)) throw new MemoryError('backup_generation_changed');
      const info = { id: randomUUID(), createdAt: this.now(), expiresAt: this.now() + ttlMs };
      const header = { ...info, scope: scopeKey(scope), epoch: this.epoch(scope), version: 1 };
      const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, nonce); cipher.setAAD(Buffer.from(canonical(header)));
      const encrypted = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
      atomicFile(this.path(scope, info.id), JSON.stringify({ header, nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') }));
      return info;
    });
  }
  private decode(scope: Scope, id: string): { header: BackupInfo & { scope: string; epoch: number; version: number }; content: BackupData } {
    try {
      const frame = JSON.parse(readFileSync(this.path(scope, id), 'utf8'));
      if (frame.header.version !== 1 || frame.header.id !== id || frame.header.scope !== scopeKey(scope)) throw new MemoryError('backup_invalid');
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(frame.nonce, 'base64'));
      decipher.setAAD(Buffer.from(canonical(frame.header))); decipher.setAuthTag(Buffer.from(frame.tag, 'base64'));
      const content = JSON.parse(Buffer.concat([decipher.update(Buffer.from(frame.data, 'base64')), decipher.final()]).toString('utf8')) as BackupData;
      if (content.version !== 1 || scopeKey(content.scope) !== scopeKey(scope)) throw new MemoryError('backup_invalid');
      return { header: frame.header, content };
    } catch (error) { if (error instanceof MemoryError) throw error; throw new MemoryError('backup_unreadable'); }
  }
  async read(scope: Scope, id: string): Promise<BackupData> {
    const { header, content } = this.decode(scope, id);
    if (header.expiresAt <= this.now()) throw new MemoryError('backup_expired');
    if (header.epoch !== this.epoch(scope)) throw new MemoryError('backup_predates_deletion');
    return content;
  }
  async invalidate(scope: Scope): Promise<void> {
    fileLock(join(this.directory, 'owner.lock'), () => atomicFile(join(this.directory, scopeKey(scope) + '.barrier'), String(this.epoch(scope) + 1)));
  }
  async prune(scope: Scope): Promise<number> {
    return fileLock(join(this.directory, 'owner.lock'), () => {
      let count = 0; const prefix = scopeKey(scope) + '-';
      for (const name of readdirSync(this.directory)) {
        if (!name.startsWith(prefix) || !name.endsWith('.backup')) continue;
        const id = name.slice(prefix.length, -7), { header } = this.decode(scope, id);
        if (header.expiresAt <= this.now() || header.epoch !== this.epoch(scope)) { unlinkSync(this.path(scope, id)); count++; }
      }
      return count;
    });
  }
}
