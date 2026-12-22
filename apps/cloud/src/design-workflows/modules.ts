// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import type { Artifact, ArtifactRef, ParameterProgram } from '@aimo/contracts';
import { PROGRAM_MEDIA_TYPE, parseJson, validateProgram } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { Store, bytesHash, digest, fail, id, now } from '../store.js';
import { checked, exactRevision, recordKey, stableIdentity } from './inputs.js';
import { validatePorts } from './validation.js';
import type { ModuleAvailability, ModuleManifest, ModuleRecord, ModuleVersion, ModuleVersionRef } from './model.js';
import { ModuleExecutorRegistry, type ModuleExecutionContext } from './executors.js';
import { assessGhInterface, ghDefinitionFacts, ghInterfaceReport, type GhInterfaceReport } from './gh-interface.js';

/** Portable package paths; never native paths, URLs, or encoded extraction paths. */
export function packagePath(value: string): string {
  if (typeof value !== 'string' || value.length > 512 || value.normalize('NFC') !== value || /[\\:%\x00-\x1f\x7f]/.test(value)) fail(400, 'module_path_invalid', 'validation', 'Module files require portable relative paths.');
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || /[<>"|?*]/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
      fail(400, 'module_path_invalid', 'validation', 'Module files require portable relative paths.');
    }
  }
  return value;
}

