// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasFlowView, DesignCanvasState } from './controller.js';
import { canvasResourceUrl } from './location.js';

export interface WorkflowSearchRoot { workflowId: string; version?: number; title: string; areaId?: string; placementId?: string }
export interface WorkflowSearchMatch { root: WorkflowSearchRoot; instancePath: string[]; title: string; breadcrumbs: string[] }
export interface WorkflowSearchResult { matches: WorkflowSearchMatch[]; incomplete: boolean }

type WalkOptions = { signal?: AbortSignal; maxDefinitions?: number; maxInstances?: number; maxResults?: number };
type WorkflowNode = CanvasFlowView['draft']['nodes'][number];

/** Search definitions once, but retain every instance path in the results. */
export async function searchWorkflowHierarchy(
  roots: WorkflowSearchRoot[], query: string,
  read: (id: string, version?: number) => Promise<CanvasFlowView>,
  options: WalkOptions = {},
): Promise<WorkflowSearchResult> {
  const text = query.trim().toLocaleLowerCase();
  if (!text) return { matches: [], incomplete: false };
  const result = await walkWorkflowHierarchy(roots, node => node.title.toLocaleLowerCase().includes(text), read, options);
  return { matches: result.matches.map(({ node: _node, ...match }) => match), incomplete: result.incomplete };
}

export interface ModulePin extends WorkflowSearchMatch { pinnedVersion: number }
/**
 * Steps anywhere under the project's workflows that pin an older version of one module, each with
 * its instance path. Client-side and bounded like the search; there is no reverse-reference query.
 */
export async function findOlderModulePins(
  roots: WorkflowSearchRoot[], moduleId: string, latest: number,
  read: (id: string, version?: number) => Promise<CanvasFlowView>,
  options: WalkOptions = {},
): Promise<{ pins: ModulePin[]; incomplete: boolean }> {
  const result = await walkWorkflowHierarchy(roots, node => node.moduleRef?.moduleId === moduleId && node.moduleRef.version < latest, read, options);
  return { pins: result.matches.map(({ node, ...match }) => ({ ...match, pinnedVersion: node.moduleRef!.version })), incomplete: result.incomplete };
}

/** Every workflow placed on a project canvas area, then the project's unplaced workflows. */
export function projectWorkflowRoots(state: Pick<DesignCanvasState, 'areas' | 'workflows'>): WorkflowSearchRoot[] {
  const roots: WorkflowSearchRoot[] = state.areas.flatMap(candidate => candidate.placements.flatMap(placement => placement.resourceRef.kind === 'workflow' ? [{ workflowId: placement.resourceRef.resourceId, version: placement.resourceRef.version, title: `${candidate.title} › ${state.workflows.find(value => value.workflowId === placement.resourceRef.resourceId)?.title ?? placement.resourceRef.resourceId}`, areaId: candidate.areaId, placementId: placement.placementId }] : []));
  for (const workflow of state.workflows) if (!roots.some(root => root.workflowId === workflow.workflowId)) roots.push({ workflowId: workflow.workflowId, title: workflow.title });
  return roots;
}

/** Canonical deep link to one step instance under a project workflow. */
export function workflowMatchUrl(href: string, place: { projectId: string; boardId: string }, match: WorkflowSearchMatch): string {
  const url = new URL(canvasResourceUrl(href, { projectId: place.projectId, boardId: place.boardId, resourceKind: 'workflow', resourceId: match.root.workflowId, ...(match.root.version !== undefined ? { version: match.root.version } : {}), instancePath: match.instancePath }));
  url.searchParams.delete('canvasEnter'); url.searchParams.delete('canvasPlacement'); url.searchParams.delete('canvasRoot');
  if (match.root.placementId) url.searchParams.set('canvasRoot', match.root.placementId);
  return url.href;
}

async function walkWorkflowHierarchy(
  roots: WorkflowSearchRoot[], test: (node: WorkflowNode) => boolean,
  read: (id: string, version?: number) => Promise<CanvasFlowView>,
  options: WalkOptions,
): Promise<{ matches: Array<WorkflowSearchMatch & { node: WorkflowNode }>; incomplete: boolean }> {
  const matches: Array<WorkflowSearchMatch & { node: WorkflowNode }> = []; let incomplete = false, visited = 0;
  const definitions = new Map<string, CanvasFlowView>();
  const failed = new Set<string>();
  const queue = roots.map(root => ({ root, id: root.workflowId, version: root.version, path: [] as string[], breadcrumbs: [root.title], ancestors: [] as string[] }));
  const maxDefinitions = Math.max(1, options.maxDefinitions ?? 100), maxInstances = Math.max(1, options.maxInstances ?? 2000), maxResults = Math.max(1, options.maxResults ?? 200);
  while (queue.length) {
    options.signal?.throwIfAborted();
    const current = queue.shift()!, key = JSON.stringify([current.id, current.version]);
    if (current.ancestors.includes(key) || current.path.length >= 16) { incomplete = true; continue; }
    let view = definitions.get(key);
    if (!view) {
      if (failed.has(key) || definitions.size + failed.size >= maxDefinitions) { incomplete = true; continue; }
      try { view = await read(current.id, current.version); }
      catch (error) { options.signal?.throwIfAborted(); failed.add(key); incomplete = true; continue; }
      options.signal?.throwIfAborted(); definitions.set(key, view);
    }
    for (const node of view.draft.nodes) {
      if (++visited > maxInstances) return { matches, incomplete: true };
      const path = [...current.path, node.instanceId];
      if (test(node)) {
        if (matches.length >= maxResults) return { matches, incomplete: true };
        matches.push({ root: current.root, instancePath: path, title: node.title, breadcrumbs: current.breadcrumbs, node });
      }
      if (node.workflowRef) queue.push({ root: current.root, id: node.workflowRef.workflowId, version: node.workflowRef.version, path, breadcrumbs: [...current.breadcrumbs, node.title], ancestors: [...current.ancestors, key] });
    }
  }
  return { matches, incomplete };
}
