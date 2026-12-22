// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { extname } from 'node:path';
import { assertContract } from '@aimo/contracts/executor';
import type { CapabilityCatalog, CodeCall, ExecutionSubmit } from '@aimo/contracts/executor';
import { field } from './generated/router-client.js';
import { ConnectorFailure, atStage } from './errors.js';
import type { FailureStage } from './errors.js';
import type { ArtifactPort } from './artifacts.js';

/**
 * Multi-file C# code packages (design-workflow 3.4): the entry stays `fullCode`; every canonical
 * `CodeCall.supportFiles` entry is downloaded into the execution workspace like any input artifact and
 * forwarded as Router `supportFiles` (AiMo.Common SkillRunRequest.SupportFiles), compiled as its own syntax
 * tree. Never concatenated. The `CSharpCodePackage` lane is advertised only when the Router status reports it.
 */
export const CODE_PACKAGE_LANE = 'CSharpCodePackage' satisfies CapabilityCatalog['codeLanes'][number];
/** Router status feature marker (AiMo.Common RouterStatus.Features) required before advertising the lane. */
export const ROUTER_CODE_PACKAGE_FEATURE = 'CSharpCodePackage';
/** Mirrors AiMo.Common CodePackageSourceFile.MaxFiles and RouterControlPipeProtocol.MaxPayloadBytes. */
export const MAX_SUPPORT_FILES = 255;
export const MAX_CODE_PAYLOAD_BYTES = 4 * 1024 * 1024;

/**
 * Only a Router that explicitly reports support may receive `supportFiles`; an older Router would reject the
 * unknown field, but the lane must not be offered to the Cloud in the first place. Version strings are build
 * identities (`1.0.0+commit`), not feature evidence, so they are not consulted.
 */
export function routerSupportsCodePackages(status: Record<string, unknown>): boolean {
  const features = field(status, 'features');
  return Array.isArray(features) && features.includes(ROUTER_CODE_PACKAGE_FEATURE);
}

/** Same portability rule the Router enforces (CodePackageSourceFile.Validate); refused here before any download. */
export function portableSupportPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 && /\.cs$/i.test(path)
    && !/[\\:%<>"|?*]/.test(path) && ![...path].some(c => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
    && path.split('/').every(part => part.length > 0 && part !== '.' && part !== '..' && !part.endsWith('.') && !part.endsWith(' '));
}

/**
 * Download and decode the package's support files for one single-run CSharpCode dispatch. Downloads go
 * through the ArtifactPort, so the same confinedPath/realpath workspace containment and hash pinning apply.
 */
export async function prepareSupportFiles(call: CodeCall, sequence: boolean, codeLanes: readonly string[], entryBytes: number, artifacts: ArtifactPort, submit: ExecutionSubmit, routerRunId: string): Promise<Array<{ path: string; content: string }> | undefined> {
  // Errors leave tagged with the boundary they crossed; the caller's broader stage never overrides it.
  const progress: { stage: FailureStage } = { stage: 'target_validation' };
  try { return await supportFiles(call, sequence, codeLanes, entryBytes, artifacts, submit, routerRunId, progress); }
  catch (error) { throw atStage(error, progress.stage); }
}
async function supportFiles(call: CodeCall, sequence: boolean, codeLanes: readonly string[], entryBytes: number, artifacts: ArtifactPort, submit: ExecutionSubmit, routerRunId: string, progress: { stage: FailureStage }): Promise<Array<{ path: string; content: string }> | undefined> {
  const files = call.supportFiles;
  if (files === undefined) return undefined;
  if (sequence) throw new ConnectorFailure('code_package_sequence_unsupported', 'Code package support files are accepted only on a single CSharpCode run.', 'capability');
  if (call.lane !== 'CSharpCode') throw new ConnectorFailure('code_package_lane_unavailable', 'Code package support files are accepted only on the CSharpCode lane.', 'capability');
  if (!codeLanes.includes(CODE_PACKAGE_LANE)) throw new ConnectorFailure('code_package_lane_unavailable', 'The connected Router does not advertise multi-file code packages.', 'capability');
  progress.stage = 'request_build';
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_SUPPORT_FILES) throw new ConnectorFailure('code_package_invalid', `Support files must contain 1..${MAX_SUPPORT_FILES} files.`);
  const seen = new Set<string>();
  for (const file of files) {
    if (!portableSupportPath(file?.path)) throw new ConnectorFailure('code_package_invalid', 'Support file paths must be portable relative .cs paths.');
    if (seen.has(file.path.toLowerCase())) throw new ConnectorFailure('code_package_invalid', 'Support file paths must be unique.');
    seen.add(file.path.toLowerCase());
    assertContract('ArtifactRef', file.artifactRef);
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = entryBytes;
  const result: Array<{ path: string; content: string }> = [];
  for (const file of files) {
    progress.stage = 'input_download';
    const input = await artifacts.download(file.artifactRef, submit, routerRunId);
    if (extname(input.path).toLowerCase() !== '.cs') throw new ConnectorFailure('input_file_type_unsupported', 'Code package support files must be C# source artifacts.');
    progress.stage = 'code_decode';
    total += input.bytes.length;
    if (total > MAX_CODE_PAYLOAD_BYTES) throw new ConnectorFailure('router_payload_too_large', 'Code package exceeds the Router payload limit.');
    let content: string;
    try { content = decoder.decode(input.bytes); } catch (error) { const invalid = new ConnectorFailure('code_package_invalid', 'Code package support files must be UTF-8 text.'); invalid.cause = error; throw invalid; }
    if (!content.length || content.includes('\0')) throw new ConnectorFailure('code_package_invalid', 'Code package support files must be non-empty text.');
    result.push({ path: file.path, content });
  }
  return result;
}
