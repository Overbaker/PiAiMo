// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { managedOutputName, managedOutputPolicy } from './managed-output-policy.js';
/** Audited bindings into existing file INPUT parameters. Managed GH output uses the separate execution output binding. */
export interface FileInputPolicy {
  source: 'router' | 'host'; name: string; version: string; scope: string;
  pointer: string; required: boolean; extensions: readonly string[];
  /** Only a device path this Connector's own hosts reported as a saved document; never an uploaded artifact. */
  devicePathOnly?: boolean;
}

export const fileInputPolicies: readonly FileInputPolicy[] = [
  // AiMo.GhArchive/GhArchiveOperations.cs ReadGhFileParameters / Register.
  { source: 'router', name: 'gh_read_gh_file', version: '1.0.0', scope: 'Host', pointer: '/FilePath', required: true, extensions: ['.gh', '.ghx'] },
  // AiMo.Grasshopper/Operations/GhDocumentLifecycleOperations.cs OpenParameters / Register.
  { source: 'host', name: 'gh_open_document', version: '1.0.0', scope: 'GhDocument', pointer: '/Path', required: true, extensions: ['.gh', '.ghx'] },
  // AiMo.Grasshopper/Operations/GhExactDefinitionOperations.cs (hash-pinned exact open of a module version).
  // AiMo.Grasshopper/Operations/GhHostDocumentOperations.cs (Host-scope open for a Grasshopper with no open definition).
  { source: 'host', name: 'gh_open_document_path', version: '1.0.0', scope: 'Host', pointer: '/Path', required: true, extensions: ['.gh', '.ghx'], devicePathOnly: true },
  { source: 'host', name: 'gh_open_exact_definition', version: '1.0.0', scope: 'Host', pointer: '/Path', required: true, extensions: ['.gh', '.ghx'] },
  // AiMo.Rhino/Operations/DocumentLifecycleOperations.cs OpenParameters / NewParameters / Register.
  { source: 'host', name: 'open_document', version: '1.0.0', scope: 'RhinoDocument', pointer: '/Path', required: true, extensions: ['.3dm'] },
  { source: 'host', name: 'new_document', version: '1.0.0', scope: 'RhinoDocument', pointer: '/TemplatePath', required: false, extensions: ['.3dm'] },
];

export function matchingFilePolicies(source: string, name: string, version: string, scope: string): readonly FileInputPolicy[] {
  return fileInputPolicies.filter(policy => policy.source === source && policy.name === name && policy.version === version && policy.scope === scope);
}

export function unsupportedFileOperation(source: string, name: string, version: string, scope: string): string | null {
  if (name === 'gh_scan_gh_folder') return 'Connector cannot bind directory inputs; gh_scan_gh_folder is not exposed remotely.';
  if (managedOutputName(name) && !managedOutputPolicy(source, name, version, scope)) return 'Connector has no managed output-path binding contract; save-as paths are not exposed remotely.';
  if (fileInputPolicies.some(policy => policy.name === name) && matchingFilePolicies(source, name, version, scope).length === 0) return 'Connector has no verified file-input policy for this exact operation source, version, and scope.';
  return null;
}
