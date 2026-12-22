// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, CapabilityCatalog, CodeCall, DesignCodePackageBuildReport, DesignModuleVersion, DesignModuleVersionRef, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { RunRecord } from '../records.js';
import { bytesHash, fail, now } from '../store.js';
import { recordKey, stableIdentity } from './inputs.js';
import type { DesignModules } from './modules.js';
import type { ModuleExecutionContext, ModuleExecutorAssessment } from './executors.js';

/**
 * Host execution adapter for multi-file C# packages (design-workflow 3.4).
 *
 * Build boundary: the manifest entry is the AiMo CSharpCode entry script (same contract as a single-file
 * run); every other `.cs` file is a separate compilation unit in the same assembly. The host Router
 * compiles them together against the reference set the Rhino host reports (AiMo.Compile CodePackageScript,
 * SkillRunRequest.SupportFiles) — sources are never concatenated. The Cloud additionally requires a
 * compiled C2 build of the exact module content whose provisioned environment equals the module
 * environment, and records both source and build-environment identities with the prepared dispatch.
 *
 * Runnable only when the observed catalog advertises the `CSharpCodePackage` lane, which the Connector
 * does only for a Router reporting that feature; otherwise this adapter truthfully reports
 * `code_package_lane_unavailable` instead of dispatching the entry file alone.
 */
export const CODE_PACKAGE_EXECUTOR = 'code-package-csharp-v1';
/** Catalog lane the Connector advertises when it forwards CodeCall.supportFiles to a Router that accepts them. */
export const CODE_PACKAGE_LANE = 'CSharpCodePackage' satisfies CapabilityCatalog['codeLanes'][number];

export interface CodePackageSource { path: string; artifactRef: ArtifactRef; contentHash: string }
export interface PreparedCodePackage {
  executorId: typeof CODE_PACKAGE_EXECUTOR;
  moduleRef: DesignModuleVersionRef; moduleContentHash: string;
  entry: CodePackageSource; supportFiles: CodePackageSource[];
  /** The exact code dispatch for the existing ledger path: entry plus canonical `supportFiles`. */
  call: CodeCall;
  /** Cloud build evidence; host compile evidence arrives with the execution report, never from this record. */
  build: Pick<DesignCodePackageBuildReport, 'buildId' | 'profileId' | 'profileHash' | 'environment' | 'compiler' | 'referenceSetHash'> & { assemblyHash: string };
  hostEnvironment: { hostInstanceId: string; observedAt: string; runtime: string; runtimeVersion: string; plugins: Array<{ name: string; version: string }>; catalogHash: string };
  target: TargetAddress;
  effects: 'mutating_unverified';
  preparedAt: string;
}

const csharp = (path: string): boolean => /\.cs$/i.test(path);

export class CodePackageExecutor {
  constructor(private readonly modules: DesignModules, private readonly artifacts: Artifacts) {}

