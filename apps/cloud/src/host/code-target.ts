// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecuteInput } from '@aimo/host-api';
import type { ResolvedHostTarget } from './admission-service.js';

export function codeTargetError(call: Extract<ExecuteInput['call'], { kind: 'code' }>, resolved: ResolvedHostTarget): string | undefined {
  if (!['CSharpCode', 'GhCode'].includes(call.lane) || !resolved.catalog.codeLanes.includes(call.lane as 'CSharpCode' | 'GhCode')) return 'The code lane is not installed.';
  if (call.supportFiles?.length && (!resolved.catalog.codeLanes.includes('CSharpCodePackage') || call.lane !== 'CSharpCode' || new Set(call.supportFiles.map(file => file.path)).size !== call.supportFiles.length || call.supportFiles.some(file => !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.cs$/.test(file.path) || file.path.split('/').some(part => part === '..')))) return 'The code package lane or source paths are invalid.';
  const metadata = resolved.target.kind === 'host_handle' ? resolved.target.metadata : resolved.target.kind === 'host_selector' ? resolved.target : undefined;
  if (call.lane === 'GhCode' && (metadata?.targetKind !== 'Grasshopper' || metadata.scope !== 'GhComponent')) return 'GhCode requires an explicit Grasshopper component target.';
  if (call.lane === 'CSharpCode' && (metadata?.targetKind !== 'Rhino' || metadata.scope !== 'RhinoDocument')) return 'CSharpCode requires an explicit Rhino document target.';
  return undefined;
}
