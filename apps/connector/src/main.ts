// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CLOUD_URL } from './product-config.js';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ConnectorCredentials, ConnectorPairRequest } from '@aimo/contracts/executor';
import { secureUrl, privateDirectory, privateWrite, acquireOwnerLock, ownerIdentity } from './security.js';
import { Journal } from './journal.js';
import { boundedBody } from './artifacts.js';
import { ConnectorFailure } from './errors.js';
import { browserLogin } from './login.js';
import { localAgentCli } from './local-agent/cli.js';
import { LocalFileTransferService } from './local-files.js';
import { openRuntime, type SavedPairing } from './runtime.js';
import { writeDiagnostic } from './diagnostics-log.js';

export async function main(argv: string[]): Promise<void> {
  if (process.platform !== 'win32') throw new ConnectorFailure('windows_required', 'The Connector CLI requires Windows; use the cross-platform test suite for fake Router acceptance.');
  const verb = argv[0];
  if (verb === 'local-agent') { await localAgentCli(argv.slice(1)); return; }
  if (verb !== 'pair' && verb !== 'run' && verb !== 'login' && verb !== 'managed') throw new ConnectorFailure('invalid_command', 'Usage: connector login, pair, run, or managed --owner-pid PID.');
  const flags: Record<string, string> = {};
  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index]; const value = argv[index + 1];
    if (!flag?.startsWith('--') || !value || value.startsWith('--') || !['--cloud-url', '--pairing-id', '--pairing-code', '--data-dir', '--display-name', '--owner-pid'].includes(flag) || flags[flag]) throw new ConnectorFailure('invalid_argument', 'Unknown, duplicate, or incomplete Connector argument.');
    flags[flag] = value;
  }
  const location = resolve(flags['--data-dir'] ?? process.env.AIMO_CONNECTOR_DATA_DIR ?? join(homedir(), '.aimo', 'connector'));
  if (verb === 'managed') {
    if (process.stdin.isTTY) throw new ConnectorFailure('launcher_command_invalid', 'Managed mode requires inherited input.');
    const { runManaged } = await import('./managed.js');
    await runManaged({ directory: location, ownerPid: Number(flags['--owner-pid']), displayName: flags['--display-name'],
      cloudUrl: flags['--cloud-url'] ?? process.env.AIMO_CONNECTOR_CLOUD_URL ?? CLOUD_URL });
    return;
  }
  if (flags['--owner-pid']) throw new ConnectorFailure('invalid_argument', 'Owner control is only valid in managed mode.');
  const directory = privateDirectory(location);
  const release = acquireOwnerLock();
  const credentialPath = join(directory, 'pairing.json');
  const journalPath = join(directory, 'journal.sqlite');
  let journal: Journal | undefined;
  let localFiles: LocalFileTransferService | undefined;
  try {
    if (verb === 'login') {
      if (existsSync(credentialPath) || existsSync(journalPath)) throw new ConnectorFailure('already_initialized', 'This device is already paired. Use the run entry; existing identity and journal must be retained.', 'conflict');
      const cloudUrl = secureUrl(flags['--cloud-url'] ?? process.env.AIMO_CONNECTOR_CLOUD_URL ?? CLOUD_URL).origin;
      const controller = new AbortController(); const cancel = () => controller.abort();
      process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
      try {
        const credentials = await browserLogin({ cloudUrl, displayName: flags['--display-name'], signal: controller.signal, onWaiting: () => process.stdout.write('Browser opened. Sign in and approve the device project to continue.\n') });
        const journalIdentity = credentials.deviceId + ':' + randomUUID();
        journal = new Journal(journalPath, journalIdentity, true);
        privateWrite(credentialPath, JSON.stringify({ cloudUrl, credentials, journalIdentity, owner: ownerIdentity() } satisfies SavedPairing));
        process.stdout.write('AiMo login complete. Device credentials saved in owner-protected storage. Use the run entry to connect.\n');
      } finally { process.off('SIGINT', cancel); process.off('SIGTERM', cancel); }
      return;
    }
    if (verb === 'pair') {
      if (existsSync(credentialPath) || existsSync(journalPath)) throw new ConnectorFailure('already_initialized', 'This Connector storage is already paired; retain its journal and use the registered device.', 'conflict');
      const cloudUrl = secureUrl(flags['--cloud-url'] ?? process.env.AIMO_CONNECTOR_CLOUD_URL ?? '').origin;
      const body = assertContract<ConnectorPairRequest>('ConnectorPairRequest', { pairingId: flags['--pairing-id'], pairingCode: flags['--pairing-code'], deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' });
      const response = await fetch(new URL('/connector/v1/pair', cloudUrl), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new ConnectorFailure('pairing_rejected', 'Cloud rejected this pairing code or it has expired.', 'auth');
      const credentials = assertResponse<ConnectorCredentials>('ConnectorCredentials', parseJson((await boundedBody(response, 32_768)).toString('utf8')));
      const journalIdentity = credentials.deviceId + ':' + randomUUID();
      journal = new Journal(journalPath, journalIdentity, true);
      privateWrite(credentialPath, JSON.stringify({ cloudUrl, credentials, journalIdentity, owner: ownerIdentity() } satisfies SavedPairing));
      process.stdout.write('Connector paired. Device credential is stored only in owner-protected local storage.\n');
      return;
    }
    if (!existsSync(credentialPath)) throw new ConnectorFailure('pairing_missing', 'Pair this Connector before starting it.', 'auth');
    // CLI and Launcher share one runtime factory, including folder consent and revocation.
    const runtime = openRuntime(directory, { onDiagnostic: code => writeDiagnostic(code + '\n'), onTrace: line => writeDiagnostic(line + '\n') });
    journal = runtime.journal; localFiles = runtime.localFiles;
    const { channel, engine } = runtime;
    const shutdown = () => channel.stop();
    process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
    try { await channel.run(); }
    finally {
      channel.stop();
      // Stop admission before waiting for every callback; no journal closes while a callback can still write it.
      await channel.drain();
      try { await engine.drain(); }
      finally { process.off('SIGINT', shutdown); process.off('SIGTERM', shutdown); }
    }
  } finally { try { await localFiles?.close(); } finally { journal?.close(); release(); } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    writeDiagnostic((error instanceof ConnectorFailure ? error.code + ': ' + error.message : 'connector_startup_failed: inspect protected local storage and configuration.') + '\n');
    process.exitCode = 1;
  });
}
