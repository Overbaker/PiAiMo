// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TargetAddress, TargetList } from '@aimo/contracts';
import { targetIdentity } from './working-set.js';

/**
 * Generation of a Grasshopper Host-scope target (host-integration 9.6 / P7).
 *
 * Host-scope GH operations (`gh_create_document`, `gh_open_exact_definition`) run without a document. The GH host
 * adapter reports their target generation as the constant 1 (`GhOperationHostAdapter.CurrentGeneration` with no
 * document) and `OperationHost` rejects every mutating call whose `expectedGeneration` differs — an omitted value is
 * 0 and is rejected with `TargetGenerationMismatch`. Discovery does not report a generation for Host targets, so a
 * caller that builds one of these calls without a model round trip stamps this constant. It is not a lock and not
 * an observation: a host that changes the rule still answers with a structured mismatch.
 */
export const GH_HOST_SCOPE_GENERATION = 1;

/**
 * The exact generation a mutating call on `target` must carry, or undefined when none is known.
 * Grasshopper Host scope → {@link GH_HOST_SCOPE_GENERATION}; a document target → the generation the device reported
 * for the same target identity in `observed`; otherwise undefined, which keeps the existing reject-then-retry path.
 */
export function mutatingGeneration(target: TargetAddress, observed?: TargetList): number | undefined {
  if (target.kind === 'router_local') return undefined;
  const metadata = target.kind === 'host_handle' ? target.metadata : target;
  if (metadata.targetKind === 'Grasshopper' && metadata.scope === 'Host') return GH_HOST_SCOPE_GENERATION;
  const identity = targetIdentity(target);
  const entry = observed?.targets.find(candidate => candidate.availability === 'Ready' && targetIdentity(candidate.target) === identity)?.target;
  const reported = entry && entry.kind !== 'router_local' ? (entry.kind === 'host_handle' ? entry.metadata : entry).targetGeneration : undefined;
  return Number.isSafeInteger(reported) && Number(reported) > 0 ? Number(reported) : undefined;
}
