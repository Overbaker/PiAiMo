// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { AgentExecutionContext, FolderAuthorizationCommand, FolderAuthorizationReply, FolderAuthorizationRequest, ProjectFolderAuthorizationCreate, ProjectFolderBinding, ProjectFolderGrant, ProjectFolderList } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
import { digest, fail, id, now } from '../store.js';

type Services = Pick<CloudServices, 'store' | 'auth' | 'devices' | 'project'>;
interface FolderState { principalId: string; projectId: string; revision: number; defaultWorkspaceId?: string; folders: ProjectFolderBinding[] }
interface RequestRecord { request: FolderAuthorizationRequest; inputDigest: string; commitStarted?: boolean; cleanupRequired?: boolean; hasPathHint?: boolean }
const pending = (status: FolderAuthorizationRequest['status']) => ['requested', 'awaiting_local_confirmation', 'confirmed_pending_binding'].includes(status);
const services = new WeakMap<Services['store'], ProjectFolders>();
export function projectFolders(sessions: Services): ProjectFolders {
  let service = services.get(sessions.store);
  if (!service) { service = new ProjectFolders(sessions); services.set(sessions.store, service); }
  return service;
}

export function closeProjectFolders(sessions: Services): void { services.get(sessions.store)?.close(); }

/** User consent requests are separate from model tools and local runtime readiness. */
export class ProjectFolders {
  private readonly flights = new Map<string, Promise<FolderAuthorizationRequest>>();
  private readonly cleanupFlights = new Map<string, Promise<void>>();
  private timer?: NodeJS.Timeout;
  private sweep?: Promise<void>;
  private scanCursor = 0;
  private closed = false;
  constructor(readonly sessions: Services) { this.start(); }
  start(): void {
    if (this.timer) return; this.closed = false;
    this.timer = setInterval(() => { void this.cleanup().catch(() => {}); }, 2000); this.timer.unref();
  }
  close(): void { this.closed = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  /** Reconcile only existing cleanup authority: never create or commit a grant as a user. */
  cleanup(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.sweep) return this.sweep;
    const work = this.sweepCleanup().finally(() => { this.sweep = undefined; }); this.sweep = work; return work;
  }
  private async sweepCleanup(): Promise<void> {
    const scan = this.sessions.store.db.prepare("SELECT rowid, data FROM records WHERE bucket=? AND rowid>? AND (json_extract(data,'$.cleanupRequired')=1 OR json_extract(data,'$.request.status') IN ('requested','awaiting_local_confirmation','confirmed_pending_binding')) ORDER BY rowid LIMIT 16");
    let rows = scan.all('folder_authorization', this.scanCursor);
    if (!rows.length && this.scanCursor) { this.scanCursor = 0; rows = scan.all('folder_authorization', 0); }
    if (!rows.length) return;
    this.scanCursor = Number(rows[rows.length - 1]!.rowid);
    const batch = rows.map(row => JSON.parse(row.data as string) as RequestRecord);
    await Promise.all(Array.from({ length: Math.min(4, batch.length) }, async () => {
      let row: RequestRecord | undefined;
      while (!this.closed && (row = batch.shift())) {
        const request = row.request;
        if (pending(request.status)) {
          if (Date.parse(request.expiresAt) <= Date.now()) this.terminalize(request.authorizationId, 'expired');
          else {
            try { this.sessions.auth.useDevice(request.principalId, request.deviceId, request.projectId); }
            catch { this.terminalize(request.authorizationId, 'rejected', 'folder_authorization_revoked'); }
          }
        }
        await this.cleanupRequest(request.authorizationId);
      }
    }));
  }
  private terminalize(authorizationId: string, status: 'cancelled' | 'expired' | 'rejected' | 'unavailable', reason?: string): RequestRecord {
    const row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId);
    if (pending(row.request.status)) {
      row.request.status = status; if (reason) row.request.reason = reason;
      // Even without a receipt, a command may have opened a dialog or committed before its ACK was lost.
      row.cleanupRequired = true; this.put(row);
    }
    return row;
  }
  private cleanupRequest(authorizationId: string): Promise<void> {
    const flight = this.cleanupFlights.get(authorizationId); if (flight) return flight;
    const work = this.performCleanup(authorizationId).finally(() => this.cleanupFlights.delete(authorizationId));
    this.cleanupFlights.set(authorizationId, work); return work;
  }
  private async performCleanup(authorizationId: string): Promise<void> {
    if (this.closed) return;
    let row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId);
    if (!row.cleanupRequired || pending(row.request.status) || row.request.status === 'authorized') return;
    try {
      if (!row.request.workspace) {
        const reply = await this.send(row.request, 'cancel'); if (this.closed) return;
        if (reply.authorization) {
          this.validReceipt(row.request, reply.authorization, false);
          if (reply.authorization.status === 'authorized' || reply.authorization.status === 'confirmed_pending_binding') {
            if (!reply.authorization.workspace) return;
            row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId);
            row.request.workspace = reply.authorization.workspace; this.put(row);
          } else if (!pending(reply.authorization.status)) { this.clearCleanup(authorizationId); return; }
          else return;
        } else if (reply.error === 'folder_authorization_missing') { this.clearCleanup(authorizationId); return; }
        else return;
      }
      const grant = row.request.workspace!;
      const reply = await this.sessions.devices.folderCommand(row.request.deviceId, { action: 'revoke', requestId: id(), principalId: row.request.principalId, projectId: row.request.projectId, workspaceId: grant.workspaceId, grantRevision: grant.grantRevision });
      if (this.closed) return;
      if (!reply.error || reply.error === 'workspace_missing') this.clearCleanup(authorizationId);
    } catch { /* Durable intent survives disconnects, restarts and lost user access. */ }
  }
  private clearCleanup(authorizationId: string): void {
    const row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId); row.cleanupRequired = false; this.put(row);
  }
  private principal(actor: Actor, projectId: string): string {
    if (actor.kind !== 'user') fail(403, 'folder_user_required', 'auth', 'A signed-in user must authorize folders.');
    this.sessions.auth.authorize(actor, projectId); this.sessions.project(actor, projectId);
    return actor.principalId;
  }
  private state(principalId: string, projectId: string): FolderState {
    return this.sessions.store.get<FolderState>('project_folders', digest([principalId, projectId])) ?? { principalId, projectId, revision: 0, folders: [] };
  }
  private putState(state: FolderState): void { this.sessions.store.put('project_folders', digest([state.principalId, state.projectId]), state); }
  private put(record: RequestRecord): void { this.sessions.store.put('folder_authorization', record.request.authorizationId, record); }
  private read(actor: Actor, projectId: string, authorizationId: string): RequestRecord {
    const principalId = this.principal(actor, projectId), row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId);
    if (row.request.principalId !== principalId || row.request.projectId !== projectId) fail(403, 'folder_request_forbidden', 'auth', 'Folder request belongs to another project or user.');
    return row;
  }
  private authorize(actor: Actor, request: FolderAuthorizationRequest): void {
    if (this.principal(actor, request.projectId) !== request.principalId) fail(403, 'folder_request_forbidden', 'auth', 'Folder request owner changed.');
    this.sessions.auth.useDevice(request.principalId, request.deviceId, request.projectId);
  }
  private command(request: FolderAuthorizationRequest, action: 'status' | 'cancel' | 'commit'): FolderAuthorizationCommand {
    return { action, requestId: id(), authorizationId: request.authorizationId, principalId: request.principalId, projectId: request.projectId };
  }
  private async send(request: FolderAuthorizationRequest, action: 'status' | 'cancel' | 'commit'): Promise<FolderAuthorizationReply> {
    return this.sessions.devices.folderCommand(request.deviceId, this.command(request, action));
  }
  private validReceipt(original: FolderAuthorizationRequest, incoming: FolderAuthorizationRequest, requireUsable = true): void {
    assertContract('FolderAuthorizationRequest', incoming);
    for (const key of ['authorizationId','principalId','projectId','projectName','deviceId','readOnly','connectionEpoch','expiresAt','createdAt'] as const) {
      if (original[key] !== incoming[key]) fail(403, 'folder_receipt_identity', 'auth', 'Folder receipt differs from the requested scope.');
    }
    const grant = incoming.workspace;
    if (grant && (grant.principalId !== original.principalId || grant.projectId !== original.projectId || grant.deviceId !== original.deviceId || grant.readOnly !== original.readOnly)) fail(403, 'folder_grant_identity', 'auth', 'Folder grant differs from the confirmed project.');
    if (requireUsable && ['confirmed_pending_binding','authorized'].includes(incoming.status) && (!grant || !grant.enabled || grant.availability !== 'available')) fail(403, 'folder_grant_missing', 'auth', 'Folder confirmation has no usable grant.');
  }
  async create(actor: Actor, projectId: string, input: ProjectFolderAuthorizationCreate): Promise<FolderAuthorizationRequest> {
    assertContract('ProjectFolderAuthorizationCreate', input);
    const principalId = this.principal(actor, projectId), requestKey = digest([principalId, input.requestId]);
    const inputDigest = digest({ projectId, deviceId: input.deviceId, readOnly: input.readOnly, pathHint: input.pathHint ?? null });
    const prior = this.sessions.store.get<string>('folder_authorization_key', requestKey);
    if (prior) {
      const row = this.sessions.store.require<RequestRecord>('folder_authorization', prior);
      if (row.inputDigest !== inputDigest) fail(409, 'folder_request_conflict', 'conflict', 'Request identity has different project or permission.');
      const result = await this.get(actor, projectId, prior);
      if (result.status === 'requested' && this.sessions.devices.folderConnectionEpoch(result.deviceId) === result.connectionEpoch) {
        this.authorize(actor, result);
        try { await this.accept(actor, projectId, prior, await this.sessions.devices.folderCommand(result.deviceId, { action: 'request', requestId: id(), principalId, projectId, authorization: result, ...(input.pathHint ? { pathHint: input.pathHint } : {}) })); } catch { /* preserve the same identity for explicit retry */ }
      }
      return this.read(actor, projectId, prior).request;
    }
    this.sessions.auth.useDevice(principalId, input.deviceId, projectId);
    if (!this.sessions.devices.supportsProjectFolderAuthorization(input.deviceId)) fail(409, 'folder_authorization_unsupported', 'capability', 'Update Connector to add project folders.');
    const rows = this.sessions.store.all<RequestRecord>('folder_authorization');
    if (rows.some(row => row.request.deviceId === input.deviceId && pending(row.request.status) && Date.parse(row.request.expiresAt) > Date.now())) fail(409, 'folder_authorization_busy', 'busy', 'Another folder selection is awaiting confirmation on this computer.');
    if (this.state(principalId, projectId).folders.length >= 128) fail(429, 'folder_capacity', 'busy', 'Project folder capacity reached.');
    const createdAt = now();
    const request: FolderAuthorizationRequest = { authorizationId: id(), principalId, projectId, projectName: this.sessions.project(actor, projectId).name, deviceId: input.deviceId, readOnly: input.readOnly, connectionEpoch: this.sessions.devices.folderConnectionEpoch(input.deviceId), createdAt, expiresAt: new Date(Date.parse(createdAt) + 300_000).toISOString(), status: 'requested' };
    this.sessions.store.transaction(() => { this.put({ request, inputDigest, hasPathHint: !!input.pathHint }); this.sessions.store.put('folder_authorization_key', requestKey, request.authorizationId); });
    try {
      const reply = await this.sessions.devices.folderCommand(request.deviceId, { action: 'request', requestId: id(), principalId, projectId, authorization: request, ...(input.pathHint ? { pathHint: input.pathHint } : {}) });
      await this.accept(actor, projectId, request.authorizationId, reply);
    } catch (error) {
      // A transport failure does not tell us whether the native dialog opened.
      if (error instanceof Error && 'error' in error && (error as { error?: { category?: string } }).error?.category === 'auth') throw error;
    }
    return this.read(actor, projectId, request.authorizationId).request;
  }
  async get(actor: Actor, projectId: string, authorizationId: string): Promise<FolderAuthorizationRequest> {
    this.read(actor, projectId, authorizationId);
    const flight = this.flights.get(authorizationId); if (flight) return flight;
    const work = this.reconcile(actor, projectId, authorizationId).finally(() => this.flights.delete(authorizationId));
    this.flights.set(authorizationId, work); return work;
  }
  private async reconcile(actor: Actor, projectId: string, authorizationId: string): Promise<FolderAuthorizationRequest> {
    let row = this.read(actor, projectId, authorizationId);
    if (row.cleanupRequired) {
      await this.cleanupRequest(authorizationId);
      return this.read(actor, projectId, authorizationId).request;
    }
    if (!pending(row.request.status)) return row.request;
    try { this.authorize(actor, row.request); }
    catch (error) { this.terminalize(authorizationId, 'rejected', 'folder_authorization_revoked'); await this.cleanupRequest(authorizationId); throw error; }
    if (Date.parse(row.request.expiresAt) <= Date.now()) {
      this.terminalize(authorizationId, 'expired'); await this.cleanupRequest(authorizationId);
      return this.read(actor, projectId, authorizationId).request;
    }
    try {
      let reply = await this.send(row.request, 'status');
      if (reply.error === 'folder_authorization_missing' && !row.hasPathHint && row.request.status === 'requested' && this.sessions.devices.folderConnectionEpoch(row.request.deviceId) === row.request.connectionEpoch) {
        this.authorize(actor, row.request);
        reply = await this.sessions.devices.folderCommand(row.request.deviceId, { action: 'request', requestId: id(), principalId: row.request.principalId, projectId, authorization: row.request });
      }
      await this.accept(actor, projectId, authorizationId, reply);
    } catch (error) {
      if (error instanceof Error && 'error' in error && (error as { error?: { category?: string } }).error?.category === 'auth') throw error;
    }
    return this.read(actor, projectId, authorizationId).request;
  }
  private async accept(actor: Actor, projectId: string, authorizationId: string, reply: FolderAuthorizationReply): Promise<void> {
    let row = this.sessions.store.require<RequestRecord>('folder_authorization', authorizationId);
    try { this.read(actor, projectId, authorizationId); this.authorize(actor, row.request); }
    catch (error) {
      this.terminalize(authorizationId, 'rejected', 'folder_authorization_revoked');
      await this.cleanupRequest(authorizationId); throw error;
    }
    if (!reply.authorization) {
      if (reply.error && reply.error !== 'folder_authorization_missing' && pending(row.request.status)) { this.terminalize(authorizationId, 'unavailable', reply.error); await this.cleanupRequest(authorizationId); }
      return;
    }
    this.validReceipt(row.request, reply.authorization, pending(row.request.status));
    const receipt = reply.authorization;
    if (!pending(row.request.status)) {
      if (row.request.status !== 'authorized' && receipt.workspace && receipt.status === 'authorized') await this.revokeOrphan(row.request, receipt.workspace);
      return;
    }
    this.authorize(actor, row.request);
    if (Date.parse(row.request.expiresAt) <= Date.now()) { this.terminalize(authorizationId, 'expired'); if (receipt.workspace) await this.revokeOrphan(row.request, receipt.workspace); else await this.cleanupRequest(authorizationId); return; }
    if (receipt.status === 'confirmed_pending_binding') {
      row.request = receipt; row.commitStarted = true; this.put(row);
      const committed = await this.send(row.request, 'commit');
      if (committed.authorization?.status !== 'confirmed_pending_binding') await this.accept(actor, projectId, authorizationId, committed); return;
    }
    if (receipt.status === 'authorized') {
      if (!row.commitStarted) fail(403, 'folder_unsolicited_grant', 'auth', 'Local grant was not committed by this project.');
      this.authorize(actor, row.request);
      this.sessions.store.transaction(() => {
        row = this.read(actor, projectId, authorizationId);
        if (!pending(row.request.status)) return;
        const state = this.state(row.request.principalId, projectId), grant = receipt.workspace!;
        if (!state.folders.some(folder => folder.authorizationId === authorizationId)) {
          state.folders.push({ ...grant, authorizationId, state: 'authorized' });
          if (state.revision === 0 && state.folders.length === 1) state.defaultWorkspaceId = grant.workspaceId; state.revision++; this.putState(state);
        }
        row.request = receipt; this.put(row);
      }); return;
    }
    row.request = receipt; this.put(row);
  }
  private async revokeOrphan(request: FolderAuthorizationRequest, grant: ProjectFolderGrant): Promise<void> {
    const row = this.sessions.store.require<RequestRecord>('folder_authorization', request.authorizationId);
    if (row.request.status === 'authorized') return;
    if (pending(row.request.status)) row.request.status = 'rejected';
    row.cleanupRequired = true; row.request.workspace = grant; this.put(row);
    await this.cleanupRequest(request.authorizationId);
  }
  async cancel(actor: Actor, projectId: string, authorizationId: string): Promise<FolderAuthorizationRequest> {
    const row = this.read(actor, projectId, authorizationId);
    if (!pending(row.request.status)) return row.request;
    this.terminalize(authorizationId, 'cancelled'); await this.cleanupRequest(authorizationId);
    return this.read(actor, projectId, authorizationId).request;
  }
  async list(actor: Actor, projectId: string): Promise<ProjectFolderList> {
    const principalId = this.principal(actor, projectId);
    const rows = this.sessions.store.all<RequestRecord>('folder_authorization').filter(row => row.request.principalId === principalId && row.request.projectId === projectId);
    await Promise.allSettled(rows.filter(row => pending(row.request.status) || row.cleanupRequired).map(row => this.get(actor, projectId, row.request.authorizationId)));
    const state = this.state(principalId, projectId);
    await Promise.allSettled(state.folders.filter(folder => folder.state === 'revoking').map(folder => this.finishRevoke(actor, projectId, folder.workspaceId)));
    this.principal(actor, projectId);
    const devices = this.sessions.devices.list(principalId, projectId).map(device => ({ deviceId: device.deviceId, displayName: device.displayName, connectionState: device.connectionState, supportsProjectFolderAuthorization: this.sessions.devices.supportsProjectFolderAuthorization(device.deviceId) }));
    const observations = new Map<string, ProjectFolderGrant[] | undefined>();
    await Promise.all(devices.filter(device => device.connectionState === 'online' && this.state(principalId, projectId).folders.some(folder => folder.deviceId === device.deviceId && folder.state === 'authorized')).map(async device => {
      try {
        this.sessions.auth.useDevice(principalId, device.deviceId, projectId);
        const reply = await this.sessions.devices.folderCommand(device.deviceId, { action: 'inventory', requestId: id(), principalId, projectId });
        if (reply.error || !reply.workspaces) return;
        for (const grant of reply.workspaces) if (grant.principalId !== principalId || grant.projectId !== projectId || grant.deviceId !== device.deviceId) fail(403, 'folder_inventory_identity', 'auth', 'Folder inventory belongs to another project.');
        observations.set(device.deviceId, reply.workspaces);
      } catch { /* unavailable is distinct from an empty authorized inventory */ }
    }));
    this.principal(actor, projectId);
    const folders = this.state(principalId, projectId).folders.map(folder => {
      if (folder.state !== 'authorized') return folder;
      const grants = observations.get(folder.deviceId), observed = grants?.find(grant => grant.workspaceId === folder.workspaceId);
      if (!observed || observed.grantRevision !== folder.grantRevision || observed.readOnly !== folder.readOnly || !observed.enabled || observed.availability !== 'available') return { ...folder, availability: 'unavailable' as const, reason: grants ? 'folder_grant_changed' : 'device_unavailable' };
      return folder;
    });
    return { ...this.state(principalId, projectId), folders, devices, requests: rows.slice(-128).map(row => this.sessions.store.require<RequestRecord>('folder_authorization', row.request.authorizationId).request) };
  }
  async setDefault(actor: Actor, projectId: string, input: { workspaceId: string | null; expectedRevision: number }): Promise<ProjectFolderList> {
    const principalId = this.principal(actor, projectId);
    this.sessions.store.transaction(() => {
      const state = this.state(principalId, projectId);
      if (state.revision !== input.expectedRevision) fail(409, 'folder_revision_conflict', 'conflict', 'Project folders changed; refresh before saving.');
      if (input.workspaceId !== null && !state.folders.some(folder => folder.workspaceId === input.workspaceId && folder.state === 'authorized' && folder.enabled)) fail(409, 'folder_unavailable', 'capability', 'Select an authorized project folder.');
      if (input.workspaceId === null) delete state.defaultWorkspaceId; else state.defaultWorkspaceId = input.workspaceId;
      state.revision++; this.putState(state);
    }); return this.list(actor, projectId);
  }
  async revoke(actor: Actor, projectId: string, workspaceId: string, expectedRevision: number): Promise<ProjectFolderList> {
    const principalId = this.principal(actor, projectId);
    this.sessions.store.transaction(() => {
      const state = this.state(principalId, projectId);
      if (state.revision !== expectedRevision) fail(409, 'folder_revision_conflict', 'conflict', 'Project folders changed; refresh before revoking.');
      const folder = state.folders.find(value => value.workspaceId === workspaceId) ?? fail(404, 'folder_missing', 'validation', 'Project folder not found.');
      if (folder.state !== 'revoked') { folder.state = 'revoking'; folder.enabled = false; folder.availability = 'revoked'; folder.reason = 'awaiting_device_confirmation'; }
      if (state.defaultWorkspaceId === workspaceId) delete state.defaultWorkspaceId;
      state.revision++; this.putState(state);
    }); return this.list(actor, projectId);
  }
  private async finishRevoke(actor: Actor, projectId: string, workspaceId: string): Promise<void> {
    const principalId = this.principal(actor, projectId), folder = this.state(principalId, projectId).folders.find(value => value.workspaceId === workspaceId)!;
    const reply = await this.sessions.devices.folderCommand(folder.deviceId, { action: 'revoke', requestId: id(), principalId, projectId, workspaceId, grantRevision: folder.grantRevision });
    if (reply.error) return;
    this.principal(actor, projectId);
    const state = this.state(principalId, projectId), current = state.folders.find(value => value.workspaceId === workspaceId)!;
    if (current.state === 'revoking') { current.state = 'revoked'; delete current.reason; state.revision++; this.putState(state); }
  }
  assertGrant(principalId: string, projectId: string, deviceId: string, workspaceId: string, revision: number): ProjectFolderBinding {
    this.sessions.auth.useDevice(principalId, deviceId, projectId);
    const folder = this.state(principalId, projectId).folders.find(value => value.workspaceId === workspaceId && value.deviceId === deviceId);
    if (!folder || folder.state !== 'authorized' || !folder.enabled || folder.grantRevision !== revision) fail(403, 'project_folder_forbidden', 'auth', 'Folder is not currently authorized for this project.');
    return folder;
  }
  defaultContext(actor: Actor, projectId: string): AgentExecutionContext | undefined {
    const state = this.state(this.principal(actor, projectId), projectId), folder = state.folders.find(value => value.workspaceId === state.defaultWorkspaceId && value.state === 'authorized' && value.enabled);
    return folder ? { location: 'connector', deviceId: folder.deviceId, workspaceId: folder.workspaceId, grantRevision: folder.grantRevision, mcpServerIds: [] } : undefined;
  }
}
