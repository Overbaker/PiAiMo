// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CreatedTargetSchema, validateHostInput, type CreatedTarget, type ExecutionReceipt } from '@aimo/host-api';
import type { ExecutionResult, TargetAddress } from '@aimo/contracts';
import { targetIncarnation, targetReference } from './target-refs.js';

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const generation = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function matches(target: TargetAddress, incarnation: string): boolean {
  return targetIncarnation(target) === incarnation || target.kind === 'host_handle'
    && targetIncarnation({ kind: 'host_selector', deviceId: target.deviceId, ...target.metadata }) === incarnation;
}

export function receiptGenerations(result: ExecutionResult, incarnation: string,
  metadata?: Pick<ExecutionReceipt, 'generation' | 'createdTargets'>): Pick<ExecutionReceipt, 'generation' | 'createdTargets'> {
  if (result.snapshot.outcome !== 'succeeded') return {};
  const raw = object(result);
  const report = object(result.report);
  const created: CreatedTarget[] = [];
  for (const candidate of [...(metadata?.createdTargets ?? []),
    ...(Array.isArray(raw.createdTargets) ? raw.createdTargets : []),
    ...(Array.isArray(report.createdTargets) ? report.createdTargets : [])]) {
    try {
      const target = validateHostInput<CreatedTarget>(CreatedTargetSchema, candidate);
      if (target.targetRef === targetReference(target.deviceId, target.incarnation)) created.push(target);
    } catch { /* Malformed Connector metadata cannot establish a generation basis. */ }
  }
  const reported = result.report?.target;
  const target = reported?.kind === 'host_handle' ? reported.metadata : reported;
  const exact = !reported || matches(reported, incarnation);
  const candidates = exact ? [target && 'targetGeneration' in target ? target.targetGeneration : undefined,
    raw.targetGeneration, report.targetGeneration, metadata?.generation] : [];
  candidates.push(...created.filter(target => target.incarnation === incarnation).map(target => target.generation));
  const known = candidates.filter(generation);
  return { ...(known.length ? { generation: Math.max(...known) } : {}),
    ...(created.length ? { createdTargets: created } : {}) };
}
