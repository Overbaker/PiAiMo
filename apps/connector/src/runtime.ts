// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertResponse, canonicalJson, parseJson, type ConnectorCredentials, type LocalTransferStatus } from '@aimo/contracts/executor';
import { ownerIdentity, protectOwner, secureUrl } from './security.js';
import { Journal } from './journal.js';
import { CloudArtifacts, defaultOutputDirectory } from './artifacts.js';
import { windowsRouter, RouterAdapter } from './router.js';
import { DocumentPathLedger } from './document-paths.js';
import { ConnectorEngine } from './engine.js';
import { ConnectorChannel, type ChannelOptions } from './channel.js';
import { ConnectorFailure } from './errors.js';
import { LocalFileTransferService } from './local-files.js';
import { FolderAuthorizationBroker } from './folder-authorization/broker.js';
import { isNativeFolderPickerAvailable, pickProjectFolder } from './folder-authorization/native-picker.js';
import { LocalAgentBroker } from './local-agent/broker.js';
import { pruneWorkspace } from './storage-policy.js';

export interface SavedPairing { cloudUrl: string; journalIdentity: string; owner: string; credentials: ConnectorCredentials; }
export function readPairing(directory: string): SavedPairing {
  const path = join(directory, 'pairing.json');
  protectOwner(path);
  const saved = parseJson<SavedPairing>(readFileSync(path, 'utf8'), { maxBytes: 32768 });
  assertResponse('ConnectorCredentials', saved.credentials);
  saved.cloudUrl = secureUrl(saved.cloudUrl).origin;
  if (saved.owner !== ownerIdentity() || !saved.journalIdentity)
    throw new ConnectorFailure('pairing_owner_mismatch', 'Pairing belongs to another Windows owner.', 'auth');
  return saved;
}
export interface Runtime { saved: SavedPairing; journal: Journal; engine: ConnectorEngine; channel: ConnectorChannel; localFiles: LocalFileTransferService; }
export function openRuntime(directory: string, callbacks: Pick<ChannelOptions, 'onDiagnostic' | 'onTrace' | 'onConnectionState'> = {}): Runtime {
  const saved = readPairing(directory);
  const journal = new Journal(join(directory, 'journal.sqlite'), saved.journalIdentity);
  let localFiles: LocalFileTransferService | undefined;
  try {
    const artifacts = new CloudArtifacts(saved.cloudUrl, saved.credentials.deviceCredential, join(directory, 'workspace'), journal, undefined, undefined, defaultOutputDirectory());
    // Preserve upstream per-run workspace retention; managed device inputs have independent leases.
    try { pruneWorkspace(journal, join(directory, 'workspace')); } catch { /* Retention never blocks startup. */ }
    const connectorInstanceId = randomUUID();
    localFiles = new LocalFileTransferService({ directory: join(directory, 'workspace', 'local-inputs'), deviceId: saved.credentials.deviceId, connectorInstanceId, origin: saved.cloudUrl,
      enabled: process.env.AIMO_CONNECTOR_LOCAL_FILES === '1', register: async (transferId, fileRef) => {
        const registered = await artifacts.json<LocalTransferStatus>(`/connector/v1/local-transfers/${encodeURIComponent(transferId)}/register`, 'POST', { fileRef }, 'LocalTransferStatus');
        if (registered.transferId !== transferId || registered.state !== 'completed' || !registered.fileRef || canonicalJson(registered.fileRef) !== canonicalJson(fileRef)) throw new ConnectorFailure('local_file_registration_mismatch', 'Cloud did not confirm the exact verified device file.', 'auth');
        return registered.fileRef;
      } });
    localFiles.reconcilePins(journal);
    const adapter = new RouterAdapter(saved.credentials.deviceId, windowsRouter(), artifacts, new DocumentPathLedger(join(directory, 'document-paths.json')), undefined, localFiles);
    const engine = new ConnectorEngine(saved.credentials.deviceId, journal, adapter);
    const localAgent = new LocalAgentBroker(join(directory, 'local-agent'), saved.credentials.deviceId);
    localAgent.onTrace = callbacks.onTrace;
    const folderAuthorization = new FolderAuthorizationBroker(localAgent.config, saved.credentials.deviceId, (request, options) => pickProjectFolder({ ...request, expiresAt: Date.parse(request.expiresAt) }, options), isNativeFolderPickerAvailable());
    folderAuthorization.onRevoke = workspaceId => localAgent.revokeWorkspace(workspaceId);
    const channel = new ConnectorChannel({ ...callbacks, cloudUrl: saved.cloudUrl, credentials: saved.credentials,
      connectorInstanceId, engine, localFiles, localAgent, folderAuthorization });
    return { saved, journal, engine, channel, localFiles };
  } catch (error) { void localFiles?.close().catch(() => undefined); journal.close(); throw error; }
}
