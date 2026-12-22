// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConnectorFailure } from './errors.js';
import { redactDiagnostics } from './diagnostics-log.js';
import { sanitizedJson } from './reports.js';
import type { Journal } from './journal.js';
import type { ConnectorView } from './launcher-protocol.js';

export const connectorExportBudget = 4 * 1024 * 1024;

export function collectConnectorDiagnostics(view: ConnectorView, journal?: Pick<Journal, 'recentDiagnostics'>, budget = connectorExportBudget): void {
  const directory = process.env.AIMO_CONNECTOR_LOG_DIR;
  if (!directory) throw new ConnectorFailure('diagnostics_unavailable', 'The Connector diagnostics directory is unavailable.');
  const records: string[] = []; let bytes = 0, omitted = 0;
  for (const record of journal?.recentDiagnostics(500) ?? []) {
    const line = redactDiagnostics(JSON.stringify(sanitizedJson(record)), homedir());
    if (bytes + Buffer.byteLength(line) + 2 > budget) { omitted++; continue; }
    records.push(line); bytes += Buffer.byteLength(line) + 2;
  }
  const header = redactDiagnostics(JSON.stringify({ schemaVersion: 'aimo.connector.diagnostics/v1', generatedAt: new Date().toISOString(), view, omitted }), homedir());
  // One record per line, newest first, within a budget the Launcher bundles whole rather than tail-truncating.
  const content = header.slice(0, -1) + ',"diagnostics":[\n' + records.join(',\n') + '\n]}\n';
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, 'connector-diagnostics.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, join(directory, 'connector-diagnostics.json'));
  } finally { try { rmSync(temporary, { force: true }); } catch { /* Preserve the original export result. */ } }
}
