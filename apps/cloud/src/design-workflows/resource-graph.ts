// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionRecord } from '../records.js';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { attachDecisionPreviews, loadDecisionPreviews } from '../decisions/previews.js';
import type { Artifact, ArtifactRef, DesignFileLocation, DesignFileVersion, DesignGraphRelationUpdate, DesignLiveDocumentIdentity, DesignRelationContext, DesignRelationPurposeGateResult, DesignRelationPurposeSuggestion, DesignRelationPurposeSuggestionRequest, DesignResourceCopy, DesignResourceMutation, RunIntent } from '@aimo/contracts';
import { canonicalJson } from '@aimo/contracts';
import type { RunRecord } from '../records.js';
import { Store, CloudError, fail, id, now } from '../store.js';
import type { ProjectGraphRelation, ProjectResource, WorkflowVersion } from './model.js';
import { checked, exactRevision, recordKey, stableIdentity } from './inputs.js';
import { buildRelationContext, digestId, isIntentLink, LINK_PURPOSES, linkPurposeState, projectIntentStaleness, resourceContentVersion, type DecisionOverrideRecord, type LinkPurposeSuggestionRecord } from './intent-links.js';
import { consultGate, onceGate, type DecisionPort } from '../subagents/decision-gates.js';
import { fileSourceAvailability } from './run-status.js';
import { associateWorkingCopy, documentVersions, initializeDocumentLineage, observedDocument, projectDocumentStatus, sameDocument, unfinishedDocumentRun } from './document-lineage.js';

/** Authenticated host facts for canonical file/document identities. Both methods throw when the device is not the user's for this project. */
export interface DesignHostObservations {
  deviceOnline(actor: Actor, projectId: string, deviceId: string): boolean;
  /** `filePath` is the host-reported path of a saved document (design-workflow 8.4, path source option 1). */
  document(actor: Actor, projectId: string, identity: DesignLiveDocumentIdentity): { observed: boolean; generation?: number; filePath?: string };
}
/** `fromDocument` (kind file only) takes the saved path of an observed document from current device discovery. */
export interface DesignResourceIdentity { location?: DesignFileLocation; observedVersion?: DesignFileVersion; liveDocument?: DesignLiveDocumentIdentity; fromDocument?: DesignLiveDocumentIdentity; runId?: string }
/** Bytes actually read for a file resource while executing a run. */
export interface DesignFileRead { runId: string; resourceId: string; read: DesignFileVersion; prior?: DesignFileVersion; changed: boolean; recordedAt: string }

const absolutePath = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]|\/)/;

