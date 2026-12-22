// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult } from '@aimo/host-api';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import type { ConversationSnapshotService } from './snapshot-service.js';
import type { ResolvedHostTarget } from './admission-service.js';
import { targetIncarnation } from './target-refs.js';
import { success } from './conversation-gate.js';

export interface CachedTargetObservations {
  observed(deviceId: string, target?: TargetAddress): DiscoveryResult;
}

export class CachedHostTargets {
  constructor(private readonly snapshot: Pick<ConversationSnapshotService, 'checkTarget'>,
    private readonly gateway: CachedTargetObservations) {}

  async resolve(context: HostContext, targetRef: string, write: boolean): Promise<HostResult<ResolvedHostTarget>> {
    const checked = await this.snapshot.checkTarget(context, targetRef, write);
    if (!checked.ok) return checked;
    const observed = this.gateway.observed(checked.value.deviceId);
    const exact = observed.targets.targets.find(entry => entry.availability === 'Ready'
      && targetIncarnation(entry.target) === checked.value.incarnation);
    if (!exact) return { ok: false, error: { code: 'target_stale', message: 'The exact target is no longer installed. Refresh host context.',
      expected: { incarnation: checked.value.incarnation }, actual: { incarnation: 'unavailable' }, refresh: true } };
    return success({ target: exact.target, incarnation: checked.value.incarnation,
      catalog: this.gateway.observed(checked.value.deviceId, exact.target).capabilities, generation: checked.value.generation });
  }
}
