// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract } from '@aimo/contracts';
import type { ArtifactRef, CodeCall, CreateParameterProgramRequest, InputBinding } from '@aimo/contracts';
import type { Artifacts } from './artifacts.js';
import type { RunRecord } from './records.js';
import { publishParameterProgram } from './parameter-programs.js';
import { digest, fail, type Store } from './store.js';

export interface CodeRunRequest {
  lane: CodeCall['lane'];
  name?: string;
  content?: string;
  program?: CreateParameterProgramRequest;
  inputBindings: InputBinding[];
  targetRef?: string;
  expectedGeneration?: number;
  repairsExecutionId?: string;
  description?: string;
}
export interface PreparedCodeRun {
  requestHash: string;
  call: CodeCall;
  codeArtifactRef: ArtifactRef;
  programRef?: ArtifactRef;
  templateRef?: ArtifactRef;
}

/** Candidate metadata and its call receipt commit together, before any host dispatch.
 * A crash during file creation can leave charged orphan bytes, never a second visible
 * candidate or a host write. Execution identity remains owned by the normal ledger. */
export function prepareCodeRun(store: Store, artifacts: Artifacts, record: RunRecord, callId: string, request: CodeRunRequest): PreparedCodeRun {
  if (!['CSharpCode', 'GhCode'].includes(request.lane) || !Array.isArray(request.inputBindings)) fail(400, 'code_run_invalid', 'validation', 'Supply a supported code lane and inputBindings.');
  for (const binding of request.inputBindings) assertContract('InputBinding', binding);
  if (request.program) {
    assertContract('CreateParameterProgramRequest', request.program);
    if (request.content !== undefined || request.name !== undefined || request.program.lane !== request.lane) fail(400, 'code_run_invalid', 'validation', 'Choose a parameter program or name/content; the program must use the selected lane.');
  } else if (typeof request.name !== 'string' || !request.name.trim() || request.name.length > 160 || /[\\/]/.test(request.name)
      || typeof request.content !== 'string' || !request.content.trim() || Buffer.byteLength(request.content) > 262144) {
    fail(400, 'code_run_invalid', 'validation', 'Supply a filename and nonempty code of at most 262144 UTF-8 bytes.');
  }
  const key = record.run.runId + ':' + callId;
  const requestHash = digest(request);
  return store.transaction(() => {
    const previous = store.get<PreparedCodeRun>('composed_code', key);
    if (previous) {
      if (previous.requestHash !== requestHash) fail(409, 'tool_call_conflict', 'conflict', 'Composed code call identity changed its source, parameters, target or bindings.');
      artifacts.get(previous.codeArtifactRef);
      return previous;
    }
    const refs = request.program ? publishParameterProgram(artifacts, record.projectId, record.run.runId, request.program)
      : { codeArtifactRef: artifacts.createCode(record.projectId, record.run.runId, request.name!, request.content!) };
    const call = assertContract<CodeCall>('CodeCall', { kind: 'code', lane: request.lane, codeArtifactRef: refs.codeArtifactRef,
      ...(request.expectedGeneration !== undefined ? { expectedGeneration: request.expectedGeneration } : {}),
      ...(request.description !== undefined ? { description: request.description } : {}) });
    const prepared = { requestHash, call, ...refs };
    store.put('composed_code', key, prepared);
    return prepared;
  });
}
