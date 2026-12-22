import { CaptureInbox } from './capture-inbox.js';
import { connectorBuild } from './generated/build-identity.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { assertContract, assertResponse, parseJson } from '@aimo/contracts/executor';
import type { ConnectorCredentials, ConnectorHello, ConnectorWelcome, DeviceEnvelope, DiscoveryResult } from '@aimo/contracts/executor';
import type { FolderAuthorizationBroker } from './folder-authorization/broker.js';
import type { LocalAgentBroker } from './local-agent/broker.js';
import { ConnectorEngine } from './engine.js';
import { ConnectorFailure, DIAGNOSTICS_VERSION, projectDiagnostics, publicError } from './errors.js';
import type { LocalFileTransferService } from './local-files.js';

export interface ChannelOptions {
  credentials: ConnectorCredentials;
  cloudUrl: string;
  connectorInstanceId: string;
  engine: ConnectorEngine;
  localFiles?: LocalFileTransferService;
  captures?: CaptureInbox;
  localAgent?: LocalAgentBroker;
  folderAuthorization?: FolderAuthorizationBroker;
  onDiagnostic?: (code: string) => void;
  /** Log-only line; unlike onDiagnostic it never changes the Connector's error state. */
  onTrace?: (line: string) => void;
  onConnectionState?: (state: 'connecting' | 'online' | 'offline') => void;
}

