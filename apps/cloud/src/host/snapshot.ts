// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, type CapabilityCatalog, type Device, type DiscoveryResult, type DiscoveredTarget } from '@aimo/contracts';
import type { ObservedTarget, HostSnapshot, SnapshotPage } from '@aimo/host-api';
import { HOST_PAGE_ROOT } from '@aimo/host-api';
import { catalogSnapshotPages, prettySnapshotJson } from './snapshot-pages.js';
import { capabilityProfileKey, catalogHash, normalizeCatalog, HASH_SCHEMA_VERSION, type CapabilityProfile } from './catalog.js';
import { targetIncarnation, targetReference } from './target-refs.js';

export const SNAPSHOT_SCHEMA_VERSION = 1;

export interface SnapshotDiscovery {
  devices: Device[];
  observations: DiscoveryResult[];
  profiles: { deviceId: string; host: string; targetKind?: string; profile: CapabilityProfile; catalog?: CapabilityCatalog }[];
}

export interface SnapshotBlob {
  schemaVersion: number;
  devices: { deviceId: string; displayName: string; connectionState: Device['connectionState']; completeness: 'complete' | 'partial' }[];
  inventories: (Omit<DiscoveryResult['targets'], 'targets'> & { targets: (DiscoveredTarget & { targetRef: string })[] })[];
  catalogInventories: CapabilityCatalog[];
  hosts: { deviceId: string; host: string; profileKey: string; softwareFingerprint: string }[];
  unknownGenerationRefs: string[];
  catalogs: { profileKey: string; catalogHash: string; hashSchemaVersion?: number; catalog: ReturnType<typeof normalizeCatalog>; profile: CapabilityProfile;
    completeness: CapabilityCatalog['completeness']; routerStatus: CapabilityCatalog['routerStatus']; hostStatus: CapabilityCatalog['hostStatus'] }[];
  targets: ObservedTarget[];
}

export interface BuiltSnapshot extends HostSnapshot {
  blob: string;
}

export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

export function compareTargets(a: ObservedTarget, b: ObservedTarget): number {
  return compareText(a.deviceId, b.deviceId) || compareText(a.host, b.host)
    || compareText(a.displayName, b.displayName) || compareText(a.documentId, b.documentId) || compareText(a.targetRef, b.targetRef);
}

function hostOf(item: DiscoveredTarget): string {
  const target = item.target.kind === 'host_handle' ? item.target.metadata : item.target;
  return 'hostInstanceId' in target ? target.hostInstanceId : 'router';
}

