// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { safeText } from './reports.js';

const marker = '[redacted]';
// Same names as AiMo.Common/Diagnostics/DiagnosticsRedactor.cs; TestSupport/diagnostics-redaction-cases.json pins both.
const secretNames = 'deviceSecret|deviceCredential|deviceToken|refreshToken|accessToken|password|uploadTicket|pairingCode|clientSecret|credential|credentials|token|authorization|cookie|secret|ticket|access_token|refresh_token|device_secret|upload_ticket|pairing_code';
const credentialKey = new RegExp('^(?:' + secretNames + ')$', 'i');
const looksLikeToken = (value: string): boolean => /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value) && !/^[0-9a-f-]+$/i.test(value);
export const connectorLogLimit = 2 * 1024 * 1024;

export function redactDiagnostics(text: string, home: string): string {
  const homePattern = home.replace(/[\\/]+$/, '').split(/[\\/]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
  const redactText = (value: string): string => {
    const clean = value
      .replace(/(\b(?:Authorization|Cookie|Set-Cookie)\s*:\s*)[^\r\n]*/gi, '$1' + marker)
      .replace(/(\bbearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1' + marker)
      .replace(/([?&](?:ticket|uploadTicket|access_token|refresh_token|accessToken|refreshToken|pairingCode)=)[^&#\s"'\\]+/gi, '$1' + marker)
      .replace(new RegExp('("(?:' + secretNames + ')"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"', 'gi'), '$1"' + marker + '"')
      .replace(new RegExp('(\\\\"(?:' + secretNames + ')\\\\"\\s*:\\s*\\\\")(?:[^"\\\\]|\\\\(?!"))*(\\\\")', 'gi'), '$1' + marker + '$2')
      .replace(new RegExp('(\\b(?:' + secretNames + ')\\s*[=:]\\s*)[^\\s,;&#"\'\\\\]+', 'gi'), '$1' + marker)
      .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, marker)
      // Key-independent: a token whose key was lost (split line, cut tail, nested escape) still looks like one.
      .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/g, token => looksLikeToken(token) ? marker : token);
    return homePattern ? clean.replace(new RegExp(homePattern + '(?![A-Za-z0-9_.-])', 'gi'), '%USERPROFILE%') : clean;
  };
  const redactValue = (value: unknown, depth: number): unknown => {
    if (depth > 64) return marker;
    if (typeof value === 'string') return redactDiagnostics(value, home);
    if (Array.isArray(value)) return value.map(item => redactValue(item, depth + 1));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, credentialKey.test(key) ? marker : redactValue(item, depth + 1)]));
    return value;
  };
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object') return JSON.stringify(redactValue(value, 0));
  } catch { /* Plain diagnostic lines need no JSON envelope. */ }
  return redactText(text);
}

export class DiagnosticsLog {
  failureCount = 0;
  constructor(readonly directory: () => string | undefined = () => process.env.AIMO_CONNECTOR_LOG_DIR) {}
  write(text: string): void {
    try {
      const directory = this.directory();
      if (!directory) return;
      const clean = safeText(redactDiagnostics(text, homedir()), connectorLogLimit);
      const lines = clean.replace(/\r?\n$/, '').split(/\r?\n|\r/);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const path = join(directory, 'connector.log');
      for (const line of lines) {
        const prefix = new Date().toISOString() + ' ';
        const bytes = Buffer.from(line);
        let end = Math.min(bytes.length, connectorLogLimit - Buffer.byteLength(prefix) - 1);
        while (end < bytes.length && end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
        const entry = Buffer.concat([Buffer.from(prefix), bytes.subarray(0, end), Buffer.from('\n')]);
        if (existsSync(path) && statSync(path).size + entry.length > connectorLogLimit) {
          rmSync(path + '.4', { force: true });
          for (let index = 3; index >= 0; index--) {
            const source = path + (index ? '.' + index : '');
            if (existsSync(source)) renameSync(source, path + '.' + (index + 1));
          }
        }
        appendFileSync(path, entry, { mode: 0o600 });
      }
    } catch { this.failureCount++; }
  }
}

export const diagnosticsLog = new DiagnosticsLog();
export function writeDiagnostic(text: string): boolean {
  const written = process.stderr.write(text);
  diagnosticsLog.write(text);
  return written;
}
