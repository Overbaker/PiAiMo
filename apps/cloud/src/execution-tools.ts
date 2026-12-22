// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { digest } from './store.js';
import { canonicalJson } from '@aimo/contracts';
import type { CapabilityCatalog, CodeCall, DeviceFileRef, DiscoveryResult, ExecutionPreference, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import { validateToolArguments, type JsonObject as PiJsonObject } from '@earendil-works/pi-ai';
import { modelSchemaDocument, modelToolSchema } from './tool-schema.js';
import { AGENT_BLOCKED_OPERATIONS, AGENT_OPERATION_GUIDANCE } from './agent-operation-policy.js';

/** Verification, framing and file delivery do not substitute the requested code language. */
const LANGUAGE_SUPPORT_VERSIONS: ReadonlyMap<string, string> = new Map([
  ['prepare_viewport', '1.0.0'], ['gh_prepare_preview', '1.1.0'], ['save_document_as', '1.0.0'], ['gh_save_document_as', '1.0.0'],
  // host-integration 9.4: the merged save (optional Path = save-as); the legacy save-as pins above stay for older plugins.
  ['save_document', '1.1.0'], ['gh_save_document', '1.1.0'],
  ['verify_detail_transfer', '1.0.0'], ['capture_viewport', '1.1.0'], ['get_display_state', '1.0.0'],
]);
export function isLanguageSupportOperation(operation: OperationCapability): boolean {
  if (LANGUAGE_SUPPORT_VERSIONS.get(operation.name) !== operation.version
    && !(operation.name === 'gh_prepare_preview' && operation.version === '1.2.0')) return false;
  if (['prepare_viewport', 'gh_prepare_preview', 'save_document_as', 'gh_save_document_as', 'save_document', 'gh_save_document'].includes(operation.name)) return true;
  return operation.mutability === 'read_only';
}

/** A fresh, target-specific observation supplied by the Cloud owner. */
export interface ExecutionToolSurface {
  target: TargetAddress | null;
  deviceFileRefs?: DeviceFileRef[];
  targetRef?: string;
  preference: ExecutionPreference;
  discovery?: DiscoveryResult;
  /**
   * Set when `discovery` is the action observation reused for this refresh (6.5) rather than a new device query,
   * with the basis that made it reusable; absent means the surface was observed now.
   */
  reusedObservation?: { ageMs: number; reason: string };
  /** Set when a refresh asked to reuse the action observation but observed the device again, with why (7.2). */
  refreshedObservation?: { reason: string };
}
export type { SurfaceRefresh } from './action-observation.js';
export interface ExecutionToolSelection {
  requiredScope?: 'Host' | 'RhinoDocument' | 'GhDocument' | 'GhComponent';
  candidateTargets?: TargetAddress[];
  nextStep?: string;
  parameters?: Record<string, unknown>;
  operations: OperationCapability[];
  codeLanes: CodeCall['lane'][];
  /** Requested names the catalog does not hold for this target's kind, or holds only for another kind/source. */
  unobservedNames: string[];
  /** Requested names the catalog holds for this target's kind at another scope (D20): observed, just not here. */
  scopeMismatchNames?: string[];
  /** D20: the scope the selected code lane needs when the target itself is a document; document operations stay usable. */
  codeLaneRequiredScope?: 'GhComponent';
  /** D21: for an unobserved name, up to three close names from the catalog that apply to this target. */
  suggestions?: Record<string, string[]>;
  blockedOperationNames?: string[];
  reason: 'ready' | 'target_required' | 'target_not_observed' | 'capabilities_unknown' | 'select_operations' | 'language_unavailable' | 'selection_too_large' | 'document_required' | 'component_required' | 'host_required';
}

const metadata = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;

/** Source and scope are part of an operation's identity, even when names match. */
export function operationMatchesTarget(operation: OperationCapability, target: TargetAddress): boolean {
  if (target.kind === 'router_local') return operation.source === 'router' && operation.scope === 'Host';
  const selected = metadata(target)!;
  return operation.source === 'host' && operation.scope === selected.scope && (operation.targetKind === 'Any' || operation.targetKind === selected.targetKind);
}

export function findExecutionOperation(catalog: CapabilityCatalog, target: TargetAddress, name: string, version: string): OperationCapability | undefined {
  const matches = catalog.operations.filter(operation => operation.name === name && operation.version === version && operationMatchesTarget(operation, target));
  if (matches.length > 1) throw new Error('operation_identity_ambiguous');
  return matches[0];
}

/**
 * Whether an execution writes, decided from the operation catalog alone and never from plan steps. Only an
 * operation the current catalog registers as `read_only` for this target reads; code, Composer calls, unregistered
 * operations and `mutating`/`unknown` mutability are all treated as writing.
 */
export function executionWrites(call: OperationOrCode, catalog: CapabilityCatalog | undefined, target: TargetAddress): boolean {
  const steps = call.kind === 'sequence' ? call.steps : [call];
  return !steps.every(step => {
    if (step.kind !== 'operation' || !catalog) return false;
    try { return findExecutionOperation(catalog, target, step.name, step.version)?.mutability === 'read_only'; }
    catch { return false; }
  });
}

/** The existing Rhino Python escape hatch, verified against its observed schema.
 * This maps language intent, never assumes that the operation/version is installed. */
export function isPythonOperation(operation: OperationCapability): boolean {
  const properties = operation.parameterSchema.properties as Record<string, { type?: unknown }> | undefined;
  return operation.source === 'host' && operation.targetKind === 'Rhino' && operation.scope === 'RhinoDocument'
    && operation.name === 'execute_rhinoscript_python_code'
    && properties?.Code?.type === 'string' && properties.HumanRequestedPython?.type === 'boolean';
}

function targetObserved(surface: ExecutionToolSurface): boolean {
  const { target, discovery } = surface;
  if (!target || !discovery || discovery.targets.deviceId !== target.deviceId || discovery.capabilities.deviceId !== target.deviceId) return false;
  if (target.kind === 'router_local') return discovery.capabilities.routerStatus === 'Ready';
  const selected = metadata(target)!;
  return discovery.targets.targets.some(entry => {
    const current = metadata(entry.target);
    if (entry.availability !== 'Ready' || !current || current.hostInstanceId !== selected.hostInstanceId || current.targetKind !== selected.targetKind) return false;
    if ('documentId' in selected && (!('documentId' in current) || current.documentId !== selected.documentId)) return false;
    if (selected.scope === 'GhComponent') return current.scope === 'GhDocument' || current.scope === 'GhComponent' && current.componentId === selected.componentId;
    return current.scope === selected.scope;
  });
}

/** Same source and target kind as the target, different scope: the operation exists, at another level. */
function operationAtOtherScope(operation: OperationCapability, target: TargetAddress): boolean {
  if (target.kind === 'router_local') return operation.source === 'router' && operation.scope !== 'Host';
  const selected = metadata(target)!;
  return operation.source === 'host' && operation.scope !== selected.scope && (operation.targetKind === 'Any' || operation.targetKind === selected.targetKind);
}
/** Levenshtein distance, bounded by the caller's limit only through the comparison. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length]!;
}
/** Namespace tokens that precede an operation's verb (`gh_capture_preview` → verb `capture`). */
const OPERATION_PREFIXES = new Set(['gh']);
/** The `_`-separated tokens of an operation name and its verb: the first token after a namespace prefix. */
export function operationTokens(name: string): { tokens: Set<string>; verb: string | undefined } {
  const parts = name.split('_').filter(Boolean);
  return { tokens: new Set(parts), verb: parts.length > 1 && OPERATION_PREFIXES.has(parts[0]!) ? parts[1] : parts[0] };
}
/**
 * D21: up to three candidates per name. Ranked by shared `_` tokens (a shared verb counts once more), then edit
 * distance, then name. A candidate must be within half the requested name's length, or within 0.6 of it when it
 * shares the verb, so a guessed `gh_capture_canvas` leads to `gh_capture_preview` rather than `gh_clear_canvas`.
 */
export function closeOperationNames(names: readonly string[], candidates: readonly string[]): Record<string, string[]> {
  const pool = [...new Set(candidates)];
  const suggestions: Record<string, string[]> = {};
  for (const name of names) {
    const requested = operationTokens(name);
    const close = pool.filter(candidate => candidate !== name).map(candidate => {
      const offered = operationTokens(candidate);
      const sameVerb = requested.verb !== undefined && requested.verb === offered.verb;
      const shared = [...requested.tokens].filter(token => offered.tokens.has(token)).length + (sameVerb ? 1 : 0);
      return { candidate, shared, sameVerb, distance: editDistance(name, candidate) };
    }).filter(entry => entry.distance <= name.length / 2 || entry.sameVerb && entry.distance <= name.length * 0.6)
      .sort((a, b) => b.shared - a.shared || a.distance - b.distance || (a.candidate < b.candidate ? -1 : a.candidate > b.candidate ? 1 : 0))
      .slice(0, 3).map(entry => entry.candidate);
    if (close.length) suggestions[name] = close;
  }
  return suggestions;
}
/**
 * How requested names relate to the observed catalog for this target: `holds(name)` says whether the name is
 * served here (or by the path this result points to). The rest are scope mismatches when the catalog has them for
 * the same kind at another scope, otherwise unobserved, with close applicable names suggested for the latter.
 */
function classifyNames(names: readonly string[], catalog: CapabilityCatalog, target: TargetAddress, holds: (name: string) => boolean): Pick<ExecutionToolSelection, 'unobservedNames' | 'scopeMismatchNames' | 'suggestions'> {
  const missing = names.filter(name => !holds(name));
  const scopeMismatchNames = missing.filter(name => catalog.operations.some(operation => operation.name === name && operationAtOtherScope(operation, target)));
  const unobservedNames = missing.filter(name => !scopeMismatchNames.includes(name));
  const applicable = catalog.operations.filter(operation => operationMatchesTarget(operation, target) && !AGENT_BLOCKED_OPERATIONS.has(operation.name)).map(operation => operation.name);
  const suggestions = closeOperationNames(unobservedNames, applicable);
  return { unobservedNames, ...(scopeMismatchNames.length ? { scopeMismatchNames } : {}), ...(Object.keys(suggestions).length ? { suggestions } : {}) };
}

/** Exact, task-focused execution schemas. Unknown information never means absent installation. */
export function executionToolSelection(surface: ExecutionToolSurface, operationNames: readonly string[], focus: { codeLane?: CodeCall['lane']; composeAction?: 'ComponentScaffold' | 'ComponentApply'; autoBundle?:boolean } = {}): ExecutionToolSelection {
  const empty = (reason: ExecutionToolSelection['reason']): ExecutionToolSelection => ({ operations: [], codeLanes: [], unobservedNames: [...operationNames], reason });
  if (!surface.target) return empty('target_required');
  if (!surface.discovery || surface.discovery.capabilities.completeness === 'unknown' || !surface.discovery.capabilities.observedAt) return empty('capabilities_unknown');
  if (!targetObserved(surface)) return empty('target_not_observed');
  const target = surface.target; const selected = metadata(target); const catalog = surface.discovery.capabilities;
  if ((target.kind === 'router_local' ? catalog.routerStatus : catalog.hostStatus) !== 'Ready') return empty('capabilities_unknown');
  const hostCreation = catalog.operations.filter(operation => operationNames.includes(operation.name)
    && ['gh_create_document', 'new_document'].includes(operation.name) && operation.source === 'host'
    && operation.scope === 'Host' && operation.targetKind === selected?.targetKind);
  if (selected && selected.scope !== 'Host' && surface.preference !== 'csharp' && surface.preference !== 'python' && hostCreation.length) {
    const candidateTargets = surface.discovery.targets.targets.filter(entry => {
      const candidate = metadata(entry.target);
      return entry.availability === 'Ready' && entry.target.deviceId === target.deviceId && candidate?.scope === 'Host'
        && candidate.hostInstanceId === selected.hostInstanceId && candidate.targetKind === selected.targetKind;
    }).map(entry => entry.target);
    return { ...empty('host_required'), requiredScope: 'Host', candidateTargets,
      ...classifyNames(operationNames, catalog, target, name => hostCreation.some(operation => operation.name === name) || catalog.operations.some(operation => operation.name === name && operationMatchesTarget(operation, target))),
      nextStep: candidateTargets.length
        ? 'Creation is observed at Host scope, not missing. Select the matching server-issued Host targetRef from discovery, then select this operation again. An explicit new-document request is required; do not edit an existing document instead.'
        : 'Creation is observed at Host scope, but its Host target is not currently Ready. Refresh discovery and resolve the host before execution; do not infer that Connector lacks creation support.',
    };
  }
  const requiredScope = selected && surface.preference !== 'python' && (
    (focus.codeLane === 'GhCode' || surface.preference === 'csharp' && selected.targetKind === 'Grasshopper') && catalog.codeLanes.includes('GhCode') && selected.scope !== 'GhComponent'
      ? selected.scope === 'Host' ? 'GhDocument' : 'GhComponent'
      : (focus.codeLane === 'CSharpCode' || surface.preference === 'csharp' && selected.targetKind === 'Rhino') && catalog.codeLanes.includes('CSharpCode') && selected.scope === 'Host' ? 'RhinoDocument'
      : selected.scope === 'Host' && catalog.operations.some(o => operationNames.includes(o.name) && o.scope !== 'Host' && (o.targetKind === selected.targetKind || o.targetKind === 'Any')) ? selected.targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument' : undefined);
  const scopedCandidates = (scope: NonNullable<ExecutionToolSelection['requiredScope']>) => surface.discovery!.targets.targets.filter(entry => {
    const candidate = metadata(entry.target);
    return entry.availability === 'Ready' && candidate?.hostInstanceId === selected!.hostInstanceId && candidate.targetKind === selected!.targetKind && candidate.scope === scope && (scope !== 'GhComponent' || 'documentId' in selected! && 'documentId' in candidate && candidate.documentId === selected!.documentId);
  }).map(entry => entry.target);
  const componentStep = 'Inspect the confirmed GH document for executable components. If none are observed, use an advertised creation operation under edit permission, then rediscover; Scaffold alone creates code only.';
  const applicable = catalog.operations.filter(operation => operationMatchesTarget(operation, target));
  // A Rhino code task routinely needs inspection and delivery on the same target.
  const bundledNames=surface.preference==='auto' && focus.codeLane==='CSharpCode' && focus.autoBundle!==false ? ['get_document_summary','query_objects','capture_viewport','save_document','save_document_as'] : [];
  const selectedNames=new Set([...operationNames,...bundledNames]);
  const operations = surface.preference === 'csharp' ? applicable.filter(operation => selectedNames.has(operation.name) && isLanguageSupportOperation(operation))
    : applicable.filter(operation => !AGENT_BLOCKED_OPERATIONS.has(operation.name) && (surface.preference === 'python' ? isPythonOperation(operation) || selectedNames.has(operation.name) && isLanguageSupportOperation(operation) : selectedNames.has(operation.name)));
  // D20: the GhCode lane needs a component, but on a GH document the requested document operations it observes stay
  // executable; the code lane's scope is reported beside them instead of hiding them.
  const codeLaneScope = requiredScope === 'GhComponent' && selected?.scope === 'GhDocument' && operations.length ? 'GhComponent' as const : undefined;
  if (requiredScope && selected && !codeLaneScope) return {
    ...empty(requiredScope === 'GhComponent' ? 'component_required' : 'document_required'), requiredScope,
    candidateTargets: scopedCandidates(requiredScope),
    ...classifyNames(operationNames, catalog, target, name => applicable.some(operation => operation.name === name)),
    nextStep: requiredScope === 'GhComponent' ? componentStep : 'Select an observed document in the confirmed working set, or propose its association to the user; the host itself is not a document target.',
  };
  const codeLaneNote = codeLaneScope ? { codeLaneRequiredScope: codeLaneScope, candidateTargets: scopedCandidates(codeLaneScope),
    nextStep: 'The requested document operations are executable on this GH document. The GhCode lane runs only on a GH component target: ' + componentStep } : {};
  const blockedOperationNames = operationNames.filter(name => AGENT_BLOCKED_OPERATIONS.has(name) && applicable.some(operation => operation.name === name));
  const policy = { ...codeLaneNote, ...(blockedOperationNames.length ? { blockedOperationNames, nextStep: [codeLaneNote.nextStep, AGENT_OPERATION_GUIDANCE].filter(Boolean).join(' ') } : {}) };
  const identities = new Set<string>();
  for (const operation of operations) {
    const key = canonicalJson([operation.source, operation.scope, operation.name, operation.version]);
    if (identities.has(key)) throw new Error('operation_identity_ambiguous');
    identities.add(key);
  }
  const names = classifyNames(operationNames, catalog, target, name => applicable.some(operation => operation.name === name));
  const codeLanes: CodeCall['lane'][] = [];
  if (surface.preference !== 'python' && selected) {
    if ((surface.preference === 'csharp' || focus.codeLane === 'CSharpCode') && selected.targetKind === 'Rhino' && selected.scope === 'RhinoDocument' && catalog.codeLanes.includes('CSharpCode')) codeLanes.push('CSharpCode');
    if ((surface.preference === 'csharp' || focus.codeLane === 'GhCode') && selected.targetKind === 'Grasshopper' && selected.scope === 'GhComponent' && catalog.codeLanes.includes('GhCode')) codeLanes.push('GhCode');
  }
  const oversized=():ExecutionToolSelection=>bundledNames.length ? executionToolSelection(surface,operationNames,{...focus,autoBundle:false}) : {...policy,operations,codeLanes,...names,reason:'selection_too_large'};
  let operationSchemas: Record<string, unknown>[];
  try { operationSchemas = operations.map(operation => {
    const schema = modelToolSchema('OperationCall');
    const properties = schema.properties as Record<string, unknown>;
    const parameters = modelSchemaDocument(operation.parameterSchema);
    if (surface.preference === 'python') {
      const parameterProperties = parameters.properties as Record<string, unknown>;
      parameterProperties.HumanRequestedPython = { type: 'boolean', const: true };
      parameters.required = [...new Set([...(parameters.required as string[] ?? []), 'HumanRequestedPython'])];
    }
    properties.name = { type: 'string', const: operation.name };
    properties.version = { type: 'string', const: operation.version };
    properties.parameters = parameters;
    schema.description = [operation.description, `Observed ${operation.source}/${operation.scope} operation ${operation.name}@${operation.version}.`].filter(Boolean).join(' ');
    return schema;
  }); } catch (error) {
    if (error instanceof Error && error.message === 'model_tool_schema_expansion_limit') return oversized();
    throw error;
  }
  const codeSchemas = codeLanes.map(lane => {
    const schema = modelToolSchema('CodeCall');
    (schema.properties as Record<string, unknown>).lane = { type: 'string', const: lane };
    // Package support files come only from a prepared design module, never from model-authored calls.
    delete (schema.properties as Record<string, unknown>).supportFiles;
    return schema;
  });
  const choices: Record<string, unknown>[] = [...operationSchemas, ...codeSchemas];
  if (target.kind === 'host_selector' && selected && ['RhinoDocument', 'GhDocument', 'GhComponent'].includes(selected.scope)) {
    const steps = selected.scope === 'GhComponent' ? codeSchemas : selected.scope === 'GhDocument' ? operationSchemas : [...operationSchemas, ...codeSchemas];
    if (steps.length) {
      const sequence = modelToolSchema('SequenceCall');
      const properties = sequence.properties as Record<string, Record<string, unknown>>;
      properties.steps = { ...properties.steps, items: { oneOf: steps } };
      choices.push(sequence);
    }
    if (focus.composeAction && selected.targetKind === 'Grasshopper' && surface.preference !== 'csharp' && surface.preference !== 'python' && (focus.composeAction === 'ComponentScaffold' || selected.scope === 'GhComponent' && catalog.codeLanes.includes('GhCode'))) {
      const compose = modelToolSchema('ComposeCall');
      (compose.properties as Record<string, unknown>).action = { type: 'string', const: focus.composeAction };
      choices.push(compose);
    }
  }
  if (!choices.length) return { ...policy, operations, codeLanes, ...names, reason: ['csharp', 'python'].includes(surface.preference) || focus.codeLane || focus.composeAction ? 'language_unavailable' : 'select_operations' };
  const parameters: Record<string, unknown> = {
    type: 'object', properties: {
      ...(surface.targetRef ? { targetRef: { type: 'string', const: surface.targetRef } } : {}),
      operationOrCode: { oneOf: choices },
      repairsExecutionId: { type: 'string', minLength: 1, maxLength: 128 },
      managedOutput: { type: 'object', properties: { name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\\.(?:gh|3dm)$', maxLength: 84 } }, required: ['name'], additionalProperties: false },
      inputBindings: { type: 'array', items: modelToolSchema('InputBinding'), maxItems: 128 },
      ...(surface.deviceFileRefs?.length && operations.some(operation => operation.fileParameterPointers.length) ? { deviceFileBindings: { type: 'array', maxItems: 8, items: { ...modelToolSchema('DeviceFileBinding'), properties: { ...(modelToolSchema('DeviceFileBinding').properties as Record<string, unknown>), fileRef: { enum: surface.deviceFileRefs } } } } } : {}),
    }, required: [...(surface.targetRef ? ['targetRef'] : []), 'operationOrCode', 'inputBindings'], additionalProperties: false,
  };
  // The current Antigravity converter refuses an entire tool above 10k nodes
  // or depth 64. Leave room for provider wrappers; ask for a narrower focus
  // rather than silently omitting some requested operation schemas.
  let nodes = 0;
  const withinBudget = (value: unknown, depth = 0): boolean => {
    if (++nodes > 7500 || depth > 48) return false;
    if (Array.isArray(value)) return value.every(child => withinBudget(child, depth + 1));
    if (value && typeof value === 'object') return Object.values(value).every(child => withinBudget(child, depth + 1));
    return true;
  };
  if (!withinBudget(parameters) || new TextEncoder().encode(JSON.stringify(parameters)).length > 131_072) return oversized();
  return { ...policy, parameters, operations, codeLanes, ...names, reason: 'ready' };
}

/** A model-facing copy of one runtime environment: everything but the assembly inventory, which only the server reads. */
function projectRuntimeEnvironment(environment: unknown): unknown {
  if (!environment || typeof environment !== 'object' || Array.isArray(environment)) return structuredClone(environment);
  const { assemblies, ...rest } = environment as Record<string, unknown>;
  return { ...structuredClone(rest), ...(Array.isArray(assemblies) ? { assemblyCount: assemblies.length } : {}) };
}
/** A new catalog object: operation summaries without parameter/result schemas, runtimes without assemblies. */
function projectCatalog(capabilities: unknown): unknown {
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return structuredClone(capabilities);
  const { operations, runtimeEnvironments, ...rest } = capabilities as Record<string, unknown>;
  const catalog: Record<string, unknown> = structuredClone(rest);
  if (runtimeEnvironments !== undefined) catalog.runtimeEnvironments = Array.isArray(runtimeEnvironments) ? runtimeEnvironments.map(projectRuntimeEnvironment) : structuredClone(runtimeEnvironments);
  if (operations !== undefined) catalog.operations = Array.isArray(operations) ? operations.map(operation => {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) return structuredClone(operation);
    const { parameterSchema: _parameters, resultSchema: _result, ...summary } = operation as Record<string, unknown>;
    return structuredClone(summary);
  }) : structuredClone(operations);
  return catalog;
}
/** A new observation object whose capabilities are its own, whatever the input shares. */
function projectObservation(observation: unknown): unknown {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) return structuredClone(observation);
  const { capabilities, ...rest } = observation as Record<string, unknown>;
  return { ...structuredClone(rest), ...(capabilities !== undefined ? { capabilities: projectCatalog(capabilities) } : {}) };
}

/**
 * Discovery returns a readable catalog first; parameter schemas live on the focused tool.
 *
 * D7: an explicit projection. sessions.ts builds `targetDiscovery` as a spread of one observation, so the focus and
 * that observation share one capabilities object; a whole-graph `structuredClone` keeps that alias, and replacing the
 * focus side by a pointer then deleted the catalog from both (run 052c6fdf). Every observation, and the focus, is
 * projected into objects of its own. The input, which the server keeps using for validation, is never modified.
 */
export function summarizeDiscovery(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { observations, targetDiscovery, ...rest } = value as Record<string, unknown>;
  if (!Array.isArray(observations)) return structuredClone(value);
  const result: Record<string, unknown> = { ...structuredClone(rest), observations: observations.map(projectObservation) };
  if (targetDiscovery !== undefined) result.targetDiscovery = projectObservation(targetDiscovery);
  deduplicateFocus(result);
  result.schemaSelection = 'Select a returned targetRef with aimo_discover, then choose operationNames to expose exact parameter schemas for that target. Untargeted observations are not evidence of missing capabilities on another target.';
  return result;
}
/**
 * The focused section is a spread of one entry of `observations`, so on a single-device account
 * it repeats that entry verbatim — a measured 45-operation catalog and target list twice in one
 * result (2026-09-14 sample: 112 KB for one inspection).
 *
 * Only provably identical parts are replaced by a pointer; anything that actually differs stays,
 * because a focused view that silently drops a real difference is worse than a large one.
 * Only the focus side changes: `summarizeDiscovery` gives it capabilities of its own (D7).
 */
function deduplicateFocus(result: Record<string, unknown>): void {
  const focus = result.targetDiscovery as Record<string, unknown> | undefined;
  if (!focus || typeof focus !== 'object') return;
  const catalog = focus.capabilities as Record<string, unknown> | undefined;
  const deviceId = catalog?.deviceId ?? (focus.targets as Record<string, unknown> | undefined)?.deviceId;
  const twin = (result.observations as Record<string, unknown>[]).find(observation => {
    const observed = observation?.capabilities as Record<string, unknown> | undefined;
    return !!deviceId && (observed?.deviceId ?? (observation?.targets as Record<string, unknown> | undefined)?.deviceId) === deviceId;
  });
  if (!twin) return;
  const identical = (a: unknown, b: unknown): boolean => a !== undefined && JSON.stringify(a) === JSON.stringify(b);
  if (catalog && Array.isArray(catalog.operations) && identical(catalog.operations, (twin.capabilities as Record<string, unknown> | undefined)?.operations)) {
    delete catalog.operations;
    catalog.operationsSameAs = 'observations[] for this device; the catalog is identical and is not repeated here.';
  }
  if (identical(focus.targets, twin.targets)) {
    delete focus.targets;
    focus.targetsSameAs = 'observations[] for this device; the target inventory is identical and is not repeated here.';
  }
}

/**
 * The execution tools keep one fixed, generic model schema for the whole session, so discovering or switching a
 * target never rewrites a tool definition that earlier requests were serialized against. The exact schema a
 * discovery returned is enforced here instead, through the same validator (and argument coercion) Pi applied when
 * that schema was the registered tool schema. The strict contract validator cannot compile the projected
 * SequenceCall/ComposeCall/parameter-program documents (Ajv strictTypes), so it is not used for this check.
 */
export class ExecutionSchemaMismatch extends Error {
  constructor(readonly toolName: string, readonly issues: string[], readonly changedSinceDiscovery: boolean) {
    super(`Arguments for ${toolName} do not match the current executionSchema.`);
  }
}
export function exactExecutionArguments(toolName: string, schema: Record<string, unknown>, args: Record<string, unknown>, changedSinceDiscovery: boolean): Record<string, unknown> {
  try { return validateToolArguments({ name: toolName, description: '', parameters: schema as never }, { type: 'toolCall', id: 'exact', name: toolName, arguments: args as PiJsonObject }) as Record<string, unknown>; }
  catch (error) {
    // Only the listed paths and validator messages are kept; the echoed arguments are not repeated back.
    const text = error instanceof Error ? error.message : '';
    const issues = text.split('\n\nReceived arguments:')[0]!.split('\n').filter(line => line.startsWith('  - ')).map(line => line.slice(4, 304)).slice(0, 16);
    throw new ExecutionSchemaMismatch(toolName, issues.length ? issues : ['arguments do not satisfy the exact schema'], changedSinceDiscovery);
  }
}

export const CATALOG_UNCHANGED_NOTE = 'Unchanged since this catalog (same catalogHash) was returned earlier in this context for the same device and target; use that list. Call again with fullCatalog: true to receive it here.';
/**
 * D8: which operation catalogs this session's context already holds. A catalog counts as delivered only after a
 * discovery or inspection returned it in full; within one context epoch a later result for the same device and
 * target with the same `catalogHash` carries a `catalogUnchanged` pointer instead. The epoch advances when the
 * session is created, when a continuation branch starts and after every completed compaction, since compaction can
 * remove the earlier result from the context. Targets, availability and completeness are never elided.
 */
export class CatalogDeliveryLedger {
  #epoch = 1;
  readonly #delivered = new Map<string, string>();
  get epoch(): number { return this.#epoch; }
  /** A new context epoch: nothing delivered before it can be pointed at. */
  advance(): void { this.#epoch += 1; this.#delivered.clear(); }
  /**
   * Replaces catalogs already delivered in this epoch in a `summarizeDiscovery` result (modified in place, it is a
   * fresh projection). `commit` records the catalogs this result returns in full; call it only once the result is
   * returned successfully.
   */
  elide(summary: unknown, fullCatalog = false): { value: unknown; commit: () => void } {
    const pending: [string, string][] = [];
    const epoch = this.#epoch;
    const commit = () => { if (epoch === this.#epoch) for (const [key, hash] of pending) this.#delivered.set(key, hash); };
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return { value: summary, commit };
    const result = summary as Record<string, unknown>;
    const focus = result.targetDiscovery && typeof result.targetDiscovery === 'object' ? result.targetDiscovery as Record<string, unknown> : undefined;
    const deviceOf = (section: Record<string, unknown>) => (section.capabilities as Record<string, unknown> | undefined)?.deviceId ?? (section.targets as Record<string, unknown> | undefined)?.deviceId;
    const focusDevice = focus ? deviceOf(focus) : undefined;
    const focusRef = typeof focus?.targetRef === 'string' ? focus.targetRef : '';
    const sections = [...(Array.isArray(result.observations) ? result.observations : []), ...(focus ? [focus] : [])];
    for (const section of sections) {
      if (!section || typeof section !== 'object') continue;
      const catalog = (section as Record<string, unknown>).capabilities as Record<string, unknown> | undefined;
      if (!catalog || typeof catalog !== 'object' || !Array.isArray(catalog.operations) || !catalog.operations.length) continue;
      const deviceId = deviceOf(section as Record<string, unknown>);
      if (typeof deviceId !== 'string' || typeof catalog.catalogHash !== 'string') continue;
      const key = `${epoch}:${deviceId}:${deviceId === focusDevice ? focusRef : ''}`;
      if (!fullCatalog && this.#delivered.get(key) === catalog.catalogHash) {
        delete catalog.operations;
        catalog.catalogUnchanged = { catalogHash: catalog.catalogHash, note: CATALOG_UNCHANGED_NOTE };
      } else pending.push([key, catalog.catalogHash]);
    }
    return { value: summary, commit };
  }
}

/** E12: receipts for complete reference sets, independent of catalog delivery. */
export class TargetReferenceDeliveryLedger {
  #epoch = 1;
  #delivered = new Set<string>();
  advance(): void { this.#epoch++; this.#delivered.clear(); }
  elide(summary: unknown): { value: unknown; commit: () => void } {
    const epoch = this.#epoch;
    let key: string | undefined;
    const commit = () => { if (key && epoch === this.#epoch) this.#delivered.add(key); };
    if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return { value: summary, commit };
    const value = summary as Record<string, any>;
    const focus = value.targetDiscovery;
    const deviceId = focus?.capabilities?.deviceId ?? focus?.targets?.deviceId;
    if (!Array.isArray(value.targetReferences)) return { value, commit };
    if (!deviceId) {
      const seen = new Set<string>();
      value.targetReferences = value.targetReferences.filter((ref: any) => {
        const device = ref.target?.deviceId;
        if (typeof device !== 'string' || seen.has(device)) return false;
        seen.add(device); return true;
      });
      return { value, commit };
    }
    const references = value.targetReferences.filter((ref: any) => ref.target?.deviceId === deviceId);
    value.targetReferences = references;
    delete value.schemaSelection;
    value.devices = (value.devices ?? []).filter((device: any) => device.deviceId === deviceId).map((device: any) => ({ deviceId, connectionState: device.connectionState, connectionEpoch: device.connectionEpoch }));
    // The full address is already in the reference set (or its delivered receipt).
    // Keep live availability and generation observations, without repeating that address.
    const byTarget = new Map(references.map((ref: any) => [canonicalJson(ref.target), ref.targetRef]));
    for (const section of [...(value.observations ?? []), focus]) {
      if (!Array.isArray(section?.targets?.targets)) continue;
      if (Array.isArray(section.targets.relationships)) section.targets.relationships = section.targets.relationships.map((relation: any) => {
        if (relation.observedAt !== section.targets.observedAt) return relation;
        const { observedAt: _observedAt, ...rest } = relation; return rest;
      });
      section.targets.targets = section.targets.targets.map((entry: any) => {
        const targetRef = entry.target && byTarget.get(canonicalJson(entry.target));
        return { ...(targetRef ? { targetRef } : { target: entry.target }), availability: entry.availability, displayName: entry.displayName };
      });
    }
    if (value.selectedTargetRef && references.some((ref: any) => ref.targetRef === value.selectedTargetRef && canonicalJson(ref.target) === canonicalJson(value.selectedTarget))) delete value.selectedTarget;
    if (focus?.targetsSameAs) focus.targetsSameAs = 'observations[].targets for this device';
    const twin = (value.observations ?? []).find((entry: any) => entry.capabilities?.deviceId === deviceId);
    const catalogBasis = (catalog: Record<string, unknown>) => Object.fromEntries(Object.entries(catalog).filter(([key]) => !['operations', 'operationsSameAs', 'catalogUnchanged'].includes(key)));
    if (twin?.capabilities && focus?.capabilities?.operationsSameAs && canonicalJson(catalogBasis(twin.capabilities)) === canonicalJson(catalogBasis(focus.capabilities)))
      focus.capabilities = { deviceId, catalogSameAs: 'observations[] for this device' };
    const connectionEpoch = value.devices?.find((device: any) => device.deviceId === deviceId)?.connectionEpoch;
    // Without authenticated connection identity there is no safe reuse receipt.
    if (typeof connectionEpoch !== 'string') return { value, commit };
    const hash = digest(references.map((ref: unknown) => canonicalJson(ref)).sort());
    key = canonicalJson([epoch, deviceId, connectionEpoch, hash]);
    if (this.#delivered.has(key)) {
      delete value.targetReferences;
      value.targetReferencesUnchanged = { hash, deviceId };
    } else if (references.length >= 4) {
      const defaults: Record<string, Record<string, unknown>> = {};
      for (const kind of new Set<string>(references.map((ref: any) => ref.target.kind))) {
        if (typeof kind !== 'string') continue;
        const group = references.filter((ref: any) => ref.target.kind === kind);
        const common: Record<string, unknown> = {};
        for (const field of ['deviceId', 'hostInstanceId', 'targetKind', 'scope', 'documentId', 'targetGeneration']) {
          if (!group.every((ref: any) => ['string', 'number'].includes(typeof ref.target[field]))) continue;
          const counts = new Map<string, number>();
          for (const ref of group) counts.set(JSON.stringify(ref.target[field]), (counts.get(JSON.stringify(ref.target[field])) ?? 0) + 1);
          const [entry] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
          if (entry && entry[1] > 1) common[field] = JSON.parse(entry[0]);
        }
        if (kind === 'host_handle' && group.every((ref: any) => ref.target.metadata)) {
          const metadata: Record<string, unknown> = {};
          for (const field of ['hostInstanceId', 'targetKind', 'scope', 'documentId', 'targetGeneration']) {
            if (!group.every((ref: any) => ['string', 'number'].includes(typeof ref.target.metadata[field]))) continue;
            const counts = new Map<string, number>();
            for (const ref of group) counts.set(JSON.stringify(ref.target.metadata[field]), (counts.get(JSON.stringify(ref.target.metadata[field])) ?? 0) + 1);
            const [entry] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
            if (entry && entry[1] > 1) metadata[field] = JSON.parse(entry[0]);
          }
          if (Object.keys(metadata).length) common.metadata = metadata;
        }
        defaults[kind] = common;
      }
      const compact = references.map((ref: any) => ({ ...ref, target: Object.fromEntries(Object.entries(ref.target).filter(([field, entry]) => defaults[ref.target.kind]?.[field] !== entry).map(([field, entry]) =>
        [field, field === 'metadata' && entry && typeof entry === 'object' ? Object.fromEntries(Object.entries(entry).filter(([key, item]) => (defaults[ref.target.kind]?.metadata as Record<string, unknown> | undefined)?.[key] !== item)) : entry])) }));
      const note = 'Recursively merge targetReferenceDefaults[target.kind] then target. Execute by targetRef.';
      if (JSON.stringify({ targetReferences: compact, targetReferenceDefaults: defaults, targetReferenceEncoding: note }).length < JSON.stringify({ targetReferences: references }).length) {
        value.targetReferences = compact; value.targetReferenceDefaults = defaults; value.targetReferenceEncoding = note;
      }
    }
    return { value, commit };
  }
}

/** Remove schema annotations only; constraints and property names are kept byte-for-byte. */
export function compactExecutionSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const walk = (value: any): any => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (['description', 'title', '$comment'].includes(key)) continue;
      if (['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas'].includes(key) && child && typeof child === 'object')
        result[key] = Object.fromEntries(Object.entries(child).map(([name, definition]) => [name, walk(definition)]));
      else if (['oneOf', 'anyOf', 'allOf', 'prefixItems'].includes(key) && Array.isArray(child)) result[key] = child.map(walk);
      else if (['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else', 'propertyNames'].includes(key)) result[key] = walk(child);
      else result[key] = child;
    }
    return result;
  };
  const plain = walk(schema) as Record<string, unknown>;
  // Share repeated schemas such as operation alternatives repeated inside SequenceCall.
  // Only schema positions are visited; property names and literal const/enum objects stay intact.
  const children = (node: any, visit: (value: any) => any): any => Object.fromEntries(Object.entries(node).map(([key, value]) => {
    if (['properties', '$defs', 'definitions', 'patternProperties', 'dependentSchemas'].includes(key) && value && typeof value === 'object')
      return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, visit(child)]))];
    if (['oneOf', 'anyOf', 'allOf', 'prefixItems'].includes(key) && Array.isArray(value)) return [key, value.map(visit)];
    if (['items', 'additionalProperties', 'contains', 'not', 'if', 'then', 'else', 'propertyNames'].includes(key)) return [key, visit(value)];
    return [key, value];
  }));
  const counts = new Map<string, number>();
  const count = (node: any): any => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const key = JSON.stringify(node); counts.set(key, (counts.get(key) ?? 0) + 1);
    children(node, count); return node;
  };
  count(plain);
  const names = new Map<string, string>();
  for (const [key, count] of counts) if (count > 1 && key.length > 160 && !key.includes('"$id"') && !key.includes('"$ref"')) {
    let name = 'aimoShared' + names.size;
    while (Object.hasOwn(plain.$defs as object ?? {}, name)) name += '_';
    names.set(key, name);
  }
  const encode = (node: any): any => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const name = names.get(JSON.stringify(node));
    return name ? { $ref: '#/$defs/' + name } : children(node, encode);
  };
  const result = encode(plain) as Record<string, unknown>;
  if (names.size) result.$defs = { ...(plain.$defs as object ?? {}), ...Object.fromEntries([...names].map(([key, name]) => [name, children(JSON.parse(key), encode)])) };
  return JSON.stringify(result).length < JSON.stringify(plain).length ? result : plain;
}
