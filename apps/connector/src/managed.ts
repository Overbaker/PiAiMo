// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { browserLogin } from './login.js';
import { pairDevice } from './pair.js';
import { Journal } from './journal.js';
import { ConnectorFailure } from './errors.js';
import { acquireOwnerLock, ownerIdentity, privateDirectory, privateWrite, secureUrl } from './security.js';
import { readPairing, openRuntime, type Runtime, type SavedPairing } from './runtime.js';
import { collectConnectorDiagnostics } from './diagnostics-export.js';
import { diagnosticsLog } from './diagnostics-log.js';
import { LauncherController, launcherErrorCode, launcherLineLimit, launcherProtocol, parseLauncherCommand,
  type ConnectorPhase, type ConnectorView, type LauncherService } from './launcher-protocol.js';

export interface ManagedOptions { directory: string; cloudUrl: string; displayName?: string; ownerPid: number; ownerLockRoot?: string; }

class ManagedService implements LauncherService {
  private saved: SavedPairing | undefined;
  private runtime: Runtime | undefined;
  private completion: Promise<void> | undefined;
  private phase: ConnectorPhase;
  private errorCode: string | null = null;
  private stopping = false;
  private closed = false;
  constructor(readonly options: ManagedOptions, readonly changed: () => void) {
    const credential = existsSync(join(options.directory, 'pairing.json'));
    const journal = existsSync(join(options.directory, 'journal.sqlite'));
    if (credential !== journal) throw new ConnectorFailure('storage_missing', 'Paired storage is incomplete; retain it for inspection.', 'storage');
    this.saved = credential ? readPairing(options.directory) : undefined;
    this.phase = this.saved ? 'paired' : 'unpaired';
  }
  snapshot(): ConnectorView {
    return { phase: this.phase, paired: !!this.saved, cloudUrl: this.saved?.cloudUrl ?? this.options.cloudUrl,
      deviceId: this.saved?.credentials.deviceId ?? null, activeExecutions: this.runtime?.engine.jobs.size ?? 0,
      errorCode: this.errorCode };
  }
  async collectDiagnostics(): Promise<void> {
    if (!process.env.AIMO_CONNECTOR_LOG_DIR) throw new ConnectorFailure('diagnostics_unavailable', 'The Connector diagnostics directory is unavailable.');
    if (this.runtime || !this.saved) { collectConnectorDiagnostics(this.snapshot(), this.runtime?.journal); return; }
    const journal = new Journal(join(this.options.directory, 'journal.sqlite'), this.saved.journalIdentity);
    try { collectConnectorDiagnostics(this.snapshot(), journal); }
    finally { journal.close(); }
  }
  async login(signal: AbortSignal): Promise<void> {
    if (this.saved) throw new ConnectorFailure('already_initialized', 'This device is already paired.', 'conflict');
    this.phase = 'authorizing'; this.errorCode = null; this.changed();
    try {
      const credentials = await browserLogin({ cloudUrl: this.options.cloudUrl, displayName: this.options.displayName, signal });
      signal.throwIfAborted();
      this.save(credentials);
      this.phase = 'paired'; this.changed();
      if (!signal.aborted && !this.stopping) await this.connect();
    } catch (error) {
      this.errorCode = signal.aborted ? 'login_cancelled' : launcherErrorCode(error);
      this.phase = this.saved ? 'paired' : 'unpaired'; this.changed();
      throw new ConnectorFailure(this.errorCode, 'Device login did not complete.');
    }
  }
  async pair(pairingId: string, pairingCode: string, signal: AbortSignal): Promise<void> {
    if (this.saved) throw new ConnectorFailure('already_initialized', 'This device is already paired.', 'conflict');
    this.phase = 'authorizing'; this.errorCode = null; this.changed();
    try {
      const credentials = await pairDevice({ cloudUrl: this.options.cloudUrl, pairingId, pairingCode, signal });
      signal.throwIfAborted(); this.save(credentials);
      this.phase = 'paired'; this.changed();
      if (!signal.aborted && !this.stopping) await this.connect();
    } catch (error) {
      this.errorCode = signal.aborted ? 'login_cancelled' : launcherErrorCode(error);
      this.phase = this.saved ? 'paired' : 'unpaired'; this.changed();
      throw new ConnectorFailure(this.errorCode, 'Manual device pairing did not complete.');
    }
  }
  private save(credentials: SavedPairing['credentials']): void {
    const journalIdentity = credentials.deviceId + ':' + randomUUID();
    const journal = new Journal(join(this.options.directory, 'journal.sqlite'), journalIdentity, true);
    try {
      privateWrite(join(this.options.directory, 'pairing.json'), JSON.stringify({ cloudUrl: this.options.cloudUrl,
        journalIdentity, owner: ownerIdentity(), credentials } satisfies SavedPairing));
    } finally { journal.close(); }
    this.saved = readPairing(this.options.directory);
  }
  async connect(): Promise<void> {
    if (this.closed || this.stopping) throw new ConnectorFailure('launcher_stopping', 'The Connector is stopping.');
    if (!this.saved) throw new ConnectorFailure('pairing_missing', 'Sign in before connecting.', 'auth');
    if (this.runtime) return;
    if (this.completion) await this.completion;
    if (this.closed || this.stopping) throw new ConnectorFailure('launcher_stopping', 'The Connector is stopping.');
    this.errorCode = null;
    let revoked = false;
    const runtime = openRuntime(this.options.directory, {
      onTrace: line => diagnosticsLog.write(line),
      onDiagnostic: code => { diagnosticsLog.write(code); if (this.runtime === runtime && !this.stopping) { if (code === 'device_revoked') revoked = true; this.errorCode = revoked ? 'device_revoked' : launcherErrorCode(code); this.changed(); } },
      onConnectionState: phase => {
        if (this.runtime !== runtime || this.stopping || this.closed) return;
        if (phase === 'connecting') revoked = false;
        this.phase = phase; if (phase === 'online' && !revoked) this.errorCode = null; this.changed();
      },
    });
    this.runtime = runtime;
    this.completion = (async () => {
      let failure: string | null = null;
      try { await runtime.channel.run(); }
      catch (error) { failure = launcherErrorCode(error); }
      finally {
        runtime.channel.stop();
        try { await runtime.channel.drain(); await runtime.engine.drain(); }
        catch (error) { failure ??= launcherErrorCode(error); }
        finally { runtime.journal.close(); }
      }
      if (this.runtime === runtime) {
        this.runtime = undefined; this.completion = undefined;
        if (failure === 'device_unauthorized') {
          // Retire the entire pairing atomically after all journal users have drained.
          // A new authorization gets a fresh journal; old execution identities remain
          // available for inspection and must never be replayed under a new device.
          renameSync(this.options.directory, resolve(this.options.directory) + '.revoked-' + randomUUID());
          this.saved = undefined;
          privateDirectory(this.options.directory);
        }
        this.errorCode = failure;
        this.phase = this.closed ? 'stopped' : !this.saved ? 'unpaired' : failure ? 'failed' : 'paired';
        this.changed();
      }
    })();
    void this.completion.catch(() => { this.errorCode = 'connector_control_failed'; this.phase = 'failed'; this.changed(); });
  }
  beginStop(): void {
    if (this.closed) return;
    this.stopping = true; this.runtime?.channel.stop(); this.phase = 'draining'; this.changed();
  }
  async disconnect(): Promise<void> {
    this.beginStop();
    await this.completion;
    this.stopping = false;
    if (this.phase !== 'failed') this.phase = this.saved ? 'paired' : 'unpaired';
    this.changed();
  }
  async close(): Promise<void> {
    if (this.closed) return;
    await this.disconnect(); this.closed = true; this.phase = 'stopped'; this.changed();
  }
}

