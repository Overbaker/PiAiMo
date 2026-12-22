// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, statSync, unlinkSync } from 'node:fs';
import { assertContract, canonicalJson, type CapturePasteRequest, type CapturePasteResponse, type CapturePush, type CaptureStored, type DeviceEnvelope, type ViewCaptureRecord } from '@aimo/contracts';
import type { Actor, DeviceRecord } from './auth.js';
import type { AiMoSessionService } from './sessions.js';
import type { CanvasTaskAreas } from './canvas/task-areas.js';
import { bytesHash, digest, fail, id, now } from './store.js';
import { readViewCapture, VIEW_CAPTURE_MEDIA_TYPE } from './canvas/view-capture.js';
import { authorizeProjectWrite } from './project-write.js';
import { validateCapturePng } from './capture-png.js';

export interface CaptureDestination { deviceId: string; principalId: string; projectId: string; areaId: string; tabId: string; focusedAt: string; renewedAt?: string }
export interface AdmittedCapture { deviceId: string; principalId: string; projectId: string; areaId: string; captureId: string; hash: string; fingerprint?: string; recordHash?: string; image?: { sha256: string; size: number }; stored?: CaptureStored; replacesRecord?: CaptureStored['recordRef']; staged?: { record: CaptureStored['recordRef']; image?: CaptureStored['imageRef'] } }
export const captureKey = (deviceId: string, captureId: string) => canonicalJson([deviceId, captureId]);
export type CaptureReply = { kind: 'capture.stored'; payload: CaptureStored } | { kind: 'capture.deferred'; payload: { captureId: string; reason: 'no_destination' | 'device_unauthorized' } } | { kind: 'capture.upload_required'; payload: { captureId: string; uploadTicket: import('@aimo/contracts').UploadTicket } };

// The device placeholder is transport-local; the immutable capture identity is owned by a principal.
// Clipboard bitmap conversion may re-encode PNG bytes. Once stored, the first pair wins for the same record.
function captureFingerprint(input: CapturePush): string {
  const { restoreUnavailable: _unavailable, imageRef: _imageRef, ...record } = input.record;
  return digest({ record: { ...record, document: { ...record.document, deviceId: 'local.capture' } }, image: input.image ? { sha256: input.image.sha256, size: input.image.size } : null });
}
interface CaptureIdentity { key: string; fingerprint: string; recordFingerprint: string; hasImage: boolean; clipboard: boolean }
const recordFingerprint = (input: CapturePush) => captureFingerprint({ captureId: input.captureId, record: input.record });
function matchesCapture(identity: CaptureIdentity, input: CapturePush): boolean {
  return identity.recordFingerprint === recordFingerprint(input) && (identity.clipboard || !identity.hasImage || !input.image || identity.fingerprint === captureFingerprint(input));
}
const identityKey = (principalId: string, captureId: string) => canonicalJson([principalId, captureId]);

