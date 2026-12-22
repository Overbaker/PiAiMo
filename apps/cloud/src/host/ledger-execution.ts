// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { assertContract, type OperationOrCode } from '@aimo/contracts';
import type { ExecutionIntent, HostContext } from '@aimo/host-api';
import type { Store } from '../store.js';
import { requireHostRecord } from './cloud-refusal.js';
import { digest, fail } from '../store.js';
import type { Artifacts } from '../artifacts.js';
import type { RunRecord, ExecutionRecord } from '../records.js';
import type { RhinoOutputBinding } from './rhino-output.js';
import type { ResolvedHostTarget } from './admission-service.js';
import type { AffectedTarget } from './affected-targets.js';
import type { SaveDestination } from './save-destinations.js';
import { findExecutionOperation } from '../execution-tools.js';

export function createLedgerExecution(
  store: Store, artifacts: Pick<Artifacts, 'createCode'> & Partial<Pick<Artifacts, 'authorize' | 'path'>>,
  runId: string, context: HostContext, intent: ExecutionIntent, resolved: ResolvedHostTarget, source?: string,
): string {
  const run = requireHostRecord<RunRecord>(store, 'run', runId);
  if (run.projectId !== context.projectId || run.run.conversationId !== context.conversationId
    || run.principalId !== context.principalId) fail(403, 'execution_forbidden', 'auth', 'Execution task is not bound to this conversation and principal.');
  const input = intent.input;
  for (const binding of input.inputBindings ?? []) {
    if (!artifacts.authorize) throw new Error('Artifact authorization is required for execution inputs.');
    const artifact = artifacts.authorize({ kind: 'user', principalId: context.principalId, sessionId: '', csrfToken: '' }, binding.artifactRef);
    if (artifact.projectId !== context.projectId) fail(403, 'artifact_forbidden', 'auth', 'Execution input belongs to another project.');
  }
  const basis = intent.normalizedCommand as unknown as { rhinoOutput?: RhinoOutputBinding; affectedTargets: AffectedTarget[]; saveDestinations?: SaveDestination[]; call: { expectedGeneration: number | null; parameters?: Extract<OperationOrCode, { kind: 'operation' }>['parameters']; managedOutput?: { name: string } } };
  const reuseCode = (ref: import('@aimo/contracts').ArtifactRef | undefined, name: string, bytes: string) => {
    if (!ref) return artifacts.createCode(context.projectId, runId, name, bytes);
    if (!artifacts.authorize || !artifacts.path) throw new Error('Code artifact authorization is required.');
    const artifact = artifacts.authorize({ kind: 'user', principalId: context.principalId, sessionId: '', csrfToken: '' }, ref);
    if (artifact.projectId !== context.projectId || readFileSync(artifacts.path(ref), 'utf8') !== bytes) fail(403, 'artifact_forbidden', 'auth', 'Code source differs from its authorized artifact.');
    return ref;
  };
  // Without a caller basis the execution carries the target's latest known generation: installed hosts still compare
  // one for mutating operations and exports. It is not part of the command identity, so a replay stays the same call.
  const meta = resolved.target.kind === 'host_handle' ? resolved.target.metadata : resolved.target;
  const known = resolved.generation ?? ('targetGeneration' in meta ? meta.targetGeneration : undefined);
  const expectedGeneration = basis.call.expectedGeneration ?? (typeof known === 'number' && known > 0 ? known : undefined);
  let call: OperationOrCode;
  if (input.call.kind === 'code') {
    if (source === undefined) throw new Error('Code bytes are missing.');
    const codeArtifactRef = reuseCode(input.call.codeArtifactRef, `${intent.identity.callId}.cs`, source);
    call = { kind: 'code', lane: input.call.lane as 'CSharpCode' | 'GhCode', codeArtifactRef,
      ...(input.call.supportFiles?.length ? { supportFiles: input.call.supportFiles.map(file => ({ path: file.path, artifactRef: reuseCode(file.artifactRef, file.path, file.source) })) as NonNullable<Extract<OperationOrCode, { kind: 'code' }>['supportFiles']> } : {}),
      description: input.call.description, ...(expectedGeneration === undefined ? {} : { expectedGeneration }) };
  } else if (input.call.kind === 'sequence') {
    const steps = input.call.steps.map((step, index) => ({ ...step, parameters: step.parameters ?? {},
      ...(index === 0 && expectedGeneration !== undefined ? { expectedGeneration } : {}) }));
    call = { kind: 'sequence', steps: steps as Extract<OperationOrCode, { kind: 'sequence' }>['steps'], onFailure: 'Abort' };
  } else {
    call = { kind: 'operation', name: input.call.name, version: input.call.version, parameters: (basis.call.parameters ?? input.call.parameters ?? {}) as Extract<OperationOrCode, { kind: 'operation' }>['parameters'],
      ...(expectedGeneration === undefined ? {} : { expectedGeneration }) };
  }
  const base = { executionId: randomUUID(), projectId: context.projectId, conversationId: context.conversationId, runId,
    agentId: intent.identity.taskId, deadlineUtc: new Date(Date.now() + 590_000).toISOString(), target: resolved.target,
    operationOrCode: call, inputBindings: input.inputBindings ?? [],
    ...(input.call.kind === 'operation' && basis.call.managedOutput ? { managedOutput: basis.call.managedOutput } : {}),
  };
  const submit = assertContract<ExecutionRecord['submit']>('ExecutionSubmit', { ...base, requestDigest: digest(base) });
  const calls = call.kind === 'sequence' ? call.steps : [call];
  const readOnlySteps = calls.flatMap((step, index) => step.kind === 'operation' && findExecutionOperation(resolved.catalog, resolved.target, step.name, step.version)?.mutability === 'read_only' ? [index] : []);
  const record: ExecutionRecord = { submit, readOnlySteps,
    snapshot: { executionId: submit.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown',
      resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] },
    toolCallId: intent.identity.callId, toolDigest: intent.commandDigest, sent: false, cancelRequested: false,
  };
  store.admit();
  store.put('execution', submit.executionId, record);
  store.put('host_execution_target', submit.executionId, { targetRef: input.targetRef, incarnation: resolved.incarnation, affectedTargets: basis.affectedTargets, ...(basis.saveDestinations ? { saveDestinations: basis.saveDestinations } : {}), ...(basis.rhinoOutput ? { rhinoOutput: basis.rhinoOutput } : {}) });
  return submit.executionId;
}
