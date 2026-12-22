// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, type CapabilityCatalog, type TargetAddress, type CapabilityProfileEvidence } from '@aimo/contracts';
import { catalogHash, normalizeProfile, type CapabilityProfile } from './catalog.js';

export function hostCatalogIdentity(target: TargetAddress): { host: string; targetKind?: string } {
  const metadata = target.kind === 'host_handle' ? target.metadata : target;
  return 'hostInstanceId' in metadata ? { host: metadata.hostInstanceId, targetKind: metadata.targetKind } : { host: 'router' };
}

export function instanceCatalogKey(target: TargetAddress): string {
  const identity = hostCatalogIdentity(target);
  return canonicalJson([target.deviceId, identity.host, identity.targetKind ?? 'router']);
}

export function unknownInstanceCatalog(catalog: CapabilityCatalog): CapabilityCatalog {
  return { ...catalog, completeness: 'partial', hostStatus: 'Unknown', runtimeEnvironments: [],
    operations: catalog.operations.filter(operation => operation.source === 'router'), codeLanes: [] };
}

export function legacyInstanceCapabilityProfile(target: TargetAddress, catalog: CapabilityCatalog, connectorVersion: string): CapabilityProfile {
  const identity = hostCatalogIdentity(target);
  const runtimes = (catalog.runtimeEnvironments ?? []).filter(runtime => runtime.hostInstanceId === identity.host)
    .map(({ observedAt: _observedAt, ...runtime }) => ({ ...runtime,
      assemblies: runtime.assemblies.map(({ name, version }) => ({ name, version })).sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right))) }))
    .sort((left, right) => canonicalJson(left).localeCompare(canonicalJson(right)));
  return { hostManifestFingerprint: canonicalJson({ deviceId: target.deviceId, ...identity, runtimes, catalogHash: catalogHash(catalog, 1) }),
    connectorPolicyVersion: connectorVersion, routerProtocol: 'aimo/v1', routerFeatures: [...catalog.codeLanes].sort() };
}

export function instanceCapabilityProfile(target: TargetAddress, catalog: CapabilityCatalog, connectorVersion: string, evidence?: CapabilityProfileEvidence): CapabilityProfile {
  const observedProfile = evidence?.profile ?? catalog.executableProfile;
  const semanticProfile = observedProfile && normalizeProfile(observedProfile);
  if (semanticProfile) return { semanticProfile, hostManifestFingerprint: canonicalJson(semanticProfile),
    connectorPolicyVersion: semanticProfile.connector.connectorPolicyVersion, routerProtocol: String(semanticProfile.router.protocol ?? 'unknown'), routerFeatures: semanticProfile.router.features ?? [] };
  const identity = hostCatalogIdentity(target);
  const runtimes = (catalog.runtimeEnvironments ?? []).filter(value => value.hostInstanceId === identity.host)
    .map(({ hostInstanceId: _host, observedAt: _time, complete: _complete, ...runtime }) => ({ ...runtime,
      assemblies: [...runtime.assemblies].sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))) }));
  return { hostManifestFingerprint: canonicalJson({ targetKind: identity.targetKind ?? 'router', runtimes, catalogHash: catalogHash(catalog) }),
    connectorPolicyVersion: connectorVersion, routerProtocol: 'unknown', routerFeatures: [] };
}