export class DesignResourceGraph {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly artifacts?: Artifacts, private readonly hosts?: DesignHostObservations, private readonly decide?: DecisionPort) {}
  private user(actor: Actor, projectId: string): void { if (actor.kind !== 'user') fail(403, 'resource_user_required', 'auth', 'A user project session is required.'); stableIdentity(projectId); this.authorize(actor, projectId); }
  private resource(projectId: string, resourceId: string): ProjectResource {
    const value = this.store.require<ProjectResource>('design_resource', resourceId); if (value.projectId !== projectId) fail(403, 'resource_forbidden', 'auth', 'Resource does not belong to the authorized project.'); return value;
  }
  create(actor: Actor, projectId: string, kind: ProjectResource['kind'], title: string, requestedId?: string, artifactRef?: ArtifactRef, identity: DesignResourceIdentity = {}): ProjectResource {
    checked('DesignResourceCreate', { kind, title, ...(requestedId ? { resourceId: requestedId } : {}), ...(artifactRef ? { artifactRef } : {}), ...identity });
    this.user(actor, projectId); if (!title.trim() || title.length > 160) fail(400, 'resource_title_invalid', 'validation', 'Resource title must contain 1 to 160 characters.');
    const canonical = this.canonicalIdentity(actor, projectId, kind, artifactRef, identity);
    if (canonical) {
      // Documents, tasks and file locations map to one resource per project; replays and extra placements share it.
      if (requestedId && requestedId !== canonical.resourceId) fail(400, 'resource_identity_conflict', 'validation', 'This resource kind uses its canonical identity.');
      return this.store.transaction(() => {
        const existing = this.store.get<ProjectResource>('design_resource', canonical.resourceId);
        if (existing && kind === 'file' && identity.fromDocument && !sameDocument(existing.liveDocument, identity.fromDocument)) {
          const currentObserved = existing.liveDocument && (observedDocument(this.store, existing.liveDocument) || this.requireHosts().document(actor, projectId, existing.liveDocument).observed);
          if (!currentObserved && !unfinishedDocumentRun(this.store, existing)) return this.attachWorkingCopy(actor, projectId, existing.resourceId, identity.fromDocument);
        }
        if (existing) return structuredClone(existing);
        const timestamp = now(), value: ProjectResource = { resourceId: canonical.resourceId, projectId, kind, title: title.trim(), revision: 0, ...canonical.fields, createdAt: timestamp, updatedAt: timestamp };
        this.store.admit(); this.store.put('design_resource', value.resourceId, value); initializeDocumentLineage(this.store, value); return structuredClone(value);
      });
    }
    const resourceId = requestedId ?? id();
    if (this.store.get('design_resource', resourceId)) fail(409, 'resource_exists', 'conflict', 'Resource identity already exists.');
    if (artifactRef) {
      if (!this.artifacts) fail(503, 'resource_content_unavailable', 'capability', 'Artifact-backed resources are not configured.');
      if (this.artifacts.authorize(actor, artifactRef).projectId !== projectId) fail(403, 'resource_content_forbidden', 'auth', 'Resource content belongs to another project.');
    }
    const timestamp = now(), value: ProjectResource = { resourceId, projectId, kind, title: title.trim(), revision: 0, ...(artifactRef ? { artifactRef } : {}), createdAt: timestamp, updatedAt: timestamp };
    this.store.transaction(() => { this.store.admit(); this.store.put('design_resource', resourceId, value); }); return structuredClone(value);
  }
  /** Explicit canvas/recovery selection; it cannot displace a still-observed working copy. */
  attachWorkingCopy(actor: Actor, projectId: string, resourceId: string, target: DesignLiveDocumentIdentity): ProjectResource {
    this.user(actor, projectId); checked('DesignLiveDocumentIdentity', target);
    const resource = this.resource(projectId, resourceId), location = this.documentLocation(actor, projectId, target);
    if (resource.kind !== 'file' || !resource.location || !('deviceId' in resource.location) || !('deviceId' in location)
      || resource.location.deviceId !== location.deviceId || resource.location.path !== location.path) fail(409, 'resource_identity_conflict', 'conflict', 'The selected document must have this resource’s device and path.');
    if (resource.liveDocument && (observedDocument(this.store, resource.liveDocument) || this.requireHosts().document(actor, projectId, resource.liveDocument).observed)) return structuredClone(resource);
    return structuredClone(associateWorkingCopy(this.store, resource, target));
  }
  listDocumentVersions(actor: Actor, resourceId: string, cursor?: string): import('@aimo/contracts').DesignDocumentVersionPage {
    const resource = this.store.require<ProjectResource>('design_resource', resourceId);
    this.user(actor, resource.projectId);
    if (resource.kind !== 'file' || !resource.location || !('deviceId' in resource.location)) fail(404, 'document_not_found', 'validation', 'This resource is not a tracked device file.');
    return documentVersions(this.store, resourceId, cursor);
  }
  private canonicalIdentity(actor: Actor, projectId: string, kind: ProjectResource['kind'], artifactRef: ArtifactRef | undefined, identity: DesignResourceIdentity): { resourceId: string; fields: Partial<ProjectResource> } | undefined {
    const { observedVersion, liveDocument, fromDocument, runId } = identity;
    if (fromDocument && (kind !== 'file' || identity.location || observedVersion)) fail(400, 'resource_identity_invalid', 'validation', 'A path reference from a document names only that document.');
    const location = fromDocument ? this.documentLocation(actor, projectId, fromDocument) : identity.location;
    if (location && kind !== 'file' || liveDocument && kind !== 'live_document' || runId && kind !== 'task' || observedVersion && !(location && 'deviceId' in location))
      fail(400, 'resource_identity_invalid', 'validation', 'Identity fields do not match the resource kind.');
    if ((kind === 'file' || kind === 'live_document' || kind === 'task') && artifactRef && !(location && 'upload' in location && canonicalJson(location.upload) === canonicalJson(artifactRef)))
      fail(400, 'resource_identity_invalid', 'validation', 'Content of this resource kind is identified by its location, document or task.');
    if (kind === 'file') {
      if (!location) return fail(400, 'resource_identity_required', 'validation', 'A file resource needs a device path or cloud upload location.');
      if ('upload' in location) {
        const artifact = this.contentArtifact(actor, projectId, location.upload);
        return { resourceId: digestId('file:', projectId, 'upload', artifact.artifactId, artifact.version), fields: { location, artifactRef: location.upload, observedVersion: { size: artifact.size, mtime: artifact.createdAt, sha256: artifact.contentHash }, observedEvidence: 'upload', observedAt: now() } };
      }
      // A saved path only: an unsaved live document has no file and is linked as a live document instead.
      if (!absolutePath.test(location.path) || location.path.includes('\0') || /[\\/]$/.test(location.path)) fail(400, 'resource_path_invalid', 'validation', 'A device file resource needs an absolute saved file path.');
      this.requireHosts().deviceOnline(actor, projectId, location.deviceId);
      // One identity per device path, however it was named; `fromDocument` also records which open document it came from.
      return { resourceId: digestId('file:', projectId, 'device', location.deviceId, location.path), fields: { location, ...(fromDocument ? { liveDocument: structuredClone(fromDocument) } : {}), ...(observedVersion ? { observedVersion, observedEvidence: 'declared' as const, observedAt: now() } : {}) } };
    }
    if (kind === 'live_document') {
      if (!liveDocument) return fail(400, 'resource_identity_required', 'validation', 'A live document needs its device, host instance and document identity.');
      const observed = this.requireHosts().document(actor, projectId, liveDocument);
      if (!observed.observed) fail(409, 'target_not_observed', 'conflict', 'Select a document from current authenticated device discovery.');
      return { resourceId: digestId('live:', projectId, liveDocument.deviceId, liveDocument.hostInstanceId, liveDocument.targetKind, liveDocument.documentId), fields: { liveDocument, ...(observed.generation !== undefined ? { documentGeneration: observed.generation } : {}) } };
    }
    if (kind === 'task') {
      const run = runId ? this.store.get<RunRecord>('run', runId) : undefined;
      if (!run || run.projectId !== projectId) fail(403, 'resource_forbidden', 'auth', 'Task does not belong to the authorized project.');
      return { resourceId: digestId('task:', projectId, runId!), fields: { runId } };
    }
    return undefined;
  }
  /**
   * Design-workflow 8.4 path source option 1: the path comes from the host's own discovery report of a saved
   * document on an online device, never from the client. Unsaved documents stay live-document references.
   */
  private documentLocation(actor: Actor, projectId: string, document: DesignLiveDocumentIdentity): DesignFileLocation {
    const observed = this.requireHosts().document(actor, projectId, document);
    if (!observed.observed) fail(409, 'target_not_observed', 'conflict', 'Select a document from current authenticated device discovery.');
    if (!observed.filePath) fail(409, 'document_path_unavailable', 'conflict', 'This document is not saved to disk, or its host does not report file paths yet. Save it (or update AiMo on that device), then try again; until then link it as a live document.');
    if (!(document.targetKind === 'Rhino' ? /\.3dm$/i : /\.(?:gh|ghx)$/i).test(observed.filePath)) fail(409, 'document_path_incompatible', 'conflict', 'The reported document path does not match its host file type.');
    return { deviceId: document.deviceId, path: observed.filePath };
  }
  private requireHosts(): DesignHostObservations {
    return this.hosts ?? fail(503, 'resource_host_unavailable', 'capability', 'Device observations are not configured.');
  }
  private contentArtifact(actor: Actor, projectId: string, ref: ArtifactRef): Artifact {
    if (!this.artifacts) fail(503, 'resource_content_unavailable', 'capability', 'Artifact-backed resources are not configured.');
    const artifact = this.artifacts.authorize(actor, ref);
    if (artifact.projectId !== projectId) fail(403, 'resource_content_forbidden', 'auth', 'Resource content belongs to another project.');
    return artifact;
  }
  private canRead(actor: Actor, projectId: string, ref: ArtifactRef): boolean {
    try { return this.contentArtifact(actor, projectId, ref).availability === 'available'; }
    catch (error) { if (error instanceof CloudError) return false; throw error; }
  }
  /** Current content version per resource; see resourceContentVersion. */
  private versions(projectId: string, resources: ProjectResource[]): (resourceId: string) => string | undefined {
    const latest = new Map<string, Artifact>();
    for (const artifact of this.artifacts?.list(projectId) ?? []) if (artifact.availability === 'available' && (latest.get(artifact.artifactId)?.version ?? 0) < artifact.version) latest.set(artifact.artifactId, artifact);
    const byId = new Map(resources.map(resource => [resource.resourceId, resource])), cache = new Map<string, string | undefined>();
    const sources = { latestArtifact: (artifactId: string) => latest.get(artifactId), run: (runId: string) => this.store.get<RunRecord>('run', runId) };
    return resourceId => {
      if (!cache.has(resourceId)) { const resource = byId.get(resourceId); cache.set(resourceId, resource ? resourceContentVersion(resource, sources) : undefined); }
      return cache.get(resourceId);
    };
  }
  /** Reads current device facts; newer document generations are persisted as the next content version. */
  /** `fileReasons`, when given, receives each device-path file's availability reason codes. */
  private observeHosts(actor: Actor, projectId: string, resources: ProjectResource[], fileReasons?: Map<string, string[]>): Map<string, ProjectResource['availability']> {
    const availability = new Map<string, ProjectResource['availability']>(), online = new Map<string, boolean>(), advanced: ProjectResource[] = [];
    if (!this.hosts) return availability;
    const safely = <T>(read: () => T, fallback: T): T => { try { return read(); } catch (error) { if (error instanceof CloudError) return fallback; throw error; } };
    const deviceOnline = (deviceId: string) => { if (!online.has(deviceId)) online.set(deviceId, safely(() => this.hosts!.deviceOnline(actor, projectId, deviceId), false)); return online.get(deviceId)!; };
    for (const resource of resources) {
      // A device path is a reference: reachable while its device is online, never an archived or rerun source (see fileSourceAvailability).
      if (resource.kind === 'file' && resource.location && 'deviceId' in resource.location) {
        const source = fileSourceAvailability(resource.location, resource.observedVersion, deviceOnline(resource.location.deviceId));
        availability.set(resource.resourceId, source.reasons.includes('source_device_offline') ? 'unavailable' : 'available');
        fileReasons?.set(resource.resourceId, source.reasons);
        resource.documentStatus = projectDocumentStatus(this.store, resource, deviceOnline(resource.location.deviceId));
      }
      if (resource.kind !== 'live_document' || !resource.liveDocument) continue;
      const identity = resource.liveDocument;
      resource.documentStatus = projectDocumentStatus(this.store, resource, deviceOnline(identity.deviceId));
      const observed = deviceOnline(identity.deviceId) ? safely(() => this.hosts!.document(actor, projectId, identity), { observed: false }) : { observed: false };
      availability.set(resource.resourceId, observed.observed ? 'available' : 'unavailable');
      if (observed.observed && observed.generation !== undefined && observed.generation > (resource.documentGeneration ?? -1)) advanced.push({ ...resource, documentGeneration: observed.generation, updatedAt: now() });
    }
    if (advanced.length) this.store.transaction(() => {
      this.store.admit();
      for (const resource of advanced) this.store.put('design_resource', resource.resourceId, resource);
    });
    for (const resource of advanced) Object.assign(resources.find(value => value.resourceId === resource.resourceId)!, resource);
    return availability;
  }
  list(actor: Actor, projectId: string): { resources: ProjectResource[]; relations: ProjectGraphRelation[] } {
    this.user(actor, projectId);
    const resources = this.store.all<ProjectResource>('design_resource').filter(value => value.projectId === projectId);
    this.projectResourceProvenance(actor, projectId, resources);
    const fileReasons = new Map<string, string[]>(), availability = this.observeHosts(actor, projectId, resources, fileReasons), version = this.versions(projectId, resources);
    // Uploaded files are archived bytes: available exactly while their artifact is readable.
    for (const resource of resources) if (resource.kind === 'file' && resource.location && 'upload' in resource.location) {
      const source = fileSourceAvailability(resource.location, resource.observedVersion, false, undefined, this.canRead(actor, projectId, resource.location.upload));
      availability.set(resource.resourceId, source.runnable ? 'available' : 'unavailable');
      fileReasons.set(resource.resourceId, source.reasons);
    }
    const relations = projectIntentStaleness(this.store.all<ProjectGraphRelation>('design_graph_relation').filter(value => value.projectId === projectId), version);
    return structuredClone({
      resources: resources.map(resource => {
        const contentVersion = version(resource.resourceId), state = availability.get(resource.resourceId), reasons = fileReasons.get(resource.resourceId);
        // File resources carry the server's own reason codes, so the page never re-derives them.
        return { ...resource, ...(contentVersion ? { contentVersion } : {}), ...(state ? { availability: state } : {}), ...(reasons ? { availabilityReasons: reasons.slice(0, 16) } : {}) };
      }),
      relations,
    });
  }
  /**
   * Relation context for a task submission, computed from the server's authorized
   * snapshot. Explicit input cards must be accessible; artifact inputs add their cards.
   */
  relationContext(actor: Actor, projectId: string, input: Pick<RunIntent, 'inputResourceIds' | 'inputArtifactRefs' | 'selectionRefs'>): DesignRelationContext {
    this.user(actor, projectId);
    const all = this.store.all<ProjectResource>('design_resource').filter(value => value.projectId === projectId);
    this.observeHosts(actor, projectId, all);
    const accessible = new Map<string, ProjectResource>();
    for (const resource of all) {
      if (resource.trashedAt || resource.artifactRef && !this.canRead(actor, projectId, resource.artifactRef)) continue;
      if (resource.kind === 'task' && resource.runId && this.store.get<RunRecord>('run', resource.runId)?.projectId !== projectId) continue;
      accessible.set(resource.resourceId, resource);
    }
    for (const resourceId of input.inputResourceIds ?? []) {
      const resource = this.store.get<ProjectResource>('design_resource', resourceId);
      if (resource?.projectId === projectId && resource.trashedAt) fail(409, 'resource_trashed', 'conflict', 'Restore trashed input cards before submitting.');
      if (!accessible.has(resourceId)) fail(403, 'resource_forbidden', 'auth', 'A task input card is not an accessible project resource.');
    }
    const key = (ref: ArtifactRef) => `${ref.artifactId}@${ref.version}`;
    const refs = new Set([...(input.inputArtifactRefs ?? []), ...(input.selectionRefs ?? []).map(selection => selection.artifactRef)].map(key));
    const inputs = new Set(input.inputResourceIds ?? []);
    for (const resource of accessible.values()) if (resource.artifactRef && refs.has(key(resource.artifactRef))) inputs.add(resource.resourceId);
    return checked<DesignRelationContext>('DesignRelationContext', buildRelationContext({
      inputResourceIds: [...inputs], accessible, version: this.versions(projectId, all),
      relations: this.store.all<ProjectGraphRelation>('design_graph_relation').filter(value => value.projectId === projectId),
      sketchVisible: relation => this.canRead(actor, projectId, relation.sketchAnnotationRef!),
    }));
  }
  /**
   * Returns the intent to freeze for an accepted run. A client cannot supply relation
   * context; it is added when the submission names input cards. Call inside the
   * acceptance transaction so retries of the same request reuse the frozen run.
   */
  freezeRunIntent(actor: Actor, projectId: string, intent: RunIntent): RunIntent {
    if (intent.relationContext) fail(400, 'relation_context_server_only', 'validation', 'Relation context is computed by the server at acceptance.');
    const frozen = structuredClone(intent);
    if (!intent.inputResourceIds?.length && !intent.inputArtifactRefs.length && !intent.selectionRefs.length) return frozen;
    const context = this.relationContext(actor, projectId, intent);
    if (context.inputResourceIds.length) frozen.relationContext = context;
    return checked<RunIntent>('RunIntent', frozen);
  }
  /**
   * Records the bytes an execution actually read for a file resource. Trusted callers
   * only: pass a run whose execution evidence was already validated. A different
   * device file hash becomes the resource's new observed version, which makes its
   * intent links stale; an upload whose bytes differ is an integrity failure.
   */
  recordFileRead(runId: string, resourceId: string, read: DesignFileVersion): DesignFileRead {
    checked('DesignFileVersion', read);
    return this.store.transaction(() => {
      const run = this.store.require<RunRecord>('run', runId), resource = this.store.require<ProjectResource>('design_resource', resourceId);
      if (resource.projectId !== run.projectId || resource.kind !== 'file' || !resource.location) fail(403, 'resource_forbidden', 'auth', 'The run did not read a file resource of its project.');
      const receiptKey = recordKey(runId, resourceId, read.sha256), prior = this.store.get<DesignFileRead>('design_file_read', receiptKey);
      if (prior) return structuredClone(prior);
      if ('upload' in resource.location && read.sha256 !== resource.observedVersion?.sha256) fail(409, 'resource_content_mismatch', 'conflict', 'Uploaded file bytes do not match their recorded hash.');
      // Content identity is the byte hash (and size); a touched modification time alone is not a new version.
      const before = resource.observedVersion, changed = !before || before.sha256 !== read.sha256 || before.size !== read.size;
      const value: DesignFileRead = { runId, resourceId, read: structuredClone(read), ...(before ? { prior: structuredClone(before) } : {}), changed, recordedAt: now() };
      this.store.admit();
      if ('deviceId' in resource.location && canonicalJson(before ?? null) !== canonicalJson(read)) this.store.put('design_resource', resourceId, { ...resource, observedVersion: read, observedEvidence: 'execution', observedAt: value.recordedAt, updatedAt: value.recordedAt });
      this.store.put('design_file_read', receiptKey, value); return structuredClone(value);
    });
  }
  fileReads(runId: string): DesignFileRead[] {
    return structuredClone(this.store.all<DesignFileRead>('design_file_read').filter(value => value.runId === runId).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.resourceId.localeCompare(b.resourceId)));
  }
  private projectResourceProvenance(actor: Actor, projectId: string, resources: ProjectResource[]): void {
    if (!this.artifacts) return;
    const key = (ref: ArtifactRef) => JSON.stringify([ref.artifactId, ref.version]);
    const byArtifact = new Map<string, ProjectResource[]>();
    for (const resource of resources) if (resource.artifactRef && !resource.sourceResourceId) {
      const identity = key(resource.artifactRef);
      byArtifact.set(identity, [...(byArtifact.get(identity) ?? []), resource]);
    }
    const artifacts = this.artifacts.list(projectId), available = new Map(artifacts.map(artifact => [key(artifact), artifact]));
    const executions = new Map<string, ExecutionRecord | undefined>();
    const authorizedArtifacts = new Map<string, Artifact>();
    const added: ProjectResource[] = [], relations = new Map<string, ProjectGraphRelation>();
    for (const output of artifacts) {
      if (!output.sourceExecutionId) continue;
      if (!executions.has(output.sourceExecutionId)) executions.set(output.sourceExecutionId, this.store.get<ExecutionRecord>('execution', output.sourceExecutionId));
      const execution = executions.get(output.sourceExecutionId);
      if (!execution || execution.submit.projectId !== projectId) continue;
      const code = execution.submit.operationOrCode;
      const codeRefs = code.kind === 'code' ? [code.codeArtifactRef] : code.kind === 'sequence' ? code.steps.flatMap(step => step.kind === 'code' ? [step.codeArtifactRef] : []) : [];
      const inputs = new Map([...execution.submit.inputBindings.map(input => input.artifactRef), ...codeRefs].map(ref => [key(ref), ref]));
      for (const [identity, input] of inputs) {
        if (!available.has(identity)) continue;
        const outputRef = { artifactId: output.artifactId, version: output.version };
        try { this.verifyProvenance(actor, projectId, input, outputRef, output.sourceExecutionId, execution, authorizedArtifacts); }
        catch (error) {
          if (error instanceof CloudError && error.error.code === 'provenance_evidence_required') continue;
          throw error;
        }
        const ensure = (ref: ArtifactRef): ProjectResource[] => {
          const existing = byArtifact.get(key(ref)); if (existing?.length) return existing;
          const artifact = available.get(key(ref))!, timestamp = now();
          const resource: ProjectResource = { resourceId: id(), projectId, kind: 'artifact', title: artifact.name.slice(0, 160).trim() || '文件', artifactRef: ref, revision: 0, createdAt: timestamp, updatedAt: timestamp };
          checked('DesignResourceCreate', { resourceId: resource.resourceId, kind: resource.kind, title: resource.title, artifactRef: ref });
          added.push(resource); byArtifact.set(key(ref), [resource]); return [resource];
        };
        const sources = ensure(input), targets = ensure(outputRef);
        for (const source of sources) for (const target of targets) {
          const relationId = recordKey('ledger', projectId, output.sourceExecutionId, source.resourceId, target.resourceId);
          if (this.store.get('design_graph_relation', relationId)) continue;
          const timestamp = now();
          relations.set(relationId, { relationId, projectId, kind: 'derived_from', sourceResourceId: source.resourceId, targetResourceId: target.resourceId, owner: 'ledger', evidenceRef: output.sourceExecutionId, revision: 0, createdAt: timestamp, updatedAt: timestamp });
        }
      }
    }
    if (!added.length && !relations.size) return;
    this.store.transaction(() => {
      this.store.admit();
      for (const resource of added) this.store.put('design_resource', resource.resourceId, resource);
      for (const relation of relations.values()) this.store.put('design_graph_relation', relation.relationId, relation);
      this.store.admit();
    });
    resources.push(...added);
  }

  mutate(actor: Actor, resourceId: string, input: DesignResourceMutation): ProjectResource {
    checked('DesignResourceMutation', input);
    const current = this.store.require<ProjectResource>('design_resource', resourceId); this.user(actor, current.projectId);
    const principalId = actor.kind === 'user' ? actor.principalId : '';
    const receiptKey = `${principalId}:${input.clientRequestId}`, requestHash = canonicalJson({ resourceId, input });
    const prior = this.store.get<{ requestHash: string; resource: ProjectResource }>('design_resource_mutation', receiptKey);
    if (prior) { if (prior.requestHash !== requestHash) fail(409, 'resource_request_conflict', 'conflict', 'This mutation identity already names different inputs.'); return structuredClone(prior.resource); }
    if (input.action === 'rename' ? !input.title?.trim() : input.title !== undefined) fail(400, 'resource_mutation_invalid', 'validation', input.action === 'rename' ? 'Rename requires a title.' : 'Trash and restore do not accept a title.');
    return this.store.transaction(() => {
      const raced = this.store.get<{ requestHash: string; resource: ProjectResource }>('design_resource_mutation', receiptKey);
      if (raced) { if (raced.requestHash !== requestHash) fail(409, 'resource_request_conflict', 'conflict', 'A concurrent mutation used this identity with different inputs.'); return structuredClone(raced.resource); }
      const value = this.resource(current.projectId, resourceId);
      // A restore is state-idempotent as well as request-idempotent. A repeated
      // click after the first successful restore does not create another revision.
      if (input.action === 'restore' && !value.trashedAt && value.restoredAt) { this.store.put('design_resource_mutation', receiptKey, { requestHash, resource: value }); return structuredClone(value); }
      if (value.revision !== input.expectedRevision) fail(409, 'resource_stale', 'conflict', 'Resource metadata changed; reload its current revision.');
      if (input.action === 'rename') value.title = input.title!.trim();
      else if (input.action === 'trash') { if (!value.trashedAt) value.trashedAt = now(); }
      else { if (!value.trashedAt) fail(409, 'resource_not_trashed', 'conflict', 'Only a trashed resource can be restored.'); delete value.trashedAt; value.restoredAt = now(); }
      value.revision++; value.updatedAt = now(); this.store.admit(); this.store.put('design_resource', resourceId, value);
      this.store.put('design_resource_mutation', receiptKey, { requestHash, resource: value }); return structuredClone(value);
    });
  }
  copy(actor: Actor, resourceId: string, input: DesignResourceCopy): ProjectResource {
    checked('DesignResourceCopy', input);
    const source = this.store.require<ProjectResource>('design_resource', resourceId); this.user(actor, source.projectId);
    if (!input.title.trim()) fail(400, 'resource_title_invalid', 'validation', 'Copy title cannot be empty.');
    const principalId = actor.kind === 'user' ? actor.principalId : '', receiptKey = `${principalId}:${input.clientRequestId}`;
    const requestHash = canonicalJson({ resourceId, input });
    const prior = this.store.get<{ requestHash: string; resourceId: string }>('design_resource_copy', receiptKey);
    if (prior) { if (prior.requestHash !== requestHash) fail(409, 'resource_request_conflict', 'conflict', 'This copy identity already names different inputs.'); return structuredClone(this.resource(source.projectId, prior.resourceId)); }
    return this.store.transaction(() => {
      const raced = this.store.get<{ requestHash: string; resourceId: string }>('design_resource_copy', receiptKey);
      if (raced) { if (raced.requestHash !== requestHash) fail(409, 'resource_request_conflict', 'conflict', 'A concurrent copy used this identity with different inputs.'); return structuredClone(this.resource(source.projectId, raced.resourceId)); }
      const current = this.resource(source.projectId, resourceId);
      if (current.revision !== input.expectedRevision) fail(409, 'resource_stale', 'conflict', 'Resource changed before copying.');
      if (current.trashedAt) fail(409, 'resource_trashed', 'conflict', 'Restore the resource before creating a project copy.');
      const timestamp = now(), copy: ProjectResource = { resourceId: id(), projectId: current.projectId, kind: current.kind, title: input.title.trim(), revision: 0, ...(current.artifactRef ? { artifactRef: current.artifactRef } : {}), ...(current.location ? { location: structuredClone(current.location) } : {}), ...(current.liveDocument ? { liveDocument: structuredClone(current.liveDocument) } : {}), sourceResourceId: current.resourceId, createdAt: timestamp, updatedAt: timestamp };
      this.store.admit(); this.store.put('design_resource', copy.resourceId, copy); this.store.put('design_resource_copy', receiptKey, { requestHash, resourceId: copy.resourceId }); return structuredClone(copy);
    });
  }
  relate(actor: Actor, projectId: string, input: DesignGraphRelationUpdate): ProjectGraphRelation {
    checked('DesignGraphRelationUpdate', input);
    this.user(actor, projectId);
    const source = this.resource(projectId, input.sourceResourceId), target = this.resource(projectId, input.targetResourceId);
    if (input.sourceResourceId === input.targetResourceId && input.kind === 'contains') fail(400, 'resource_containment_cycle', 'validation', 'A resource cannot contain itself.');
    const intent = input.purpose !== undefined;
    if (!intent && [input.note, input.sketchAnnotationRef, input.provenance, input.sourceVersion, input.targetVersion].some(value => value !== undefined)) fail(400, 'relation_intent_invalid', 'validation', 'Intent link fields require a purpose.');
    let current: { source?: string; target?: string } = {};
    if (intent) {
      // Intent links attach to resources, never execute and grant no access; they only become prompt context.
      if (source.resourceId === target.resourceId) fail(400, 'relation_intent_invalid', 'validation', 'An intent link joins two different cards.');
      if (source.trashedAt || target.trashedAt) fail(409, 'resource_trashed', 'conflict', 'Restore both cards before linking them.');
      if (input.note !== undefined && !input.note.trim()) fail(400, 'relation_intent_invalid', 'validation', 'A link note cannot be blank.');
      if (input.sketchAnnotationRef) this.contentArtifact(actor, projectId, input.sketchAnnotationRef);
      const version = this.versions(projectId, [source, target]);
      current = { source: version(source.resourceId), target: version(target.resourceId) };
      if (input.sourceVersion !== undefined && input.sourceVersion !== current.source || input.targetVersion !== undefined && input.targetVersion !== current.target)
        fail(409, 'relation_version_stale', 'conflict', 'A linked card has a newer version; reload the graph and review it before confirming the link.');
    }
    const relationId = input.relationId ?? id();
    return this.store.transaction(() => {
      const existing = this.store.get<ProjectGraphRelation>('design_graph_relation', relationId);
      if (existing && (existing.owner !== 'user' || existing.projectId !== projectId)) fail(403, 'relation_forbidden', 'auth', 'Only the owning project can edit this relation.');
      if (existing && existing.revision !== input.expectedRevision) fail(409, 'relation_stale', 'conflict', 'Resource relation changed; inspect the current revision.');
      if (!existing && input.expectedRevision !== undefined) fail(409, 'relation_stale', 'conflict', 'The expected relation no longer exists.');
      if (input.kind === 'contains') this.rejectContainmentCycle(projectId, relationId, input.sourceResourceId, input.targetResourceId);
      // A user confirmation binds the versions now visible; editing a suggestion keeps its earlier binding.
      const keep = input.provenance === 'decision_gate' && existing && isIntentLink(existing) && existing.sourceResourceId === input.sourceResourceId && existing.targetResourceId === input.targetResourceId;
      const bound = keep ? { source: existing.sourceVersion, target: existing.targetVersion } : current;
      const timestamp = now(), value: ProjectGraphRelation = {
        relationId, projectId, kind: input.kind, sourceResourceId: input.sourceResourceId, targetResourceId: input.targetResourceId, owner: 'user',
        ...(intent ? {
          purpose: input.purpose, provenance: input.provenance,
          ...(input.note ? { note: input.note.trim() } : {}), ...(input.sketchAnnotationRef ? { sketchAnnotationRef: input.sketchAnnotationRef } : {}),
          ...(bound.source ? { sourceVersion: bound.source } : {}), ...(bound.target ? { targetVersion: bound.target } : {}),
        } : {}),
        revision: (existing?.revision ?? -1) + 1, createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp,
      };
      // Evaluation (typed-decision-gates G4/D5): confirming a gate suggestion with a different purpose keeps the rejected suggestion.
      this.store.admit();
      if (existing && isIntentLink(existing) && existing.provenance === 'decision_gate' && input.provenance === 'user') this.recordOverride(actor, existing, value);
      this.store.put('design_graph_relation', relationId, value); return structuredClone(value);
    });
  }
  private recordOverride(actor: Actor, suggested: ProjectGraphRelation, confirmed: ProjectGraphRelation): void {
    const record = this.store.get<LinkPurposeSuggestionRecord>('design_relation_suggestion', suggested.relationId);
    if (!record || record.suggestion.fallback || record.suggestion.purpose === confirmed.purpose || this.store.get('decision_override', suggested.relationId)) return;
    const value: DecisionOverrideRecord = {
      gate: 'link_purpose', projectId: confirmed.projectId, relationId: confirmed.relationId,
      suggested: record.suggestion.purpose, chosen: confirmed.purpose!, principalId: actor.kind === 'user' ? actor.principalId : '', at: confirmed.updatedAt,
    };
    this.store.put('decision_override', suggested.relationId, value);
  }
  /**
   * Suggests a purpose for an intent link the user just drew (typed-decision-gates `link_purpose`). Both cards must be
   * readable cards of this project. The suggestion is stored as a `references` link with provenance `decision_gate`;
   * only an explicit user update confirms it. A link the user already confirmed is returned unchanged, and a
   * suggestion that finishes after the user changed the link is discarded (409 `relation_stale`).
   */
  async suggestPurpose(actor: Actor, projectId: string, input: DesignRelationPurposeSuggestionRequest): Promise<DesignRelationPurposeSuggestion> {
    checked('DesignRelationPurposeSuggestionRequest', input);
    this.user(actor, projectId);
    const source = this.readableCard(actor, projectId, input.sourceResourceId), target = this.readableCard(actor, projectId, input.targetResourceId);
    if (source.resource.resourceId === target.resource.resourceId) fail(400, 'relation_intent_invalid', 'validation', 'An intent link joins two different cards.');
    const settled = (relation: ProjectGraphRelation): DesignRelationPurposeSuggestion | undefined => {
      if (relation.provenance === 'user') return { relation: structuredClone(relation), status: 'confirmed_exists' };
      const prior = this.store.get<LinkPurposeSuggestionRecord>('design_relation_suggestion', relation.relationId);
      return prior ? { relation: structuredClone(relation), status: 'suggestion_exists', suggestion: structuredClone(prior.suggestion) } : undefined;
    };
    const existing = this.suggestionTarget(projectId, input);
    const early = existing && settled(existing);
    if (early) return checked<DesignRelationPurposeSuggestion>('DesignRelationPurposeSuggestion', early);
    const relationId = existing?.relationId ?? input.relationId ?? id();
    const relations = this.store.all<ProjectGraphRelation>('design_graph_relation').filter(relation => relation.projectId === projectId && relation.relationId !== relationId);
    const state = linkPurposeState(source, target, relations);
    // At most once per link: a replay reuses the recorded outcome instead of consulting the gate again.
    const outcome = await onceGate(this.store, 'project:' + projectId, 'link_purpose', relationId, async () => {
      if (this.decide && 'previews' in this.decide && this.decide.previews === true)
        attachDecisionPreviews(state, await loadDecisionPreviews(this.artifacts, actor, projectId, [source.resource.artifactRef, target.resource.artifactRef]));
      return consultGate(this.decide, 'link_purpose', state, LINK_PURPOSES, 'unspecified');
    });
    const suggestion: DesignRelationPurposeGateResult = {
      gate: 'link_purpose', purpose: outcome.fallback ? 'unspecified' : outcome.option, fallback: outcome.fallback,
      ...(outcome.confidence !== null ? { confidence: outcome.confidence } : {}), ...(outcome.reason ? { reason: outcome.reason } : {}), suggestedAt: outcome.at,
    };
    return this.store.transaction(() => {
      // The gate ran outside the transaction: the user may have confirmed or another request created this link meanwhile.
      const current = this.suggestionTarget(projectId, { ...input, relationId });
      const late = current && settled(current);
      if (late) return checked<DesignRelationPurposeSuggestion>('DesignRelationPurposeSuggestion', late);
      if (current && (current.relationId !== existing?.relationId || current.revision !== existing.revision)) fail(409, 'relation_stale', 'conflict', 'The link changed while its purpose was being suggested; reload the graph.');
      const relation = this.relate(actor, projectId, {
        relationId, kind: 'references', sourceResourceId: source.resource.resourceId, targetResourceId: target.resource.resourceId, purpose: suggestion.purpose, provenance: 'decision_gate',
        ...(current ? { expectedRevision: current.revision } : {}), ...(current?.note ? { note: current.note } : {}), ...(current?.sketchAnnotationRef ? { sketchAnnotationRef: current.sketchAnnotationRef } : {}),
      });
      const record: LinkPurposeSuggestionRecord = { relationId, projectId, sourceResourceId: relation.sourceResourceId, targetResourceId: relation.targetResourceId, suggestion, inputDigest: outcome.inputDigest };
      this.store.put('design_relation_suggestion', relationId, record);
      return checked<DesignRelationPurposeSuggestion>('DesignRelationPurposeSuggestion', { relation, status: 'suggested', suggestion });
    });
  }
  /** The link a suggestion applies to: the named link, else this project's same-direction intent link between the cards (confirmed first). */
  private suggestionTarget(projectId: string, input: DesignRelationPurposeSuggestionRequest): ProjectGraphRelation | undefined {
    const named = input.relationId ? this.store.get<ProjectGraphRelation>('design_graph_relation', input.relationId) : undefined;
    if (named) {
      if (named.projectId !== projectId || named.owner !== 'user') fail(403, 'relation_forbidden', 'auth', 'Only the owning project can edit this relation.');
      if (!isIntentLink(named) || named.sourceResourceId !== input.sourceResourceId || named.targetResourceId !== input.targetResourceId) fail(409, 'relation_suggestion_conflict', 'conflict', 'The named relation is not an intent link between these cards.');
      return named;
    }
    const pair = this.store.all<ProjectGraphRelation>('design_graph_relation').filter(relation => relation.projectId === projectId && relation.owner === 'user' && isIntentLink(relation)
      && relation.sourceResourceId === input.sourceResourceId && relation.targetResourceId === input.targetResourceId);
    return pair.find(relation => relation.provenance === 'user') ?? pair[0];
  }
  /** A card the actor may read: same project, not trashed, readable content, task of this project. */
  private readableCard(actor: Actor, projectId: string, resourceId: string): { resource: ProjectResource; mediaType?: string } {
    const resource = this.resource(projectId, resourceId);
    if (resource.trashedAt) fail(409, 'resource_trashed', 'conflict', 'Restore both cards before linking them.');
    if (resource.kind === 'task' && resource.runId && this.store.get<RunRecord>('run', resource.runId)?.projectId !== projectId) fail(403, 'resource_forbidden', 'auth', 'A linked card is not an accessible project resource.');
    if (!resource.artifactRef) return { resource };
    if (!this.canRead(actor, projectId, resource.artifactRef)) fail(403, 'resource_forbidden', 'auth', 'A linked card is not an accessible project resource.');
    return { resource, mediaType: this.contentArtifact(actor, projectId, resource.artifactRef).mediaType };
  }
  remove(actor: Actor, projectId: string, relationId: string, expectedRevision: number): void {
    this.user(actor, projectId); exactRevision(expectedRevision);
    this.store.transaction(() => {
      const current = this.store.require<ProjectGraphRelation>('design_graph_relation', relationId);
      if (current.projectId !== projectId || current.owner !== 'user') fail(403, 'relation_forbidden', 'auth', 'Only authored project relations can be removed.');
      if (current.revision !== expectedRevision) fail(409, 'relation_stale', 'conflict', 'Resource relation changed; inspect the current revision.');
      this.store.admit(); this.store.delete('design_graph_relation', relationId);
    });
  }
  projectWorkflowVersion(actor: Actor, ref: { workflowId: string; version: number }): ProjectGraphRelation[] {
    checked('DesignWorkflowVersionRef', ref);
    const value = this.store.require<WorkflowVersion>('design_workflow_version', `${ref.workflowId}:${ref.version}`);
    this.user(actor, value.projectId);
    const ownerRef = recordKey(value.workflowId, value.version), timestamp = value.publishedAt;
    return this.store.transaction(() => {
      this.store.admit();
      for (const relation of this.store.all<ProjectGraphRelation>('design_graph_relation').filter(item => item.projectId === value.projectId && item.owner === 'workflow' && item.ownerRef === ownerRef)) this.store.delete('design_graph_relation', relation.relationId);
      const projected = value.relations.filter(relation => relation.kind === 'data_binding' || relation.kind === 'depends_on').map(relation => {
        const result: ProjectGraphRelation = { relationId: recordKey('workflow', value.workflowId, value.version, relation.relationId), projectId: value.projectId, kind: relation.kind, sourceResourceId: recordKey(value.workflowId, value.version, relation.source.nodeId), targetResourceId: recordKey(value.workflowId, value.version, relation.target.nodeId), owner: 'workflow', ownerRef, revision: 0, createdAt: timestamp, updatedAt: timestamp };
        this.store.put('design_graph_relation', result.relationId, result); return result;
      });
      return structuredClone(projected);
    });
  }
  recordProvenance(actor: Actor, projectId: string, sourceResourceId: string, targetResourceId: string, evidenceRef: string): ProjectGraphRelation {
    this.user(actor, projectId); stableIdentity(evidenceRef);
    const source = this.resource(projectId, sourceResourceId), target = this.resource(projectId, targetResourceId);
    const sourceRef = source.artifactRef, targetRef = target.artifactRef;
    if (!sourceRef || !targetRef) fail(409, 'provenance_evidence_required', 'conflict', 'Provenance requires exact artifact versions on both resources.');
    this.verifyProvenance(actor, projectId, sourceRef, targetRef, evidenceRef);
    return this.persistProvenance(projectId, sourceResourceId, targetResourceId, evidenceRef);
  }
  private persistProvenance(projectId: string, sourceResourceId: string, targetResourceId: string, evidenceRef: string): ProjectGraphRelation {
    const timestamp = now(), relationId = recordKey('ledger', projectId, evidenceRef, sourceResourceId, targetResourceId);
    const existing = this.store.get<ProjectGraphRelation>('design_graph_relation', relationId); if (existing) return structuredClone(existing);
    const value: ProjectGraphRelation = { relationId, projectId, kind: 'derived_from', sourceResourceId, targetResourceId, owner: 'ledger', evidenceRef, revision: 0, createdAt: timestamp, updatedAt: timestamp };
    this.store.transaction(() => { this.store.admit(); this.store.put('design_graph_relation', relationId, value); }); return structuredClone(value);
  }
  private verifyProvenance(actor: Actor, projectId: string, sourceRef: ArtifactRef, targetRef: ArtifactRef, evidenceRef: string, execution = this.store.get<ExecutionRecord>('execution', evidenceRef), authorizedArtifacts?: Map<string, Artifact>): void {
    if (!this.artifacts) fail(503, 'resource_content_unavailable', 'capability', 'Artifact-backed resources are not configured.');
    const authorize = (ref: ArtifactRef): Artifact => {
      const key = JSON.stringify([ref.artifactId, ref.version]), existing = authorizedArtifacts?.get(key);
      if (existing) return existing;
      const artifact = this.artifacts!.authorize(actor, ref);
      authorizedArtifacts?.set(key, artifact); return artifact;
    };
    const inputArtifact = authorize(sourceRef), outputArtifact = authorize(targetRef);
    if (inputArtifact.projectId !== projectId || outputArtifact.projectId !== projectId) fail(403, 'resource_content_forbidden', 'auth', 'Provenance content must belong to the same project.');
    const same = (a: ArtifactRef, b: ArtifactRef) => a.artifactId === b.artifactId && a.version === b.version;
    const code = execution?.submit.operationOrCode;
    const codeRefs = code?.kind === 'code' ? [code.codeArtifactRef] : code?.kind === 'sequence' ? code.steps.flatMap(step => step.kind === 'code' ? [step.codeArtifactRef] : []) : [];
    const inputs = [...(execution?.submit.inputBindings.map(input => input.artifactRef) ?? []), ...codeRefs];
    const result = execution?.result;
    if (!execution || !execution.sent || execution.submit.executionId !== evidenceRef || execution.submit.projectId !== projectId
      || execution.snapshot.executionId !== evidenceRef || execution.snapshot.dispatchState !== 'terminal' || execution.snapshot.resultCompleteness !== 'complete' || execution.snapshot.transferClosed
      || execution.snapshot.outcome === 'unknown' || !execution.snapshot.routerRunId
      || !result || result.snapshot.outcome !== execution.snapshot.outcome || result.snapshot.routerRunId !== execution.snapshot.routerRunId || result.snapshot.transferClosed || !['router_response', 'router_query'].includes(result.sourceEvidence) || result.snapshot.executionId !== evidenceRef || result.snapshot.dispatchState !== 'terminal' || result.snapshot.resultCompleteness !== 'complete'
      || outputArtifact.sourceExecutionId !== evidenceRef || outputArtifact.sourceRunId !== execution.submit.runId
      || !inputs.some(input => same(input, sourceRef)) || !execution.snapshot.artifactRefs.some(output => same(output, targetRef)) || !result.snapshot.artifactRefs.some(output => same(output, targetRef)))
      fail(409, 'provenance_evidence_required', 'conflict', 'A completed execution must identify these exact input and produced output versions.');
  }
  private rejectContainmentCycle(projectId: string, relationId: string, source: string, target: string): void {
    const next = new Map<string, string[]>();
    for (const edge of this.store.all<ProjectGraphRelation>('design_graph_relation')) if (edge.projectId === projectId && edge.kind === 'contains' && edge.relationId !== relationId) next.set(edge.sourceResourceId, [...(next.get(edge.sourceResourceId) ?? []), edge.targetResourceId]);
    next.set(source, [...(next.get(source) ?? []), target]); const pending = [target], visited = new Set<string>();
    while (pending.length) { const current = pending.pop()!; if (current === source) fail(400, 'resource_containment_cycle', 'validation', 'Resource containment must be acyclic.'); if (visited.has(current)) continue; visited.add(current); pending.push(...(next.get(current) ?? [])); }
  }
}
