// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, DesignModuleEnvironment, DesignModuleVersion, DesignModuleVersionRef, DiscoveryResult, JsonObject, ParameterProgram, TargetAddress } from '@aimo/contracts';
import { assertContract, assertSchema, canonicalJson, materializeOperation, programReferences, validateProgram } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import type { RunRecord } from '../records.js';
import { loadAuthorizedProgram, prepareProgramDefinition, type PreparedProgram } from '../parameter-programs.js';
import { fail } from '../store.js';
import { recordKey, stableIdentity } from './inputs.js';
import type { DesignModules } from './modules.js';
import { CodePackageExecutor, type PreparedCodePackage } from './code-package-executor.js';

/** Server-observed evidence only. It is not a client grant or a replacement for dispatch authorization. */
export interface ModuleExecutionContext {
  hostInstanceId: string;
  environment: DesignModuleEnvironment;
  catalog: CapabilityCatalog;
  target: TargetAddress;
  observedAt: string;
}
export interface ModuleExecutorAssessment { executorId?: string; reasons: string[] }
/**
 * A code-package dispatch in the existing prepared-program shape. `call` carries `supportFiles`, which the
 * canonical CodeCall does not define yet; the cast below is a temporary seam until the protocol owner adds
 * `CodeCall.supportFiles` (ExecutionSubmit validation rejects it before then, so nothing is dispatched).
 */
export type PreparedModule = PreparedProgram & { codePackage?: PreparedCodePackage };

/** Use a fresh targeted DeviceGateway discovery; absence/ambiguity never becomes a guessed version. */
export function moduleExecutionContext(module: DesignModuleVersion, discovery: DiscoveryResult, target: TargetAddress): ModuleExecutionContext | undefined {
  if (target.kind === 'router_local' || discovery.capabilities.deviceId !== target.deviceId) return undefined;
  const hostInstanceId = target.kind === 'host_handle' ? target.metadata.hostInstanceId : target.hostInstanceId;
  const candidates = (discovery.capabilities.runtimeEnvironments ?? []).filter(value => value.hostInstanceId === hostInstanceId && value.runtime === module.manifest.environment.runtime);
  if (candidates.length !== 1) return undefined;
  const observed = candidates[0]!;
  // The manifest uses loaded assembly identity/version, never installation paths or branding aliases.
  const plugins = module.manifest.environment.plugins.flatMap(required => {
    const match = observed.assemblies.find(value => value.name === required.name && value.version === required.version);
    return match ? [{ name: match.name, version: match.version }] : [];
  });
  return { hostInstanceId, target: structuredClone(target), observedAt: observed.observedAt, catalog: structuredClone(discovery.capabilities), environment: { runtime: observed.runtime, runtimeVersion: observed.runtimeVersion, plugins } };
}

export class ModuleExecutorRegistry {
  readonly codePackages: CodePackageExecutor;
  constructor(private readonly modules: DesignModules, private readonly artifacts: Artifacts) {
    this.codePackages = new CodePackageExecutor(modules, artifacts);
  }

  assess(module: DesignModuleVersion, program: ParameterProgram | undefined, context?: ModuleExecutionContext, at = Date.now()): ModuleExecutorAssessment {
    if (module.manifest.kind === 'code_package') return this.codePackages.assess(module, context, at);
    if (module.manifest.kind !== 'parameter_program' || !program || module.manifest.environment.runtime !== 'rhino') return { reasons: ['executor_not_registered'] };
    const executorId = program.execution.kind === 'code' ? 'parameter-code-v1' : 'parameter-operation-v1';
    if (!context) return { executorId, reasons: ['execution_context_required'] };
    assertContract('CapabilityCatalog', context.catalog); assertContract('TargetAddress', context.target); assertContract('DesignModuleEnvironment', context.environment);
    const reasons: string[] = [], target = context.target.kind === 'host_handle' ? context.target.metadata : context.target.kind === 'host_selector' ? context.target : undefined;
    const fresh = (value: string | null): boolean => { const time = value ? Date.parse(value) : NaN; return Number.isFinite(time) && time <= at + 5000 && at - time <= 120000; };
    if (!fresh(context.observedAt) || !fresh(context.catalog.observedAt)) reasons.push('environment_observation_stale');
    if (context.catalog.deviceId !== context.target.deviceId || !target || context.hostInstanceId !== target.hostInstanceId) reasons.push('execution_target_mismatch');
    if (context.catalog.routerStatus !== 'Ready' || context.catalog.hostStatus !== 'Ready') reasons.push('executor_unavailable');
    const expected = module.manifest.environment;
    if (context.environment.runtime !== expected.runtime || context.environment.runtimeVersion !== expected.runtimeVersion) reasons.push('runtime_version_mismatch');
    for (const plugin of expected.plugins) if (!context.environment.plugins.some(value => value.name === plugin.name && value.version === plugin.version)) reasons.push('required_plugin_unavailable');
    if (program.execution.kind === 'code') {
      if (!context.catalog.codeLanes.includes(program.execution.lane)) reasons.push('code_lane_unavailable');
      if (target && target.targetKind !== (program.execution.lane === 'GhCode' ? 'Grasshopper' : 'Rhino')) reasons.push('execution_target_mismatch');
      if (module.manifest.effects === 'read_only') reasons.push('effects_not_verified');
    } else {
      const execution = program.execution;
      const operation = context.catalog.operations.find(value => value.name === execution.name && value.version === execution.version);
      if (!operation) reasons.push('operation_version_unavailable');
      else {
        try { assertSchema(operation.parameterSchema, materializeOperation(program)); }
        catch { reasons.push('operation_parameters_incompatible'); }
        if (target && (operation.targetKind !== 'Any' && operation.targetKind !== target.targetKind || operation.scope !== target.scope)) reasons.push('execution_target_mismatch');
        if (module.manifest.effects === 'read_only' && operation.mutability !== 'read_only') reasons.push('effects_not_verified');
      }
    }
    return { executorId, reasons: [...new Set(reasons)] };
  }