/** One owned process; stdio carries status and commands, never the saved credential. */
export async function runManaged(options: ManagedOptions, input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  if (!Number.isInteger(options.ownerPid) || options.ownerPid <= 0 || options.ownerPid > 2147483647)
    throw new ConnectorFailure('launcher_command_invalid', 'Managed startup requires a valid owner pid.');
  options.cloudUrl = secureUrl(options.cloudUrl).origin;
  let sequence = 0; let writable = true; let ended = false;
  let service: ManagedService | undefined; let controller: LauncherController | undefined;
  let finish!: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  const write = (value: object) => {
    if (!writable) return;
    try {
      output.write(JSON.stringify({ schemaVersion: launcherProtocol, sequence: ++sequence,
        processId: process.pid, ownerProcessId: options.ownerPid, ...value }) + '\n');
    } catch { writable = false; queueMicrotask(stop); }
  };
  const publish = () => { if (service) write({ kind: 'state', ...service.snapshot() }); };
  const stop = () => {
    if (ended) return;
    ended = true;
    if (!controller) { finish(); return; }
    void controller.execute({ schemaVersion: launcherProtocol, requestId: randomUUID(), action: 'shutdown' })
      .finally(finish);
  };
  const onOutputError = () => { writable = false; stop(); };
  output.on('error', onOutputError);
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  let release: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let onData: ((chunk: string) => void) | undefined;
  try {
    privateDirectory(options.directory);
    try { release = acquireOwnerLock(options.ownerLockRoot); }
    catch (error) {
      write({ kind: 'state', phase: error instanceof ConnectorFailure && error.code === 'connector_already_running' ? 'external' : 'failed',
        paired: null, cloudUrl: options.cloudUrl, deviceId: null, activeExecutions: 0, errorCode: launcherErrorCode(error) });
      return;
    }
    service = new ManagedService(options, publish);
    controller = new LauncherController(service, publish);
    publish();
    heartbeat = setInterval(publish, 1000); heartbeat.unref();
    let buffered = ''; let outstanding = 0;
    input.setEncoding('utf8');
    onData = chunk => {
      if (ended) return;
      buffered += chunk;
      while (buffered.includes('\n')) {
        const at = buffered.indexOf('\n'); const line = buffered.slice(0, at).replace(/\r$/, ''); buffered = buffered.slice(at + 1);
        try {
          if (++outstanding > 32) throw new ConnectorFailure('launcher_busy', 'Too many pending Launcher commands.', 'busy');
          const command = parseLauncherCommand(line);
          void controller!.execute(command).then(reply => {
            write({ kind: 'reply', ...reply });
            if (command.action === 'shutdown' && reply.ok) { ended = true; input.pause(); finish(); }
          }).finally(() => { outstanding--; });
        } catch { write({ kind: 'diagnostic', errorCode: 'launcher_command_invalid' }); stop(); return; }
      }
      if (Buffer.byteLength(buffered) > launcherLineLimit) { write({ kind: 'diagnostic', errorCode: 'launcher_command_invalid' }); stop(); }
    };
    input.on('data', onData); input.once('end', stop); input.once('error', stop);
    if (writable && !ended && service.snapshot().paired) await service.connect();
    await finished;
  } catch (error) {
    write({ kind: 'state', phase: 'failed', paired: null, cloudUrl: options.cloudUrl, deviceId: null,
      activeExecutions: 0, errorCode: launcherErrorCode(error) });
    throw error;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    input.pause(); if (onData) input.off('data', onData); input.off('end', stop); input.off('error', stop);
    try { await service?.close(); }
    finally {
      release?.(); output.off('error', onOutputError);
      process.off('SIGINT', stop); process.off('SIGTERM', stop);
      if (controller) input.destroy();
    }
  }
}