/** Device-owned, project-authorized inbox. Admission pins the destination across an upload/reconnect. */
export class CaptureInbox {
  received?: (actor: Actor, projectId: string, areaId: string, record: ViewCaptureRecord, stored: CaptureStored) => void;
  constructor(private readonly service: AiMoSessionService, private readonly areas: CanvasTaskAreas) {}
  setDestination(actor: Actor, deviceId: string, input: { projectId: string; areaId: string; tabId: string; focusedAt?: string; renewal?: boolean }): CaptureDestination {
    if (actor.kind !== 'user') fail(403, 'capture_user_required', 'auth', 'Sign in to choose a capture destination.');
    for (const value of [deviceId, input.projectId, input.areaId, input.tabId]) assertContract('ProtocolId', value);
    this.service.auth.useDevice(actor.principalId, deviceId, input.projectId);
    const area = this.areas.read(actor, input.areaId);
    if (area.projectId !== input.projectId) fail(403, 'capture_destination_forbidden', 'auth', 'Choose a task area in this project.');
    const focusedAt = input.focusedAt === undefined ? now() : assertContract<string>('UtcTimestamp', input.focusedAt);
    if (input.renewal !== undefined && typeof input.renewal !== 'boolean') fail(400, 'capture_destination_invalid', 'validation', 'Invalid renewal.');
    const current = this.service.store.get<CaptureDestination>('capture_destination', deviceId);
    if (input.renewal ? !current || current.tabId !== input.tabId || current.principalId !== actor.principalId || current.focusedAt !== focusedAt || current.projectId !== input.projectId || current.areaId !== input.areaId
      : current && (focusedAt < current.focusedAt || focusedAt === current.focusedAt && input.tabId < current.tabId))
      fail(409, 'capture_destination_stale', 'conflict', 'Another focused tab owns this destination.');
    const destination: CaptureDestination = { projectId: input.projectId, areaId: input.areaId, tabId: input.tabId, deviceId, principalId: actor.principalId, focusedAt, renewedAt: now() };
    this.service.store.put('capture_destination', deviceId, destination);
    if (!input.renewal) this.service.devices.resumeCaptures(deviceId);
    return destination;
  }
  deleteDestination(actor: Actor, deviceId: string, tabId: string): void {
    if (actor.kind !== 'user') fail(403, 'capture_user_required', 'auth', 'Sign in to change a capture destination.');
    this.service.auth.ownDevice(actor.principalId, deviceId);
    const current = this.service.store.get<CaptureDestination>('capture_destination', deviceId);
    // An old tab unloading cannot erase the latest focused tab's destination.
    if (current?.principalId === actor.principalId && current.tabId === tabId) this.service.store.delete('capture_destination', deviceId);
  }
  push(deviceId: string, value: CapturePush): CaptureReply {
    const receivedAt = performance.now();
    const input = assertContract<CapturePush>('CapturePush', value), key = captureKey(deviceId, input.captureId);
    const deferred = (reason: 'no_destination' | 'device_unauthorized'): CaptureReply => ({ kind: 'capture.deferred', payload: { captureId: input.captureId, reason } });
    const device = this.service.store.get<DeviceRecord>('device', deviceId)?.device;
    if (!device?.ownerPrincipalId || device.connectionState === 'revoked') return deferred('device_unauthorized');
    const actor: Actor = { kind: 'user', principalId: device.ownerPrincipalId, sessionId: '', csrfToken: '' };
    if (input.record.schemaVersion !== 'aimo/view-capture/v2' || input.record.captureId !== input.captureId || input.record.document.deviceId !== deviceId || input.record.imageRef)
      fail(400, 'capture_record_invalid', 'validation', 'Send a v2 record for this device and capture identity without an image reference.');
    if (input.record.view?.kind === 'page') fail(400, 'view_capture_page_viewport', 'validation', 'Send a model viewport.');
    // Reject malformed inline images before creating or consulting any admission, including reuse.
    if (input.image?.pngBase64 !== undefined) {
      const bytes = Buffer.from(input.image.pngBase64, 'base64');
      if (bytes.length > 2.5 * 1024 * 1024 || bytes.length !== input.image.size || bytesHash(bytes) !== input.image.sha256 || bytes.toString('base64') !== input.image.pngBase64)
        fail(400, 'capture_image_invalid', 'validation', 'Send the matching PNG bytes or request an upload ticket.');
      validateCapturePng(bytes);
    }
    const hash = digest({ record: input.record, image: input.image ? { sha256: input.image.sha256, size: input.image.size } : null });
    let admission = this.service.store.get<AdmittedCapture>('capture_admission', key);
    const identity = this.service.store.get<CaptureIdentity>('capture_identity', identityKey(actor.principalId, input.captureId));
    if (identity && !matchesCapture(identity, input)) fail(409, 'capture_conflict', 'conflict', '捕捉标识已用于不同内容 / Capture identity was already used for different content.');
    if (identity && (identity.clipboard || !admission?.stored || input.image && !admission.image)) {
      const prior = this.service.store.get<AdmittedCapture>('capture_admission', identity.key);
      if (prior?.stored) {
        this.service.auth.useDevice(actor.principalId, deviceId, prior.projectId);
        this.areas.read(actor, prior.areaId);
        return { kind: 'capture.stored', payload: prior.stored };
      }
    }
    if (admission && (admission.hash !== hash || admission.principalId !== actor.principalId)) fail(409, 'capture_conflict', 'conflict', 'Capture identity was already used for different content.');
    const destination = admission ?? this.service.store.get<CaptureDestination>('capture_destination', deviceId);
    if (!destination) return deferred('no_destination');
    try {
      this.service.auth.useDevice(actor.principalId, deviceId, destination.projectId);
      const area = this.areas.read(actor, destination.areaId);
      if (area.projectId !== destination.projectId) return deferred('device_unauthorized');
    } catch { return deferred('device_unauthorized'); }
    if (admission?.stored) return { kind: 'capture.stored', payload: admission.stored };
    if (!admission) {
      admission = { deviceId, principalId: actor.principalId, projectId: destination.projectId, areaId: destination.areaId, captureId: input.captureId, hash, fingerprint: captureFingerprint(input), recordHash: recordFingerprint(input),
        ...(input.image ? { image: { sha256: input.image.sha256, size: input.image.size } } : {}) };
      this.service.store.put('capture_admission', key, admission);
    }
    return this.persist(actor, input, admission, key, undefined, undefined, undefined, receivedAt);
  }