/** Testable protocol session; transport swaps never change journal admission semantics. */
export class DeviceSession {
  private static readonly owners = new WeakMap<ConnectorEngine, DeviceSession>();
  private closed = false;
  epoch: string | null = null;
  maxMessageBytes = 4 * 1024 * 1024;
  heartbeatIntervalMs = 15_000;
  /** Whether the Cloud advertised it accepts connector error diagnostics in ErrorDetails. */
  diagnostics = false;
  /** Whether the Cloud advertised it accepts ExecutionResult.deviceFileReads (design-workflow 8.6). */
  fileReads = false;
  documentLineage = false;
  hostCaptures = false;
  localAgentEnabled = false;
  folderAuthorizationEnabled = false;
  readonly commandIds = new Map<string, string>();
  constructor(readonly options: ChannelOptions, readonly sendText: (text: string) => void) {}
  hello(): ConnectorHello {
    const localTransfer = this.options.localFiles?.descriptor();
    return assertContract<ConnectorHello>('ConnectorHello', {
      schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: this.options.credentials.deviceId,
      connectorInstanceId: this.options.connectorInstanceId, connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'],
      capabilities: { maxConcurrentExecutions: this.options.engine.maxConcurrent, supportsArtifacts: true, ...(this.options.folderAuthorization ? { supportsProjectFolderAuthorization: this.options.folderAuthorization.available } : {}), ...(this.options.localAgent ? { supportsLocalAgent: true } : {}), ...(this.options.captures ? { supportsHostCapture: true } : {}), supportsCancel: true, supportsHostContinuation: false, supportsRhinoTargetBinding: true, supportsTransferClosure: true, supportsDevicePathInput: true, ...(this.options.localFiles ? { supportsDeviceFileInput: true } : {}), ...(localTransfer ? { supportsLocalFileTransfer: true } : {}) },
      ...(localTransfer ? { localTransfer } : {}),
      // Sent before the Cloud's capabilities are known: never with diagnostic fields.
      unsettledExecutions: this.options.engine.journal.unsettledSnapshots(1024).map(snapshot => projectDiagnostics(snapshot, false)),
    });
  }
  welcome(value: unknown): ConnectorWelcome {
    const welcome = assertResponse<ConnectorWelcome>('ConnectorWelcome', value);
    if (this.closed) throw new ConnectorFailure('stale_connection_epoch', 'A closed or superseded Connector session cannot be reactivated.', 'auth');
    if (this.epoch) throw new ConnectorFailure('duplicate_welcome', 'An established Connector session cannot be re-handshaken.', 'version');
    if (welcome.deviceId !== this.options.credentials.deviceId) throw new ConnectorFailure('device_mismatch', 'Handshake device does not match the paired credential.', 'auth');
    // Welcome carries closures before startup recovery can begin; a later ACK frame races it.
    for (const closure of welcome.transferClosures ?? []) {
      if (!closure.transferClosed) throw new ConnectorFailure('transfer_closure_conflict', 'Welcome closure entries must carry their durable closure metadata.', 'conflict');
      this.options.engine.acknowledge(closure.executionId, closure.revision, closure.transferClosed);
    }
    DeviceSession.owners.get(this.options.engine)?.close();
    DeviceSession.owners.set(this.options.engine, this);
    this.options.localFiles?.setConnected(true);
    this.localAgentEnabled = welcome.acceptsLocalAgent === true;
    const localAgent = this.options.localAgent;
    if (localAgent) {
      localAgent.setConnected(welcome.acceptsLocalAgent === true);
      localAgent.onEvent = welcome.acceptsLocalAgent ? event => this.send('local.agent.event', event) : undefined;
    }
    this.epoch = welcome.connectionEpoch;
    this.folderAuthorizationEnabled = welcome.acceptsProjectFolderAuthorization === true;
    this.options.folderAuthorization?.setConnection(this.folderAuthorizationEnabled ? this.epoch : null);
    this.maxMessageBytes = welcome.maxMessageBytes;
    this.heartbeatIntervalMs = welcome.heartbeatIntervalMs;
    this.diagnostics = (welcome.connectorDiagnostics ?? 0) >= DIAGNOSTICS_VERSION;
    this.fileReads = welcome.acceptsDeviceFileReads === true;
    this.documentLineage = welcome.acceptsDocumentLineage === true;
    this.options.engine.onEvent = event => this.send(event.kind, event.payload, this.commandIds.get(event.kind === 'execution.result' ? event.payload.snapshot.executionId : event.payload.executionId));
    this.hostCaptures = welcome.acceptsHostCaptures === true;
    this.options.captures?.connect(this.hostCaptures, payload => this.send('capture.push', payload), this.maxMessageBytes);
    return welcome;
  }
  close(): void {
    this.closed = true; this.epoch = null;
    if (DeviceSession.owners.get(this.options.engine) === this) { DeviceSession.owners.delete(this.options.engine); this.options.localFiles?.setConnected(false); this.options.captures?.disconnect(); this.options.localAgent?.setConnected(false); this.options.folderAuthorization?.setConnection(null); }
  }
  send(kind: DeviceEnvelope['kind'], payload: unknown, commandId: string = randomUUID(), originalActivity?: 'running' | 'not_running' | 'unknown', originalActivityReason?: 'host_process_replaced'): void {
    if (!this.epoch || (kind === 'capture.push' && !this.hostCaptures)) return;
    let projected = projectDiagnostics(payload, this.diagnostics);
    // An older Cloud rejects unknown result fields: file reads are sent only to a Cloud that accepts them.
    if (kind === 'execution.result' && !this.fileReads && projected && typeof projected === 'object' && 'deviceFileReads' in projected) {
      const { deviceFileReads: _omitted, ...rest } = projected as Record<string, unknown>;
      projected = rest as typeof projected;
    }
    // Likewise document-lineage discovery fields go only to a Cloud that accepts them.
    if (kind === 'discovery.result' && !this.documentLineage) projected = withoutDocumentLineage(projected);
    const envelope = assertContract<DeviceEnvelope>('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind, payload: projected, commandId, connectionEpoch: this.epoch, sentAt: new Date().toISOString(), ...(originalActivity ? { originalActivity } : {}), ...(originalActivityReason ? { originalActivityReason } : {}) });
    const text = JSON.stringify(envelope);
    if (Buffer.byteLength(text) > this.maxMessageBytes) throw new ConnectorFailure('message_too_large', 'Connector result exceeds the negotiated message limit.', 'transport');
    this.sendText(text);
  }
  async receive(text: string): Promise<void> {
    if (this.closed) throw new ConnectorFailure('stale_connection_epoch', 'This Connector session is closed.', 'auth');
    const value = parseJson(text, { maxBytes: this.maxMessageBytes });
    if (!this.epoch) { this.welcome(value); return; }
    const responseKind = value && typeof value === 'object' && ['heartbeat', 'error'].includes(String((value as Record<string, unknown>).kind));
    const envelope = responseKind ? assertResponse<DeviceEnvelope>('DeviceEnvelope', value) : assertContract<DeviceEnvelope>('DeviceEnvelope', value);
    if (envelope.connectionEpoch !== this.epoch) throw new ConnectorFailure('stale_connection_epoch', 'New commands require the current device connection epoch.', 'auth');
    const acceptedEpoch = this.epoch;
    const { kind, payload, commandId } = envelope;
    try {
      if (kind === 'capture.stored' || kind === 'capture.deferred' || kind === 'capture.resume' || kind === 'capture.upload_required') {
        await this.options.captures?.receive(kind, payload);
      } else if (kind === 'folder.authorization.command') {
        if (!this.options.folderAuthorization || !this.folderAuthorizationEnabled) throw new ConnectorFailure('connector_capability_unsupported', 'Project folder authorization is unavailable.', 'capability');
        if (envelope.expiresAt && Date.parse(envelope.expiresAt) <= Date.now()) throw new ConnectorFailure('request_expired', 'Folder authorization command expired.');
        const reply = await this.options.folderAuthorization.handle(payload, acceptedEpoch);
        if (this.epoch === acceptedEpoch) this.send('folder.authorization.reply', reply, commandId);
      } else if (kind === 'local.agent.command') {
        if (!this.options.localAgent || !this.localAgentEnabled) throw new ConnectorFailure('connector_capability_unsupported', 'Local agent is unavailable.', 'capability');
        if (envelope.expiresAt && Date.parse(envelope.expiresAt) <= Date.now()) throw new ConnectorFailure('request_expired', 'Local agent command expired.');
        const reply = await this.options.localAgent.handle(payload);
        if (reply.job?.error?.startsWith('local_result_withheld:')) this.options.onTrace?.(`local_agent_result_withheld jobId=${reply.job.jobId} ${reply.job.error.split(';')[0]}`);
        try { this.send('local.agent.reply', reply, commandId); }
        catch (error) {
          this.options.onTrace?.(`local_agent_reply_failed action=${payload.action} jobId=${payload.jobId ?? reply.job?.jobId ?? ''} code=${error && typeof error === 'object' && 'code' in error ? String(error.code) : 'send_failed'}`);
          // A journaled reply that cannot be sent fails the same way on every query; the cloud converges on this code.
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
          if (code === 'invalid_contract' || code === 'message_too_large') throw new ConnectorFailure('local_result_unsendable', 'The local job result could not be sent to the cloud.', 'validation');
          throw error;
        }

      } else if (kind === 'execution.submit') {
        this.commandIds.set(payload.executionId, commandId);
        const receipt = await this.options.engine.submit(payload, envelope.expiresAt, () => this.epoch === acceptedEpoch);
        this.send('execution.received', receipt, commandId);
      } else if (kind === 'execution.query') {
        const evidence = await this.options.engine.originalActivityEvidence(payload.executionId);
        const originalActivity = evidence.activity;
        const saved = this.options.engine.journal.get(payload.executionId);
        // Capacity-only evidence must not rewrite an unknown result, but durable output still needs delivery.
        const capacityOnly = originalActivity === 'not_running' && saved?.snapshot.outcome === 'unknown' && (!saved.raw || saved.raw.source === 'RouterError');
        const snapshot = capacityOnly ? saved.snapshot : await this.options.engine.query(payload.executionId);
        this.send('execution.snapshot', snapshot, commandId, originalActivity, evidence.reason);
      } else if (kind === 'execution.cancel') {
        this.send('execution.cancelAck', await this.options.engine.cancel(payload.executionId), commandId);
      } else if (kind === 'result.stored') {
        this.options.engine.acknowledge(payload.executionId, payload.revision, payload.transferClosed);
      } else if (kind === 'discovery.request') {
        if (envelope.expiresAt && Date.parse(envelope.expiresAt) <= Date.now()) throw new ConnectorFailure('request_expired', 'Discovery command expired before it was handled.');
        const profileContext = { connectionEpoch: acceptedEpoch, requestId: commandId, build: connectorBuild, transportCapabilities: Object.entries(this.hello().capabilities).filter(([, value]) => value === true).map(([name]) => name) };
        this.send('discovery.result', await this.options.engine.adapter.discover(payload, profileContext), commandId);
      } else if (kind === 'local.transfer.install') {
        if (!this.options.localFiles?.descriptor()) throw new ConnectorFailure('connector_capability_unsupported', 'Local file transfer is unavailable.', 'capability');
        this.options.localFiles.installGrant(payload);
        this.send('local.transfer.ready', { transferId: payload.transferId }, commandId);
      } else if (kind === 'local.transfer.authorize') {
        if (!this.options.localFiles?.descriptor()) throw new ConnectorFailure('connector_capability_unsupported', 'Local file transfer is unavailable.', 'capability');
        this.options.localFiles.authorize(payload.transferId);
        this.send('local.transfer.ready', { transferId: payload.transferId }, commandId);
      } else if (kind === 'local.transfer.revoke') {
        this.options.localFiles?.revoke(payload.transferId);
        this.send('local.transfer.ready', { transferId: payload.transferId }, commandId);
      } else if (kind === 'local.files.pin') {
        if (!this.options.localFiles) throw new ConnectorFailure('connector_capability_unsupported', 'Registered device input reader is unavailable.', 'capability');
        await this.options.localFiles.pinFiles(payload, () => this.epoch === acceptedEpoch && (!envelope.expiresAt || Date.parse(envelope.expiresAt) > Date.now()));
        this.send('local.files.pinned', { leaseId: payload.leaseId }, commandId);
      } else if (kind === 'local.files.release') {
        if (!this.options.localFiles) throw new ConnectorFailure('connector_capability_unsupported', 'Registered device input reader is unavailable.', 'capability');
        this.options.localFiles.releaseFiles(payload.leaseId);
        this.send('local.files.pinned', { leaseId: payload.leaseId }, commandId);
      } else if (kind === 'error' && payload.error.code === 'device_revoked') {
        this.options.localFiles?.setConnected(false);
        this.hostCaptures = false; this.options.captures?.disconnect();
        this.options.localAgent?.stop();
        this.options.folderAuthorization?.stop();
        this.options.onDiagnostic?.('device_revoked');
      } else if (kind !== 'heartbeat' && kind !== 'error') throw new ConnectorFailure('invalid_message_direction', 'Cloud sent a Connector response as a command.');
    } catch (error) {
      const executionId = 'executionId' in payload && typeof payload.executionId === 'string' ? payload.executionId : undefined;
      const stage = kind === 'execution.submit' ? 'admission' : kind === 'execution.query' ? 'recovery' : kind === 'discovery.request' ? 'discovery' : undefined;
      let published;
      // Persisted before its traceId is sent; a journal that cannot record still answers the command.
      try { published = this.options.engine.commandError(error, executionId, stage); } catch { published = publicError(error, executionId, stage ? { stage } : {}); }
      this.send('error', { error: published, ...(executionId ? { executionId } : {}) }, commandId);
    }
  }
}

export class ConnectorChannel {
  stopped = false;
  socket: WebSocket | null = null;
  private session: DeviceSession | null = null;
  private readonly shutdown = new AbortController();
  private readonly pending = new Set<Promise<void>>();
  constructor(readonly options: ChannelOptions) {
    // Both CLI and Launcher-managed mode construct this channel. No second owner pipe.
    if (process.platform === 'win32') options.captures ??= new CaptureInbox({ journal: options.engine.journal,
      deviceId: options.credentials.deviceId, cloudUrl: options.cloudUrl, diagnostic: options.onDiagnostic });
  }
  stop(): void {
    this.stopped = true;
    this.shutdown.abort();
    this.session?.close();
    this.options.localFiles?.stop();
    this.options.localAgent?.stop();
    this.options.folderAuthorization?.stop();
    this.socket?.close(1000, 'Connector shutdown');
  }
  async drain(): Promise<void> { await this.options.captures?.close(); while (this.pending.size) await Promise.allSettled([...this.pending]); await this.options.localAgent?.drain(); this.options.localAgent?.close(); }
  private track(task: Promise<void>): void {
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task)).catch(() => this.options.onDiagnostic?.('control_callback_failed'));
  }
  async run(): Promise<void> {
    this.options.captures?.start();
    if (this.options.localFiles) await this.options.localFiles.start();
    const cloud = new URL(this.options.cloudUrl);
    const endpoint = new URL(this.options.credentials.channelUrl, cloud);
    if (endpoint.protocol !== 'wss:' || endpoint.host !== cloud.host || endpoint.username || endpoint.password) throw new ConnectorFailure('insecure_channel', 'Device channel must use WSS on the paired cloud origin.', 'auth');
    let attempt = 0;
    while (!this.stopped) {
      this.options.onConnectionState?.('connecting');
      if (this.stopped) break;
      try { await this.connect(endpoint); attempt = 0; }
      catch (error) {
        this.options.onDiagnostic?.(error instanceof ConnectorFailure ? error.code : 'channel_disconnected'); attempt++;
        if (error instanceof ConnectorFailure && ['protocol_incompatible', 'connector_capability_unsupported', 'device_unauthorized', 'execution_forbidden', 'execution_identity_conflict'].includes(error.code)) throw error;
      }
      finally { this.options.onConnectionState?.('offline'); }
      if (this.stopped) break;
      try {
        await delay(Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)) + Math.floor(Math.random() * 500), undefined, { signal: this.shutdown.signal });
      } catch (error) { if (!this.stopped) throw error; }
    }
  }
  private connect(endpoint: URL): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(endpoint, { headers: { Authorization: `Bearer ${this.options.credentials.deviceCredential}` }, maxPayload: 4 * 1024 * 1024, handshakeTimeout: 15_000, perMessageDeflate: false, followRedirects: false });
      this.socket = socket;
      const session = new DeviceSession(this.options, text => { if (socket.readyState === WebSocket.OPEN) socket.send(text); });
      this.session = session;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let welcomed = false;
      const handshake = setTimeout(() => socket.terminate(), 15_000);
      socket.on('open', () => { if (!this.stopped) socket.send(JSON.stringify(session.hello())); });
      socket.on('message', (bytes, binary) => {
        if (this.stopped || this.session !== session) return;
        if (binary) { socket.close(1003, 'JSON text required'); return; }
        // Each request runs independently; execution/query never queues cancellation behind it.
        this.track(session.receive(bytes.toString()).then(() => {
          if (!welcomed && session.epoch) {
            welcomed = true; clearTimeout(handshake);
            this.options.onConnectionState?.('online');
            heartbeat = setInterval(() => {
              try { session.send('heartbeat', { observedAt: new Date().toISOString(), unsettledExecutions: this.options.engine.journal.unsettledCount() }); }
              catch { socket.close(1011, 'Heartbeat unavailable'); }
            }, session.heartbeatIntervalMs);
            this.track(this.options.engine.recover(() => !this.stopped && this.session === session)
              .catch(() => this.options.onDiagnostic?.('recovery_pending')));
          }
        }).catch(() => socket.close(1008, 'Protocol validation failed')));
      });
      socket.on('unexpected-response', (_request, response) => {
        const unauthorized = response.statusCode === 401 || response.statusCode === 403;
        response.resume();
        reject(new ConnectorFailure(unauthorized ? 'device_unauthorized' : 'channel_unavailable',
          unauthorized ? 'Device authorization is unavailable.' : 'Cloud rejected the connection.', unauthorized ? 'auth' : 'transport'));
        socket.terminate();
      });
      socket.on('error', () => reject(new ConnectorFailure('channel_unavailable', 'Authenticated device channel is unavailable.', 'transport')));
      socket.on('close', (code, reason) => {
        session.close(); clearTimeout(handshake); if (heartbeat) clearInterval(heartbeat); if (this.socket === socket) this.socket = null;
        if (this.session === session) this.session = null;
        if (!welcomed && code === 1008) {
          try {
            const refusal = parseJson<{ code?: string; supportedVersions?: unknown }>(reason.toString(), { maxBytes: 123 });
            if (typeof refusal.code === 'string' && /^[a-z_]{1,64}$/.test(refusal.code)) { reject(new ConnectorFailure(refusal.code, 'Cloud rejected the handshake; supported versions: ' + JSON.stringify(refusal.supportedVersions ?? []), 'version')); return; }
          } catch { /* An unrecognizable close reason is a transport failure. */ }
        }
        resolve();
      });
    });
  }
}

function withoutDocumentLineage<T>(payload: T): T {
  const result = payload as unknown as DiscoveryResult | undefined;
  if (!result?.targets?.targets?.some(entry => 'modified' in entry || 'fileInfo' in entry)) return payload;
  const targets = result.targets.targets.map(({ modified: _modified, fileInfo: _fileInfo, ...entry }) => entry);
  return { ...result, targets: { ...result.targets, targets } } as unknown as T;
}
