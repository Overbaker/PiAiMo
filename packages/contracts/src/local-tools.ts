import type { LocalToolKind } from './generated/types.js';

export const LOCAL_TOOL_KINDS = ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash', 'powershell', 'mcp_list', 'mcp_call'] as const;
export const READ_ONLY_LOCAL_TOOL_KINDS = ['read', 'grep', 'find', 'ls', 'mcp_list'] as const;
// Connectors that predate advertised operations ran the Docker executor with this fixed set.
const DOCKER_ERA_LOCAL_TOOL_KINDS: readonly string[] = ['read', 'write', 'edit', 'bash', 'mcp_list', 'mcp_call'];

export const isReadOnlyLocalToolKind = (kind: string): boolean => (READ_ONLY_LOCAL_TOOL_KINDS as readonly string[]).includes(kind);

/** Operations a job may run: verified runtime capability intersected with the grant's permission. */
export function allowedLocalToolKinds(runtime: { available: boolean; operations?: readonly string[] }, readOnly: boolean): LocalToolKind[] {
  if (!runtime.available) return [];
  const operations = runtime.operations ?? DOCKER_ERA_LOCAL_TOOL_KINDS;
  return LOCAL_TOOL_KINDS.filter(kind => operations.includes(kind) && (!readOnly || isReadOnlyLocalToolKind(kind)));
}