  /** Explicit paste never changes the focused-tab destination. Bytes and records are untrusted browser input. */
  paste(actor: Actor, projectId: string, areaId: string, value: CapturePasteRequest): CapturePasteResponse {
    const receivedAt = performance.now();
    if (actor.kind !== 'user') fail(403, 'capture_user_required', 'auth', '请登录后粘贴 / Sign in to paste a capture.');
    authorizeProjectWrite(this.service.auth, actor, projectId);
    const area = this.areas.read(actor, areaId);
    if (area.projectId !== projectId) fail(403, 'capture_destination_forbidden', 'auth', '请选择本项目的任务区 / Choose an area in this project.');
    const request = assertContract<CapturePasteRequest>('CapturePasteRequest', value);
    if (Buffer.byteLength(canonicalJson(request.record), 'utf8') > 512 * 1024) fail(413, 'capture_record_too_large', 'validation', '捕捉记录超过 512 KiB / Capture record exceeds 512 KiB.');
    if (request.record.schemaVersion !== 'aimo/view-capture/v2' || !request.record.captureId || request.record.imageRef || request.record.view?.kind === 'page')
      fail(400, 'capture_record_invalid', 'validation', '请粘贴模型视口的 v2 捕捉记录 / Paste a v2 model viewport capture without imageRef.');
    const bytes = Buffer.from(request.imagePngBase64, 'base64');
    if (bytes.toString('base64') !== request.imagePngBase64)
      fail(400, 'capture_image_invalid', 'validation', '请粘贴不超过 8 MiB 的 PNG / Paste a valid PNG no larger than 8 MiB.');
    validateCapturePng(bytes);
    const device = this.service.devices.list(actor.principalId, projectId).find(device => device.connectionState !== 'revoked' && this.service.devices.observed(device.deviceId).targets.targets.some(entry => {
      const target = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : undefined;
      return target?.hostInstanceId === request.record.document.hostInstanceId;
    }));
    const { restoreUnavailable: _untrusted, ...source } = request.record;
    const record: ViewCaptureRecord = { ...source, document: { ...source.document, deviceId: device?.deviceId ?? source.document.deviceId }, ...(!device ? { restoreUnavailable: true } : {}) };
    const input: CapturePush = { captureId: record.captureId!, record, image: { size: bytes.length, sha256: bytesHash(bytes), pngBase64: request.imagePngBase64 } };
    const ownerKey = identityKey(actor.principalId, input.captureId), fingerprint = captureFingerprint(input);
    const identity = this.service.store.get<CaptureIdentity>('capture_identity', ownerKey);
    if (identity && identity.recordFingerprint !== recordFingerprint(input)) fail(409, 'capture_conflict', 'conflict', '捕捉标识已用于不同内容 / Capture identity was already used for different content.');
    // Reuse push admissions, including captures stored before clipboard support. Project-scoped artifacts
    // are copied into a second project, never exposed through references to a different project's bytes.
    const primaryKey = identity?.key ?? captureKey(record.document.deviceId, input.captureId);
    const primary = this.service.store.get<AdmittedCapture>('capture_admission', primaryKey);
    let key = primary?.principalId === actor.principalId && primary.projectId === projectId ? primaryKey : canonicalJson(['paste', actor.principalId, input.captureId, projectId]);
    let admission = this.service.store.get<AdmittedCapture>('capture_admission', key);
    let replacesRecord: CaptureStored['recordRef'] | undefined;
    if (admission?.principalId !== undefined && admission.principalId !== actor.principalId) fail(403, 'capture_forbidden', 'auth', '捕捉属于其他用户 / Capture belongs to another user.');
    if (admission?.stored) {
      const saved = readViewCapture(this.service.artifacts, actor, projectId, admission.stored.recordRef);
      const original: CapturePush = { captureId: input.captureId, record: saved, ...(admission.image ? { image: admission.image } : {}) };
      if (recordFingerprint(original) !== recordFingerprint(input)) fail(409, 'capture_conflict', 'conflict', '捕捉标识已用于不同内容 / Capture identity was already used for different content.');
      if (!admission.stored.imageRef) {
        // Image=No can already have delivered the selection. Paste promotes it to an immutable
        // image/record pair; historical selection-only artifacts remain readable.
        replacesRecord = admission.stored.recordRef;
        key = canonicalJson(['paste-image', actor.principalId, input.captureId, projectId]);
        admission = this.service.store.get<AdmittedCapture>('capture_admission', key);
      } else {
        const receipt = { ...admission.stored, areaId };
        this.areas.receiveCapture(actor, receipt, saved, request.position, admission.replacesRecord);
        return { ...receipt, deviceId: saved.document.deviceId, restoreUnavailable: !!saved.restoreUnavailable };
      }
    }
    if (admission && (admission.recordHash ? admission.recordHash !== recordFingerprint(input) : admission.hash !== digest({ record: { ...source, document: { ...source.document, deviceId: admission.deviceId } }, image: admission.image ?? null }))) fail(409, 'capture_conflict', 'conflict', '捕捉内容不同 / Capture content differs.');
    if (!admission) {
      admission = { deviceId: record.document.deviceId, principalId: actor.principalId, projectId, areaId, captureId: input.captureId, hash: digest({ record, image: { size: bytes.length, sha256: bytesHash(bytes) } }), fingerprint, recordHash: recordFingerprint(input), ...(replacesRecord ? { replacesRecord } : {}), image: { size: bytes.length, sha256: bytesHash(bytes) } };
      this.service.store.put('capture_admission', key, admission);
    }
    admission = { ...admission, areaId, image: { size: bytes.length, sha256: bytesHash(bytes) } };
    this.service.store.put('capture_admission', key, admission);
    const reply = this.persist(actor, input, admission, key, request.position, 8 * 1024 * 1024, true, receivedAt);
    if (reply.kind !== 'capture.stored') fail(500, 'capture_paste_incomplete', 'execution', '粘贴未完成，请重试 / Paste did not complete; retry.');
    return { ...reply.payload, deviceId: record.document.deviceId, restoreUnavailable: !!record.restoreUnavailable };
  }