  /** Latest compiled build of this exact module content; failed/other-content builds never satisfy it. */
  build(module: DesignModuleVersion): DesignCodePackageBuildReport | undefined {
    return this.artifacts.store.all<DesignCodePackageBuildReport>('design_code_package_build')
      .filter(report => report.moduleRef.moduleId === module.moduleId && report.moduleRef.version === module.version && report.moduleContentHash === module.contentHash && report.projectId === module.projectId)
      .sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0).at(-1);
  }

  assess(module: DesignModuleVersion, context?: ModuleExecutionContext, at = Date.now()): ModuleExecutorAssessment {
    const manifest = module.manifest;
    if (manifest.kind !== 'code_package') return { reasons: ['executor_not_registered'] };
    const reasons: string[] = [];
    if (manifest.environment.runtime !== 'rhino') reasons.push('runtime_unsupported');
    if (!csharp(manifest.entry) || manifest.files.some(file => !csharp(file.path))) reasons.push('code_package_language_unsupported');
    // Code can do anything the host API allows; a read-only declaration cannot be verified.
    if (manifest.effects === 'read_only') reasons.push('effects_not_verified');
    const build = this.build(module);
    if (!build) reasons.push('code_package_build_required');
    else if (build.status !== 'compiled' || !build.assembly) reasons.push('code_package_build_failed');
    else if (build.environment.runtime !== manifest.environment.runtime || build.environment.runtimeVersion !== manifest.environment.runtimeVersion
      || manifest.environment.plugins.some(plugin => !build.environment.plugins.some(value => value.name === plugin.name && value.version === plugin.version)))
      reasons.push('code_package_build_environment_mismatch');
    if (!context) return { executorId: CODE_PACKAGE_EXECUTOR, reasons: [...new Set([...reasons, 'execution_context_required'])] };
    assertContract('CapabilityCatalog', context.catalog); assertContract('TargetAddress', context.target); assertContract('DesignModuleEnvironment', context.environment);
    const fresh = (value: string | null): boolean => { const time = value ? Date.parse(value) : NaN; return Number.isFinite(time) && time <= at + 5000 && at - time <= 120000; };
    const target = context.target.kind === 'host_handle' ? context.target.metadata : context.target.kind === 'host_selector' ? context.target : undefined;
    if (!fresh(context.observedAt) || !fresh(context.catalog.observedAt)) reasons.push('environment_observation_stale');
    if (context.catalog.deviceId !== context.target.deviceId || !target || context.hostInstanceId !== target.hostInstanceId || target.targetKind !== 'Rhino' || target.scope !== 'RhinoDocument') reasons.push('execution_target_mismatch');
    if (context.catalog.routerStatus !== 'Ready' || context.catalog.hostStatus !== 'Ready') reasons.push('executor_unavailable');
    if (context.environment.runtime !== manifest.environment.runtime || context.environment.runtimeVersion !== manifest.environment.runtimeVersion) reasons.push('runtime_version_mismatch');
    for (const plugin of manifest.environment.plugins) if (!context.environment.plugins.some(value => value.name === plugin.name && value.version === plugin.version)) reasons.push('required_plugin_unavailable');
    if (!context.catalog.codeLanes.includes('CSharpCode')) reasons.push('code_lane_unavailable');
    if (!context.catalog.codeLanes.includes(CODE_PACKAGE_LANE)) reasons.push('code_package_lane_unavailable');
    return { executorId: CODE_PACKAGE_EXECUTOR, reasons: [...new Set(reasons)] };
  }

  /**
   * Freeze one instance's exact package dispatch for the existing ledger path. Never creates a run,
   * dispatches or reports success; the same instance cannot be re-prepared with different inputs.
   */
  prepare(actor: Actor, runId: string, instancePath: string[], ref: DesignModuleVersionRef, context: ModuleExecutionContext): PreparedCodePackage {
    stableIdentity(runId);
    if (!instancePath.length || instancePath.length > 16) fail(400, 'module_instance_path_invalid', 'validation', 'A bounded workflow instance path is required.');
    instancePath.forEach(stableIdentity);
    const record = this.artifacts.store.require<RunRecord>('run', runId);
    if (actor.kind !== 'user' || record.principalId !== actor.principalId) fail(403, 'module_run_forbidden', 'auth', 'Module preparation must belong to the current run owner.');
    const module = this.modules.verifySources(actor, ref);
    if (module.projectId !== record.projectId) fail(403, 'module_run_forbidden', 'auth', 'Module does not belong to this run.');
    const frozen = this.artifacts.store.get<{ instances: Array<{ instancePath: string[]; target: TargetAddress }> }>('design_workflow_run', runId)?.instances.find(value => canonicalJson(value.instancePath) === canonicalJson(instancePath))?.target;
    if (canonicalJson(frozen ?? record.run.selectedTarget ?? null) !== canonicalJson(context.target)) fail(409, 'module_target_changed', 'conflict', 'Execution context differs from the frozen instance target.');
    const assessment = this.assess(module, context);
    if (assessment.reasons.length) fail(409, 'module_executor_unavailable', 'capability', assessment.reasons.join(', '));
    const build = this.build(module)!;
    const sources = module.manifest.files.map(file => {
      const artifact = this.modules.verifyArtifact(actor, module.projectId, file.artifactRef);
      if (bytesHash(readFileSync(this.artifacts.path(file.artifactRef))) !== artifact.contentHash) fail(409, 'module_source_changed', 'conflict', 'Module source no longer matches its immutable artifact.');
      // The build must have compiled exactly these bytes at exactly these paths.
      if (!build.sources.some(value => value.path === file.path && value.contentHash === artifact.contentHash && value.artifactRef.artifactId === file.artifactRef.artifactId && value.artifactRef.version === file.artifactRef.version))
        fail(409, 'code_package_build_stale', 'conflict', 'The compiled build does not cover the current package sources.');
      return { path: file.path, artifactRef: structuredClone(file.artifactRef), contentHash: artifact.contentHash };
    });
    const entry = sources.find(value => value.path === module.manifest.entry)!, supportFiles = sources.filter(value => value !== entry);
    const key = recordKey(runId, JSON.stringify(instancePath)), identity = canonicalJson({ ref, contentHash: module.contentHash, buildId: build.buildId, target: context.target });
    return this.artifacts.store.transaction(() => {
      const old = this.artifacts.store.get<{ identity: string; prepared: PreparedCodePackage }>('prepared_code_package', key);
      if (old) {
        if (old.identity !== identity) fail(409, 'module_preparation_conflict', 'conflict', 'This instance already prepared a different package, build or target.');
        return structuredClone(old.prepared);
      }
      const prepared: PreparedCodePackage = {
        executorId: CODE_PACKAGE_EXECUTOR, moduleRef: structuredClone(ref), moduleContentHash: module.contentHash, entry, supportFiles,
        call: assertContract<CodeCall>('CodeCall', { kind: 'code', lane: 'CSharpCode', codeArtifactRef: structuredClone(entry.artifactRef), supportFiles: supportFiles.map(file => ({ path: file.path, artifactRef: structuredClone(file.artifactRef) })) }),
        build: { buildId: build.buildId, profileId: build.profileId, profileHash: build.profileHash, environment: structuredClone(build.environment), compiler: structuredClone(build.compiler), referenceSetHash: build.referenceSetHash, assemblyHash: build.assembly!.contentHash },
        hostEnvironment: { hostInstanceId: context.hostInstanceId, observedAt: context.observedAt, runtime: context.environment.runtime, runtimeVersion: context.environment.runtimeVersion, plugins: structuredClone(context.environment.plugins), catalogHash: context.catalog.catalogHash },
        target: structuredClone(context.target), effects: 'mutating_unverified', preparedAt: now(),
      };
      this.artifacts.store.put('prepared_code_package', key, { identity, prepared });
      return structuredClone(prepared);
    });
  }
}
