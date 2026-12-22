// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, DesignModuleEnvironment, JsonObject } from '@aimo/contracts';
import { digest } from '../store.js';
import type { PortSchema } from './model.js';
import type { PortValueRecord } from './typed-data.js';

/**
 * Everything that determines a computed result. Only read-only deterministic results can be reused
 * as data; a cache entry is never evidence that a host document was written.
 */
export interface CacheParts {
  planning: 'deterministic' | 'adaptive';
  moduleRef: { moduleId: string; version: number } | null;
  moduleContentHash: string | null;
  parameters: JsonObject;
  inputs: Array<{ portId: string; schema: PortSchema; valueHash: string }>;
  environment: DesignModuleEnvironment | null;
  target: string;
  /** Verified document content at execution time; null means the content was never observed. */
  contentBaseline: string | null;
}
export interface NodeOutputRecord {
  runId: string; instancePath: string[]; executionId: string; dataArtifactRef?: ArtifactRef; dataContentHash?: string;
  outputs: PortValueRecord[]; effects: 'read_only' | 'writes_host'; cacheParts: CacheParts; cacheKey: string;
}
export type CacheInvalidation = 'adaptive_not_reusable' | 'host_effect' | 'environment_changed' | 'module_changed' | 'input_changed' | 'baseline_changed' | 'outputs_unverified';

export const cacheKey = (parts: CacheParts): string => digest(parts);

/** Why a recorded result cannot stand in for a new computation; undefined means verifiably reusable. */
export function cacheInvalidation(recorded: NodeOutputRecord | undefined, current: Partial<CacheParts>): CacheInvalidation | undefined {
  if (!recorded) return 'outputs_unverified';
  if (recorded.cacheKey !== cacheKey(recorded.cacheParts)) return 'outputs_unverified';
  if (recorded.cacheParts.planning === 'adaptive') return 'adaptive_not_reusable';
  if (recorded.effects !== 'read_only') return 'host_effect';
  const same = (left: unknown, right: unknown) => canonicalJson(left ?? null) === canonicalJson(right ?? null);
  if (current.moduleContentHash !== undefined && !same(recorded.cacheParts.moduleContentHash, current.moduleContentHash)) return 'module_changed';
  if (current.parameters !== undefined && !same(recorded.cacheParts.parameters, current.parameters)) return 'input_changed';
  if (current.inputs !== undefined && !same(recorded.cacheParts.inputs, current.inputs)) return 'input_changed';
  if (current.environment !== undefined && !same(recorded.cacheParts.environment, current.environment)) return 'environment_changed';
  // An unobserved baseline stays unobserved: it cannot prove sameness, but it does not invent a change either.
  if (current.contentBaseline !== undefined && recorded.cacheParts.contentBaseline !== null && recorded.cacheParts.contentBaseline !== current.contentBaseline) return 'baseline_changed';
  return undefined;
}