  private persist(actor: Extract<Actor, { kind: 'user' }>, input: CapturePush, initial: AdmittedCapture, key: string, position?: { x: number; y: number }, inlineLimit = 2.5 * 1024 * 1024, clipboard = false, receivedAt = performance.now()): CaptureReply {
    let admission = initial;
    const deviceId = admission.deviceId;
    this.areas.preflightCapture(actor, admission.projectId, admission.areaId, !!input.image);
    const deviceActor: Actor = { kind: 'device', deviceId };
    let imageRef: CaptureStored['imageRef'];
    if (input.image) {
      if (input.image.pngBase64) {
        const bytes = Buffer.from(input.image.pngBase64, 'base64');
        if (bytes.length > inlineLimit || bytes.length !== input.image.size || bytesHash(bytes) !== input.image.sha256)
          fail(400, 'capture_image_invalid', 'validation', 'Send the matching PNG bytes or request an upload ticket.');
      } else {
        const ticket = this.service.artifacts.create(deviceActor, admission.projectId, { clientRequestId: input.captureId, name: 'capture.png', mediaType: 'image/png', kind: 'image', purpose: 'reference', size: input.image.size, expectedContentHash: input.image.sha256, parentRefs: [] });
        const status = this.service.artifacts.intent(deviceActor, admission.projectId, input.captureId);
        if (!input.image.uploadId && status.state === 'pending') return { kind: 'capture.upload_required', payload: { captureId: input.captureId, uploadTicket: ticket } };
        if (input.image.uploadId && input.image.uploadId !== ticket.uploadId) fail(403, 'capture_upload_forbidden', 'auth', 'Use the upload ticket issued for this capture.');
        imageRef = this.service.artifacts.complete(deviceActor, ticket.uploadId, { size: input.image.size, contentHash: input.image.sha256 }).artifactRef;
      }
    }
    // Persist staging identities before filesystem writes. Replay removes abandoned bytes
    // under these same IDs; a rejected placement never allocates a new orphan per retry.
    if (!admission.staged) {
      admission = { ...admission, staged: { record: { artifactId: id(), version: 1 }, ...(input.image?.pngBase64 ? { image: { artifactId: id(), version: 1 } } : {}) } };
      this.service.store.put('capture_admission', key, admission);
    }
    let staged = admission.staged!;
    if (input.image?.pngBase64 && !staged.image) {
      staged = { ...staged, image: { artifactId: id(), version: 1 } };
      admission = { ...admission, staged };
      this.service.store.put('capture_admission', key, admission);
    }
    const cleanup = () => {
      for (const ref of [staged.record, ...(staged.image ? [staged.image] : [])]) {
        const path = this.service.artifacts.path(ref);
        if (existsSync(path)) { const size = statSync(path).size; unlinkSync(path); this.service.store.noteArtifactBytes(-size); }
      }
    };
    cleanup();
    let stored: CaptureStored;
    try { stored = this.service.store.transaction(() => {
      const prior = this.service.store.require<AdmittedCapture>('capture_admission', key);
      if (prior.stored) return prior.stored;
      if (input.image?.pngBase64) imageRef = this.service.artifacts.createManaged(admission.projectId, undefined, 'capture.png', Buffer.from(input.image.pngBase64, 'base64'), 'image', 'image/png', [], deviceId, 'host_capture', staged.image!.artifactId);
      const record = { ...input.record, ...(imageRef ? { imageRef } : {}) };
      const recordRef = this.service.artifacts.createManaged(admission.projectId, undefined, 'view-capture.json', canonicalJson(record), 'json', VIEW_CAPTURE_MEDIA_TYPE, imageRef ? [imageRef] : [], deviceId, 'host_capture', staged.record.artifactId);
      const receipt: CaptureStored = { captureId: input.captureId, projectId: admission.projectId, areaId: admission.areaId, recordRef, ...(imageRef ? { imageRef } : {}) };
      this.areas.receiveCapture(actor, receipt, record, position, admission.replacesRecord);
      this.service.store.put('capture_admission', key, { ...prior, stored: receipt });
      const ownerKey = identityKey(actor.principalId, input.captureId);
      const identity = this.service.store.get<CaptureIdentity>('capture_identity', ownerKey);
      if (!identity || !identity.hasImage && input.image) this.service.store.put('capture_identity', ownerKey, { key, fingerprint: captureFingerprint(input), recordFingerprint: recordFingerprint(input), hasImage: !!input.image, clipboard });
      return receipt;
    }); } catch (error) {
      if (!this.service.store.get<AdmittedCapture>('capture_admission', key)?.stored) cleanup();
      throw error;
    }
    this.received?.(actor, stored.projectId, stored.areaId, { ...input.record, ...(stored.imageRef ? { imageRef: stored.imageRef } : {}) }, stored);
    console.info(`capture_timing captureId=${input.captureId} receive→stored ms=${Math.max(0, performance.now() - receivedAt).toFixed(1)}`);
    return { kind: 'capture.stored', payload: stored };
  }
}
