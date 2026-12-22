// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Artifact, Board, DesignResolvedResourceLink, DesignResourceLink, Project } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { Store, fail } from '../store.js';
import { checked } from './inputs.js';
import type { ProjectResource, WorkflowDefinition } from './model.js';
import type { DesignWorkflows } from './service.js';
import type { DesignModules } from './modules.js';

/** Pure hash decoding shared by tests and future navigation adapters; never opens URLs. */
export function readDesignResourceLink(hash: string): DesignResourceLink {
  const query = new URLSearchParams(hash.replace(/^#/, ''));
  for (const key of query.keys()) if (query.getAll(key).length !== 1) fail(400, 'resource_link_invalid', 'validation', 'Resource links must have unambiguous fields.');
  const projectId = query.get('project'), version = query.get('version');
  if (version !== null && !/^[1-9][0-9]*$/.test(version)) fail(400, 'resource_link_invalid', 'validation', 'Resource version must be an exact positive integer.');
  const value = { projectId, ...(query.has('board') ? { boardId: query.get('board') } : {}), ...(query.has('resource') ? { resourceId: query.get('resource'), resourceKind: query.get('kind') } : {}), ...(version ? { version: Number(version) } : {}), ...(query.has('path') ? { instancePath: query.get('path')!.split('/') } : {}) };
  return checked<DesignResourceLink>('DesignResourceLink', value);
}

export class DesignResourceLinks {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly workflows: DesignWorkflows, private readonly modules: DesignModules) {}

  resolve(actor: Actor, input: DesignResourceLink): DesignResolvedResourceLink {
    checked('DesignResourceLink', input);
    if (actor.kind !== 'user') fail(403, 'resource_user_required', 'auth', 'A user project session is required.');
    this.authorize(actor, input.projectId);
    if ((input.resourceKind !== undefined || input.version !== undefined) && !input.resourceId) fail(400, 'resource_link_invalid', 'validation', 'Resource link must identify one destination.');
    if (input.instancePath?.length && input.resourceKind !== 'workflow') fail(400, 'resource_link_invalid', 'validation', 'Instance paths belong to workflow destinations.');
    if (input.boardId) {
      const board = this.store.require<Board>('board', input.boardId);
      if (board.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Board is not in this project.');
    }
    if (input.resourceId === undefined) {
      const boardId = input.boardId ?? this.store.require<Project>('project', input.projectId).defaultBoardId;
      const board = this.store.require<Board>('board', boardId);
      if (board.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Board is not in this project.');
      return { projectId: input.projectId, boardId, resourceId: boardId, kind: 'board', title: board.name, draftRevision: board.revision, instancePath: [], ancestors: [] };
    }
    const base = { projectId: input.projectId, ...(input.boardId ? { boardId: input.boardId } : {}), instancePath: input.instancePath ?? [], ancestors: [] as DesignResolvedResourceLink['ancestors'] };
    const artifact = (artifactId: string, version: number): DesignResolvedResourceLink => {
      const value = this.store.require<Artifact>('artifact', `${artifactId}:${version}`);
      if (value.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Artifact is not in this project.');
      return { ...base, resourceId: artifactId, kind: 'artifact', version, title: value.name.slice(0, 160) };
    };
    const resourceId = input.resourceId;
    switch (input.resourceKind) {
      case 'workflow': {
        const view = input.version === undefined ? this.workflows.read(actor, resourceId) : undefined;
        let definition: WorkflowDefinition = view?.draft ?? this.workflows.version(actor, { workflowId: resourceId, version: input.version! });
        if (definition.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Workflow is not in this project.');
        let title = definition.title;
        for (const [index, instanceId] of base.instancePath.entries()) {
          const node = definition.nodes.find(value => value.instanceId === instanceId);
          if (!node) fail(404, 'resource_link_missing', 'validation', 'The requested workflow instance no longer exists in this version.');
          title = node.title;
          if (index < base.instancePath.length - 1) {
            if (!node.workflowRef) fail(400, 'resource_link_invalid', 'validation', 'Instance path must traverse published subworkflows.');
            const child = this.workflows.version(actor, node.workflowRef);
            if (child.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Subworkflow is not in this project.');
            base.ancestors.push({ instanceId, title: node.title, workflowRef: node.workflowRef }); definition = child;
          }
        }
        return { ...base, resourceId, kind: 'workflow', title, ...(view ? { draftRevision: view.draft.revision } : { version: input.version! }) };
      }
      case 'module': {
        const module = input.version === undefined ? this.modules.latest(actor, resourceId).version : this.modules.read(actor, { moduleId: resourceId, version: input.version });
        if (module.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Module is not in this project.');
        return { ...base, resourceId, kind: 'module', title: module.manifest.title, version: module.version };
      }
      case 'artifact': {
        const version = input.version ?? this.store.all<Artifact>('artifact').filter(value => value.projectId === input.projectId && value.artifactId === resourceId).reduce((latest, value) => Math.max(latest, value.version), 0);
        return artifact(resourceId, version);
      }
      case 'resource': {
        if (input.version !== undefined) fail(400, 'resource_link_invalid', 'validation', 'Use an exact artifact, module or workflow link for a historical version.');
        const resource = this.store.require<ProjectResource>('design_resource', resourceId);
        if (resource.projectId !== input.projectId) fail(403, 'resource_forbidden', 'auth', 'Resource is not in this project.');
        return { ...base, resourceId, kind: 'resource', title: resource.title, draftRevision: resource.revision };
      }
      default: return fail(400, 'resource_link_invalid', 'validation', 'Resource link requires its explicit kind.');
    }
  }
}
