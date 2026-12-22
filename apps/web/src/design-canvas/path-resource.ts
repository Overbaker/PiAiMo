// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useStatusMessage } from './status-message.js';
import { pathResourceText } from './path-resource.text.js';
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react';
import type { CanvasDocumentActionReceipt, DesignFileVersion, DesignGraphRelation, DesignLiveDocumentIdentity, DesignResource, Device, DiscoveredTarget, TargetAddress, TargetList } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { targetKey, targetMetadata } from '../target-presentation.js';
import type { DesignCanvasController } from './controller.js';
import { availabilityReasonText } from './workflow-run-model.js';
import { deviceStateLabel } from './run-status.js';
import { isIntentLink } from './intent-links.js';
import { DocumentBadge, DocumentHistory } from './document-status.js';

/**
 * Device-path file resources (design-workflow 8.4, path source option 1). The saved path always comes from the
 * host's own discovery report; the page never sends or edits a path, never reads the file's bytes and never
 * shows a preview for it. Opening goes through the canvas document action with `resourceId`.
 */
export type PathResource = DesignResource & { kind: 'file'; location: { deviceId: string; path: string } };
export const isPathResource = (resource: DesignResource | undefined): resource is PathResource =>
  resource?.kind === 'file' && !!resource.location && 'deviceId' in resource.location;

/** The live-document identity of an observed Rhino/GH document target; host-level targets have none. */
export function documentIdentity(target: TargetAddress): DesignLiveDocumentIdentity | undefined {
  const metadata = targetMetadata(target);
  if (!metadata || metadata.scope === 'Host' || !('documentId' in metadata) || metadata.scope === 'GhComponent') return undefined;
  return { deviceId: target.deviceId, hostInstanceId: metadata.hostInstanceId, targetKind: metadata.targetKind, documentId: metadata.documentId };
}

const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Why a live document cannot become a path resource right now; undefined when it can. */
export function pathOfferBlocked(observed: DiscoveredTarget | undefined, device: Device | undefined): string | undefined {
  if (!device || device.connectionState !== 'online') return pathResourceText.offlineAdd;
  if (!observed || observed.availability !== 'Ready') return pathResourceText.notObserved;
  if (!documentIdentity(observed.target)) return pathResourceText.documentOnly;
  if (!observed.filePath) return pathResourceText.saveFirst;
  return undefined;
}

const createFailures: Record<string, string> = {
  document_path_unavailable: pathResourceText.pathUnavailable,
  document_path_incompatible: pathResourceText.pathIncompatible,
  target_not_observed: pathResourceText.notObserved,
  resource_path_invalid: pathResourceText.pathInvalid,
  resource_host_unavailable: pathResourceText.hostUnavailable,
  resource_identity_invalid: pathResourceText.identityInvalid,
  resource_user_required: pathResourceText.userRequired,
  device_revoked: pathResourceText.revokedAdd,
  device_forbidden: pathResourceText.forbidden,
  network_unavailable: pathResourceText.networkAdd,
};
const openFailures: Record<string, string> = {
  connector_update_required: pathResourceText.updateRequired,
  document_path_device_mismatch: pathResourceText.deviceMismatch,
  document_file_incompatible: pathResourceText.fileIncompatible,
  document_open_unavailable: pathResourceText.openUnavailable,
  document_capability_unavailable: pathResourceText.capabilityUnavailable,
  device_path_not_reported: pathResourceText.pathNotReported,
  document_target_stale: pathResourceText.targetStale,
  document_target_invalid: pathResourceText.targetInvalid,
  document_identity_unconfirmed: pathResourceText.identityUnconfirmed,
  resource_trashed: pathResourceText.restoreFirst,
  resource_forbidden: pathResourceText.resourceForbidden,
  device_revoked: pathResourceText.revokedOpen,
  document_action_conflict: pathResourceText.conflict,
  network_unavailable: pathResourceText.networkOpen,
};
const failureText = (error: unknown, table: Record<string, string>, fallback: string): Error =>
  new Error(error instanceof ApiFailure ? table[error.detail.code] ?? error.detail.message : error instanceof Error ? error.message : fallback);

/** Creates (or finds, the service is idempotent per device path) the path resource of an observed document and places it on the active task area. */
export async function addPathResource(controller: DesignCanvasController, observed: DiscoveredTarget): Promise<DesignResource> {
  const identity = documentIdentity(observed.target);
  if (!identity) throw new Error(pathResourceText.documentOnly);
  const title = (observed.filePath ? fileName(observed.filePath) : observed.displayName).trim().slice(0, 160) || pathResourceText.deviceFile;
  let resource: DesignResource;
  try { resource = await controller.api.request<DesignResource>('createDesignResource', { params: { id: controller.snapshot().projectId }, body: { kind: 'file', title, fromDocument: identity } }); }
  catch (error) { throw failureText(error, createFailures, pathResourceText.notAdded); }
  controller.acceptResource(resource);
  if (resource.trashedAt) throw new Error(pathResourceText.trashedRestore);
  await controller.addResource(resource);
  return resource;
}