  /** Prepares existing OperationOrCode DTOs; never creates a run, dispatches, or reports execution success. */
  prepare(actor: Actor, runId: string, instancePath: string[], ref: DesignModuleVersionRef, parameters: JsonObject | undefined, context: ModuleExecutionContext): PreparedModule {
    stableIdentity(runId);
    if (!instancePath.length || instancePath.length > 16) fail(400, 'module_instance_path_invalid', 'validation', 'A bounded workflow instance path is required.');
    instancePath.forEach(stableIdentity);
    const record = this.artifacts.store.require<RunRecord>('run', runId);
    if (actor.kind !== 'user' || record.principalId !== actor.principalId) fail(403, 'module_run_forbidden', 'auth', 'Module preparation must belong to the current run owner.');
    const module = this.modules.verifySources(actor, ref);
    if (module.manifest.kind === 'code_package') {
      // Package inputs are its source files; values here would otherwise be silently dropped.
      if (parameters && Object.keys(parameters).length) fail(400, 'module_parameters_unsupported', 'validation', 'A code package module does not accept program parameters.');
      const prepared = this.codePackages.prepare(actor, runId, instancePath, ref, context);
      return {
        call: structuredClone(prepared.call),
        bindings: [], artifactRefs: [prepared.entry.artifactRef, ...prepared.supportFiles.map(file => file.artifactRef)].map(value => structuredClone(value)),
        codePackage: prepared,
      };
    }
    if (module.projectId !== record.projectId || !module.manifest.programRef) fail(403, 'module_run_forbidden', 'auth', 'Module does not belong to this run or has no compatible program.');
    const source = loadAuthorizedProgram(this.artifacts, actor, record.projectId, module.manifest.programRef);
    const program = validateProgram({ ...source, values: parameters ?? source.values });
    for (const input of programReferences(program)) this.modules.verifyArtifact(actor, record.projectId, input);
    // A workflow run freezes one target per instance; other runs keep their single selected target.
    const frozen = this.artifacts.store.get<{ instances: Array<{ instancePath: string[]; target: TargetAddress }> }>('design_workflow_run', runId)?.instances.find(value => canonicalJson(value.instancePath) === canonicalJson(instancePath))?.target;
    if (canonicalJson(frozen ?? record.run.selectedTarget ?? null) !== canonicalJson(context.target)) fail(409, 'module_target_changed', 'conflict', 'Execution context differs from the frozen instance target.');
    const assessment = this.assess(module, program, context);
    if (assessment.reasons.length) fail(409, 'module_executor_unavailable', 'capability', assessment.reasons.join(', '));
    const key = recordKey(runId, JSON.stringify(instancePath)), identity = canonicalJson({ ref, parameters: program.values, target: context.target });
    return this.artifacts.store.transaction(() => {
      const old = this.artifacts.store.get<{ identity: string; prepared: PreparedProgram }>('prepared_design_module', key);
      if (old) {
        if (old.identity !== identity) fail(409, 'module_preparation_conflict', 'conflict', 'This instance already prepared different frozen inputs.');
        return structuredClone(old.prepared);
      }
      // The generation guard must name this instance's own document, not the run's first target.
      const prepared = prepareProgramDefinition(this.artifacts, frozen ? { ...record, run: { ...record.run, selectedTarget: frozen } } : record, module.manifest.programRef!, program);
      this.artifacts.store.put('prepared_design_module', key, { identity, prepared, moduleRef: ref, instancePath, executorId: assessment.executorId, catalogHash: context.catalog.catalogHash, environment: context.environment, hostInstanceId: context.hostInstanceId, environmentObservedAt: context.observedAt });
      return structuredClone(prepared);
    });
  }
}
