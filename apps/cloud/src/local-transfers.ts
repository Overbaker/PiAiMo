// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHmac, timingSafeEqual } from 'node:crypto';
import { assertContract } from '@aimo/contracts';
import type { DeviceFileRef, LocalTransferDescriptor, LocalTransferGrant, LocalTransferProof, LocalTransferRequest, LocalTransferStatus, LocalTransferTicket, DeviceInputLease, DeviceInputPrepare, LocalFilesPin } from '@aimo/contracts';
import type { Actor } from './auth.js';
import { Auth, secret } from './auth.js';
import { Store, digest, fail, id } from './store.js';

export interface LocalTransferTransport {
  localDescriptor(deviceId: string): LocalTransferDescriptor;
  localCommand(deviceId: string, kind: 'local.transfer.install' | 'local.transfer.authorize' | 'local.transfer.revoke' | 'local.files.pin' | 'local.files.release', payload: LocalTransferGrant | { transferId: string } | LocalFilesPin | { leaseId: string }): Promise<void>;
}
interface TransferRecord {
  actor: Extract<Actor, { kind: 'user' }>;
  request: LocalTransferRequest;
  requestHash: string;
  grant: LocalTransferGrant;
  ticket: LocalTransferTicket;
  state: LocalTransferStatus['state'];
  fileRef?: DeviceFileRef;
}
const referenceIdentity = (ref: DeviceFileRef): string => digest(ref);
interface LeaseRecord {
  principalId: string;
  clientRequestId: string;
  requestHash: string;
  lease: DeviceInputLease;
  acknowledged: boolean;
  runId?: string;
  released?: boolean;
}
const refsIdentity = (refs: DeviceFileRef[]): string => digest(refs.map(referenceIdentity).sort());

/** File-byte authority only. Cloud remains the authority for task admission. */
export class LocalTransfers {
  private readonly creating = new Map<string, Promise<LocalTransferTicket>>();
  private readonly preparing = new Map<string, Promise<DeviceInputLease>>();
  private readonly reaping = new Set<string>();
  constructor(readonly store: Store, readonly auth: Auth, readonly transport: LocalTransferTransport, readonly publicUrl: string, readonly enabled = false, readonly maxBytes = 128 * 1024 * 1024) {}