/**
 * The observed target on the path's device that can receive an open of this file type, preferring the host it came
 * from. A GH definition prefers an open GhDocument (document-scope `gh_open_document`); a Grasshopper with no open
 * definition is reached through its Host target (`gh_open_document_path`), which the service uses only then.
 */
export function openTargetFor(resource: PathResource, list: TargetList | undefined): TargetAddress | undefined {
  const kind = /\.3dm$/i.test(resource.location.path) ? 'Rhino' : /\.(?:gh|ghx)$/i.test(resource.location.path) ? 'Grasshopper' : undefined;
  if (!kind || !list) return undefined;
  const ready = (scope: string) => list.targets.filter(entry => { const metadata = targetMetadata(entry.target); return entry.availability === 'Ready' && entry.target.deviceId === resource.location.deviceId && metadata?.targetKind === kind && metadata.scope === scope; });
  const prefer = (candidates: ReturnType<typeof ready>) => (candidates.find(entry => targetMetadata(entry.target)?.hostInstanceId === resource.liveDocument?.hostInstanceId) ?? candidates[0])?.target;
  const document = prefer(ready(kind === 'Rhino' ? 'RhinoDocument' : 'GhDocument'));
  return document ?? (kind === 'Grasshopper' ? prefer(ready('Host')) : undefined);
}

/**
 * The service's own reason codes for a device-path source (`DesignResource.availabilityReasons`, from its
 * fileSourceAvailability). A resource the page has not re-read since creating it has none yet; until the next
 * resource read it shows the one reason that holds for every device path, never a guess about the device.
 */
export function pathSourceReasons(resource: PathResource): string[] {
  return resource.availabilityReasons ?? ['source_read_deferred'];
}

/** Why "open from path" cannot run on this device now; the path-input capability is reported by the service. */
export function pathOpenBlocked(resource: PathResource, device: Device | undefined, online: boolean, target: TargetAddress | undefined): string | undefined {
  if (resource.trashedAt) return pathResourceText.trashed;
  if (!online) return pathResourceText.offline;
  if (device?.supportsDevicePathInput === false) return pathResourceText.updateRequired;
  if (!target) return /\.3dm$/i.test(resource.location.path) ? pathResourceText.noRhino : pathResourceText.noGrasshopper;
  return undefined;
}

const shortHash = (version: DesignFileVersion): string => version.sha256.replace(/^sha256:/, '').slice(0, 12);
const versionText = (version: DesignFileVersion): string => pathResourceText.version(shortHash(version), version.size, new Date(version.mtime).toLocaleString());

/**
 * What an open from path reported about the bytes the host was given (design-workflow 8.6: hashed by the Connector at
 * dispatch). Different bytes are a new observed version of the resource and stale its intent links; a changed
 * modification time alone is not a new version. No read (older AiMo, file changed during the read) guesses nothing.
 */
export function fileReadText(fileRead: CanvasDocumentActionReceipt['fileRead']): { changed: boolean; text: string } {
  if (!fileRead) return { changed: false, text: pathResourceText.noHash };
  if (!fileRead.changed) return { changed: false, text: pathResourceText.sameVersion(shortHash(fileRead.read)) };
  return { changed: true, text: fileRead.prior
    ? pathResourceText.changedVersion(shortHash(fileRead.read), shortHash(fileRead.prior))
    : pathResourceText.firstVersion(shortHash(fileRead.read)) };
}

/** Confirmed intent links touching this resource that the service marks stale (its bytes or an end changed). */
export function staleIntentLinks(resourceId: string, relations: readonly DesignGraphRelation[]): DesignGraphRelation[] {
  return relations.filter(relation => isIntentLink(relation) && relation.stale && (relation.sourceResourceId === resourceId || relation.targetResourceId === resourceId));
}

/** The resource's observed version as the card states it: which bytes, and how they were observed. */
export function observedText(resource: PathResource): string {
  const version = resource.observedVersion;
  if (version) return pathResourceText.observedVersionLine(resource.observedEvidence === 'execution' ? pathResourceText.readVersion : pathResourceText.observedVersion, versionText(version));
  return resource.documentGeneration !== undefined ? pathResourceText.generation(resource.documentGeneration) : resource.observedAt ? pathResourceText.observedAt(new Date(resource.observedAt).toLocaleString()) : pathResourceText.registeredAt(new Date(resource.createdAt).toLocaleString());
}