export function buildSnapshot(discovery: SnapshotDiscovery, observedScopeRevision: number, snapshotId: string = randomUUID()): BuiltSnapshot {
  const devices = discovery.devices.filter(device => device.connectionState !== 'revoked')
    .map(device => ({ deviceId: device.deviceId, displayName: device.displayName, connectionState: device.connectionState,
      completeness: device.connectionState === 'online' && discovery.observations.some(observation =>
        observation.targets.deviceId === device.deviceId && observation.targets.completeness === 'complete'
        && (discovery.profiles.some(profile => profile.deviceId === device.deviceId)
          ? discovery.profiles.filter(profile => profile.deviceId === device.deviceId).every(profile =>
            (profile.catalog ?? observation.capabilities).completeness === 'complete')
          : observation.capabilities.completeness === 'complete')) ? 'complete' as const : 'partial' as const,
    })).sort((a, b) => compareText(a.deviceId, b.deviceId));
  const deviceIds = new Set(devices.map(device => device.deviceId));
  const observations = discovery.observations.filter(item => deviceIds.has(item.targets.deviceId));
  const catalogs = discovery.profiles.filter(item => deviceIds.has(item.deviceId)).flatMap(item => {
    const source = item.catalog ?? observations.find(observation => observation.targets.deviceId === item.deviceId)?.capabilities;
    if (!source) return [];
    return [{ profileKey: capabilityProfileKey(item.profile), catalogHash: catalogHash(source), hashSchemaVersion: HASH_SCHEMA_VERSION, catalog: normalizeCatalog(source),
      completeness: source.completeness, routerStatus: source.routerStatus, hostStatus: source.hostStatus,
      profile: { ...structuredClone(item.profile), routerFeatures: [...item.profile.routerFeatures].sort() } }];
  });
  const byProfile = new Map<string, SnapshotBlob['catalogs'][number]>();
  for (const item of catalogs) {
    const previous = byProfile.get(item.profileKey);
    if (previous && previous.catalogHash !== item.catalogHash) throw new Error('Conflicting catalogs for one capability profile.');
    byProfile.set(item.profileKey, item);
  }
  const targets = observations.flatMap(observation => observation.targets.targets.map(item => {
    if (item.target.deviceId !== observation.targets.deviceId) throw new Error('Discovery target belongs to another device.');
    const host = hostOf(item);
    const metadata = item.target.kind === 'host_handle' ? item.target.metadata : item.target;
    const profile = discovery.profiles.find(profile => profile.deviceId === item.target.deviceId && profile.host === host
      && (profile.targetKind === undefined || ('targetKind' in metadata && profile.targetKind === metadata.targetKind)));
    if (!profile) throw new Error('Missing capability profile for an observed target.');
    const incarnation = targetIncarnation(item.target);
    return { targetRef: targetReference(item.target.deviceId, incarnation), incarnation,
      generation: 'targetGeneration' in metadata ? metadata.targetGeneration ?? null : null,
      deviceId: item.target.deviceId, host, documentId: 'documentId' in metadata ? metadata.documentId : host,
      displayName: item.displayName, profileKey: capabilityProfileKey(profile.profile) } satisfies ObservedTarget;
  })).sort(compareTargets);
  if (new Set(targets.map(target => target.targetRef)).size !== targets.length) throw new Error('Duplicate target identities in discovery.');
  const inventories = observations.map(item => ({ ...structuredClone(item.targets),
    targets: structuredClone(item.targets.targets).map(target => ({ ...target,
      targetRef: targetReference(target.target.deviceId, targetIncarnation(target.target)),
    })).sort((a, b) => compareText(hostOf(a), hostOf(b))
      || compareText(a.displayName, b.displayName) || compareText(targetIncarnation(a.target), targetIncarnation(b.target))),
    ...(item.targets.relationships ? { relationships: structuredClone(item.targets.relationships)
      .sort((a, b) => compareText(canonicalJson(a), canonicalJson(b))) } : {}),
  })).sort((a, b) => compareText(a.deviceId, b.deviceId));
  const hosts = discovery.profiles.filter(item => deviceIds.has(item.deviceId)).map(item => ({ deviceId: item.deviceId, host: item.host,
    profileKey: capabilityProfileKey(item.profile), softwareFingerprint: item.profile.hostManifestFingerprint,
  })).sort((a, b) => compareText(a.deviceId, b.deviceId) || compareText(a.host, b.host));
  const catalogInventories = discovery.profiles.filter(item => deviceIds.has(item.deviceId)).flatMap(item => {
    const source = item.catalog ?? observations.find(observation => observation.targets.deviceId === item.deviceId)?.capabilities;
    if (!source) return [];
    const catalog = structuredClone(source);
    catalog.operations.sort((a, b) => compareText(a.name, b.name) || compareText(a.version, b.version) || compareText(canonicalJson(a), canonicalJson(b)));
    catalog.codeLanes.sort();
    for (const operation of catalog.operations) operation.fileParameterPointers.sort();
    for (const runtime of catalog.runtimeEnvironments ?? []) runtime.assemblies.sort((a, b) => compareText(a.name, b.name) || compareText(a.version, b.version));
    catalog.runtimeEnvironments?.sort((a, b) => compareText(a.hostInstanceId, b.hostInstanceId));
    return [catalog];
  }).sort((a, b) => compareText(a.deviceId, b.deviceId) || compareText(canonicalJson(a), canonicalJson(b)));
  const unknownGenerationRefs = observations.flatMap(observation => observation.targets.targets.flatMap(item => {
    const metadata = item.target.kind === 'host_handle' ? item.target.metadata : item.target;
    return 'targetGeneration' in metadata && metadata.targetGeneration !== undefined ? []
      : [targetReference(item.target.deviceId, targetIncarnation(item.target))];
  })).sort(compareText);
  const blobValue: SnapshotBlob = { schemaVersion: SNAPSHOT_SCHEMA_VERSION, devices, inventories, hosts, catalogInventories, unknownGenerationRefs,
    catalogs: [...byProfile.values()].sort((a, b) => compareText(a.profileKey, b.profileKey)), targets };
  const blob = canonicalJson(blobValue);
  const root = HOST_PAGE_ROOT;
  const pages: SnapshotPage[] = [{ path: `${root}/inventory.json`, content: prettySnapshotJson({ devices, hosts, inventories, targets, unknownGenerationRefs, catalogs: catalogInventories }) }];
  const catalogPages = blobValue.catalogs.map(item => catalogSnapshotPages(root, item));
  pages.push(...catalogPages.flatMap(item => item.pages));
  pages.push({ path: `${root}/catalogs.json`, content: prettySnapshotJson({ catalogs: blobValue.catalogs.map((item, index) => ({
    profileKey: item.profileKey, catalogHash: item.catalogHash, path: `${root}/catalog-${item.profileKey.slice(7)}.json`,
    indexPaths: catalogPages[index]!.indexPaths,
  })) }) });
  const operationIndex = catalogPages.flatMap(item => item.operationIndex);
  return {
    operationIndex, blob, document: { snapshotId, contentHash: 'sha256:' + createHash('sha256').update(blob).digest('hex'), schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      catalogs: blobValue.catalogs.map(({ profileKey, catalogHash, hashSchemaVersion }) => ({ profileKey, catalogHash, hashSchemaVersion })),
      completeness: devices.every(device => device.completeness === 'complete') ? 'complete' : 'partial' },
    targets, pages, offlineDeviceIds: devices.filter(device => device.connectionState !== 'online').map(device => device.deviceId), observedScopeRevision,
  };
}
