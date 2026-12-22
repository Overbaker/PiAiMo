// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { FolderAuthorizationCommand, FolderAuthorizationReply, LocalAgentCommand, LocalAgentReply, LocalAgentEvent } from '@aimo/contracts';
import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { assertContract, assertResponse, ContractValidationError, parseJson } from '@aimo/contracts';
import type { ConnectorCapabilities, ConnectorHello, ConnectorPairRequest, ConnectorCredentials, Device, DeviceEnvelope, DiscoveryResult, ExecutionResult, ExecutionSnapshot, PairingTicket, TargetAddress, LocalTransferDescriptor, LocalTransferGrant, LocalFilesPin } from '@aimo/contracts';
import { Auth, credentialHash, secret } from './auth.js';
import type { DeviceRecord } from './auth.js';
import type { ExecutionRecord } from './records.js';
import { CloudError, Store, digest, fail, id, now } from './store.js';
import {routeContext, observeRoute} from './route-observation.js';
import { UnknownReconciler, holdsCapacity } from './unknown-reconcile.js';
import { normalizeDevice, type StoredDevice } from './device-ownership.js';
import { observeDocumentDiscovery } from './design-workflows/document-lineage.js';
import { LocalTransfers } from './local-transfers.js';
import { instanceCatalogKey, unknownInstanceCatalog } from './host/instance-catalog.js';
import { profileEvidence } from './host/profile-cache.js';
import type { InstanceCatalogBinding } from './host/instance-discovery.js';
interface Connection { discoveryGeneration: number; supportsCapabilityProfiles?: boolean; socket: WebSocket; deviceId: string; epoch: string; lastSeen: number; capabilities: ConnectorCapabilities; localTransfer?: LocalTransferDescriptor; knownExecutions: Set<string>; commands: Map<string, { kind: string; executionId: string }>; }
interface PendingDiscovery { generation?: number; cached?: DiscoveryResult; target?: TargetAddress; deviceId: string; epoch: string; resolve: (v: DiscoveryResult) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout; }
interface PairingRecord { ticket: PairingTicket; ownerPrincipalId: string; displayName: string; claimed: boolean; }
interface RouterCatalogObservation { generation: number; epoch: string; identity: string; capabilities: DiscoveryResult['capabilities']; }
function routerCatalogIdentity(observation: DiscoveryResult): string {
  const { executableProfile: _verifiedProfile, ...capabilities } = observation.capabilities;
  const target: TargetAddress = { kind: 'router_local', deviceId: capabilities.deviceId };
  return digest({ capabilities, evidence: profileEvidence(target, observation.capabilityProfiles) ?? null });
}
export class DeviceGateway {
  capturePush?: (deviceId: string, input: import('@aimo/contracts').CapturePush) => import('./capture-inbox.js').CaptureReply;
  captureEffects?: (record: ExecutionRecord) => void;
  resumeCaptures(deviceId: string): void {
    const connection = this.connections.get(deviceId);
    if (connection?.capabilities.supportsHostCapture && connection.socket.readyState === WebSocket.OPEN) this.send(connection, 'capture.resume', {});
  }
  localAgentEvent?: (deviceId: string, event: LocalAgentEvent) => void;
  private readonly pendingAgent = new Map<string, {deviceId:string; epoch:string; requestId:string; resolve:(reply:LocalAgentReply)=>void; reject:(error:unknown)=>void; timer:NodeJS.Timeout}>();
  supportsLocalAgent(deviceId: string): boolean { return this.connections.get(deviceId)?.capabilities.supportsLocalAgent === true; }
  agentCommand(deviceId: string, command: LocalAgentCommand): Promise<LocalAgentReply> {
    const connection = this.current(deviceId, ['status', 'result', 'cancel'].includes(command.action));
    if (!connection.capabilities.supportsLocalAgent) fail(409, 'local_agent_unavailable', 'capability', 'Connector does not support the local agent runtime.');
    if (this.pendingAgent.size >= 128) fail(429, 'local_agent_busy', 'busy', 'Local agent command capacity reached.');
    const commandId = id();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingAgent.delete(commandId); reject(new CloudError(504, 'local_agent_timeout', 'transport', 'Local command timed out; query the existing job before retrying.')); }, 60_000); timer.unref();
      this.pendingAgent.set(commandId, {deviceId, epoch:connection.epoch, requestId:command.requestId, resolve, reject, timer});
      try { this.send(connection, 'local.agent.command', command, commandId); }
      catch(error) {clearTimeout(timer); this.pendingAgent.delete(commandId); reject(error);}
    });
  }
  private readonly pendingFolders = new Map<string, { deviceId: string; epoch: string; requestId: string; resolve: (reply: FolderAuthorizationReply) => void; reject: (error: unknown) => void; timer: NodeJS.Timeout }>();
  supportsProjectFolderAuthorization(deviceId: string): boolean { return this.connections.get(deviceId)?.capabilities.supportsProjectFolderAuthorization === true; }
  folderConnectionEpoch(deviceId: string): string { return this.current(deviceId).epoch; }
  folderCommand(deviceId: string, command: FolderAuthorizationCommand): Promise<FolderAuthorizationReply> {
    const connection = this.current(deviceId, ['status', 'cancel', 'revoke'].includes(command.action));
    if (connection.capabilities.supportsProjectFolderAuthorization === undefined || (command.action === 'request' && !connection.capabilities.supportsProjectFolderAuthorization)) fail(409, 'folder_authorization_unsupported', 'capability', 'Update Connector to authorize project folders.');
    if (this.pendingFolders.size >= 128) fail(429, 'folder_authorization_busy', 'busy', 'Folder command capacity reached.');
    if (command.action === 'request' && command.authorization.connectionEpoch !== connection.epoch) fail(409, 'connection_epoch_conflict', 'conflict', 'Folder request belongs to another connection.');
    const commandId = id();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingFolders.delete(commandId); reject(new CloudError(504, 'folder_authorization_timeout', 'transport', 'Folder confirmation is being reconciled.')); }, 15_000); timer.unref();
      this.pendingFolders.set(commandId, { deviceId, epoch: connection.epoch, requestId: command.requestId, resolve, reject, timer });
      try { this.send(connection, 'folder.authorization.command', command, commandId); }
      catch (error) { clearTimeout(timer); this.pendingFolders.delete(commandId); reject(error); }
    });
  }
  durableSettlement?: (record: ExecutionRecord) => void;
  supportsRhinoTargetBinding(deviceId: string): boolean { return this.connections.get(deviceId)?.capabilities.supportsRhinoTargetBinding === true; }
  /** Connector binds host-reported saved document paths into declared file parameters (design-workflow 8.4). */
  supportsDevicePathInput(deviceId: string): boolean { return this.connections.get(deviceId)?.capabilities.supportsDevicePathInput === true; }
  supportsDeviceFileInput(deviceId: string): boolean { return this.connections.get(deviceId)?.capabilities.supportsDeviceFileInput === true; }
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4_194_304 });
  private readonly connections = new Map<string, Connection>();
  private readonly established = new Set<Connection>();
  private readonly sockets = new Set<WebSocket>();
  private readonly pending = new Map<string, PendingDiscovery>();
  private readonly pendingLocal = new Map<string, { deviceId: string; epoch: string; transferId: string; replyKind: 'local.transfer.ready' | 'local.files.pinned'; resolve: () => void; reject: (error: unknown) => void; timer: NodeJS.Timeout }>();
  private readonly discoveryCatalogs = new Map<string, {value:DiscoveryResult;storedAt:number;deviceId:string;target?:TargetAddress}>();
  private readonly discoveryGenerations = new WeakMap<DiscoveryResult, number>();
  private readonly discoveryFlights = new Map<string, Promise<DiscoveryResult>>();
  private readonly waiters = new Map<string, Set<{ resolve: (v: ExecutionResult) => void; reject: (e: unknown) => void }>>();
  private readonly heartbeat: NodeJS.Timeout;
  private closed = false;
  readonly unknownReconciler: UnknownReconciler;
  /** Status projection: unknown executions still consuming negotiated device capacity. */
  unknownCapacity(deviceId: string): number {
    return this.store.all<ExecutionRecord>('execution').filter(e => e.submit.target.deviceId === deviceId && e.snapshot.outcome === 'unknown' && Date.parse(e.submit.deadlineUtc) <= Date.now() && holdsCapacity(e, this.unknownReconciler.notRunning(e.submit.executionId))).length;
  }
  constructor(readonly store: Store, readonly auth: Auth, readonly publicUrl: string, readonly executionChanged: (record: ExecutionRecord) => void, readonly validateResult: (record: ExecutionRecord, result: ExecutionResult) => void) {
    this.unknownReconciler = new UnknownReconciler(store, executionId => {
      const record = store.require<ExecutionRecord>('execution', executionId);
      try { this.send(this.current(record.submit.target.deviceId, true), 'execution.query', { executionId }); return true; }
      catch { return false; }
    });
    for (const raw of store.all<StoredDevice>('device')) {
      const record = normalizeDevice(raw);
      if (record.device.connectionState === 'online') record.device.connectionState = 'offline';
      if (JSON.stringify(raw) !== JSON.stringify(record)) store.put('device', record.device.deviceId, record);
    }
    this.heartbeat = setInterval(() => {
      try { this.unknownReconciler.tick(); }
      catch { console.error('Unknown execution reconciliation could not persist its query budget; retrying on the next heartbeat.'); }
      for (const connection of this.established) {
        if (Date.now() - connection.lastSeen > 45_000) connection.socket.terminate();
        else connection.socket.ping();
      }
    }, 15_000); this.heartbeat.unref();
  }
  attach(server: Server): void {
    server.on('upgrade', (request, socket, head) => {
      try {
        if (this.closed) { socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return; }
        if (new URL(request.url ?? '/', this.publicUrl).pathname !== '/connector/v1/channel') { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
        const actor = this.auth.device(request.headers.authorization?.replace(/^Bearer /, '') ?? '', true);
        this.wss.handleUpgrade(request, socket, head, ws => this.accept(ws, actor.deviceId));
      } catch { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); }
    });
  }
  pairing(ownerPrincipalId: string, displayName: string): PairingTicket {
    this.auth.principal(ownerPrincipalId);
    const ticket: PairingTicket = { pairingId: id(), pairingCode: secret(), expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
    this.store.put('pairing', ticket.pairingId, { ticket, ownerPrincipalId, displayName, claimed: false } satisfies PairingRecord);
    return ticket;
  }
  pair(request: ConnectorPairRequest): ConnectorCredentials {
    return this.store.transaction(() => {
      this.store.admit();
      const record = this.store.require<PairingRecord>('pairing', request.pairingId);
      if (record.claimed || record.ticket.pairingCode !== request.pairingCode || Date.parse(record.ticket.expiresAt) <= Date.now()) fail(401, 'pairing_invalid', 'auth', 'Pairing code is expired, used or invalid.');
      if (!record.ownerPrincipalId) fail(409, 'pairing_upgrade_required', 'version', 'Create a new account device pairing ticket.');
      this.auth.principal(record.ownerPrincipalId);
      const deviceId = id(); const deviceCredential = secret();
      const device: Device = { deviceId, ownerPrincipalId: record.ownerPrincipalId, displayName: record.displayName, connectionState: 'offline', connectorVersion: request.connectorVersion, observedAt: null };
      this.store.put('device', deviceId, { device, credentialHash: credentialHash(deviceCredential), deviceIdentity: request.deviceIdentity } satisfies DeviceRecord);
      record.claimed = true; this.store.put('pairing', request.pairingId, record);
      return { deviceId, deviceCredential, channelUrl: this.publicUrl.replace(/^http/, 'ws') + '/connector/v1/channel', protocolVersion: 'aimo/v1' };
    });
  }
  revoke(deviceId: string): void {
    const record = this.store.require<DeviceRecord>('device', deviceId); record.device.connectionState = 'revoked'; this.store.put('device', deviceId, record);
    this.store.delete('discovery', deviceId);
    this.rejectDiscovery(deviceId, new CloudError(403, 'device_revoked', 'auth', 'Device access has been revoked.'));
    this.rejectLocal(deviceId, new CloudError(403, 'device_revoked', 'auth', 'Device access has been revoked.'));
    const connection = this.connections.get(deviceId);
    if (connection?.socket.readyState === WebSocket.OPEN) this.send(connection, 'error', {
      error: new CloudError(403, 'device_revoked', 'auth', 'Device authorization was revoked. Reauthorize it in My devices; only existing result recovery remains available.').error,
    });
    // Established connections may still return known execution facts, but cannot receive new work.
  }
  reauthorize(principalId: string, deviceId: string): Device {
    this.auth.ownDevice(principalId, deviceId);
    const record = this.store.require<DeviceRecord>('device', deviceId);
    if (record.device.connectionState !== 'revoked') return record.device;
    this.store.transaction(() => {
      this.store.admit();
      record.device.connectionState = 'offline';
      this.store.put('device', deviceId, record);
      this.store.delete('discovery', deviceId);
      this.store.put('device_authorization', id(), { deviceId, principalId, action: 'reauthorize', authorizedAt: now() });
    });
    // A fresh authenticated handshake establishes readiness; permission alone is not online.
    this.connections.get(deviceId)?.socket.close(1000, 'Device authorization renewed');
    return record.device;
  }
  list(principalId: string, projectId?: string): Device[] {
    const principal = this.auth.principal(principalId);
    if (projectId && !principal.projectIds.includes(projectId)) fail(403, 'project_forbidden', 'auth', 'Project access is not granted.');
    // The path-input capability belongs to the live connection, so it is projected only while the device is online.
    return this.store.all<DeviceRecord>('device').map(r => r.device).filter(d => d.ownerPrincipalId === principalId)
      .map(d => ({ ...d, unknownCapacity: this.unknownCapacity(d.deviceId),
        ...(d.connectionState === 'online' && this.connections.has(d.deviceId) ? { supportsDevicePathInput: this.supportsDevicePathInput(d.deviceId) } : {}),
      }));
  }
  observed(deviceId: string, target?: TargetAddress): DiscoveryResult {
    const observation = this.store.get<DiscoveryResult>('discovery', deviceId) ?? { targets: { deviceId, observedAt: null, completeness: 'unknown' as const, targets: [] }, capabilities: { deviceId, catalogHash: digest([]), observedAt: null, completeness: 'unknown' as const, routerStatus: 'Unknown' as const, hostStatus: 'Unknown' as const, operations: [], codeLanes: [], supportsHostContinuation: false as const } };
    if (!target) return observation;
    if (target.kind === 'router_local') {
      const cached = this.store.get<RouterCatalogObservation>('router_capability_catalog', instanceCatalogKey(target));
      const device = this.store.get<DeviceRecord>('device', deviceId)?.device;
      // Legacy unbound instance catalogs, offline observations and previous epochs cannot authorize router work.
      const capabilities = device?.connectionState === 'online' && device.connectionEpoch && cached?.epoch === device.connectionEpoch
        ? cached.capabilities : { deviceId, catalogHash: digest([]), observedAt: null, completeness: 'unknown' as const,
          routerStatus: 'Unknown' as const, hostStatus: 'Unknown' as const, operations: [], codeLanes: [], supportsHostContinuation: false as const };
      return { ...observation, capabilities };
    }
    const capabilities = this.store.get<DiscoveryResult['capabilities']>('host_capability_catalog', instanceCatalogKey(target))
      ?? unknownInstanceCatalog(observation.capabilities);
    return { ...observation, capabilities };
  }
  private send(connection: Connection, kind: DeviceEnvelope['kind'], payload: unknown, commandId = id(), expiresAt?: string): void {
    if (kind === 'execution.submit' || kind === 'discovery.request' || kind === 'local.transfer.install' || kind === 'local.transfer.authorize' || kind === 'local.files.pin') {
      if (this.current(connection.deviceId) !== connection) fail(409, 'connection_stale', 'conflict', 'New work requires the current device connection.');
    }
    const envelope = assertContract<DeviceEnvelope>('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind, commandId, connectionEpoch: connection.epoch, sentAt: now(), payload, ...(expiresAt ? { expiresAt } : {}) });
    if (connection.socket.readyState !== WebSocket.OPEN) fail(503, 'device_offline', 'transport', 'Device connection is unavailable.');
    if (envelope.kind === 'execution.submit' || envelope.kind === 'execution.query' || envelope.kind === 'execution.cancel') {
      connection.knownExecutions.add(envelope.payload.executionId);
      if (envelope.kind === 'execution.query') {
        for (const [priorId, command] of connection.commands) if (command.kind === 'execution.query' && command.executionId === envelope.payload.executionId) connection.commands.delete(priorId);
      }
      connection.commands.set(commandId, { kind: envelope.kind, executionId: envelope.payload.executionId });
    }
    connection.socket.send(JSON.stringify(envelope));
  }
  private current(deviceId: string, allowRevoked = false): Connection {
    const device = this.store.require<DeviceRecord>('device', deviceId).device;
    if (device.connectionState === 'revoked' && !allowRevoked) fail(403, 'device_revoked', 'auth', 'Device access has been revoked.');
    if (!allowRevoked) {
      if (!device.ownerPrincipalId) fail(403, 'device_owner_unconfirmed', 'auth', 'Device ownership requires administrator confirmation.');
      this.auth.principal(device.ownerPrincipalId);
    }
    return this.connections.get(deviceId) ?? fail(503, 'device_offline', 'transport', 'Device is offline.');
  }
  localDescriptor(deviceId: string): LocalTransferDescriptor {
    const connection = this.current(deviceId);
    if (connection.capabilities.supportsLocalFileTransfer !== true || !connection.localTransfer || connection.socket.readyState !== WebSocket.OPEN) fail(409, 'connector_update_required', 'capability', 'Selected Connector has no current local file channel.');
    return structuredClone(connection.localTransfer);
  }
  localCommand(deviceId: string, kind: 'local.transfer.install' | 'local.transfer.authorize' | 'local.transfer.revoke' | 'local.files.pin' | 'local.files.release', payload: LocalTransferGrant | { transferId: string } | LocalFilesPin | { leaseId: string }): Promise<void> {
    if (kind.startsWith('local.files.')) {
      if (!this.supportsDeviceFileInput(deviceId)) return Promise.reject(new CloudError(409, 'connector_update_required', 'capability', 'Device input retention requires a compatible Connector reader.'));
    } else this.localDescriptor(deviceId);
    const connection = this.current(deviceId), commandId = id();
    if (this.pendingLocal.size >= 128) return Promise.reject(new CloudError(429, 'local_transfer_busy', 'busy', 'Local transfer negotiation capacity reached.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingLocal.delete(commandId); reject(new CloudError(504, 'local_transfer_timeout', 'transport', 'Local transfer negotiation timed out; reconcile before retry.')); }, 15_000); timer.unref();
      this.pendingLocal.set(commandId, { deviceId, epoch: connection.epoch, transferId: 'transferId' in payload ? payload.transferId : payload.leaseId, replyKind: kind.startsWith('local.files.') ? 'local.files.pinned' : 'local.transfer.ready', resolve, reject, timer });
      try { this.send(connection, kind, payload, commandId); }
      catch (error) { clearTimeout(timer); this.pendingLocal.delete(commandId); reject(error); }
    });
  }
  private rejectLocal(deviceId: string, error: unknown, epoch?: string): void {
    for (const [key, pending] of this.pendingFolders) if (pending.deviceId === deviceId && (!epoch || pending.epoch === epoch)) {
      clearTimeout(pending.timer); this.pendingFolders.delete(key); pending.reject(error);
    }
    for (const [key, pending] of this.pendingAgent) if (pending.deviceId === deviceId && (!epoch || pending.epoch === epoch)) {
      clearTimeout(pending.timer); this.pendingAgent.delete(key); pending.reject(error);
    }
    for (const [commandId, pending] of this.pendingLocal) if (pending.deviceId === deviceId && (!epoch || pending.epoch === epoch)) {
      clearTimeout(pending.timer); this.pendingLocal.delete(commandId); pending.reject(error);
    }
  }
  connectionEpoch(deviceId: string): string | undefined { return this.connections.get(deviceId)?.epoch; }
  discoveryGeneration(observation: DiscoveryResult): number | undefined { return this.discoveryGenerations.get(observation); }
  private cloneDiscovery(observation: DiscoveryResult): DiscoveryResult {
    const copy = structuredClone(observation), generation = this.discoveryGeneration(observation);
    if (generation !== undefined) this.discoveryGenerations.set(copy, generation);
    return copy;
  }
  cacheInstanceCatalog(target: TargetAddress, catalog: import('@aimo/contracts').CapabilityCatalog, binding?: InstanceCatalogBinding): void {
    if (target.kind === 'router_local') {
      const key = instanceCatalogKey(target), latest = this.store.get<RouterCatalogObservation>('router_capability_catalog', key);
      // A snapshot may finish after a newer router observation or authenticated reconnect.
      if (!binding?.epoch || this.connectionEpoch(target.deviceId) !== binding.epoch || latest?.epoch !== binding.epoch
        || binding.generation === undefined || latest.generation !== binding.generation
        || this.connections.get(target.deviceId)?.discoveryGeneration !== binding.generation
        || latest.identity !== routerCatalogIdentity(binding.observation)) return;
      this.store.put('router_capability_catalog', key, { ...latest, capabilities: catalog });
      return;
    }
    this.store.put('host_capability_catalog', instanceCatalogKey(target), catalog);
  }
  async discover(deviceId: string, target?: TargetAddress, freshCatalog = false, observeCapabilityProfiles = false): Promise<DiscoveryResult> {
    const startedAt=now(), started=performance.now(), context=routeContext.getStore();
    const connection = this.current(deviceId);
    const key = digest({ deviceId, epoch: connection.epoch, target: target ?? null });
    const observeProfiles = observeCapabilityProfiles && connection.supportsCapabilityProfiles === true;
    const candidate=this.discoveryCatalogs.get(key);
    const ageMs=candidate?Date.now()-candidate.storedAt:undefined;
    const cached=!freshCatalog && !observeCapabilityProfiles && candidate && ageMs!<30_000 ? candidate : undefined;
    const flightKey=key+(freshCatalog || observeCapabilityProfiles?':fresh':'')+(observeCapabilityProfiles ? observeProfiles ? ':profiles' : ':profile-support' : '');
    let reuse:'remote'|'catalog'|'coalesced'=cached?'catalog':'remote';
    let result:DiscoveryResult|undefined;
    try {
      const existing = this.discoveryFlights.get(flightKey);
      if (existing) {reuse='coalesced';result=await existing;return this.cloneDiscovery(result);}
      const commandId = id();
      // Inventory and router-targeted requests share an ordering domain within this authenticated epoch.
      // Host-targeted profile fetches remain independent so parallel instance discovery is preserved.
      const generation = !target || target.kind === 'router_local' ? ++connection.discoveryGeneration : undefined;
      const assertCurrentGeneration = () => {
        if (generation !== undefined && generation !== connection.discoveryGeneration) fail(409, 'discovery_superseded', 'conflict', 'A newer router discovery superseded this request.');
      };
      const request = new Promise<DiscoveryResult>((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(commandId); reject(new CloudError(504, 'discovery_timeout', 'transport', 'Device discovery timed out.')); }, 15_000); timer.unref();
        this.pending.set(commandId, { deviceId, epoch: connection.epoch, generation, ...(target ? { target } : {}), ...(cached?{cached:cached.value}:{}),
          resolve, reject, timer });
        try { this.send(connection, 'discovery.request', { includeTargets: true, includeCapabilities: !cached, ...(observeProfiles ? { observeCapabilityProfiles: true } : {}), ...(target ? { target } : {}) }, commandId, new Date(Date.now() + 15_000).toISOString()); }
        catch (error) { clearTimeout(timer); this.pending.delete(commandId); reject(error); }
      });
      const validated=request.then(async raw=>{
        assertCurrentGeneration();
        if (this.current(deviceId)!==connection) fail(409,'connection_stale','conflict','Discovery connection changed before validation.');
        if (observeCapabilityProfiles && !observeProfiles && connection.supportsCapabilityProfiles) return this.discover(deviceId,target,true,true);
        let value=raw;
        // Fresh target identities, availability and generations must agree before a
        // cached catalog can be reused. Never reuse an old document observation.
        const signature=(value:DiscoveryResult)=>digest(value.targets.targets.map(entry=>({target:entry.target,availability:entry.availability})).sort((a,b)=>digest(a.target).localeCompare(digest(b.target))));
        if(cached && (value.capabilities.completeness==='unknown' || value.targets.completeness!=='complete' || signature(value)!==signature(cached.value))){
          this.discoveryCatalogs.delete(key);
          return this.discover(deviceId,target,true,observeCapabilityProfiles);
        }
        if((!cached || !this.discoveryCatalogs.has(key) || value.capabilities.catalogHash!==cached.value.capabilities.catalogHash) && value.capabilities.completeness!=='unknown' && value.capabilities.observedAt){
          if(this.discoveryCatalogs.size>=128)this.discoveryCatalogs.delete(this.discoveryCatalogs.keys().next().value!);
          this.discoveryCatalogs.set(key,{value:structuredClone(value),storedAt:Date.now(),deviceId,...(target ? { target } : {})});
        }
        if(this.current(deviceId)!==connection)fail(409,'connection_stale','conflict','Discovery connection changed before validation.');
        if (!target || target.kind === 'router_local') {
          const routerKey = instanceCatalogKey({ kind: 'router_local', deviceId });
          assertCurrentGeneration();
          if (generation !== undefined) {
            this.store.put('router_capability_catalog', routerKey, {
              epoch: connection.epoch, generation, identity: routerCatalogIdentity(value), capabilities: value.capabilities,
            } satisfies RouterCatalogObservation);
          }
        }
        if (target && target.kind !== 'router_local') this.store.put('host_capability_catalog', instanceCatalogKey(target), value.capabilities);
        observeDocumentDiscovery(this.store, deviceId, value);
        if (generation !== undefined) this.discoveryGenerations.set(value, generation);
        return value;
      });
      this.discoveryFlights.set(flightKey,validated);
      try{result=await validated;return this.cloneDiscovery(result);}
      finally{if(this.discoveryFlights.get(flightKey)===validated)this.discoveryFlights.delete(flightKey);}
    } finally {
      observeRoute({kind:'route',id:id(),parentId:context?.parentId,requestId:context?.requestId,phase:'discovery',trigger:context?.trigger??'device-discovery',startedAt,durationMs:performance.now()-started,deviceId,epoch:connection.epoch,targetKey:key,reuse,reason:freshCatalog?'fresh-required':cached?'valid-catalog-live-targets':candidate?'catalog-expired':'catalog-missing',ageMs,catalogHash:result?.capabilities.catalogHash,status:result?'returned':'failed'});
    }
  }
  submit(record: ExecutionRecord): void {
    record = this.store.require<ExecutionRecord>('execution', record.submit.executionId);
    if (record.result && !record.sent) return; // A refused identity never turns into a later dispatch.
    if (record.sent) fail(409, 'execution_already_sent', 'conflict', 'An existing execution may only be queried, never resubmitted.');
    let connection: Connection; const commandId = id();
    try {
      connection = this.current(record.submit.target.deviceId);
      this.auth.executionDevice(record);
      if (record.submit.deviceFileBindings?.length) {
        if (!connection.capabilities.supportsDeviceFileInput) fail(409, 'connector_update_required', 'capability', 'Device file inputs require a compatible Connector reader.');
        const principalId = this.store.require<import('./records.js').RunRecord>('run', record.submit.runId).principalId;
        const files = new LocalTransfers(this.store, this.auth, this, this.publicUrl);
        for (const binding of record.submit.deviceFileBindings) files.authorizeInput(principalId, record.submit.projectId, record.submit.target.deviceId, binding.fileRef);
      }
      if (connection.socket.readyState !== WebSocket.OPEN) fail(503, 'device_offline', 'transport', 'Device connection is unavailable.');
      if (record.cancelRequested || Date.parse(record.submit.deadlineUtc) <= Date.now()) fail(409, 'execution_not_dispatchable', 'conflict', 'Execution has been cancelled or expired before sending.');
      const active = this.store.all<ExecutionRecord>('execution').filter(execution => execution.sent && execution.submit.target.deviceId === connection.deviceId && holdsCapacity(execution, this.unknownReconciler.notRunning(execution.submit.executionId))).length;
      if (active >= connection.capabilities.maxConcurrentExecutions) fail(409, 'connector_busy', 'busy', 'Device has reached its negotiated concurrent execution limit.');
      // Validate message size/shape before the durable dispatch intent; send below is the first I/O.
      assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind: 'execution.submit', commandId, connectionEpoch: connection.epoch, sentAt: now(), expiresAt: record.submit.deadlineUtc, payload: record.submit });
    } catch (error) {
      const failure = error instanceof ContractValidationError ? new CloudError(400, 'invalid_contract', 'validation', 'Execution message exceeds the supported contract or message limit.') : error;
      if (!(failure instanceof CloudError)) throw failure;
      this.store.transaction(() => {
        record.snapshot = { ...record.snapshot, revision: record.snapshot.revision + 1, dispatchState: record.cancelRequested ? 'suppressed' : 'terminal', outcome: record.cancelRequested ? 'cancelled' : Date.parse(record.submit.deadlineUtc) <= Date.now() ? 'timed_out' : 'failed', resultCompleteness: 'complete', error: failure.error };
        record.result = { snapshot: structuredClone(record.snapshot), report: null, sourceEvidence: 'not_dispatched' };
        this.store.put('execution', record.submit.executionId, record); this.executionChanged(record);
      });
      for (const waiter of [...(this.waiters.get(record.submit.executionId) ?? [])]) waiter.resolve(record.result!);
      return;
    }
    // Persist uncertainty before network I/O. A crash here cannot authorize a retry.
    this.store.transaction(() => { record.sent = true; record.snapshot.dispatchState = 'dispatch_intent'; this.store.put('execution', record.submit.executionId, record); this.executionChanged(record); });
    this.send(connection, 'execution.submit', record.submit, commandId, record.submit.deadlineUtc);
  }
  /** Cloud closure is authoritative; old peers keep their original ACK shape. */
  notifyTransferClosed(executionId: string): void {
    const record = this.store.require<ExecutionRecord>('execution', executionId);
    if (!record.snapshot.transferClosed || !record.sent) return;
    const connection = this.connections.get(record.submit.target.deviceId);
    if (!connection || connection.socket.readyState !== WebSocket.OPEN) return;
    this.acknowledgeClosed(connection, record);
  }
  private closureReceipt(record: ExecutionRecord): import('@aimo/contracts').ResultStored {
    return { executionId: record.submit.executionId, revision: record.snapshot.revision, storedAt: now(), transferClosed: record.snapshot.transferClosed! };
  }
  private acknowledgeClosed(connection: Connection, record: ExecutionRecord, commandId?: string): void {
    const receipt = this.closureReceipt(record);
    if (!connection.capabilities.supportsTransferClosure) delete receipt.transferClosed;
    this.send(connection, 'result.stored', receipt, commandId);
  }
  control(record: ExecutionRecord, cancel: boolean): void {
    record = this.store.require<ExecutionRecord>('execution', record.submit.executionId);
    if (!record.sent) return;
    if (record.snapshot.transferClosed) { this.notifyTransferClosed(record.submit.executionId); return; }
    try { this.send(this.current(record.submit.target.deviceId, true), cancel ? 'execution.cancel' : 'execution.query', { executionId: record.submit.executionId }); } catch (error) { if (!(error instanceof CloudError && error.error.code === 'device_offline')) throw error; }
  }
  /** Wait for a newer original result, never submit a replacement execution.
   * Existing terminal results do not short-circuit an incomplete transfer. */
  reconcile(executionId: string, signal?: AbortSignal, timeoutMs = 15_000): Promise<ExecutionResult> {
    const record = this.store.require<ExecutionRecord>('execution', executionId);
    if (record.snapshot.transferClosed) {
      if (record.result) return Promise.resolve(record.result);
      return Promise.reject(new CloudError(409, 'transfer_closed', 'conflict', 'The original transfer was explicitly closed.'));
    }
    if (record.result?.snapshot.resultCompleteness === 'complete' && record.snapshot.outcome !== 'unknown') return Promise.resolve(record.result);
    if (signal?.aborted) return Promise.reject(new CloudError(409, 'model_cancelled', 'execution', 'Reconciliation wait was cancelled; original execution remains tracked.'));
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); const values = this.waiters.get(executionId); values?.delete(callbacks); if (!values?.size) this.waiters.delete(executionId); };
      const callbacks = {
        resolve: (result: ExecutionResult) => {
          if (result.snapshot.revision <= record.snapshot.revision && result.snapshot.resultCompleteness !== 'complete') return;
          cleanup(); resolve(result);
        },
        reject: (error: unknown) => { cleanup(); reject(error); },
      };
      const abort = () => callbacks.reject(new CloudError(409, 'model_cancelled', 'execution', 'Reconciliation wait was cancelled; original execution remains tracked.'));
      const timer = setTimeout(() => callbacks.reject(new CloudError(504, 'reconciliation_pending', 'transport', 'Original execution is still awaiting reconciliation; no host operation was repeated.', { executionId }, 'reconcile_first')), timeoutMs);
      timer.unref();
      if (!this.waiters.has(executionId)) this.waiters.set(executionId, new Set());
      this.waiters.get(executionId)!.add(callbacks);
      signal?.addEventListener('abort', abort, { once: true });
      try { this.send(this.current(record.submit.target.deviceId), 'execution.query', { executionId }); }
      catch (error) { callbacks.reject(error); }
    });
  }
  wait(executionId: string, signal?: AbortSignal): Promise<ExecutionResult> {
    const record = this.store.require<ExecutionRecord>('execution', executionId);
    if (record.result) return Promise.resolve(record.result);
    return new Promise((resolve, reject) => {
      const callbacks = { resolve: (value: ExecutionResult) => { cleanup(); resolve(value); }, reject: (error: unknown) => { cleanup(); reject(error); } };
      const abort = () => callbacks.reject(new CloudError(409, 'model_cancelled', 'execution', 'Model tool wait was cancelled; host outcome is tracked independently.'));
      const timer = setTimeout(() => callbacks.reject(new CloudError(504, 'execution_unresolved', 'execution', 'Execution result remains unresolved; use aimo_reconcile on the original execution and do not replay this write.', { executionId }, 'reconcile_first')), Math.max(1000, Date.parse(record.submit.deadlineUtc) - Date.now() + 30_000)); timer.unref();
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); const values = this.waiters.get(executionId); values?.delete(callbacks); if (!values?.size) this.waiters.delete(executionId); };
      if (!this.waiters.has(executionId)) this.waiters.set(executionId, new Set()); this.waiters.get(executionId)!.add(callbacks);
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    });
  }
  private accept(socket: WebSocket, deviceId: string): void {
    const revokedOnUpgrade = this.store.require<DeviceRecord>('device', deviceId).device.connectionState === 'revoked';
    this.sockets.add(socket);
    let connection: Connection | undefined;
    const handshake = setTimeout(() => socket.close(1008, 'Hello required'), 10_000); handshake.unref();
    socket.on('pong', () => { if (connection) connection.lastSeen = Date.now(); });
    socket.on('message', (bytes, binary) => {
      try {
        if (binary) { socket.close(1003, 'JSON text required'); return; }
        const value = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes as Buffer)));
        if (!connection) {
          const hello = assertContract<ConnectorHello>('ConnectorHello', value);
          if (hello.deviceId !== deviceId || !hello.supportedVersions.includes('aimo/v1')) fail(400, 'protocol_incompatible', 'version', 'Device identity or supported protocol version does not match.');
          const record = this.store.require<DeviceRecord>('device', deviceId);
          const recoveryOnly = record.device.connectionState === 'revoked';
          if (recoveryOnly && !revokedOnUpgrade) fail(403, 'device_revoked', 'auth', 'Device access changed during handshake. Reconnect for result recovery.');
          if (recoveryOnly && !this.store.all<ExecutionRecord>('execution').some(e => e.sent && e.submit.target.deviceId === deviceId && (!e.result || e.snapshot.outcome === 'unknown' || e.snapshot.resultCompleteness !== 'complete'))) fail(403, 'device_revoked', 'auth', 'Device access was revoked.');
          if (!hello.capabilities.supportsArtifacts || !hello.capabilities.supportsCancel) fail(400, 'connector_capability_unsupported', 'capability', 'AiMo v1 requires managed artifacts and independent cancellation.');
          const knownExecutions = new Set<string>();
          for (const snapshot of hello.unsettledExecutions) {
            const execution = this.store.get<ExecutionRecord>('execution', snapshot.executionId);
            if (!execution?.sent || execution.submit.target.deviceId !== deviceId) fail(403, 'execution_forbidden', 'auth', 'Handshake recovery identity is not known for this device.');
            if (execution.snapshot.routerRunId && snapshot.routerRunId && execution.snapshot.routerRunId !== snapshot.routerRunId) fail(409, 'execution_identity_conflict', 'conflict', 'Handshake cannot change an existing Router run identity.');
            if (snapshot.transferClosed && (!execution.snapshot.transferClosed || digest(snapshot.transferClosed) !== digest(execution.snapshot.transferClosed))) fail(403, 'transfer_closure_forbidden', 'auth', 'Only the Cloud owner can close an output transfer.');
            knownExecutions.add(snapshot.executionId);
          }
          const transferClosures = hello.capabilities.supportsTransferClosure ? hello.unsettledExecutions.flatMap(snapshot => { const execution = this.store.require<ExecutionRecord>('execution', snapshot.executionId); return execution.snapshot.transferClosed ? [this.closureReceipt(execution)] : []; }) : [];
          if (Buffer.byteLength(JSON.stringify(transferClosures)) > 4_000_000) fail(413, 'transfer_closure_sync_too_large', 'validation', 'Closed transfer synchronization exceeds the handshake budget.');
          const previous = this.connections.get(deviceId);
          if (previous) this.rejectLocal(deviceId, new CloudError(409, 'connection_stale', 'conflict', 'Connector instance was replaced during local negotiation.'), previous.epoch);
          if (hello.localTransfer && (hello.capabilities.supportsLocalFileTransfer !== true || hello.localTransfer.deviceId !== deviceId || hello.localTransfer.connectorInstanceId !== hello.connectorInstanceId)) fail(403, 'device_identity_conflict', 'auth', 'Local file endpoint must match the authenticated Connector instance.');
          connection = { socket, deviceId, discoveryGeneration: 0, epoch: id(), lastSeen: Date.now(), capabilities: hello.capabilities, ...(hello.localTransfer ? { localTransfer: hello.localTransfer } : {}), knownExecutions, commands: new Map() };
          record.device = { ...record.device, connectionState: recoveryOnly ? 'revoked' : 'online', connectorVersion: hello.connectorVersion, observedAt: now(), connectionEpoch: connection.epoch }; this.store.put('device', deviceId, record);
          this.connections.set(deviceId, connection); this.established.add(connection); clearTimeout(handshake);
          this.store.delete('discovery', deviceId);
          socket.send(JSON.stringify(assertContract('ConnectorWelcome', { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId, protocolVersion: 'aimo/v1', connectionEpoch: connection.epoch, heartbeatIntervalMs: 15_000, maxMessageBytes: 4_194_304, serverTime: now(), connectorDiagnostics: 1, ...(this.capturePush ? { acceptsHostCaptures: true } : {}), acceptsLocalAgent: true, ...(hello.capabilities.supportsProjectFolderAuthorization !== undefined ? { acceptsProjectFolderAuthorization: true } : {}), acceptsDeviceFileReads: true, acceptsDocumentLineage: true, ...(hello.capabilities.supportsTransferClosure ? { transferClosures } : {}) })));
          if (recoveryOnly) this.send(connection, 'error', {
            error: new CloudError(403, 'device_revoked', 'auth', 'Device authorization was revoked. Reauthorize it in My devices; only existing result recovery remains available.').error,
          });
          // Old connection remains read-only for genuine late results until it closes.
          if (previous) this.rejectDiscovery(deviceId, new CloudError(409, 'connection_replaced', 'transport', 'Device connection changed during discovery.'), previous.epoch);
          for (const executionId of knownExecutions) { const execution = this.store.require<ExecutionRecord>('execution', executionId); if (execution.snapshot.transferClosed) this.acknowledgeClosed(connection, execution); }
          for (const execution of this.store.all<ExecutionRecord>('execution').filter(e => e.submit.target.deviceId === deviceId && !e.snapshot.transferClosed && (!e.result || e.snapshot.outcome === 'unknown' || e.snapshot.resultCompleteness !== 'complete'))) this.control(execution, execution.cancelRequested);
          // The handshake cleared the stored observation; a connector still busy recovering results can miss this first
          // discovery, so retry a few times while this connection stays current instead of leaving targets unobserved.
          const rediscover = (attempt: number): void => {
            // Re-checked when the timer fires as well: a replacement connection runs its own handshake discovery.
            if (this.connections.get(deviceId) !== connection) return;
            void this.discover(deviceId).catch(() => { if (attempt < 3) setTimeout(() => rediscover(attempt + 1), 5_000 * attempt).unref(); });
          };
          rediscover(1);
          return;
        }
        connection.lastSeen = Date.now();
        const envelope = assertResponse<DeviceEnvelope>('DeviceEnvelope', value);
        if (envelope.connectionEpoch !== connection.epoch) fail(409, 'connection_epoch_conflict', 'conflict', 'Envelope does not match its authenticated connection.');
        const isCurrent = this.connections.get(deviceId) === connection;
        if (!isCurrent && envelope.kind !== 'execution.result') fail(409, 'connection_stale', 'conflict', 'A superseded connection cannot update current observations.');
        this.receive(connection, envelope);
      } catch (error) {
        if (connection && socket.readyState === WebSocket.OPEN) {
          const publicError = error instanceof CloudError ? error.error : new CloudError(400, 'invalid_contract', 'validation', 'Invalid connector message.').error;
          this.send(connection, 'error', { error: publicError });
        } else {
          const code = error instanceof CloudError ? error.error.code : 'invalid_contract';
          socket.close(1008, JSON.stringify({ code, supportedVersions: ['aimo/v1'] }));
        }
      }
    });
    socket.on('close', () => {
      clearTimeout(handshake);
      this.sockets.delete(socket); if (connection) this.established.delete(connection);
      if (this.closed) return;
      if (!connection || this.connections.get(deviceId) !== connection) return;
      this.connections.delete(deviceId);
      const record = this.store.require<DeviceRecord>('device', deviceId);
      if (record.device.connectionState !== 'revoked') { record.device.connectionState = 'offline'; this.store.put('device', deviceId, record); }
      this.store.delete('discovery', deviceId);
      this.rejectDiscovery(deviceId, new CloudError(503, 'device_offline', 'transport', 'Device disconnected during discovery.'), connection.epoch);
      this.rejectLocal(deviceId, new CloudError(503, 'device_offline', 'transport', 'Device disconnected during local transfer negotiation.'), connection.epoch);
      // In-flight tool waits remain independent of this socket and can receive reconnect results.
    });
    socket.on('error', () => {});
  }
  private receive(connection: Connection, envelope: DeviceEnvelope): void {
    if (this.closed) fail(503, 'service_stopping', 'transport', 'Connector results are not accepted during shutdown.');
    if (envelope.kind === 'heartbeat') return;
    if (envelope.kind === 'capture.push') {
      if (!connection.capabilities.supportsHostCapture || !this.capturePush) fail(409, 'capture_cloud_unsupported', 'capability', 'Host capture is not negotiated on this connection.');
      const reply = this.capturePush(connection.deviceId, envelope.payload);
      this.send(connection, reply.kind, reply.payload, envelope.commandId); return;
    }
    if (envelope.kind === 'folder.authorization.reply') {
      const pending = this.pendingFolders.get(envelope.commandId);
      if (!pending || pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch || pending.requestId !== envelope.payload.requestId) fail(409, 'command_unknown', 'conflict', 'Folder reply has no matching command.');
      clearTimeout(pending.timer); this.pendingFolders.delete(envelope.commandId); pending.resolve(envelope.payload); return;
    }
    if (envelope.kind === 'local.agent.reply') {
      const pending = this.pendingAgent.get(envelope.commandId);
      if (!pending || pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch || pending.requestId !== envelope.payload.requestId) fail(409, 'command_unknown', 'conflict', 'Local agent reply has no matching command.');
      clearTimeout(pending.timer); this.pendingAgent.delete(envelope.commandId); pending.resolve(envelope.payload); return;
    }
    if (envelope.kind === 'local.agent.event') { this.localAgentEvent?.(connection.deviceId, envelope.payload); return; }
    if (envelope.kind === 'local.transfer.ready') {
      this.current(connection.deviceId);
      const pending = this.pendingLocal.get(envelope.commandId);
      if (!pending || pending.replyKind !== envelope.kind || pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch || pending.transferId !== envelope.payload.transferId) fail(409, 'command_unknown', 'conflict', 'Local transfer acknowledgement does not match its authorized command.');
      clearTimeout(pending.timer); this.pendingLocal.delete(envelope.commandId); pending.resolve(); return;
    }
    if (envelope.kind === 'local.files.pinned') {
      this.current(connection.deviceId);
      const pending = this.pendingLocal.get(envelope.commandId);
      if (!pending || pending.replyKind !== envelope.kind || pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch || pending.transferId !== envelope.payload.leaseId) fail(409, 'command_unknown', 'conflict', 'Device input pin acknowledgement does not match its authorized command.');
      clearTimeout(pending.timer); this.pendingLocal.delete(envelope.commandId); pending.resolve(); return;
    }
    if (envelope.kind === 'discovery.result') {
      this.current(connection.deviceId);
      if (envelope.payload.targets.deviceId !== connection.deviceId || envelope.payload.capabilities.deviceId !== connection.deviceId) fail(403, 'device_identity_conflict', 'auth', 'Discovery identities do not match authenticated device.');
      const pending = this.pending.get(envelope.commandId);
      if (!pending || pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch) fail(409, 'command_unknown', 'conflict', 'Discovery result does not match a pending command on this connection.');
      // Discard stale replies before observing profiles, targets, lineage, catalogs or reuse evidence.
      if (pending.generation !== undefined && pending.generation !== connection.discoveryGeneration) {
        clearTimeout(pending.timer); this.pending.delete(envelope.commandId);
        pending.reject(new CloudError(409, 'discovery_superseded', 'conflict', 'A newer router discovery superseded this request.'));
        return;
      }
      const transports = JSON.stringify(Object.entries(connection.capabilities).filter(([, value]) => value === true).map(([name]) => name).sort());
      for (const evidence of envelope.payload.capabilityProfiles ?? []) if (JSON.stringify([...evidence.profile.connector.transportCapabilities].sort()) !== transports) evidence.complete = false;
      if (envelope.payload.capabilityProfiles?.some(evidence => evidence.connectionEpoch !== connection.epoch || evidence.requestId !== envelope.commandId)) fail(409, 'profile_evidence_conflict', 'conflict', 'Capability evidence does not match the authenticated discovery command.');
      const { executableProfile: _unverifiedProfile, ...observedCapabilities } = envelope.payload.capabilities;
      envelope.payload.capabilities = observedCapabilities;
      connection.supportsCapabilityProfiles = envelope.payload.capabilityProfiles !== undefined;
      clearTimeout(pending.timer); this.pending.delete(envelope.commandId);
      const routerTarget: TargetAddress = { kind: 'router_local', deviceId: connection.deviceId };
      const routerKey = instanceCatalogKey(routerTarget), latestRouter = this.store.get<RouterCatalogObservation>('router_capability_catalog', routerKey);
      const routerDiscovery = !pending.target || pending.target.kind === 'router_local';
      const cacheCurrent = !routerDiscovery || pending.cached && latestRouter?.epoch === connection.epoch
        && latestRouter.identity === routerCatalogIdentity(pending.cached)
        && digest(profileEvidence(routerTarget, envelope.payload.capabilityProfiles)?.profile ?? null)
          === digest(profileEvidence(routerTarget, pending.cached.capabilityProfiles)?.profile ?? null);
      const payload=pending.cached && cacheCurrent && envelope.payload.capabilities.completeness==='unknown'
        ? {...envelope.payload,capabilities:structuredClone(pending.cached.capabilities)} : envelope.payload;
      if (routerDiscovery) {
        // Inventory and router-targeted discovery describe the same router. Neither may revive the other's old cache.
        if (envelope.payload.capabilities.completeness !== 'unknown' || !pending.cached) {
          for (const [key, cached] of this.discoveryCatalogs) if (cached.deviceId === connection.deviceId && (!cached.target || cached.target.kind === 'router_local')) this.discoveryCatalogs.delete(key);
        }
        this.store.put('router_capability_catalog', routerKey, {
          epoch: connection.epoch, generation: pending.generation!, identity: routerCatalogIdentity(envelope.payload), capabilities: envelope.payload.capabilities,
        } satisfies RouterCatalogObservation);
      }
      // Publish raw unknown capabilities until the caller validates any cached merge.
      // The targets are contract-validated and identity-checked here; lineage processing is idempotent with the later validated store.
      observeDocumentDiscovery(this.store, connection.deviceId, envelope.payload); pending.resolve(payload); return;
    }
    if (envelope.kind === 'error') {
      const folder = this.pendingFolders.get(envelope.commandId);
      if (folder) {
        if (folder.deviceId !== connection.deviceId || folder.epoch !== connection.epoch) fail(409, 'command_unknown', 'conflict', 'Folder error does not match this connection.');
        clearTimeout(folder.timer); this.pendingFolders.delete(envelope.commandId); folder.reject(new CloudError(502, envelope.payload.error.code, envelope.payload.error.category, envelope.payload.error.message)); return;
      }
      const agent = this.pendingAgent.get(envelope.commandId);
      if (agent) {
        if (agent.deviceId !== connection.deviceId || agent.epoch !== connection.epoch) fail(409, 'command_unknown', 'conflict', 'Local agent error does not match this connection.');
        // Settles now: waiting for a reply that the Connector already refused to send only costs the caller its timeout.
        clearTimeout(agent.timer); this.pendingAgent.delete(envelope.commandId); agent.reject(new CloudError(502, envelope.payload.error.code, envelope.payload.error.category, envelope.payload.error.message)); return;
      }
      const local = this.pendingLocal.get(envelope.commandId);
      if (local) {
        if (local.deviceId !== connection.deviceId || local.epoch !== connection.epoch) fail(409, 'command_unknown', 'conflict', 'Local transfer error does not match this connection.');
        clearTimeout(local.timer); this.pendingLocal.delete(envelope.commandId); local.reject(new CloudError(502, envelope.payload.error.code, envelope.payload.error.category, envelope.payload.error.message)); return;
      }
      if (connection.commands.get(envelope.commandId)?.kind === 'execution.query') connection.commands.delete(envelope.commandId);
      const pending = this.pending.get(envelope.commandId);
      if (pending && (pending.deviceId !== connection.deviceId || pending.epoch !== connection.epoch)) fail(409, 'command_unknown', 'conflict', 'Error does not match a pending command on this connection.');
      if (pending) { clearTimeout(pending.timer); this.pending.delete(envelope.commandId); pending.reject(new CloudError(502, envelope.payload.error.code, envelope.payload.error.category, envelope.payload.error.message)); }
      return;
    }
    const executionId = envelope.kind === 'execution.result' ? envelope.payload.snapshot.executionId : 'executionId' in envelope.payload ? envelope.payload.executionId : undefined;
    if (!executionId) fail(400, 'message_direction_invalid', 'validation', 'Message kind cannot be sent by a Connector.');
    const record = this.store.require<ExecutionRecord>('execution', executionId);
    if (record.submit.target.deviceId !== connection.deviceId) fail(403, 'execution_forbidden', 'auth', 'Execution belongs to a different device.');
    if (!connection.knownExecutions.has(executionId)) fail(409, 'execution_connection_conflict', 'conflict', 'Execution was never sent to or recovered by this connection.');
    const incomingSnapshot = envelope.kind === 'execution.result' ? envelope.payload.snapshot : envelope.kind === 'execution.snapshot' ? envelope.payload : undefined;
    if (incomingSnapshot?.transferClosed && (!record.snapshot.transferClosed || digest(incomingSnapshot.transferClosed) !== digest(record.snapshot.transferClosed))) fail(403, 'transfer_closure_forbidden', 'auth', 'A Connector cannot establish or replace Cloud transfer closure.');
    if (envelope.kind === 'execution.snapshot' && envelope.originalActivity !== undefined) {
      const command = connection.commands.get(envelope.commandId);
      if (!command || command.kind !== 'execution.query' || command.executionId !== executionId) fail(409, 'command_unknown', 'conflict', 'Activity receipt must match its original query.');
      if (record.snapshot.routerRunId && envelope.payload.routerRunId !== record.snapshot.routerRunId) fail(409, 'result_conflict', 'conflict', 'Activity receipt must match the original Router run.');
      this.unknownReconciler.receipt(executionId, envelope.originalActivity, envelope.originalActivityReason);
      connection.commands.delete(envelope.commandId);
      if (envelope.originalActivity === 'not_running' && envelope.originalActivityReason === 'host_process_replaced'
        && record.snapshot.outcome === 'unknown' && envelope.payload.outcome === 'unknown') {
        const capacityReleased = !holdsCapacity(record, true);
        const error = new CloudError(409, 'execution_unresolved', 'execution',
          'The original host process is no longer present. Its result remains unknown; no operation was replayed.' + (capacityReleased ? ' Device capacity has been released.' : ''),
          { executionId, originalActivity: 'not_running', reason: 'host_process_replaced', capacityReleased, recordedOutcome: 'unknown' });
        for (const waiter of [...(this.waiters.get(executionId) ?? [])]) waiter.reject(error);
        // Capacity evidence has its own ledger; do not rewrite the unknown execution or its result.
        return;
      }
    }
    if (envelope.kind === 'execution.snapshot' && connection.commands.get(envelope.commandId)?.kind === 'execution.query') connection.commands.delete(envelope.commandId);
    if (record.snapshot.transferClosed && incomingSnapshot) {
      if (envelope.kind === 'execution.result') this.validateResult(record, envelope.payload);
      if (incomingSnapshot.routerRunId && record.snapshot.routerRunId && incomingSnapshot.routerRunId !== record.snapshot.routerRunId) fail(409, 'result_conflict', 'conflict', 'Late result cannot change the original Router identity.');
      // Closure freezes incomplete delivery facts. An old peer's late result cannot
      // erase the closure or turn abandoned missing outputs into successful delivery.
      this.acknowledgeClosed(connection, record, envelope.commandId);
      return;
    }
    if (envelope.kind === 'execution.received' || envelope.kind === 'execution.cancelAck') {
      const command = connection.commands.get(envelope.commandId);
      if (!command || command.executionId !== executionId || command.kind !== (envelope.kind === 'execution.received' ? 'execution.submit' : 'execution.cancel')) fail(409, 'command_unknown', 'conflict', 'Acknowledgement does not match its original command.');
    }
    if (envelope.kind === 'execution.result') {
      const result = envelope.payload; this.validateResult(record, result);
      if (record.snapshot.routerRunId && result.snapshot.routerRunId !== record.snapshot.routerRunId) fail(409, 'result_conflict', 'conflict', 'Result cannot change or remove the known Router run identity.');
      if (record.result && result.snapshot.revision === record.result.snapshot.revision && digest(result) !== digest(record.result)) fail(409, 'result_conflict', 'conflict', 'Same result revision has different content.');
      if (!record.result || result.snapshot.revision > record.result.snapshot.revision) {
        if (record.snapshot.outcome !== 'unknown' && result.snapshot.outcome !== record.snapshot.outcome) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot replace a known execution outcome.');
        const previous = record.result;
        if (previous?.snapshot.resultCompleteness === 'complete' && result.snapshot.resultCompleteness !== 'complete') fail(409, 'result_conflict', 'conflict', 'A newer revision cannot discard the complete original result.');
        if (previous && (
          previous.sourceEvidence === 'router_response' && result.sourceEvidence !== 'router_response'
          || previous.sourceEvidence === 'not_dispatched' && result.sourceEvidence !== 'not_dispatched'
          || previous.sourceEvidence === 'router_query' && !['router_query', 'router_response'].includes(result.sourceEvidence)
        )) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot downgrade established execution evidence.');
        if (previous?.report) {
          if (!result.report) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot discard an observed report.');
          if (['operation', 'code'].includes(record.submit.operationOrCode.kind) && (previous.report.code !== result.report.code || previous.report.compilation.succeeded !== result.report.compilation.succeeded || previous.report.compilation.phase !== result.report.compilation.phase)) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot rewrite the original single-call failure or compilation evidence.');
          if (previous.report.effects) {
            const before = previous.report.effects; const after = result.report.effects;
            if (!after) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot discard observed document effects.');
            for (const family of ['created', 'deleted'] as const) {
              const sameIds = (ids: string[]) => digest(ids.map(value => value.toLowerCase()).sort());
              if (before[`${family}Count`] !== after[`${family}Count`] || !before[`${family}IdsTruncated`] && (after[`${family}IdsTruncated`] || sameIds(before[`${family}Ids`]) !== sameIds(after[`${family}Ids`]))) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot rewrite observed document effects.');
            }
          }
          if (previous.report.target) {
            const before = previous.report.target; const after = result.report.target;
            const metadata = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : null;
            if (!after || before.deviceId !== after.deviceId) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot remove or change the observed target.');
            const oldMetadata = metadata(before); const newMetadata = metadata(after);
            for (const key of ['hostInstanceId', 'targetKind', 'scope', 'documentId', 'componentId']) if ((oldMetadata as unknown as Record<string, unknown> | null)?.[key] !== (newMetadata as unknown as Record<string, unknown> | null)?.[key]) fail(409, 'result_conflict', 'conflict', 'A newer revision cannot change the observed target identity.');
          }
        }
        // Query reports can legitimately lack the original aggregate body and artifacts.
        // Preserve facts above while allowing summary, warnings and typed-data completion.
        // Count the times a known host outcome came back without its outputs. One failure can be
        // transient; the same failure surviving reconciliation is what distinguishes a broken
        // transfer from a slow one, and it is the precondition for closing that transfer.
        if (result.snapshot.outcome !== 'unknown' && result.snapshot.resultCompleteness === 'incomplete') record.transferAttempts = (record.transferAttempts ?? 0) + 1;
        this.store.transaction(() => { record.snapshot = result.snapshot; record.result = result; if (record.snapshot.dispatchState === 'terminal') record.finishedAt ??= now(); this.store.put('execution', executionId, record); this.durableSettlement?.(record); this.executionChanged(record);
          if (record.result?.report?.effects?.createdIds.length) queueMicrotask(() => this.captureEffects?.(record)); });
      }
      this.send(connection, 'result.stored', { executionId, revision: result.snapshot.revision, storedAt: now() }, envelope.commandId);
      for (const waiter of [...(this.waiters.get(executionId) ?? [])]) waiter.resolve(record.result ?? result);
      return;
    }
    if (record.result && ['terminal', 'suppressed'].includes(record.snapshot.dispatchState)) return;
    if (envelope.kind === 'execution.received') {
      if (envelope.payload.requestDigest !== record.submit.requestDigest) fail(409, 'request_digest_conflict', 'conflict', 'Connector receipt digest differs from accepted execution.');
      // Durable receipt is not host acceptance. Keep pending/dispatch-intent and unknown outcome.
      record.snapshot.revision = Math.max(record.snapshot.revision, envelope.payload.revision);
    } else if (envelope.kind === 'execution.snapshot') {
      if (envelope.payload.revision < record.snapshot.revision) return;
      record.snapshot = envelope.payload;
      if (record.snapshot.dispatchState === 'terminal') record.finishedAt ??= now();
    } else if (envelope.kind === 'execution.cancelAck') {
      record.snapshot.cancelState = envelope.payload.cancelState; record.snapshot.revision = Math.max(record.snapshot.revision, envelope.payload.revision);
    } else fail(400, 'message_direction_invalid', 'validation', 'Connector cannot submit execution commands.');
    this.store.transaction(() => { this.store.put('execution', executionId, record); this.executionChanged(record); });
  }
  close(): void {
    if (this.closed) return; this.closed = true;
    clearInterval(this.heartbeat);
    for (const p of this.pendingFolders.values()) { clearTimeout(p.timer); p.reject(new Error('Cloud stopping')); } this.pendingFolders.clear();
    for (const p of this.pendingAgent.values()) { clearTimeout(p.timer); p.reject(new Error('Cloud stopping')); } this.pendingAgent.clear();
    for (const socket of this.sockets) socket.terminate();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Cloud stopping')); } this.pending.clear();
    for (const pending of this.pendingLocal.values()) { clearTimeout(pending.timer); pending.reject(new Error('Cloud stopping')); } this.pendingLocal.clear();
    for (const waiters of this.waiters.values()) for (const waiter of [...waiters]) waiter.reject(new Error('Cloud stopping'));
    this.wss.close();
  }
  private rejectDiscovery(deviceId: string, error: CloudError, epoch?: string): void {
    for (const [commandId, pending] of this.pending) if (pending.deviceId === deviceId && (!epoch || pending.epoch === epoch)) {
      clearTimeout(pending.timer); this.pending.delete(commandId); pending.reject(error);
    }
  }
}
