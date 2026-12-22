// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson, parseJson, validateProgram, programReferences, materializeCode, materializeOperation, PROGRAM_MEDIA_TYPE } from '@aimo/contracts';
import type { ArtifactRef, CodeCall, DeviceFileBinding, OperationCall, CreateParameterProgramRequest, InputBinding, OperationOrCode, ParameterProgram } from '@aimo/contracts';
import type { Actor } from './auth.js';
import type { Artifacts } from './artifacts.js';
import type { RunRecord } from './records.js';
import { fail } from './store.js';

export interface PreparedProgram { call: OperationOrCode; bindings: InputBinding[]; artifactRefs: ArtifactRef[]; deviceFileBindings?: DeviceFileBinding[] }

export function loadAuthorizedProgram(artifacts: Artifacts, actor: Actor, projectId: string, ref: ArtifactRef): ParameterProgram {
  const artifact = artifacts.authorize(actor, ref);
  if (artifact.projectId !== projectId || artifact.mediaType !== PROGRAM_MEDIA_TYPE || artifact.availability !== 'available' || artifact.size > 524288) fail(400, 'program_invalid', 'validation', '参数程序不属于当前项目、不可读取或格式无效。');
  let program: ParameterProgram;
  try { program = validateProgram(parseJson(readFileSync(artifacts.path(ref), 'utf8'), { maxBytes: 524288, maxStringLength: 262144 })); }
  catch (error) { fail(400, 'program_invalid', 'validation', error instanceof Error ? error.message : '参数程序无效'); }
  for (const input of programReferences(program)) {
    const referenced = artifacts.authorize(actor, input);
    if (referenced.projectId !== projectId || referenced.availability !== 'available') fail(403, 'program_input_forbidden', 'auth', '参数程序引用的文件不可用于当前项目。');
  }
  if (program.execution.kind === 'code') {
    const template = artifacts.get(program.execution.templateRef);
    if (template.kind !== 'code' || template.size > 262144) fail(400, 'program_template_invalid', 'validation', '参数程序必须引用有效的代码模板。');
    try { materializeCode(readFileSync(artifacts.path(program.execution.templateRef), 'utf8'), program); }
    catch (error) { fail(400, 'program_template_invalid', 'validation', error instanceof Error ? error.message : '代码模板无效'); }
  }
  return program;
}

export function prepareProgram(artifacts: Artifacts, record: RunRecord): PreparedProgram {
  const stored = artifacts.store.get<PreparedProgram>('prepared_program', record.run.runId); if (stored) return stored;
  const ref = record.run.frozenInput.programArtifactRef!;
  const program = loadAuthorizedProgram(artifacts, { kind: 'user', principalId: record.principalId, sessionId: '', csrfToken: '' }, record.projectId, ref);
  const prepared = prepareProgramDefinition(artifacts, record, ref, program);
  artifacts.store.put('prepared_program', record.run.runId, prepared); return prepared;
}

/** Shared materialization only; callers authorize and freeze the program before calling. */
export function prepareProgramDefinition(artifacts: Artifacts, record: RunRecord, ref: ArtifactRef, value: ParameterProgram): PreparedProgram {
  const program = validateProgram(value);
  if (program.deviceFileBindings?.some(binding => !(record.run.frozenDeviceFileRefs ?? []).some(input => canonicalJson(input) === canonicalJson(binding.fileRef)))) fail(409, 'device_input_unprepared', 'auth', '参数程序引用的设备原件未在当前任务中完成保留与校验。');
  let call: CodeCall | OperationCall; const artifactRefs: ArtifactRef[] = [];
  if (program.execution.kind === 'code') {
    const content = materializeCode(readFileSync(artifacts.path(program.execution.templateRef), 'utf8'), program);
    const codeArtifactRef = artifacts.createManaged(record.projectId, record.run.runId, program.title + '.cs', content, 'code', 'text/plain', [ref, program.execution.templateRef]);
    artifactRefs.push(codeArtifactRef); call = { kind: 'code', lane: program.execution.lane, codeArtifactRef };
  } else call = { kind: 'operation', name: program.execution.name, version: program.execution.version, parameters: materializeOperation(program) };
  const target = record.run.selectedTarget;
  const generation = target?.kind === 'host_handle' ? target.metadata.targetGeneration : target?.kind === 'host_selector' ? target.targetGeneration : undefined;
  if (generation !== undefined) call.expectedGeneration = generation;
  const prepared = { call, bindings: program.inputBindings, artifactRefs, ...(program.deviceFileBindings?.length ? { deviceFileBindings: structuredClone(program.deviceFileBindings) } : {}) };
  return prepared;
}

export function publishParameterProgram(artifacts: Artifacts, projectId: string, runId: string, value: unknown): { programRef: ArtifactRef; templateRef: ArtifactRef; codeArtifactRef: ArtifactRef } {
  const request = assertContract<CreateParameterProgramRequest>('CreateParameterProgramRequest', value);
  const program = validateProgram({ schemaVersion: 'aimo/parameter-program/v1', title: request.title, execution: { kind: 'code', lane: request.lane, templateRef: { artifactId: 'pending-template', version: 1 } }, parameters: request.parameters, values: Object.fromEntries(request.parameters.map(def => [def.name, def.default])), inputBindings: [] });
  const code = materializeCode(request.template, program);
  const templateRef = artifacts.createManaged(projectId, runId, request.title + '.template.cs', request.template, 'code', 'text/plain');
  program.execution = { kind: 'code', lane: request.lane, templateRef };
  const programRef = artifacts.createManaged(projectId, runId, request.title, JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE, [templateRef]);
  const codeArtifactRef = artifacts.createManaged(projectId, runId, request.title + '.cs', code, 'code', 'text/plain', [templateRef, programRef]);
  return { programRef, templateRef, codeArtifactRef };
}
