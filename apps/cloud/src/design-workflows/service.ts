// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, validateProgram } from '@aimo/contracts';
import type { Artifact, DesignWorkflowCopy, JsonObject } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import { Store, digest, fail, id, now } from '../store.js';
import type { WorkflowDomainEvent, WorkflowDraft, WorkflowDefinition, WorkflowRecord, WorkflowSnapshot, WorkflowValidation, WorkflowVersion, WorkflowDraftUpdate } from './model.js';
import { validateWorkflow } from './validation.js';
import { compileWorkflow } from './compile.js';
import { checked, exactRevision, recordKey, stableIdentity } from './inputs.js';
import type { DesignModules } from './modules.js';

export type { WorkflowDraftUpdate } from './model.js';

export class DesignWorkflows {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly modules?: DesignModules) {}

  private user(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user project session is required.');
    stableIdentity(projectId);
    this.authorize(actor, projectId);
  }
  private record(actor: Actor, workflowId: string): WorkflowRecord {
    stableIdentity(workflowId);
    const record = this.store.require<WorkflowRecord>('design_workflow', workflowId); this.user(actor, record.projectId); return record;
  }
  private loadVersion = (ref: { workflowId: string; version: number }): WorkflowVersion => {
    checked('DesignWorkflowVersionRef', ref);
    const value = this.store.get<WorkflowVersion>('design_workflow_version', `${ref.workflowId}:${ref.version}`);
    if (!value) fail(400, 'workflow_version_missing', 'validation', `Workflow ${ref.workflowId} version ${ref.version} is unavailable.`);
    return value;
  };
  private appendEvent(projectId: string, workflowId: string, type: WorkflowDomainEvent['type'], payload: JsonObject): WorkflowDomainEvent {
    const sequence = (this.store.get<number>('design_workflow_event_cursor', projectId) ?? 0) + 1;
    const event: WorkflowDomainEvent = { eventId: id(), projectId, sequence, type, workflowId, occurredAt: now(), payload: structuredClone(payload) };
    this.store.put('design_workflow_event_cursor', projectId, sequence); this.store.put('design_workflow_event', `${projectId}:${sequence}`, event); return event;
  }
  create(actor: Actor, projectId: string, title: string, clientRequestId?: string): { workflow: WorkflowRecord; draft: WorkflowDraft } {
    checked('DesignWorkflowCreate', { title, ...(clientRequestId !== undefined ? { clientRequestId } : {}) });
    this.user(actor, projectId);
    if (!title.trim() || title.length > 160) fail(400, 'workflow_title_invalid', 'validation', 'Workflow title must contain 1 to 160 characters.');
    return this.store.transaction(() => {
      const key = clientRequestId ? recordKey(projectId, actor.kind === 'user' ? actor.principalId : '', clientRequestId) : undefined;
      const receipt = key && this.store.get<{ workflowId: string; title: string }>('design_workflow_create', key);
      if (receipt) {
        if (receipt.title !== title) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity was already used for different content.');
        return this.read(actor, receipt.workflowId);
      }
      const workflowId = id(), timestamp = now();
      const workflow: WorkflowRecord = { workflowId, projectId, title, draftRevision: 0, publishedVersions: [], createdAt: timestamp, updatedAt: timestamp };
      const draft: WorkflowDraft = { workflowId, projectId, revision: 0, title, nodes: [], relations: [], publicPorts: [], updatedAt: timestamp };
      this.store.admit(); this.store.put('design_workflow', workflowId, workflow); this.store.put('design_workflow_draft', workflowId, draft);
      if (key) this.store.put('design_workflow_create', key, { workflowId, title });
      this.appendEvent(projectId, workflowId, 'workflow_created', { revision: 0 });
      return structuredClone({ workflow, draft });
    });
  }
  read(actor: Actor, workflowId: string): { workflow: WorkflowRecord; draft: WorkflowDraft } {
    const workflow = this.record(actor, workflowId), draft = this.store.require<WorkflowDraft>('design_workflow_draft', workflowId); return structuredClone({ workflow, draft });
  }
  list(actor: Actor, projectId: string): WorkflowRecord[] {
    this.user(actor, projectId); return structuredClone(this.store.all<WorkflowRecord>('design_workflow').filter(value => value.projectId === projectId));
  }
  events(actor: Actor, projectId: string, after = 0): WorkflowDomainEvent[] {
    this.user(actor, projectId); if (!Number.isSafeInteger(after) || after < 0) fail(400, 'workflow_event_cursor_invalid', 'validation', 'Workflow event cursor must be a nonnegative integer.');
    const current = this.store.get<number>('design_workflow_event_cursor', projectId) ?? 0;
    if (after > current) fail(409, 'workflow_event_cursor_invalid', 'conflict', 'Restore the current project snapshot before resuming events.');
    return this.store.db.prepare("SELECT data FROM records WHERE bucket = 'design_workflow_event' AND json_extract(data, '$.projectId') = ? AND json_extract(data, '$.sequence') > ? ORDER BY json_extract(data, '$.sequence') LIMIT 1000").all(projectId, after).map(row => JSON.parse(row.data as string) as WorkflowDomainEvent);
  }
  update(actor: Actor, workflowId: string, update: WorkflowDraftUpdate): WorkflowDraft {
    checked('DesignWorkflowDraftUpdate', update);
    return this.store.transaction(() => {
      const workflow = this.record(actor, workflowId);
      const current = this.store.require<WorkflowDraft>('design_workflow_draft', workflowId);
      if (current.revision !== update.expectedRevision) fail(409, 'workflow_stale', 'conflict', 'Workflow draft changed; merge or reload the current revision.');
      const candidate: WorkflowDraft = { workflowId, projectId: workflow.projectId, revision: current.revision + 1, title: update.title, nodes: structuredClone(update.nodes), relations: structuredClone(update.relations), publicPorts: structuredClone(update.publicPorts), ...((update.documentRoles ?? current.documentRoles) ? { documentRoles: structuredClone(update.documentRoles ?? current.documentRoles!) } : {}), updatedAt: now() };
      this.resolveReferences(actor, candidate, false); validateWorkflow(candidate, this.loadVersion); this.store.admit();
      const nextWorkflow: WorkflowRecord = { ...workflow, title: candidate.title, draftRevision: candidate.revision, updatedAt: candidate.updatedAt };
      this.store.put('design_workflow', workflowId, nextWorkflow); this.store.put('design_workflow_draft', workflowId, candidate); this.appendEvent(workflow.projectId, workflowId, 'workflow_updated', { revision: candidate.revision });
      return structuredClone(candidate);
    });
  }
  validate(actor: Actor, workflowId: string): WorkflowValidation {
    const { draft } = this.read(actor, workflowId);
    this.resolveReferences(actor, draft, false);
    return validateWorkflow(draft, this.loadVersion);
  }
  publish(actor: Actor, workflowId: string, expectedRevision: number): WorkflowVersion {
    exactRevision(expectedRevision);
    return this.store.transaction(() => {
      const workflow = this.record(actor, workflowId);
      const draft = this.store.require<WorkflowDraft>('design_workflow_draft', workflowId);
      if (draft.revision !== expectedRevision) fail(409, 'workflow_stale', 'conflict', 'Workflow draft changed before publication.');
      this.resolveReferences(actor, draft, true); validateWorkflow(draft, this.loadVersion);
      const contentHash = digest(this.definition(draft));
      const last = workflow.publishedVersions.at(-1);
      if (last !== undefined) {
        const previous = this.loadVersion({ workflowId, version: last });
        if (previous.sourceRevision === draft.revision && previous.contentHash === contentHash) return structuredClone(previous);
      }
      const version = (workflow.publishedVersions.at(-1) ?? 0) + 1, publishedAt = now();
      const immutable = { workflowId, projectId: workflow.projectId, version, sourceRevision: draft.revision, title: draft.title, nodes: structuredClone(draft.nodes), relations: structuredClone(draft.relations), publicPorts: structuredClone(draft.publicPorts), ...(draft.documentRoles ? { documentRoles: structuredClone(draft.documentRoles) } : {}), publishedAt };
      const value: WorkflowVersion = { ...immutable, contentHash };
      this.store.admit(); this.store.put('design_workflow_version', `${workflowId}:${version}`, value); this.store.put('design_workflow', workflowId, { ...workflow, publishedVersions: [...workflow.publishedVersions, version], updatedAt: publishedAt }); this.appendEvent(workflow.projectId, workflowId, 'workflow_published', { version, sourceRevision: draft.revision, contentHash: value.contentHash });
      return structuredClone(value);
    });
  }
  version(actor: Actor, ref: { workflowId: string; version: number }): WorkflowVersion {
    const workflow = this.record(actor, ref.workflowId), value = this.loadVersion(ref); if (value.projectId !== workflow.projectId) fail(409, 'workflow_version_invalid', 'conflict', 'Workflow version project does not match its workflow.'); return structuredClone(value);
  }
  freeze(actor: Actor, workflowId: string, expectedRevision: number, clientRequestId: string): WorkflowSnapshot {
    checked('DesignWorkflowFreeze', { expectedRevision, clientRequestId });
    const workflow = this.record(actor, workflowId);
    return this.store.transaction(() => {
      const key = recordKey(workflowId, actor.kind === 'user' ? actor.principalId : '', clientRequestId), existing = this.store.get<WorkflowSnapshot>('design_workflow_snapshot', key);
      if (existing) {
        if (existing.sourceRevision !== expectedRevision || existing.sourceVersion !== undefined) fail(409, 'workflow_request_conflict', 'conflict', 'Workflow request identity was already used for a different revision.');
        return this.replayFrozen(existing);
      }
      const draft = this.store.require<WorkflowDraft>('design_workflow_draft', workflowId);
      if (draft.revision !== expectedRevision) fail(409, 'workflow_stale', 'conflict', 'Workflow draft changed before execution was accepted.');
      this.resolveReferences(actor, draft, true); validateWorkflow(draft, this.loadVersion);
      return this.storeFrozen(key, workflow.projectId, { workflowId, projectId: workflow.projectId, sourceRevision: draft.revision, title: draft.title, nodes: structuredClone(draft.nodes), relations: structuredClone(draft.relations), publicPorts: structuredClone(draft.publicPorts), ...(draft.documentRoles ? { documentRoles: structuredClone(draft.documentRoles) } : {}) });
    });
  }
  /**
   * Freezes an already published version into the same execution snapshot shape as a draft freeze, so a
   * version-pinned workflow card runs exactly that version. References are re-verified (sources, artifacts)
   * against the current authorization; the version itself is immutable and never changes.
   */
  freezeVersion(actor: Actor, ref: { workflowId: string; version: number }, clientRequestId: string): WorkflowSnapshot {
    checked('DesignWorkflowVersionFreeze', { clientRequestId });
    const published = this.version(actor, ref);
    return this.store.transaction(() => {
      const key = recordKey(ref.workflowId, actor.kind === 'user' ? actor.principalId : '', clientRequestId), existing = this.store.get<WorkflowSnapshot>('design_workflow_snapshot', key);
      if (existing) {
        if (existing.sourceVersion !== ref.version) fail(409, 'workflow_request_conflict', 'conflict', 'Workflow request identity was already used for a different version.');
        return this.replayFrozen(existing);
      }
      const definition = structuredClone({ workflowId: published.workflowId, projectId: published.projectId, title: published.title, nodes: published.nodes, relations: published.relations, publicPorts: published.publicPorts, ...(published.documentRoles ? { documentRoles: published.documentRoles } : {}) });
      this.resolveReferences(actor, definition, true); validateWorkflow(definition, this.loadVersion);
      return this.storeFrozen(key, published.projectId, { ...definition, sourceRevision: published.sourceRevision, sourceVersion: published.version });
    });
  }
  private replayFrozen(existing: WorkflowSnapshot): WorkflowSnapshot {
    if (!this.store.get('design_workflow_compiled', existing.snapshotId)) {
      const compiled = compileWorkflow(existing, this.loadVersion);
      this.store.admit();
      this.store.put('design_workflow_compiled', existing.snapshotId, { projectId: existing.projectId, snapshotId: existing.snapshotId, snapshotHash: existing.contentHash, compiled });
    }
    return structuredClone(existing);
  }
  private storeFrozen(key: string, projectId: string, content: Omit<WorkflowSnapshot, 'snapshotId' | 'contentHash' | 'frozenAt'>): WorkflowSnapshot {
    const contentHash = digest(content);
    const snapshot: WorkflowSnapshot = { snapshotId: id(), ...content, contentHash, frozenAt: now() };
    const compiled = compileWorkflow(content, this.loadVersion);
    this.store.admit();
    this.store.put('design_workflow_compiled', snapshot.snapshotId, { projectId, snapshotId: snapshot.snapshotId, snapshotHash: snapshot.contentHash, compiled });
    this.store.put('design_workflow_snapshot', key, snapshot);
    this.appendEvent(projectId, content.workflowId, 'workflow_frozen', { snapshotId: snapshot.snapshotId, sourceRevision: content.sourceRevision, ...(content.sourceVersion !== undefined ? { sourceVersion: content.sourceVersion } : {}), contentHash });
    return structuredClone(snapshot);
  }
  static equivalent(left: WorkflowVersion | WorkflowSnapshot, right: WorkflowVersion | WorkflowSnapshot): boolean {
    return canonicalJson({ title: left.title, nodes: left.nodes, relations: left.relations, publicPorts: left.publicPorts, documentRoles: left.documentRoles ?? [] }) === canonicalJson({ title: right.title, nodes: right.nodes, relations: right.relations, publicPorts: right.publicPorts, documentRoles: right.documentRoles ?? [] });
  }

  copy(actor: Actor, workflowId: string, request: DesignWorkflowCopy): { workflow: WorkflowRecord; draft: WorkflowDraft } {
    checked('DesignWorkflowCopy', request);
    this.user(actor, request.targetProjectId);
    return this.store.transaction(() => {
      const source = this.version(actor, { workflowId, version: request.sourceVersion });
      const mapping = <T>(entries: Array<{ from: T; to: T }>): Map<string, T> => {
        const map = new Map<string, T>();
        for (const entry of entries) {
          const key = canonicalJson(entry.from);
          if (map.has(key)) fail(400, 'workflow_copy_mapping_invalid', 'validation', 'A template input must have a single destination mapping.');
          map.set(key, entry.to);
        }
        return map;
      };
      const modules = mapping(request.moduleMappings), resources = mapping(request.resourceMappings), workflows = mapping(request.workflowMappings);
      const remap = <T>(ref: T, mappings: Map<string, T>): T => {
        const mapped = mappings.get(canonicalJson(ref));
        if (mapped) return structuredClone(mapped);
        if (source.projectId !== request.targetProjectId) fail(409, 'workflow_copy_mapping_required', 'conflict', 'A cross-project template requires explicit destination resource mappings.');
        return ref;
      };
      const nodes = structuredClone(source.nodes);
      for (const node of nodes) {
        if (node.moduleRef) node.moduleRef = remap(node.moduleRef, modules);
        if (node.resourceRef) node.resourceRef = remap(node.resourceRef, resources);
        if (node.workflowRef) node.workflowRef = remap(node.workflowRef, workflows);
      }
      const created = this.create(actor, request.targetProjectId, request.title);
      this.update(actor, created.workflow.workflowId, { expectedRevision: 0, title: request.title, nodes, relations: structuredClone(source.relations), publicPorts: structuredClone(source.publicPorts), ...(source.documentRoles ? { documentRoles: structuredClone(source.documentRoles) } : {}) });
      this.store.put('design_workflow_copy_lineage', created.workflow.workflowId, { source: { workflowId: source.workflowId, version: source.version, contentHash: source.contentHash }, targetProjectId: request.targetProjectId, copiedAt: now() });
      return this.read(actor, created.workflow.workflowId);
    });
  }

  private definition(value: WorkflowDefinition): WorkflowDefinition {
    return { workflowId: value.workflowId, projectId: value.projectId, title: value.title, nodes: value.nodes, relations: value.relations, publicPorts: value.publicPorts, ...(value.documentRoles ? { documentRoles: value.documentRoles } : {}) };
  }

  private resolveReferences(actor: Actor, value: WorkflowDefinition, pin: boolean, seen = new Set<string>()): void {
    for (const node of value.nodes) {
      if (node.workflowRef) {
        const key = recordKey(node.workflowRef.workflowId, node.workflowRef.version);
        if (seen.has(key)) continue;
        seen.add(key);
        const child = this.version(actor, node.workflowRef);
        if (child.projectId !== value.projectId) fail(403, 'workflow_subworkflow_forbidden', 'auth', 'Subworkflow belongs to another project.');
        this.resolveReferences(actor, child, pin, seen);
      }
      if (node.moduleRef) {
        if (!this.modules) fail(409, 'workflow_module_unavailable', 'capability', 'Module asset service is not available.');
        const module = pin ? this.modules.verifySources(actor, node.moduleRef) : this.modules.read(actor, node.moduleRef);
        if (module.projectId !== value.projectId) fail(403, 'workflow_module_forbidden', 'auth', 'Module belongs to another project.');
        if (node.ports.length && canonicalJson(node.ports) !== canonicalJson(module.manifest.ports)) fail(400, 'workflow_module_ports_stale', 'validation', 'Module ports differ from the pinned module version.');
        node.ports = structuredClone(module.manifest.ports);
        if (module.manifest.kind === 'parameter_program') {
          const program = this.modules.parameterProgram(actor, value.projectId, module.manifest.programRef!);
          try {
            const explicit = new Set(Object.keys(node.parameters ?? {}));
            // A parameter behind a typed input port is filled by its binding or public input, not by the program
            // default; only a value the author set explicitly on the instance is a literal source for that port.
            const inputs = new Set(module.manifest.ports.filter(port => port.direction === 'input').map(port => port.portId));
            const portDefaults = Object.fromEntries(Object.entries(program.values).filter(([name]) => inputs.has(name)));
            const configured = validateProgram({ ...program, values: node.parameters ? { ...portDefaults, ...node.parameters } : program.values });
            node.parameters = Object.fromEntries(Object.entries(structuredClone(configured.values)).filter(([name]) => !inputs.has(name) || explicit.has(name)));
          } catch (error) {
            fail(400, 'workflow_parameters_invalid', 'validation', `${node.instanceId}: ${error instanceof Error ? error.message : 'Invalid instance parameters.'}`);
          }
        }
      }
      if (node.resourceRef) {
        const ref = node.resourceRef;
        const artifact = ref.version === undefined
          ? this.store.all<Artifact>('artifact').filter(item => item.artifactId === ref.resourceId && item.projectId === value.projectId).sort((a, b) => b.version - a.version)[0]
          : this.store.get<Artifact>('artifact', `${ref.resourceId}:${ref.version}`);
        if (!artifact || artifact.projectId !== value.projectId) fail(403, 'workflow_resource_forbidden', 'auth', 'Input does not resolve to an authorized project artifact.');
        this.user(actor, artifact.projectId);
        if (pin) {
          if (artifact.availability !== 'available') fail(409, 'workflow_resource_unavailable', 'conflict', 'Workflow input is not available.');
          if (!this.modules) fail(409, 'workflow_resource_unavailable', 'capability', 'Artifact validation service is not available.');
          this.modules.verifyArtifact(actor, value.projectId, { artifactId: artifact.artifactId, version: artifact.version });
          ref.version = artifact.version;
        }
      }
    }
  }
}
