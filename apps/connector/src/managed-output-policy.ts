// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ManagedOutput, OperationOrCode, TargetAddress } from '@aimo/contracts/executor';

// Keep the Cloud and Connector copies identical; managed-output-policy.test.ts enforces parity.
/**
 * Exact catalog contracts for newly allocated native output files.
 *
 * `path` says when a call writes a managed output: `required` — always (it must carry Path=aimo-managed-output and a
 * managedOutput); `optional` — only when it names a Path (host-integration 9.4 merged save: omitted/empty Path saves in
 * place, any other Path must be the managed output); `none` — never (the pre-9.4 in-place `save_document` /
 * `gh_save_document@1.0.0`, which have no Path at all). Every governed name lists every version the Connector admits, so
 * an unknown version of a governed name stays hidden (file-policy `unsupportedFileOperation`).
 */
export const policies = [
  // AiMo.Rhino/Operations/DocumentLifecycleOperations.cs / AiMo.Grasshopper/Operations/GhDocumentLifecycleOperations.cs (9.4).
  { name: 'save_document', version: '1.1.0', scope: 'RhinoDocument', targetKind: 'Rhino', suffix: '.3dm', path: 'optional', effect: 'save_as' },
  { name: 'gh_save_document', version: '1.1.0', scope: 'GhDocument', targetKind: 'Grasshopper', suffix: '.gh', path: 'optional', effect: 'save_as' },
  // Plugins installed before 9.4: separate save-as operations and a path-less in-place save.
  { name: 'save_document_as', version: '1.0.0', scope: 'RhinoDocument', targetKind: 'Rhino', suffix: '.3dm', path: 'required', effect: 'save_as' },
  { name: 'gh_save_document_as', version: '1.0.0', scope: 'GhDocument', targetKind: 'Grasshopper', suffix: '.gh', path: 'required', effect: 'save_as' },
  { name: 'save_document', version: '1.0.0', scope: 'RhinoDocument', targetKind: 'Rhino', suffix: '.3dm', path: 'none', effect: 'save_as' },
  { name: 'gh_save_document', version: '1.0.0', scope: 'GhDocument', targetKind: 'Grasshopper', suffix: '.gh', path: 'none', effect: 'save_as' },
  { name: 'gh_export_snapshot', version: '1.0.0', scope: 'GhDocument', targetKind: 'Grasshopper', suffix: '.gh', path: 'required', effect: 'snapshot_export' },
  // AiMo.Rhino/Operations/DocumentLifecycleOperations.cs: read-only copy; never repoints the open document.
  { name: 'export_snapshot', version: '1.0.0', scope: 'RhinoDocument', targetKind: 'Rhino', suffix: '.3dm', path: 'required', effect: 'snapshot_export' },
] as const;
export type ManagedOutputPolicy = (typeof policies)[number];

export function managedOutputName(name: string): boolean { return policies.some(policy => policy.name === name); }
export function managedOutputPolicy(source: string, name: string, version: string, scope: string): ManagedOutputPolicy | undefined {
  return source === 'host' ? policies.find(policy => policy.name === name && policy.version === version && policy.scope === scope) : undefined;
}
/** Whether this call, with these parameters, writes a managed output. */
export function writesManagedOutput(policy: ManagedOutputPolicy | undefined, parameters: unknown): boolean {
  if (!policy || policy.path === 'none') return false;
  if (policy.path === 'required') return true;
  const path = parameters && typeof parameters === 'object' ? (parameters as Record<string, unknown>).Path : undefined;
  return typeof path === 'string' && path.length > 0;
}
/** A sequence step may not write a managed output; an unknown version of a governed name is treated as one that does. */
export function managedOutputStep(name: string, version: string, parameters: unknown): boolean {
  if (!managedOutputName(name)) return false;
  const policy = policies.find(candidate => candidate.name === name && candidate.version === version);
  return !policy || writesManagedOutput(policy, parameters);
}

/** Admission before schema checks/allocation: no device path or native output hidden in a sequence. */
export function managedOutputError(call: OperationOrCode, target: TargetAddress, output?: ManagedOutput): { code: string; message: string } | undefined {
  const forbidden = { code: 'managed_output_path_forbidden', message: 'A managed output requires a single supported document operation with Path=aimo-managed-output; native output must be a separate managed execution.' };
  if (call.kind !== 'operation') {
    return output || call.kind === 'sequence' && call.steps.some(step => step.kind === 'operation' &&
      (managedOutputStep(step.name, step.version, step.parameters) || managedOutputName(step.name) && step.parameters.Path !== undefined && step.parameters.Path !== '')) ? forbidden : undefined;
  }
  if (!managedOutputName(call.name)) return output ? call.name === 'capture_viewport'
    ? { ...forbidden, message: 'capture_viewport returns its image as an artifact. Omit managedOutput and Path; call capture_viewport with only its capture parameters, then read the artifact readPath from the execution receipt.' }
    : forbidden : undefined;
  if (!policies.some(policy => policy.name === call.name && policy.version === call.version)) {
    return { code: 'managed_output_unsupported_version', message: 'This operation version has no managed output binding contract.' };
  }
  const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
  const policy = managedOutputPolicy(target.kind === 'router_local' ? 'router' : 'host', call.name, call.version, metadata?.scope ?? '');
  if (!policy || metadata?.targetKind !== policy.targetKind) return forbidden;
  const path = call.parameters.Path;
  if (policy.path === 'none') return output || path !== undefined && path !== '' ? forbidden : undefined;
  if (policy.path === 'optional' && (path === undefined || path === '')) return output ? forbidden : undefined;
  if (!output) return { code: 'managed_output_missing', message: 'This document export/save-as requires a managed output binding (managedOutput.name).' };
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.(?:gh|3dm)$/.test(output.name) || !output.name.endsWith(policy.suffix)) {
    return { code: 'managed_output_name_invalid', message: `The managed output name must be a simple filename ending ${policy.suffix}.` };
  }
  return path === 'aimo-managed-output' ? undefined : forbidden;
}
