// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { deviceTransferText as text } from './device-transfer.text.js';
import { assertContract } from '@aimo/contracts/web';
import type { DeviceFileRef, LocalTransferDescriptor, LocalTransferProof, LocalTransferStatus, LocalTransferTicket } from '@aimo/contracts/web';
import { ApiClient } from '../api.js';
import type { LocalDraftRecord } from './store.js';

/** Negotiated IPv4 loopback endpoint only; never probe arbitrary local ports or follow redirects. */
export function verifiedLocalEndpoint(descriptor: LocalTransferDescriptor): URL {
  const url = new URL(descriptor.endpointUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(text.invalidEndpoint);
  return url;
}

export async function transferDraftToDevice(api: ApiClient, record: LocalDraftRecord, bytes: Blob, descriptor: LocalTransferDescriptor, clientRequestId: string, signal: AbortSignal, assertCurrent: () => void, remember: (transferId: string) => Promise<void>): Promise<DeviceFileRef> {
  if (!record.contentHash) throw new Error(text.waitForHash);
  const endpoint = verifiedLocalEndpoint(descriptor);
  if (bytes.size !== record.size || bytes.size > descriptor.maxBytes) throw new Error(text.sizeLimit);
  const check = () => { assertCurrent(); signal.throwIfAborted(); };
  const verify = (value: DeviceFileRef): DeviceFileRef => {
    const ref = assertContract<DeviceFileRef>('DeviceFileRef', value);
    if (ref.deviceId !== descriptor.deviceId || ref.fileId !== ticket.transferId || ref.version !== 1 || ref.contentHash !== record.contentHash || ref.size !== record.size) throw new Error(text.originalMismatch);
    return ref;
  };
  check();
  const ticket = await api.request<LocalTransferTicket>('createLocalTransfer', { params: { id: record.projectId }, body: { clientRequestId, deviceId: descriptor.deviceId, name: record.name, mediaType: record.mediaType, size: record.size, contentHash: record.contentHash }, signal });
  check(); await remember(ticket.transferId); check();
  let status = await api.request<LocalTransferStatus>('getLocalTransfer', { params: { id: ticket.transferId }, signal });
  if (status.state === 'completed' && status.fileRef) return verify(status.fileRef);
  if (ticket.descriptor.deviceId !== descriptor.deviceId || ticket.descriptor.connectorInstanceId !== descriptor.connectorInstanceId || verifiedLocalEndpoint(ticket.descriptor).href !== endpoint.href) throw new Error(text.reconnected);
  const localRequest = async (suffix: 'proof' | 'content', bytes?: Blob): Promise<Response> => {
    check();
    try {
      const response = await fetch(new URL(`/v1/transfers/${encodeURIComponent(ticket.transferId)}/${suffix}`, endpoint), { method: bytes ? 'PUT' : 'GET', body: bytes, headers: { Authorization: `Bearer ${ticket.uploadToken}`, ...(bytes ? { 'Content-Type': 'application/octet-stream' } : {}) }, credentials: 'omit', mode: 'cors', redirect: 'error', signal });
      if (!response.ok) throw new Error(text.httpFailure(response.status)); return response;
    } catch (error) { signal.throwIfAborted(); throw new Error(text.connectionFailed(error instanceof Error ? ' ' + error.message : '')); }
  };
  // Original bytes are sent only after Cloud verifies that this local endpoint is the selected device.
  const proof = assertContract<LocalTransferProof>('LocalTransferProof', await (await localRequest('proof')).json());
  check(); status = await api.request<LocalTransferStatus>('verifyLocalTransferProof', { params: { id: ticket.transferId }, body: proof, signal });
  if (status.state === 'completed' && status.fileRef) return verify(status.fileRef);
  if (status.state !== 'authorized') throw new Error(text.unauthorized);
  await localRequest('content', bytes);
  check(); status = await api.request<LocalTransferStatus>('getLocalTransfer', { params: { id: ticket.transferId }, signal });
  if (status.state !== 'completed' || !status.fileRef) throw new Error(text.unconfirmed);
  return verify(status.fileRef);
}