export class DesignModules {
  readonly executors: ModuleExecutorRegistry;
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly artifacts: Artifacts) {
    this.executors = new ModuleExecutorRegistry(this, artifacts);
  }

  private access(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'workflow_user_required', 'auth', 'A user project session is required.');
    stableIdentity(projectId); this.authorize(actor, projectId);
  }

  private files(actor: Actor, projectId: string, manifest: ModuleManifest): void {
    checked('DesignModuleManifest', manifest);
    if (!manifest.title.trim() || !manifest.files.length) fail(400, 'module_manifest_invalid', 'validation', 'Module requires a title and source files.');
    packagePath(manifest.entry); validatePorts(manifest.ports);
    const paths = new Set<string>();
    let totalBytes = 0;
    for (const file of manifest.files) {
      const path = packagePath(file.path).toLocaleLowerCase('en-US');
      if (paths.has(path)) fail(400, 'module_path_duplicate', 'validation', 'Module paths must remain unique on the executor filesystem.');
      paths.add(path);
      const source = this.artifacts.authorize(actor, file.artifactRef);
      if (source.projectId !== projectId) fail(403, 'module_source_forbidden', 'auth', 'Module inputs must belong to the authorized project.');
      if (source.availability !== 'available') fail(409, 'module_source_unavailable', 'conflict', 'Module source is not available.');
      totalBytes += source.size;
      if (totalBytes > 64 * 1024 * 1024) fail(413, 'module_sources_too_large', 'validation', 'Module exceeds the supported source byte budget.');
      const bytes = readFileSync(this.artifacts.path(file.artifactRef));
      if (bytes.byteLength !== source.size || bytesHash(bytes) !== source.contentHash) fail(409, 'module_source_changed', 'conflict', 'Module source no longer matches its immutable artifact.');
      if (manifest.kind === 'code_package') {
        if (source.kind !== 'code' || bytes.includes(0)) fail(400, 'module_source_kind_invalid', 'validation', 'A code package must reference source-code artifacts.');
        try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail(400, 'module_source_kind_invalid', 'validation', 'Code source must be valid UTF-8.'); }
      }
    }
    if (!manifest.files.some(file => file.path === manifest.entry)) fail(400, 'module_entry_missing', 'validation', 'Module entry must name an exact packaged file.');
    const pluginNames = new Set<string>();
    for (const plugin of manifest.environment.plugins) {
      const name = plugin.name.toLowerCase();
      if (pluginNames.has(name)) fail(400, 'module_plugin_duplicate', 'validation', 'Plugin requirements must be unique.');
      pluginNames.add(name);
    }
    if (manifest.kind === 'gh_definition' && !/\.ghx?$/i.test(manifest.entry)) fail(400, 'module_entry_kind_invalid', 'validation', 'GH modules require a native GH definition entry.');
    // A stored GH definition still requires native parsing/capability validation before running.
    if (manifest.kind === 'parameter_program') {
      if (!manifest.programRef || !manifest.files.some(file => file.artifactRef.artifactId === manifest.programRef!.artifactId && file.artifactRef.version === manifest.programRef!.version && file.path === manifest.entry)) {
        fail(400, 'module_program_missing', 'validation', 'Parameter module entry must reference its exact parameter program.');
      }
      this.parameterProgram(actor, projectId, manifest.programRef);
    } else if (manifest.programRef) fail(400, 'module_program_invalid', 'validation', 'Only parameter modules accept a program reference.');
  }

  parameterProgram(actor: Actor, projectId: string, ref: ArtifactRef): ParameterProgram {
    this.access(actor, projectId);
    const artifact = this.artifacts.authorize(actor, ref);
    if (artifact.projectId !== projectId || artifact.mediaType !== PROGRAM_MEDIA_TYPE || artifact.availability !== 'available' || artifact.size > 524288) fail(400, 'module_program_invalid', 'validation', 'Parameter program is unavailable or incompatible.');
    const program = validateProgram(parseJson(readFileSync(this.artifacts.path(ref), 'utf8'), { maxBytes: 524288, maxStringLength: 262144 }));
    const refs = [...program.inputBindings.map(binding => binding.artifactRef), ...(program.execution.kind === 'code' ? [program.execution.templateRef] : [])];
    for (const input of refs) {
      const source = this.artifacts.authorize(actor, input);
      if (source.projectId !== projectId || source.availability !== 'available') fail(403, 'module_source_forbidden', 'auth', 'Parameter program source is outside the available project inputs.');
    }
    return structuredClone(program);
  }

  create(actor: Actor, projectId: string, manifest: ModuleManifest): { module: ModuleRecord; version: ModuleVersion } {
    this.access(actor, projectId);
    return this.store.transaction(() => {
      this.files(actor, projectId, manifest);
      const moduleId = id(), timestamp = now();
      const version: ModuleVersion = { moduleId, projectId, version: 1, contentHash: digest(manifest), manifest: structuredClone(manifest), createdAt: timestamp };
      const module: ModuleRecord = { moduleId, projectId, title: manifest.title, revision: 0, versions: [1], createdAt: timestamp, updatedAt: timestamp };
      this.store.admit(); this.store.put('design_module', moduleId, module); this.store.put('design_module_version', recordKey(moduleId, 1), version);
      return structuredClone({ module, version });
    });
  }

  read(actor: Actor, ref: ModuleVersionRef): ModuleVersion {
    checked('DesignModuleVersionRef', ref);
    const module = this.store.require<ModuleRecord>('design_module', ref.moduleId); this.access(actor, module.projectId);
    const version = this.store.require<ModuleVersion>('design_module_version', recordKey(ref.moduleId, ref.version));
    if (version.projectId !== module.projectId) fail(409, 'module_version_invalid', 'conflict', 'Module identity does not match its version.');
    return structuredClone(version);
  }

  verifySources(actor: Actor, ref: ModuleVersionRef): ModuleVersion {
    const version = this.read(actor, ref); this.files(actor, version.projectId, version.manifest); return version;
  }

  verifyArtifact(actor: Actor, projectId: string, ref: ArtifactRef): Artifact {
    this.access(actor, projectId);
    const artifact = this.artifacts.authorize(actor, ref);
    if (artifact.projectId !== projectId) fail(403, 'workflow_resource_forbidden', 'auth', 'Artifact is outside the workflow project.');
    if (artifact.availability !== 'available') fail(409, 'workflow_resource_unavailable', 'conflict', 'Workflow input is unavailable.');
    const bytes = readFileSync(this.artifacts.path(ref));
    if (bytes.length !== artifact.size || bytesHash(bytes) !== artifact.contentHash) fail(409, 'workflow_resource_changed', 'conflict', 'Workflow input bytes no longer match their immutable version.');
    return artifact;
  }

  latest(actor: Actor, moduleId: string): { module: ModuleRecord; version: ModuleVersion } {
    stableIdentity(moduleId);
    const module = this.store.require<ModuleRecord>('design_module', moduleId); this.access(actor, module.projectId);
    return { module, version: this.read(actor, { moduleId, version: module.versions.at(-1)! }) };
  }

  list(actor: Actor, projectId: string): ModuleRecord[] {
    this.access(actor, projectId); return this.store.all<ModuleRecord>('design_module').filter(module => module.projectId === projectId);
  }

  update(actor: Actor, moduleId: string, expectedRevision: number, manifest: ModuleManifest): { module: ModuleRecord; version: ModuleVersion } {
    exactRevision(expectedRevision);
    return this.store.transaction(() => {
      const current = this.latest(actor, moduleId).module;
      if (current.revision !== expectedRevision) fail(409, 'module_stale', 'conflict', 'Module changed; preserve the draft and reload the accepted revision.');
      this.files(actor, current.projectId, manifest);
      const timestamp = now(), version: ModuleVersion = { moduleId, projectId: current.projectId, version: current.versions.at(-1)! + 1, contentHash: digest(manifest), manifest: structuredClone(manifest), createdAt: timestamp };
      const module: ModuleRecord = { ...current, title: manifest.title, revision: current.revision + 1, versions: [...current.versions, version.version], updatedAt: timestamp };
      this.store.admit(); this.store.put('design_module', moduleId, module); this.store.put('design_module_version', recordKey(moduleId, version.version), version);
      return structuredClone({ module, version });
    });
  }

  availability(actor: Actor, ref: ModuleVersionRef, context?: ModuleExecutionContext): ModuleAvailability {
    const version = this.read(actor, ref), reasons: string[] = [];
    let archived = true;
    for (const file of version.manifest.files) {
      // Revoked access is a hard denial; missing bytes are a truthful availability state.
      const metadata = this.store.require<{ projectId: string }>('artifact', `${file.artifactRef.artifactId}:${file.artifactRef.version}`);
      this.access(actor, metadata.projectId);
      try {
        const artifact = this.artifacts.get(file.artifactRef);
        if (artifact.projectId !== version.projectId || artifact.availability !== 'available') { archived = false; reasons.push('source_unavailable'); }
      } catch (error) {
        if (!(error instanceof Error) || !('error' in error) || (error as { error?: { code?: string } }).error?.code !== 'artifact_missing') throw error;
        archived = false; reasons.push('source_unavailable');
      }
    }
    let program: ParameterProgram | undefined;
    if (archived && version.manifest.kind === 'parameter_program') program = this.parameterProgram(actor, version.projectId, version.manifest.programRef!);
    const assessment = this.executors.assess(version, program, context);
    reasons.push(...assessment.reasons);
    if (version.manifest.kind === 'gh_definition') {
      const entry = version.manifest.files.find(file => file.path === version.manifest.entry)!;
      let bytes: Buffer | undefined;
      if (archived) {
        const artifact = this.artifacts.get(entry.artifactRef);
        bytes = readFileSync(this.artifacts.path(entry.artifactRef));
        if (bytes.length !== artifact.size || bytesHash(bytes) !== artifact.contentHash) {
          bytes = undefined; archived = false; reasons.push('source_changed');
        }
      }
      // Binary and XML definitions share one fact model; an absent binary reader stays an explicit gap.
      const read = bytes ? ghDefinitionFacts(bytes, entry.path) : undefined;
      if (read && !read.facts) reasons.push(read.reason);
      reasons.push(...assessGhInterface(version.manifest, context, bytes, read?.facts ?? null));
    }
    return { archived, viewable: archived, runnable: archived && reasons.length === 0, reasons: [...new Set(reasons)] };
  }

  /** Read-only archived interface/plugin/Data Tree facts of one exact GH version; never solves or installs anything. */
  ghInterface(actor: Actor, ref: ModuleVersionRef, context?: ModuleExecutionContext): { moduleRef: ModuleVersionRef; entry: string; report: GhInterfaceReport; availability: ModuleAvailability } {
    const availability = this.availability(actor, ref, context), version = this.read(actor, ref);
    if (version.manifest.kind !== 'gh_definition') fail(409, 'module_kind_invalid', 'validation', 'Only GH definition modules have archived GH interface facts.');
    const entry = version.manifest.files.find(file => file.path === version.manifest.entry)!;
    if (!availability.archived) return { moduleRef: structuredClone(ref), entry: entry.path, report: ghInterfaceReport({ reason: 'gh_file_format_unverified' }), availability };
    const artifact = this.artifacts.get(entry.artifactRef), bytes = readFileSync(this.artifacts.path(entry.artifactRef));
    if (bytes.length !== artifact.size || bytesHash(bytes) !== artifact.contentHash) fail(409, 'module_source_changed', 'conflict', 'Module source no longer matches its immutable artifact.');
    return { moduleRef: structuredClone(ref), entry: entry.path, report: ghInterfaceReport(ghDefinitionFacts(bytes, entry.path), context), availability };
  }
}