  private available(): void { if (!this.enabled) fail(503, 'local_transfer_disabled', 'capability', 'Local file transfer is not enabled on this service.'); }
  private user(actor: Actor, projectId: string): Extract<Actor, { kind: 'user' }> {
    this.available(); this.auth.session(actor); this.auth.authorize(actor, projectId);
    if (actor.kind !== 'user') return fail(403, 'user_required', 'auth', 'A browser session is required.');
    return actor;
  }
  endpoint(actor: Actor, projectId: string, deviceId: string): LocalTransferDescriptor {
    const user = this.user(actor, projectId); this.auth.useDevice(user.principalId, deviceId, projectId);
    return assertContract<LocalTransferDescriptor>('LocalTransferDescriptor', this.transport.localDescriptor(deviceId));
  }
  private validate(record: TransferRecord, requirePending = false): void {
    this.auth.useDevice(record.actor.principalId, record.grant.deviceId, record.grant.projectId);
    if (requirePending || record.state !== 'completed') {
      this.auth.session(record.actor);
      if (Date.parse(record.grant.expiresAt) <= Date.now()) fail(410, 'local_transfer_expired', 'auth', 'Local transfer grant expired. Keep the draft and request a new transfer.');
      const current = this.transport.localDescriptor(record.grant.deviceId);
      if (current.connectorInstanceId !== record.grant.connectorInstanceId || current.endpointUrl !== record.ticket.descriptor.endpointUrl) fail(409, 'local_transfer_instance_changed', 'conflict', 'Connector instance changed; reconcile and request a fresh grant.');
    }
  }
  private record(actor: Actor, transferId: string): TransferRecord {
    this.available();
    const record = this.store.require<TransferRecord>('local_transfer', transferId);
    const user = this.user(actor, record.grant.projectId);
    if (user.principalId !== record.actor.principalId) fail(403, 'local_transfer_forbidden', 'auth', 'Local transfer belongs to another account.');
    this.validate(record); return record;
  }
  private present(record: TransferRecord): LocalTransferStatus {
    return { transferId: record.grant.transferId, state: record.state, ticket: record.ticket, ...(record.fileRef ? { fileRef: record.fileRef } : {}) };
  }
  async create(actor: Actor, projectId: string, request: LocalTransferRequest): Promise<LocalTransferTicket> {
    const user = this.user(actor, projectId);
    assertContract('LocalTransferRequest', request);
    const descriptor = this.endpoint(user, projectId, request.deviceId);
    if (/[\\/]/.test(request.name)) fail(400, 'artifact_name_invalid', 'validation', 'File name must not contain a path.');
    if (request.size > Math.min(this.maxBytes, descriptor.maxBytes)) fail(413, 'artifact_too_large', 'validation', 'File exceeds the negotiated local transfer size.');
    const key = digest({ principalId: user.principalId, projectId, clientRequestId: request.clientRequestId });
    const requestHash = digest(request);
    const priorId = this.store.get<string>('local_transfer_intent', key);
    if (priorId) {
      const prior = this.store.require<TransferRecord>('local_transfer', priorId);
      if (prior.requestHash !== requestHash) fail(409, 'local_transfer_conflict', 'conflict', 'Transfer intent was reused for different content.');
      if (prior.state === 'completed') { this.validate(prior); return prior.ticket; }
      // Failed installs, expired grants and changed instances can be renewed with the same file identity.
      const current = this.creating.get(key); if (current) { await current; return this.create(actor, projectId, request); }
      if (Date.parse(prior.grant.expiresAt) > Date.now() && prior.grant.connectorInstanceId === descriptor.connectorInstanceId && prior.actor.sessionId === user.sessionId) {
        this.validate(prior); await this.transport.localCommand(request.deviceId, 'local.transfer.install', prior.grant);
        if (prior.state === 'authorized') await this.transport.localCommand(request.deviceId, 'local.transfer.authorize', { transferId: prior.grant.transferId });
        return prior.ticket;
      }
    }
    const operation = (async () => {
      this.store.admit();
      const transferId = priorId ?? id();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      const grant: LocalTransferGrant = { transferId, principalId: user.principalId, projectId, deviceId: request.deviceId, connectorInstanceId: descriptor.connectorInstanceId, origin: new URL(this.publicUrl).origin, name: request.name, mediaType: request.mediaType, size: request.size, contentHash: request.contentHash, expiresAt, challengeKey: secret(), challengeNonce: secret(), uploadToken: secret() };
      const ticket: LocalTransferTicket = { transferId, descriptor, challengeNonce: grant.challengeNonce, uploadToken: grant.uploadToken, expiresAt };
      const record: TransferRecord = { actor: user, request: structuredClone(request), requestHash, grant, ticket, state: 'pending' };
      this.store.transaction(() => { this.store.put('local_transfer', transferId, record); this.store.put('local_transfer_intent', key, transferId); });
      await this.transport.localCommand(request.deviceId, 'local.transfer.install', grant);
      this.validate(record); return ticket;
    })();
    this.creating.set(key, operation);
    try { return await operation; } finally { if (this.creating.get(key) === operation) this.creating.delete(key); }
  }
  status(actor: Actor, transferId: string): LocalTransferStatus { return this.present(this.record(actor, transferId)); }
  async proof(actor: Actor, transferId: string, proof: LocalTransferProof): Promise<LocalTransferStatus> {
    const record = this.record(actor, transferId);
    assertContract('LocalTransferProof', proof);
    if (proof.transferId !== transferId || proof.connectorInstanceId !== record.grant.connectorInstanceId) fail(403, 'local_transfer_proof_invalid', 'auth', 'Proof does not match the selected Connector.');
    const expected = createHmac('sha256', record.grant.challengeKey).update(JSON.stringify([transferId, record.grant.connectorInstanceId, record.grant.challengeNonce])).digest();
    const received = Buffer.from(proof.proof, 'hex');
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) fail(403, 'local_transfer_proof_invalid', 'auth', 'Local endpoint did not prove the selected Connector identity.');
    if (record.state === 'completed') return this.present(record);
    this.validate(record, true);
    await this.transport.localCommand(record.grant.deviceId, 'local.transfer.authorize', { transferId });
    this.validate(record, true);
    const latest = this.store.require<TransferRecord>('local_transfer', transferId);
    if (digest(latest.grant) !== digest(record.grant)) fail(409, 'local_transfer_conflict', 'conflict', 'Transfer authority changed while endpoint proof was being acknowledged.');
    // Concurrent proof retries can finish after the file was already registered.
    if (latest.state !== 'completed') { latest.state = 'authorized'; this.store.put('local_transfer', transferId, latest); }
    return this.present(latest);
  }
  register(actor: Actor, transferId: string, fileRef: DeviceFileRef): LocalTransferStatus {
    this.available();
    if (actor.kind !== 'device') fail(403, 'device_required', 'auth', 'Only the authenticated Connector can register device bytes.');
    assertContract('DeviceFileRef', fileRef);
    const record = this.store.require<TransferRecord>('local_transfer', transferId);
    if (actor.deviceId !== record.grant.deviceId || fileRef.deviceId !== actor.deviceId) fail(403, 'local_transfer_forbidden', 'auth', 'Device file receipt is from another device.');
    this.validate(record, record.state !== 'completed');
    if (fileRef.fileId !== transferId || fileRef.version !== 1 || fileRef.contentHash !== record.grant.contentHash || fileRef.size !== record.grant.size) fail(422, 'local_transfer_integrity', 'validation', 'Device file receipt differs from the authorized original bytes.');
    if (record.state === 'completed') {
      if (referenceIdentity(fileRef) !== referenceIdentity(record.fileRef!)) fail(409, 'local_transfer_conflict', 'conflict', 'Registered device file identity is immutable.');
      return this.present(record);
    }
    if (record.state !== 'authorized') fail(403, 'local_transfer_not_authorized', 'auth', 'Endpoint proof must be verified before registering original bytes.');
    record.state = 'completed'; record.fileRef = structuredClone(fileRef);
    this.store.transaction(() => { this.store.put('local_transfer', transferId, record); this.store.put('device_file', fileRef.deviceId + ':' + fileRef.fileId + ':' + fileRef.version, { projectId: record.grant.projectId, principalId: record.actor.principalId, fileRef: record.fileRef }); });
    return this.present(record);
  }
  authorizeInput(principalId: string, projectId: string, deviceId: string, fileRef: DeviceFileRef): void {
    // A rollback can stop new transfers while still reading pinned, previously registered inputs.
    assertContract('DeviceFileRef', fileRef);
    this.auth.useDevice(principalId, deviceId, projectId);
    if (fileRef.deviceId !== deviceId) fail(403, 'device_file_device_conflict', 'auth', 'Device file belongs to another execution device.');
    const stored = this.store.require<{ projectId: string; principalId: string; fileRef: DeviceFileRef }>('device_file', deviceId + ':' + fileRef.fileId + ':' + fileRef.version);
    if (stored.projectId !== projectId || stored.principalId !== principalId || referenceIdentity(stored.fileRef) !== referenceIdentity(fileRef)) fail(403, 'device_file_forbidden', 'auth', 'Device file does not match the authorized project input.');
  }
  describeInput(principalId: string, projectId: string, deviceId: string, fileRef: DeviceFileRef): import('@aimo/contracts').CanvasDeviceFile {
    this.authorizeInput(principalId, projectId, deviceId, fileRef);
    const record = this.store.require<TransferRecord>('local_transfer', fileRef.fileId);
    return { fileRef: structuredClone(fileRef), name: record.grant.name, mediaType: record.grant.mediaType };
  }
  async prepare(actor: Actor, projectId: string, request: DeviceInputPrepare): Promise<DeviceInputLease> {
    const user = this.user(actor, projectId);
    assertContract('DeviceInputPrepare', request);
    for (const ref of request.fileRefs) this.authorizeInput(user.principalId, projectId, request.deviceId, ref);
    const key = digest({ principalId: user.principalId, projectId, clientRequestId: request.clientRequestId });
    const requestHash = digest({ deviceId: request.deviceId, refs: refsIdentity(request.fileRefs) });
    const priorId = this.store.get<string>('device_input_intent', key);
    const prior = priorId ? this.store.require<LeaseRecord>('device_input_lease', priorId) : undefined;
    if (prior && prior.requestHash !== requestHash) fail(409, 'device_input_conflict', 'conflict', 'Device input preparation identity was reused for different inputs.');
    if (prior?.runId) return structuredClone(prior.lease);
    const current = this.preparing.get(key);
    if (current) { await current; return this.prepare(actor, projectId, request); }
    const operation = (async () => {
      // Reuse the pin identity when an ACK was lost; a completed ACK is checked again before admission.
      const lease: DeviceInputLease = prior?.lease ?? { leaseId: id(), projectId, deviceId: request.deviceId, fileRefs: structuredClone(request.fileRefs), expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
      if (Date.parse(lease.expiresAt) <= Date.now() || prior?.released) {
        lease.leaseId = id(); lease.expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      }
      const record: LeaseRecord = { principalId: user.principalId, clientRequestId: request.clientRequestId, requestHash, lease, acknowledged: false };
      this.store.transaction(() => { this.store.admit(); this.store.put('device_input_lease', lease.leaseId, record); this.store.put('device_input_intent', key, lease.leaseId); });
      const payload: LocalFilesPin = { leaseId: lease.leaseId, principalId: user.principalId, projectId, deviceId: request.deviceId, fileRefs: lease.fileRefs };
      await this.transport.localCommand(request.deviceId, 'local.files.pin', payload);
      this.auth.session(user); this.auth.authorize(user, projectId); this.auth.useDevice(user.principalId, request.deviceId, projectId);
      const latest = this.store.require<LeaseRecord>('device_input_lease', lease.leaseId);
      if (!latest.runId) { latest.acknowledged = true; this.store.put('device_input_lease', lease.leaseId, latest); }
      void this.reapLeases().catch(() => {});
      return structuredClone(lease);
    })();
    this.preparing.set(key, operation);
    try { return await operation; } finally { if (this.preparing.get(key) === operation) this.preparing.delete(key); }
  }
  authorizeLease(actor: Actor, projectId: string, deviceId: string, leaseId: string, refs: DeviceFileRef[], clientRequestId: string): void {
    // Retained task input readers remain valid when new local transfers are disabled.
    this.auth.session(actor); this.auth.authorize(actor, projectId);
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'A browser session is required.');
    const record = this.store.require<LeaseRecord>('device_input_lease', leaseId);
    if (record.principalId !== actor.principalId || record.clientRequestId !== clientRequestId || record.lease.projectId !== projectId || record.lease.deviceId !== deviceId || refsIdentity(refs) !== refsIdentity(record.lease.fileRefs)) fail(403, 'device_input_forbidden', 'auth', 'Device input lease does not match the account, task or immutable input set.');
    if (record.released || !record.acknowledged || !record.runId && Date.parse(record.lease.expiresAt) <= Date.now()) fail(409, 'device_input_unprepared', 'conflict', 'Device bytes must be pinned and acknowledged before task admission.');
    for (const ref of refs) this.authorizeInput(actor.principalId, projectId, deviceId, ref);
  }
  consumeLease(leaseId: string, runId: string): void {
    const record = this.store.require<LeaseRecord>('device_input_lease', leaseId);
    if (record.runId && record.runId !== runId) fail(409, 'device_input_conflict', 'conflict', 'Device input lease already belongs to another task.');
    if (!record.acknowledged || record.released || !record.runId && Date.parse(record.lease.expiresAt) <= Date.now()) fail(409, 'device_input_unprepared', 'conflict', 'Device input preparation is unavailable or expired.');
    record.runId = runId; this.store.put('device_input_lease', leaseId, record);
  }
  /** Physical pins never expire on the device; only reconciled Cloud facts authorize release. */
  async reapLeases(): Promise<void> {
    for (const record of this.store.all<LeaseRecord>('device_input_lease')) {
      if (record.released || this.reaping.has(record.lease.leaseId)) continue;
      const run = record.runId ? this.store.get<import('./records.js').RunRecord>('run', record.runId) : undefined;
      if (record.runId && (!run || run.run.phase !== 'terminal')) continue;
      if (!record.runId && Date.parse(record.lease.expiresAt) > Date.now()) continue;
      if (record.runId && this.store.all<import('./records.js').ExecutionRecord>('execution').some(execution => execution.submit.runId === record.runId && (execution.snapshot.outcome === 'unknown' || !['terminal', 'suppressed'].includes(execution.snapshot.dispatchState) || execution.snapshot.resultCompleteness !== 'complete'))) continue;
      this.reaping.add(record.lease.leaseId);
      try {
        await this.transport.localCommand(record.lease.deviceId, 'local.files.release', { leaseId: record.lease.leaseId });
        const latest = this.store.require<LeaseRecord>('device_input_lease', record.lease.leaseId);
        if (latest.runId !== record.runId) continue; // Admission won the race; do not commit a stale release.
        latest.released = true; this.store.put('device_input_lease', record.lease.leaseId, latest);
      } catch { /* Offline/revoked devices retain bytes; retry only the release, never an execution. */ }
      finally { this.reaping.delete(record.lease.leaseId); }
    }
  }
}
