// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join } from 'node:path';
import { assertContract, canonicalJson, type FolderAuthorizationCommand, type FolderAuthorizationReply, type FolderAuthorizationRequest, type ProjectFolderGrant } from '@aimo/contracts/executor';
import { LocalAgentConfig, canonicalWorkspace, refusal, type WorkspaceGrant } from '../local-agent/config.js';
import { ownerIdentity, privateWrite, protectOwner } from '../security.js';

export interface FolderPickerRequest { requestId: string; principalId: string; projectId: string; projectName: string; deviceId: string; deviceName: string; permission: 'read' | 'write'; expiresAt: string; pathHint?: string }
export type FolderPickerResult = { status: 'confirmed'; canonicalRoot: string; permission: 'read' | 'write' } | { status: 'cancelled' } | { status: 'unavailable'; reason: string };
export type FolderPicker = (request: FolderPickerRequest, options: { signal: AbortSignal }) => Promise<FolderPickerResult>;
interface Receipt { pathHintDigest?: string; original: FolderAuthorizationRequest; authorization: FolderAuthorizationRequest }
interface State { schemaVersion: 1; owner: string; receipts: Receipt[] }
const pending = new Set(['requested', 'awaiting_local_confirmation', 'confirmed_pending_binding']);
/** Local confirmation is durable before Cloud binding, and never grants execution by itself. */
export class FolderAuthorizationBroker {
  private readonly path: string;
  private state: State;
  private epoch: string | null = null;
  private readonly cleanup: NodeJS.Timeout;
  private active?: { id: string; controller: AbortController; timer: NodeJS.Timeout };
  onRevoke?: (workspaceId: string) => Promise<void>;
  onEvent?: (authorization: FolderAuthorizationRequest) => void;
  constructor(readonly config: LocalAgentConfig, readonly deviceId: string, readonly picker: FolderPicker, readonly available = true, private readonly now: () => number = Date.now) {
    this.path = join(config.directory, 'folder-authorizations.json');
    if (existsSync(this.path)) protectOwner(this.path);
    this.state = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : { schemaVersion: 1, owner: ownerIdentity(), receipts: [] };
    if (this.state.schemaVersion !== 1 || this.state.owner !== ownerIdentity()) refusal('folder_receipt_owner_mismatch');
    // A process restart cannot recreate an unanswered native dialog.
    for (const receipt of this.state.receipts) if (['requested', 'awaiting_local_confirmation'].includes(receipt.authorization.status)) this.settle(receipt, 'unavailable', 'connector_restarted');
    this.expire();
    this.cleanup = setInterval(() => this.expire(), 30000); this.cleanup.unref();
  }
  setConnection(epoch: string | null): void {
    if (this.epoch !== epoch && this.active) { const receipt = this.find(this.active.id); this.settle(receipt, 'unavailable', 'connection_changed'); }
    this.epoch = epoch;
  }
  private save(): void { privateWrite(this.path, JSON.stringify(this.state)); }
  private find(id: string): Receipt { const receipt = this.state.receipts.find(r => r.authorization.authorizationId === id); if (!receipt) refusal('folder_authorization_missing'); this.refresh(receipt); return receipt; }
  private refresh(receipt: Receipt): void {
    const request = receipt.authorization;
    if (request.status !== 'authorized' || !request.workspace) return;
    const grant = this.config.read().workspaces.find(g => g.id === request.workspace!.workspaceId && g.principalId === request.principalId && g.projectId === request.projectId && g.deviceId === request.deviceId);
    const visible = this.config.workspaces(this.deviceId, request.principalId, request.projectId).find(g => g.workspaceId === request.workspace!.workspaceId);
    request.workspace = grant && visible ? { ...this.view(grant), availability: visible.availability } : { ...request.workspace, enabled: false, availability: 'unavailable' };
  }
  private emit(receipt: Receipt): void { try { this.onEvent?.(structuredClone(receipt.authorization)); } catch { /* Query reconciles a lost delivery. */ } }
  private settle(receipt: Receipt, status: FolderAuthorizationRequest['status'], reason?: string): void {
    if (this.active?.id === receipt.authorization.authorizationId) { clearTimeout(this.active.timer); this.active.controller.abort(); this.active = undefined; }
    receipt.authorization.status = status;
    if (reason) receipt.authorization.reason = reason;
    if (status !== 'authorized' && status !== 'confirmed_pending_binding') this.config.abandonAuthorization(receipt.authorization.authorizationId);
    this.save(); this.emit(receipt);
  }
  private expire(): void {
    for (const receipt of this.state.receipts) if (pending.has(receipt.authorization.status) && Date.parse(receipt.authorization.expiresAt) <= this.now()) this.settle(receipt, 'expired', 'folder_authorization_expired');
  }
  private view(grant: WorkspaceGrant): ProjectFolderGrant {
    return { workspaceId: grant.id, deviceId: this.deviceId, principalId: grant.principalId!, projectId: grant.projectId!, grantRevision: grant.revision, readOnly: grant.readOnly, label: grant.label, enabled: grant.enabled, availability: grant.enabled ? 'available' : 'revoked' };
  }
  async handle(input: FolderAuthorizationCommand, currentEpoch: string): Promise<FolderAuthorizationReply> {
    const command = assertContract<FolderAuthorizationCommand>('FolderAuthorizationCommand', input);
    try {
      if (!this.epoch || currentEpoch !== this.epoch) refusal('stale_connection_epoch');
      this.expire();
      const identity = { principalId: command.principalId, projectId: command.projectId, deviceId: this.deviceId };
      if (command.action === 'inventory') {
        const visible = new Map(this.config.workspaces(this.deviceId, command.principalId, command.projectId).map(w => [w.workspaceId, w]));
        return { requestId: command.requestId, workspaces: this.config.read().workspaces.filter(g => visible.has(g.id)).map(g => ({ ...this.view(g), availability: visible.get(g.id)!.availability })) };
      }
      if (command.action === 'revoke') {
        const grant = this.config.read().workspaces.find(g => g.id === command.workspaceId);
        if (!grant || grant.principalId !== command.principalId || grant.projectId !== command.projectId || grant.deviceId !== this.deviceId) refusal('workspace_missing');
        if (grant.enabled) { if (grant.revision !== command.grantRevision) refusal('workspace_grant_stale'); this.config.revoke(grant.id); }
        // Persist revoked receipts so a lost commit acknowledgement cannot resurrect a grant.
        if (grant.authorizationId) { const receipt = this.find(grant.authorizationId); receipt.authorization.workspace = this.view(this.config.read().workspaces.find(g => g.id === grant.id)!); this.save(); }
        await this.onRevoke?.(grant.id);
        return { requestId: command.requestId };
      }
      if (command.action === 'request') {
        const request = command.authorization;
        const pathHint = command.pathHint;
        if (pathHint !== undefined && (!pathHint || pathHint.length > 4096 || !isAbsolute(pathHint) || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(pathHint))) refusal('folder_path_hint_invalid');
        const pathHintDigest = pathHint === undefined ? undefined : createHash('sha256').update(pathHint).digest('hex');
        if (request.principalId !== command.principalId || request.projectId !== command.projectId || request.deviceId !== this.deviceId) refusal('folder_authorization_identity_mismatch');
        const previous = this.state.receipts.find(r => r.authorization.authorizationId === request.authorizationId);
        if (previous) { this.refresh(previous); if (canonicalJson(previous.original) !== canonicalJson(request) || previous.pathHintDigest !== pathHintDigest) refusal('folder_authorization_identity_conflict'); return { requestId: command.requestId, authorization: structuredClone(previous.authorization) }; }
        if (request.connectionEpoch !== currentEpoch || request.status !== 'requested' || request.workspace || request.reason) refusal('folder_authorization_identity_mismatch');
        if (pathHint !== undefined) { try { canonicalWorkspace(pathHint, this.config.protectedPaths); } catch { refusal('folder_path_hint_unsafe'); } }
        const created = Date.parse(request.createdAt), expires = Date.parse(request.expiresAt);
        if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= this.now() || expires - created > 300000 || created > this.now() + 30000) refusal('folder_authorization_expired');
        if (this.active) refusal('folder_authorization_busy');
        if (this.state.receipts.length >= 4096) refusal('folder_authorization_capacity');
        const receipt: Receipt = { ...(pathHintDigest ? { pathHintDigest } : {}), original: structuredClone(request), authorization: structuredClone(request) }; this.state.receipts.push(receipt); this.save();
        if (!this.available) this.settle(receipt, 'unavailable', 'interactive_session_unavailable');
        else {
          receipt.authorization.status = 'awaiting_local_confirmation'; this.save();
          const controller = new AbortController(); const timer = setTimeout(() => this.expire(), Math.min(300000, expires - this.now())); timer.unref();
          this.active = { id: request.authorizationId, controller, timer };
          void this.confirm(receipt, currentEpoch, controller.signal, pathHint);
        }
        return { requestId: command.requestId, authorization: structuredClone(receipt.authorization) };
      }
      const receipt = this.find(command.authorizationId); const request = receipt.authorization;
      if (request.principalId !== command.principalId || request.projectId !== command.projectId || request.deviceId !== this.deviceId) refusal('folder_authorization_identity_mismatch');
      if (command.action === 'cancel' && pending.has(request.status)) this.settle(receipt, 'cancelled');
      if (command.action === 'commit') {
        if (request.status === 'confirmed_pending_binding') {
          request.workspace = this.view(this.config.commitAuthorization(request.authorizationId, identity)); this.settle(receipt, 'authorized');
        } else if (request.status !== 'authorized') refusal('folder_authorization_not_confirmed');
      }
      return { requestId: command.requestId, authorization: structuredClone(request) };
    } catch (error) { return { requestId: command.requestId, error: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'folder_authorization_unavailable' }; }
  }
  private async confirm(receipt: Receipt, epoch: string, signal: AbortSignal, pathHint?: string): Promise<void> {
    const request = receipt.authorization;
    try {
      const result = await this.picker({ requestId: request.authorizationId, principalId: request.principalId, projectId: request.projectId, projectName: request.projectName, deviceId: request.deviceId, deviceName: request.deviceId, permission: request.readOnly ? 'read' : 'write', expiresAt: request.expiresAt, ...(pathHint === undefined ? {} : { pathHint }) }, { signal });
      this.expire();
      if (signal.aborted || request.status !== 'awaiting_local_confirmation' || this.epoch !== epoch) return;
      if (result.status === 'cancelled') { this.settle(receipt, 'cancelled'); return; }
      if (result.status === 'unavailable') { this.settle(receipt, 'unavailable', result.reason); return; }
      if (result.permission !== (request.readOnly ? 'read' : 'write')) refusal('folder_permission_mismatch');
      const grant = this.config.grant(result.canonicalRoot, basename(result.canonicalRoot), request.readOnly, request, request.authorizationId);
      request.workspace = this.view(grant); this.settle(receipt, 'confirmed_pending_binding');
    } catch (error) { if (request.status === 'awaiting_local_confirmation') this.settle(receipt, 'rejected', error && typeof error === 'object' && 'code' in error ? String(error.code) : 'folder_confirmation_failed'); }
  }
  stop(): void { clearInterval(this.cleanup); this.setConnection(null); this.onEvent = undefined; }
}
