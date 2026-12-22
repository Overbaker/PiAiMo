// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parseJson } from '@aimo/contracts/executor';
import { ConnectorFailure } from './errors.js';

export const launcherProtocol = 'aimo.connector.launcher/v1';
export const launcherLineLimit = 8192;
export type LauncherAction = 'status' | 'login' | 'pair' | 'connect' | 'disconnect' | 'shutdown' | 'collect_diagnostics';
interface LauncherCommandBase { schemaVersion: typeof launcherProtocol; requestId: string; }
export type LauncherCommand = LauncherCommandBase & ({ action: Exclude<LauncherAction, 'pair'> }
  | { action: 'pair'; pairingId: string; pairingCode: string });
export type ConnectorPhase = 'unpaired' | 'paired' | 'authorizing' | 'connecting' | 'online' | 'offline' | 'draining' | 'external' | 'failed' | 'stopped';
export interface ConnectorView { phase: ConnectorPhase; paired: boolean | null; cloudUrl: string; deviceId: string | null; activeExecutions: number; errorCode: string | null; }
export interface LauncherReply { requestId: string; ok: boolean; errorCode: string | null; }

export function parseLauncherCommand(line: string): LauncherCommand {
  const value = parseJson<Record<string, unknown>>(line, { maxBytes: launcherLineLimit });
  const pair = value?.action === 'pair';
  const expected = pair ? 'action,pairingCode,pairingId,requestId,schemaVersion' : 'action,requestId,schemaVersion';
  if (!value || Array.isArray(value) || Object.keys(value).sort().join(',') !== expected
      || value.schemaVersion !== launcherProtocol || typeof value.requestId !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.requestId)
      || !['status', 'login', 'pair', 'connect', 'disconnect', 'shutdown', 'collect_diagnostics'].includes(String(value.action))
      || pair && (typeof value.pairingId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.pairingId)
        || typeof value.pairingCode !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.pairingCode)))
    throw new ConnectorFailure('launcher_command_invalid', 'Launcher command is invalid.');
  return value as unknown as LauncherCommand;
}

const publicCodes = new Set(['launcher_command_invalid', 'launcher_busy', 'launcher_stopping', 'already_initialized',
  'pairing_missing', 'pairing_owner_mismatch', 'storage_missing', 'storage_corrupt', 'connector_already_running',
  'connector_lock_unknown', 'connector_lock_recovery_busy', 'owner_unavailable', 'system_directory_unavailable',
  'storage_acl_failed', 'pairing_rejected', 'login_cancelled', 'login_denied',
  'login_expired', 'login_failed', 'login_start_rejected', 'login_exchange_rejected', 'browser_unavailable',
  'device_unauthorized', 'device_revoked', 'channel_unavailable', 'channel_disconnected', 'protocol_incompatible',
  'recovery_pending', 'connector_startup_failed', 'connector_control_failed', 'diagnostics_unavailable']);
export function launcherErrorCode(error: unknown): string {
  const code = error instanceof ConnectorFailure ? error.code : typeof error === 'string' ? error : '';
  return publicCodes.has(code) ? code : 'connector_control_failed';
}

export interface LauncherService {
  snapshot(): ConnectorView;
  collectDiagnostics(): Promise<void>;
  login(signal: AbortSignal): Promise<void>;
  pair(pairingId: string, pairingCode: string, signal: AbortSignal): Promise<void>;
  connect(): Promise<void>;
  beginStop(): void;
  disconnect(): Promise<void>;
  close(): Promise<void>;
}

/** Commands may stop a browser login while it is waiting; overlapping starts are rejected. */
export class LauncherController {
  private active: Promise<void> | undefined;
  private pairing: AbortController | undefined;
  private stopOperation: Promise<void> | undefined;
  private closeOperation: Promise<void> | undefined;
  private closing = false;
  constructor(readonly service: LauncherService, readonly publish: () => void) {}
  async execute(command: LauncherCommand): Promise<LauncherReply> {
    try {
      if (command.action === 'status') { this.publish(); return { requestId: command.requestId, ok: true, errorCode: null }; }
      if (command.action === 'collect_diagnostics') {
        await this.service.collectDiagnostics();
        this.publish();
        return { requestId: command.requestId, ok: true, errorCode: null };
      }
      if (command.action === 'shutdown' || command.action === 'disconnect') {
        if (command.action === 'shutdown') this.closing = true;
        this.pairing?.abort();
        this.service.beginStop();
        if (!this.stopOperation) {
          const prior = this.active;
          const stopping = (async () => {
            try { await prior; } catch { /* Cancellation of pairing is reported to its own request. */ }
            await this.service.disconnect();
          })();
          this.stopOperation = stopping;
          void stopping.finally(() => { if (this.stopOperation === stopping) this.stopOperation = undefined; }).catch(() => {});
        }
        await this.stopOperation;
        if (this.closing) {
          this.closeOperation ??= this.service.close();
          await this.closeOperation;
        }
        this.publish();
        return { requestId: command.requestId, ok: true, errorCode: null };
      }
      if (this.closing) throw new ConnectorFailure('launcher_stopping', 'Launcher is stopping.');
      if (this.active || this.stopOperation) throw new ConnectorFailure('launcher_busy', 'Another Launcher action is in progress.', 'busy');
      const cancellation = command.action === 'login' || command.action === 'pair' ? new AbortController() : undefined;
      this.pairing = cancellation;
      const operation = command.action === 'login' ? this.service.login(cancellation!.signal)
        : command.action === 'pair' ? this.service.pair(command.pairingId, command.pairingCode, cancellation!.signal)
        : this.service.connect();
      this.active = operation;
      try { await operation; }
      finally {
        if (this.active === operation) this.active = undefined;
        if (this.pairing === cancellation) this.pairing = undefined;
      }
      this.publish();
      return { requestId: command.requestId, ok: true, errorCode: null };
    } catch (error) {
      this.publish();
      return { requestId: command.requestId, ok: false, errorCode: launcherErrorCode(error) };
    }
  }
}