export function PathResourceCard({ controller, resource: initial }: { controller: DesignCanvasController; resource: PathResource }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const current = state.resources.find(value => value.resourceId === initial.resourceId), resource = isPathResource(current) ? current : initial;
  const { deviceId, path } = resource.location;
  const device = state.devices.find(value => value.deviceId === deviceId), list = state.targetLists.find(value => value.deviceId === deviceId);
  const online = device ? device.connectionState === 'online' : resource.availability !== 'unavailable';
  const [working, setWorking] = useState(false), { message, role, show: setMessage } = useStatusMessage(), [copied, setCopied] = useState(false), [history, setHistory] = useState(false);
  const [read, setRead] = useState<{ changed: boolean; text: string } | undefined>();
  useEffect(() => { if (online) void controller.refreshDocumentDevice(deviceId).catch(() => undefined); }, [controller, deviceId, online]);
  const target = openTargetFor(resource, list);
  const openBlocked = pathOpenBlocked(resource, device, online, target);
  const open = async (): Promise<void> => {
    if (working || !target) return;
    setWorking(true); setMessage(pathResourceText.openingRequest);
    try {
      const receipt = await controller.documentAction(target, 'open', { resourceId: resource.resourceId });
      setMessage(receipt.target ? pathResourceText.opened(receipt.message) : receipt.message, !receipt.target);
      setRead(fileReadText(receipt.fileRead));
      // A new version changed the resource and staled its links on the service; re-read the project graph.
      if (receipt.fileRead?.changed) controller.requestRunRefresh();
    } catch (error) {
      const mapped = failureText(error, openFailures, pathResourceText.openIncomplete);
      controller.report(mapped); setMessage(mapped.message, true);
    } finally { setWorking(false); }
  };
  const copy = (): void => { void navigator.clipboard?.writeText(path).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setMessage(pathResourceText.clipboardFailed, true)); };
  const observed = observedText(resource), stale = staleIntentLinks(resource.resourceId, state.graphRelations);
  return h('section', { className: `design-path-resource nodrag ${online ? '' : 'is-offline'}`, 'aria-label': pathResourceText.resource(fileName(path)) },
    resource.documentStatus ? h(DocumentBadge, { resource }) : h('strong', { className: 'design-path-resource-name' }, fileName(path)),
    h('div', { className: 'design-path-resource-path' },
      h('code', { title: path }, path),
      h('button', { type: 'button', className: 'card-mini-btn', 'aria-label': pathResourceText.copyPath, onClick: copy }, copied ? pathResourceText.copied : pathResourceText.copy),
    ),
    h('small', {}, pathResourceText.device(device?.displayName ?? deviceId.slice(0, 8), online ? deviceStateLabel[device?.connectionState ?? 'online'] : pathResourceText.offline)),
    h('small', { 'aria-label': pathResourceText.fileVersion }, observed,
      h('button', { type: 'button', className: 'card-mini-btn', 'aria-expanded': history, onClick: () => setHistory(value => !value) }, pathResourceText.history)),
    history && h(DocumentHistory, { controller, resourceId: resource.resourceId }),
    read && h('p', { className: read.changed ? 'design-path-resource-read is-changed' : 'design-path-resource-read', role: 'status', 'aria-label': pathResourceText.readAtDispatch }, read.text),
    stale.length > 0 && h('small', { className: 'design-path-resource-stale', role: 'note' }, pathResourceText.staleLinks(stale.length)),
    h('ul', { className: 'design-path-resource-reasons', 'aria-label': pathResourceText.reasons }, ...pathSourceReasons(resource).map(code => h('li', { key: code }, availabilityReasonText(code)))),
    h('button', { type: 'button', disabled: working || !!openBlocked, title: openBlocked ?? pathResourceText.openHint, onClick: () => void open() }, working ? pathResourceText.opening : pathResourceText.open),
    openBlocked && !working && h('small', {}, openBlocked),
    message && h('p', { role }, message),
  );
}

/** Adds a path resource from a live document card or a task-file candidate. */
export function AddPathResource({ controller, target, devices, lists }: { controller: DesignCanvasController; target: TargetAddress; devices?: Device[]; lists?: TargetList[] }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const device = (devices ?? state.devices).find(value => value.deviceId === target.deviceId);
  const observed = (lists ?? state.targetLists).find(value => value.deviceId === target.deviceId)?.targets.find(entry => targetKey(entry.target) === targetKey(target));
  const [working, setWorking] = useState(false), { message, role, show: setMessage } = useStatusMessage();
  const blocked = pathOfferBlocked(observed, device);
  const add = async (): Promise<void> => {
    if (working || !observed) return;
    setWorking(true); setMessage(pathResourceText.adding);
    try { const resource = await addPathResource(controller, observed); setMessage(pathResourceText.added(resource.title)); }
    catch (error) { setMessage(error instanceof Error ? error.message : pathResourceText.notAdded, true); }
    finally { setWorking(false); }
  };
  return h('span', { className: 'design-path-offer' },
    h('button', { type: 'button', disabled: working || !!blocked, title: blocked ?? observed?.filePath ?? '', onClick: () => void add() }, pathResourceText.add),
    blocked && h('small', {}, blocked),
    message && h('small', { role }, message),
  );
}
