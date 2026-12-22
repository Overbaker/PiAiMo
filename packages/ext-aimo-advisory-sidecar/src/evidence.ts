// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi, HostContext } from '@aimo/host-api';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { AdvisoryIdentityDoc, evidenceId, type ReviewBasis, type AdvisoryItem, type ReviewObligation } from './documents.js';

type Reader = Pick<ToolExecutionApi, 'snapshot' | 'conversationId'>;
type Context = Parameters<ToolExecutionApi['commit']>[1];
export async function advisoryContext(api: Reader, context: Context): Promise<HostContext> {
  const identity = await api.snapshot(AdvisoryIdentityDoc, api.conversationId, context);
  if (!identity || Object.values(identity).some(value => !value)) throw new Error('Advisory conversation identity is missing.');
  return { ...identity, signal: context.abortSignal };
}
export function sameBasis(left: ReviewBasis, right: ReviewBasis): boolean {
  return left.planRevision === right.planRevision && left.targetRef === right.targetRef && left.targetIncarnation === right.targetIncarnation
    && left.producingExecution === right.producingExecution && left.evidenceIds.length === right.evidenceIds.length
    && [...left.evidenceIds].sort().every((id, index) => id === [...right.evidenceIds].sort()[index]);
}
export async function evidenceCurrent(host: HostApi, context: HostContext, item: Pick<AdvisoryItem | ReviewObligation, 'basis' | 'evidence'>): Promise<boolean> {
  const execution = await host.executions.get(context, item.basis.producingExecution);
  if (!execution.ok || execution.value.executionId !== item.basis.producingExecution || execution.value.targetRef !== item.basis.targetRef
    || execution.value.incarnation !== item.basis.targetIncarnation || execution.value.receipt?.outcome !== 'succeeded') return false;
  const snapshot = await host.snapshot.read(context);
  if (!snapshot.ok || !snapshot.value.targets.some(target => target.targetRef === item.basis.targetRef && target.incarnation === item.basis.targetIncarnation)) return false;
  if (item.basis.evidenceIds.length === 0 || !sameIds(item.evidence.map(evidenceId), item.basis.evidenceIds)) return false;
  for (const ref of item.evidence) {
    if (!execution.value.receipt.artifacts.some(artifact => evidenceId(artifact) === evidenceId(ref)) || !(await host.artifacts.authorize(context, ref)).ok) return false;
  }
  return true;
}
function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && new Set(left).size === left.length && [...left].sort().every((id, index) => id === [...right].sort()[index]);
}
