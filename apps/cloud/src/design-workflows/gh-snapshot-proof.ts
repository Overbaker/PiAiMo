// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, parseJson } from '@aimo/contracts';
import type { Artifact, ArtifactRef, ExecutionResult, ExecutionSnapshot, ExecutionSubmit } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { Store, bytesHash, fail } from '../store.js';
import { targetIdentity } from '../working-set.js';
import { nativeSourcePolicy } from './run-status.js';

const same = (a: ArtifactRef, b: ArtifactRef): boolean => a.artifactId === b.artifactId && a.version === b.version;

/**
 * Verify historical native source evidence, not current host availability or semantic interface compatibility.
 * A snapshot export is the user's explicit archive of a native document; beyond the archive capacity the
 * document stays an external reference (live binding + content observation), never a module source.
 */
export function verifyGhSnapshot(store: Store, artifacts: Artifacts, actor: Actor, projectId: string, executionId: string, ref: ArtifactRef) {
  assertContract('ArtifactRef', ref);
  const artifact = artifacts.authorize(actor, ref);
  if (artifact.projectId !== projectId || artifact.sourceExecutionId !== executionId || artifact.availability !== 'available' || artifact.size < 1 || nativeSourcePolicy(artifact.size, true) !== 'archive')
    fail(409, 'native_snapshot_source_invalid', 'execution', 'Snapshot must be an available bounded output of this project execution.');
  const row = store.require<ExecutionRecord>('execution', executionId);
  const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', row.submit);
  const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', row.snapshot);
  if (!row.result) fail(409, 'native_snapshot_unconfirmed', 'execution', 'Native snapshot has no authoritative completion receipt.');
  const result = assertContract<ExecutionResult>('ExecutionResult', row.result);
  const run = store.require<RunRecord>('run', submit.runId);
  if (!row.sent || submit.executionId !== executionId || submit.projectId !== projectId || run.projectId !== projectId || run.run.runId !== submit.runId || artifact.sourceRunId !== submit.runId)
    fail(409, 'native_snapshot_execution_invalid', 'execution', 'Snapshot execution identity does not match its project and run.');
  for (const value of [snapshot, result.snapshot]) {
    if (value.executionId !== executionId || value.dispatchState !== 'terminal' || value.outcome !== 'succeeded' || value.resultCompleteness !== 'complete' || value.transferClosed || !value.artifactRefs.some(candidate => same(candidate, ref)))
      fail(409, 'native_snapshot_unconfirmed', 'execution', 'Snapshot publication requires complete successful delivery.');
  }
  if (!snapshot.routerRunId || snapshot.routerRunId !== result.snapshot.routerRunId || !['router_response', 'router_query'].includes(result.sourceEvidence) || result.report?.success !== true || result.report.status !== 'succeeded')
    fail(409, 'native_snapshot_unconfirmed', 'execution', 'Snapshot publication requires an authoritative host success receipt.');
  const target = submit.target, metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
  if (result.report.target && targetIdentity(result.report.target) !== targetIdentity(target)) fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Host report and admitted target disagree.');
  const call = submit.operationOrCode;
  if (!metadata || metadata.targetKind !== 'Grasshopper' || metadata.scope !== 'GhDocument' || call.kind !== 'operation' || call.name !== 'gh_export_snapshot' || call.version !== '1.0.0' || call.parameters.Path !== 'aimo-managed-output' || !submit.managedOutput || submit.managedOutput.name !== artifact.name || !artifact.name.endsWith('.gh') || !Number.isSafeInteger(call.expectedGeneration))
    fail(409, 'native_snapshot_operation_invalid', 'execution', 'Expected an exact generation-bound native GH snapshot export.');
  if (metadata.targetGeneration !== undefined && metadata.targetGeneration !== call.expectedGeneration)
    fail(409, 'native_snapshot_generation_invalid', 'execution', 'Snapshot target and operation generations disagree.');
  const dataRef = result.report.dataArtifactRef;
  if (!dataRef || !snapshot.artifactRefs.some(candidate => same(candidate, dataRef)) || !result.snapshot.artifactRefs.some(candidate => same(candidate, dataRef)))
    fail(409, 'native_snapshot_receipt_missing', 'execution', 'Native snapshot metadata is missing from the completed delivery.');
  const data = artifacts.authorize(actor, dataRef);
  if (data.projectId !== projectId || data.sourceExecutionId !== executionId || data.sourceRunId !== submit.runId || data.availability !== 'available' || data.mediaType !== 'application/json' || data.size > 524288)
    fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot metadata is not bound to this execution.');
  const checkedBytes = (value: Artifact): Buffer => {
    const bytes = readFileSync(artifacts.path(value));
    if (bytes.length !== value.size || bytesHash(bytes) !== value.contentHash) fail(409, 'native_snapshot_bytes_changed', 'conflict', 'Snapshot evidence bytes differ from their immutable metadata.');
    return bytes;
  };
  checkedBytes(artifact);
  const text = checkedBytes(data).toString('utf8');
  let body: Record<string, unknown>;
  try { const parsed = parseJson<unknown>(text, { maxBytes: 524288, maxStringLength: 262144 }); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('object required'); body = parsed as Record<string, unknown>; }
  catch { fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot metadata is not a valid JSON object.'); }
  const field = (name: string): unknown => {
    const lower = name[0]!.toLowerCase() + name.slice(1);
    if (body[name] !== undefined && body[lower] !== undefined && body[name] !== body[lower]) fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Snapshot metadata contains contradictory fields.');
    return body[name] ?? body[lower];
  };
  let documentId: string;
  try { documentId = assertContract<string>('Uuid', field('DocumentId')); }
  catch { fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot metadata has no valid document identity.'); }
  if (documentId.toLowerCase() !== metadata.documentId.toLowerCase() || field('ContentHash') !== artifact.contentHash || field('ByteLength') !== artifact.size || field('Format') !== 'gh' || typeof field('SourceModified') !== 'boolean' || typeof field('SourceEnabled') !== 'boolean' || !Number.isSafeInteger(field('ObjectCount')) || (field('ObjectCount') as number) < 0)
    fail(409, 'native_snapshot_receipt_invalid', 'execution', 'Native snapshot identity, size, format or digest is inconsistent.');
  return { artifact, target, generation: call.expectedGeneration!, principalId: run.principalId, executionId, documentId: documentId.toLowerCase(), sourceModified: field('SourceModified') as boolean, objectCount: field('ObjectCount') as number };
}
