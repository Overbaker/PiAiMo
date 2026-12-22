// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Device, DiscoveryResult, TargetAddress, CapabilityCatalog, CapabilityProfileEvidence } from '@aimo/contracts';
import type { SnapshotDiscovery } from './snapshot.js';
import { hostCatalogIdentity, instanceCapabilityProfile, instanceCatalogKey } from './instance-catalog.js';
import { ProfileCatalogCache, eligibleProfile, profileEvidence, evidenceKey, attachCatalog } from './profile-cache.js';
import { targetIncarnation } from './target-refs.js';

export const MAX_SNAPSHOT_INSTANCES_PER_DEVICE = 16;

export interface InstanceCatalogBinding { epoch: string | undefined; generation?: number; observation: DiscoveryResult; }
export interface InstanceDiscoveryGateway {
  discover(deviceId: string, target?: TargetAddress, freshCatalog?: boolean, observeCapabilityProfiles?: boolean): Promise<DiscoveryResult>;
  cacheInstanceCatalog?(target: TargetAddress, catalog: CapabilityCatalog, binding?: InstanceCatalogBinding): void;
  discoveryGeneration?(observation: DiscoveryResult): number | undefined;
  connectionEpoch?(deviceId: string): string | undefined;
  observed(deviceId: string, target?: TargetAddress): DiscoveryResult;
}

function priority(target: TargetAddress): number {
  const metadata = target.kind === 'host_handle' ? target.metadata : target;
  if (!('scope' in metadata)) return 4;
  return { RhinoDocument: 0, GhDocument: 1, GhComponent: 2, Host: 3 }[metadata.scope];
}

const caches = new WeakMap<InstanceDiscoveryGateway, ProfileCatalogCache>();
export async function discoverHostInstances(devices: Device[], gateway: InstanceDiscoveryGateway, tenant = 'legacy'): Promise<SnapshotDiscovery> {
  let cache = caches.get(gateway);
  if (!cache) { cache = new ProfileCatalogCache(); caches.set(gateway, cache); }
  const results = await Promise.all(devices.map(async device => {
    let observation = gateway.observed(device.deviceId);
    if (device.connectionState === 'online') {
      try { observation = await gateway.discover(device.deviceId, undefined, true, true); }
      catch { observation = { ...observation, capabilityProfiles: undefined, targets: { ...observation.targets, completeness: 'partial' } }; }
    }
    const representatives = new Map<string, TargetAddress>();
    const ordered = [...observation.targets.targets].sort((left, right) =>
      Number(right.availability === 'Ready') - Number(left.availability === 'Ready')
      || priority(left.target) - priority(right.target) || targetIncarnation(left.target).localeCompare(targetIncarnation(right.target)));
    for (const item of ordered) if (!representatives.has(instanceCatalogKey(item.target))) representatives.set(instanceCatalogKey(item.target), item.target);
    let admitted = 0;
    const profiles = await Promise.all([...representatives.values()].map(async target => {
      let catalog = target.kind === 'router_local' ? observation.capabilities
        : { ...gateway.observed(device.deviceId, target).capabilities, completeness: 'partial' as const };
      let evidence = profileEvidence(target, observation.capabilityProfiles);
      let verifiedEvidence: CapabilityProfileEvidence | undefined;
      const epoch = device.connectionEpoch;
      const current = () => !gateway.connectionEpoch || gateway.connectionEpoch(device.deviceId) === epoch;
      const currentProcess = (expected: CapabilityProfileEvidence) => {
        const latest = profileEvidence(target, gateway.observed(device.deviceId).capabilityProfiles);
        return latest?.hostInstanceId === expected.hostInstanceId && latest?.processId === expected.processId && latest?.processStartUtc === expected.processStartUtc;
      };
      const fetchCatalog = async () => {
        const result = await gateway.discover(device.deviceId, target, true, true);
        if (!current()) throw new Error('Superseded discovery connection.');
        const observed = profileEvidence(target, result.capabilityProfiles);
        if (observed) cache!.observe(tenant, evidenceKey(target, result.capabilities, observed), { ...result.capabilities, executableProfile: observed.profile });
        return result;
      };
      if (target.kind !== 'router_local' && device.connectionState === 'online' && admitted++ < MAX_SNAPSHOT_INSTANCES_PER_DEVICE) {
        try {
          let fetched: CapabilityCatalog | undefined;
          for (let attempt = 0; attempt < 2; attempt++) {
            if (!current()) throw new Error('Superseded discovery connection.');
            if (!eligibleProfile(target, evidence, epoch, observation.targets.observedAt)) {
              catalog = (await fetchCatalog()).capabilities;
              if (!current()) throw new Error('Superseded discovery connection.');
              break;
            }
            const expected = evidence, key = evidenceKey(target, catalog, expected);
            let changed: CapabilityProfileEvidence | undefined;
            const normalized = await cache!.load(tenant, key, async () => {
              const result = await fetchCatalog();
              fetched = result.capabilities;
              const verified = profileEvidence(target, result.capabilityProfiles);
              if (!current() || !eligibleProfile(target, verified, epoch, result.targets.observedAt) || !currentProcess(verified) || verified.processId !== expected.processId
                || verified.processStartUtc !== expected.processStartUtc
                || JSON.stringify(verified.catalogLaneFingerprints) !== JSON.stringify(verified.profile.lanes) || evidenceKey(target, fetched, verified) !== key) {
                changed = verified; throw new Error('Capability profile changed during catalog fetch.');
              }
              return { ...fetched, executableProfile: verified.profile };
            }).catch(error => { if (changed && current()) return undefined; throw error; });
            if (!current() || !changed && !currentProcess(expected)) throw new Error('Superseded discovery connection or process.');
            if (changed) { evidence = changed; catalog = { ...fetched!, completeness: 'partial' }; continue; }
            catalog = normalized && !cache!.isDisabled(tenant, key) ? attachCatalog(normalized, { ...catalog, routerStatus: observation.capabilities.routerStatus, hostStatus: 'Ready', observedAt: observation.targets.observedAt }, expected)
              : fetched ?? (await fetchCatalog()).capabilities;
            if (catalog.completeness === 'complete') verifiedEvidence = expected;
            break;
          }
        }
        catch { catalog = { ...gateway.observed(device.deviceId, target).capabilities, completeness: 'partial' }; }
      }
      if (target.kind === 'router_local' && eligibleProfile(target, evidence, epoch, observation.targets.observedAt) && current()) verifiedEvidence = evidence;
      const { executableProfile: _previousProfile, ...observedCatalog } = catalog;
      catalog = observedCatalog;
      if (verifiedEvidence && current() && currentProcess(verifiedEvidence) && catalog.completeness === 'complete') {
        catalog = { ...catalog, executableProfile: verifiedEvidence.profile };
        gateway.cacheInstanceCatalog?.(target, catalog, { epoch, generation: gateway.discoveryGeneration?.(observation), observation });
      } else verifiedEvidence = undefined;
      if (target.kind === 'router_local' && current()) gateway.cacheInstanceCatalog?.(target, catalog, { epoch, generation: gateway.discoveryGeneration?.(observation), observation });
      return { deviceId: device.deviceId, ...hostCatalogIdentity(target), catalog,
        profile: instanceCapabilityProfile(target, catalog, device.connectorVersion ?? 'unknown', verifiedEvidence) };
    }));
    return { observation, profiles };
  }));
  return { devices, observations: results.map(result => result.observation), profiles: results.flatMap(result => result.profiles) };
}
