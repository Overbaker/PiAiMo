// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCatalog, DiscoveryResult, OperationCapability, TargetAddress } from '@aimo/contracts';
import type { ExecuteInput, HostContext, HostResult, ScopeResult } from '@aimo/host-api';
import { findExecutionOperation } from '../execution-tools.js';
import { targetIdentity, targetWithin } from '../working-set.js';
import type { AdmissionDependencies, ResolvedHostTarget } from './admission-service.js';
import type { HostAuthority } from './authorization.js';
import { refusal, success } from './conversation-gate.js';
import { bindScopedRhinoOutput, type RhinoOutputBinding } from './rhino-output.js';
import { normalizeFilePath, saveDestinations, saveDestinationsMatch, type SaveDestination } from './save-destinations.js';
import { targetIncarnation } from './target-refs.js';

export interface AffectedTarget {
  targetRef: string;
  incarnation: string;
  target: TargetAddress;
  write: boolean;
}

const metadata = (target: TargetAddress) => target.kind === 'host_handle' ? target.metadata : target;
const fieldKey = (key: string) => key.replace(/[_-]/g, '').toLowerCase();
const documentFields = new Set(['documentid', 'rhinodocumentid', 'ghdocumentid']);
const identifierField = (key: string) => /(?:document|target|device|hostinstance).*(?:ids?|refs?|identifiers?|guids?|uuids?|handles?|addresses?|selectors?|serialnumbers?)$/.test(fieldKey(key))
  || ['document', 'target'].includes(fieldKey(key));

export const narrowOperationJustifications: Readonly<Record<string, string>> = {
  'save_document@1.1.0': 'AiMo.Rhino/Operations/DocumentLifecycleOperations.cs:135 saves context.Document to its backing or bound output path without switching documents or running another solution.',
  'gh_save_document@1.1.0': 'AiMo.Grasshopper/Operations/GhDocumentLifecycleOperations.cs:72 saves context.Document to its backing or bound output path without switching canvases or solving another document.',
};

type OperationAuthority = Pick<OperationCapability, 'name' | 'version' | 'mutability'>;

export function operationRequiresInstanceAuthority(operation: OperationAuthority): boolean {
  return operation.mutability !== 'read_only' && !Object.hasOwn(narrowOperationJustifications, `${operation.name}@${operation.version}`);
}

export function requiresInstanceAuthority(input: Pick<ExecuteInput, 'call'>, target: Pick<ResolvedHostTarget, 'target' | 'catalog'>): boolean {
  const steps = input.call.kind === 'sequence' ? input.call.steps : [input.call];
  return steps.some(step => {
    if (step.kind === 'code') return true;
    const operation = findExecutionOperation(target.catalog, target.target, step.name, step.version);
    return !operation || operationRequiresInstanceAuthority(operation);
  });
}

function instanceDocument(hostTarget: TargetAddress, document: TargetAddress): boolean {
  const host = metadata(hostTarget), meta = metadata(document);
  return document.deviceId === hostTarget.deviceId && 'hostInstanceId' in host && 'hostInstanceId' in meta
    && meta.hostInstanceId === host.hostInstanceId && ['RhinoDocument', 'GhDocument'].includes(meta.scope);
}

function instanceDocuments(target: TargetAddress, discovery?: DiscoveryResult) {
  if (!discovery || !('hostInstanceId' in metadata(target))) return undefined;
  return discovery.targets.targets.filter(document => instanceDocument(target, document.target));
}

export function opaqueInstanceTargetsMatch(input: Pick<ExecuteInput, 'call'>, target: TargetAddress,
  discovery: DiscoveryResult | undefined, affected: readonly AffectedTarget[], catalog: CapabilityCatalog): boolean {
  if (!requiresInstanceAuthority(input, { target, catalog })) return true;
  const documents = instanceDocuments(target, discovery);
  if (!documents) return false;
  const bound = affected.filter(effect => effect.write && instanceDocument(target, effect.target));
  return documents.every(document => affected.some(effect => effect.write && targetIdentity(effect.target) === targetIdentity(document.target)
    && effect.incarnation === targetIncarnation(document.target)))
    && bound.every(effect => documents.some(current => targetIdentity(current.target) === targetIdentity(effect.target)));
}

function assertIdentifierFields(value: unknown, operation: OperationCapability, schema = false): boolean {
  if (!value || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every(item => assertIdentifierFields(item, operation, schema));
  for (const [key, item] of Object.entries(value)) {
    const normalized = fieldKey(key);
    if (identifierField(key) && !documentFields.has(normalized) && normalized !== 'targetref'
      && !(operation.name === 'project_curve' && normalized === 'targetids')) return false;
    if (schema && ['description', 'title', 'default', 'examples', 'enum', 'const'].includes(key)) continue;
    if (!assertIdentifierFields(item, operation, schema)) return false;
  }
  return true;
}

/** The target's identity without display name or generation, which may change without changing the document. */
export function stableAddress(target: TargetAddress): TargetAddress {
  const address = structuredClone(target);
  const meta = metadata(address);
  if ('targetKind' in meta) { delete meta.displayName; delete meta.targetGeneration; }
  return address;
}

export function affectedScopePermits(scope: ScopeResult, affected: readonly AffectedTarget[]): boolean {
  return affected.every(target => scope.entries.some(entry => entry.targetRef === target.targetRef && (!target.write || entry.role !== 'reference')));
}

export function affectedTargetMatches(effect: AffectedTarget, resolved: ResolvedHostTarget): boolean {
  return resolved.incarnation === effect.incarnation && targetIdentity(resolved.target) === targetIdentity(effect.target);
}

export async function resolveAffectedTargets(
  context: HostContext, input: ExecuteInput, named: ResolvedHostTarget, scope: ScopeResult,
  authority: HostAuthority, dependencies: Pick<AdmissionDependencies, 'target' | 'discovery' | 'workingSet'>,
): Promise<HostResult<{ target: TargetAddress; affectedTargets: AffectedTarget[]; saveDestinations: SaveDestination[]; rhinoOutput?: RhinoOutputBinding }>> {
  const candidates = new Map<string, ResolvedHostTarget>([[input.targetRef, named]]);
  for (const entry of scope.entries) {
    if (candidates.has(entry.targetRef)) continue;
    const resolved = await dependencies.target(context, entry.targetRef, false);
    if (resolved.ok) candidates.set(entry.targetRef, resolved.value);
  }
  const affected = new Map<string, AffectedTarget>();
  const add = (ref: string, write: boolean): boolean => {
    const candidate = candidates.get(ref);
    const role = scope.entries.find(entry => entry.targetRef === ref)?.role;
    if (!candidate || !role || write && role === 'reference' || !authority.device(context, candidate.target.deviceId).ok) return false;
    const previous = affected.get(ref);
    affected.set(ref, { targetRef: ref, incarnation: candidate.incarnation, target: stableAddress(candidate.target), write: write || previous?.write === true });
    return true;
  };
  const matchingDocument = (id: string, kind: string, base: TargetAddress): string | undefined => {
    const host = metadata(base);
    return [...candidates].find(([, candidate]) => {
      const meta = metadata(candidate.target);
      return candidate.target.deviceId === base.deviceId && 'hostInstanceId' in host && 'hostInstanceId' in meta
        && meta.hostInstanceId === host.hostInstanceId && meta.targetKind === kind && 'documentId' in meta
        && meta.documentId.toLowerCase() === id.toLowerCase() && ['RhinoDocument', 'GhDocument'].includes(meta.scope);
    })?.[0];
  };
  const pathReferences = (path: string, write: boolean, folder = false): boolean => {
    if (path === 'aimo-managed-output' && input.call.kind === 'operation' && input.call.managedOutput) return true;
    const discovery = dependencies.discovery?.(named.target);
    for (const document of discovery?.targets.targets ?? []) {
      if (!document.filePath) continue;
      const observed = normalizeFilePath(document.filePath), requested = normalizeFilePath(path);
      if (observed !== requested && !(folder && observed.startsWith(requested.replace(/\/$/, '') + '/'))) continue;
      const ref = [...candidates].find(([, candidate]) => targetWithin(candidate.target, document.target))?.[0];
      if (!ref || !add(ref, write)) return false;
    }
    return true;
  };
  const references = (parameters: unknown, operation: OperationCapability, write: boolean): boolean => {
    if (!parameters || typeof parameters !== 'object') return true;
    if (Array.isArray(parameters)) return parameters.every(value => references(value, operation, write));
    for (const [key, value] of Object.entries(parameters)) {
      const field = fieldKey(key);
      if (documentFields.has(field) && value !== undefined && value !== null && value !== '') {
        const meta = metadata(named.target);
        const kind = field === 'rhinodocumentid' ? 'Rhino' : field === 'ghdocumentid' ? 'Grasshopper' : 'targetKind' in meta ? meta.targetKind : operation.targetKind;
        if (typeof value !== 'string') return false;
        const ref = matchingDocument(value, kind, named.target);
        if (!ref || !add(ref, write)) return false;
      } else if (field === 'targetref' && value !== undefined && value !== null) {
        if (typeof value !== 'string' || !add(value, write)) return false;
      } else if (typeof value === 'string' && /path$/i.test(key)) {
        if (!pathReferences(value, write, field === 'folderpath')) return false;
      }
      if (!references(value, operation, write)) return false;
    }
    return true;
  };
  const steps = input.call.kind === 'sequence' ? input.call.steps : [input.call];
  const opaque = requiresInstanceAuthority(input, named);
  if (opaque) {
    const documents = instanceDocuments(named.target, dependencies.discovery?.(named.target));
    if (!documents) return refusal('scope_forbidden', 'This write requires an observed host instance and its document set.');
    const missing: string[] = [];
    for (const document of documents) {
      const ref = [...candidates].find(([, candidate]) => targetIdentity(candidate.target) === targetIdentity(document.target))?.[0];
      if (!ref || !add(ref, true)) {
        const meta = metadata(document.target);
        missing.push(document.displayName || ('documentId' in meta ? meta.documentId : targetIdentity(document.target)));
      }
    }
    if (missing.length) return refusal('scope_forbidden', `This write needs write scope for host-instance documents: ${missing.join(', ')}. Propose a scope change for these documents.`);
  }
  const destinations: SaveDestination[] = [];
  for (const [index, step] of steps.entries()) {
    const operation = step.kind === 'operation' ? findExecutionOperation(named.catalog, named.target, step.name, step.version) : undefined;
    const write = step.kind === 'code' || operation?.mutability !== 'read_only';
    if (step.kind === 'operation' && operation) {
      const bound = saveDestinations(operation.name, step.parameters,
        operation.fileParameterPointers.flatMap(pointer => pointerValues(step.parameters, pointer)), index,
        named.target, dependencies.discovery?.(named.target), input.call.kind === 'operation' && !!input.call.managedOutput);
      if (!bound || bound.some(destination => !destination.managed && !pathReferences(destination.path, true))) {
        return refusal('scope_forbidden', 'A save/export destination is unobserved or outside the accepted write scope.');
      }
      destinations.push(...bound);
    }
    if (step.kind === 'operation' && (!operation || !assertIdentifierFields(operation.parameterSchema, operation, true) || !assertIdentifierFields(step.parameters, operation)
      || !references(step.parameters, operation, write)
      || operation.fileParameterPointers.some(pointer => pointerValues(step.parameters, pointer).some(path => typeof path !== 'string' || !pathReferences(path, write))))) {
      return refusal('scope_forbidden', 'Operation target parameters are unclassified or outside the accepted scope.');
    }
    if (!add(input.targetRef, write)) return refusal('scope_forbidden', 'The named target does not permit this effect.');
  }
  let boundTarget = named.target;
  let rhinoOutput: RhinoOutputBinding | undefined;
  for (const effect of [...affected.values()]) {
    if (!effect.write) continue;
    const candidate = candidates.get(effect.targetRef)!;
    const meta = metadata(candidate.target);
    if (opaque && effect.targetRef !== input.targetRef) continue;
    if (!('targetKind' in meta) || meta.targetKind !== 'Grasshopper') continue;
    const bound = await bindScopedRhinoOutput(context, candidate, { ...input, targetRef: effect.targetRef }, scope,
      dependencies.target, dependencies.discovery?.(candidate.target), dependencies.workingSet?.(context), effect.write);
    if (!bound.ok) return bound;
    if (effect.targetRef === input.targetRef) { boundTarget = bound.value.target; rhinoOutput = bound.value.rhinoOutput; }
    if (bound.value.rhinoOutput && !add(bound.value.rhinoOutput.targetRef, effect.write)) return refusal('scope_forbidden', 'The Rhino output does not permit this effect.');
  }
  for (const [step, call] of steps.entries()) {
    if (call.kind !== 'operation' || call.name !== 'gh_associate_rhino_document' || call.parameters?.Persist !== true) continue;
    if (!rhinoOutput) return refusal('scope_forbidden', 'Persistent association requires a bound Rhino document.');
    for (const sourceTarget of [named.target, rhinoOutput.target]) {
      const document = dependencies.discovery?.(sourceTarget).targets.targets.find(document => targetWithin(document.target, sourceTarget));
      if (!document?.filePath || !pathReferences(document.filePath, true)) return refusal('scope_forbidden', 'Persistent association save destinations need observed backing paths and write authority.');
      destinations.push({ step, path: normalizeFilePath(document.filePath), implicit: true, sourceTarget: stableAddress(sourceTarget) });
    }
  }
  for (const effect of affected.values()) {
    const checked = await dependencies.target(context, effect.targetRef, effect.write);
    if (!checked.ok || !affectedTargetMatches(effect, checked.value)) {
      return refusal('scope_forbidden', 'An affected target is unobserved or changed during admission.');
    }
  }
  if (!saveDestinationsMatch(destinations, named.target, dependencies.discovery?.(named.target), [...affected.values()])) {
    return refusal('scope_forbidden', 'A save/export destination changed during admission.');
  }
  if (!opaqueInstanceTargetsMatch(input, named.target, dependencies.discovery?.(named.target), [...affected.values()], named.catalog)) {
    return refusal('scope_forbidden', 'The host-instance document set changed during admission. Re-admit with the current scope.');
  }
  return success({ target: boundTarget, affectedTargets: [...affected.values()].sort((a, b) => a.targetRef < b.targetRef ? -1 : a.targetRef > b.targetRef ? 1 : 0), saveDestinations: destinations, ...(rhinoOutput ? { rhinoOutput } : {}) });
}

function pointerValues(parameters: unknown, pointer: string): unknown[] {
  let values: unknown[] = [parameters];
  for (const part of pointer.slice(1).split('/').map(value => value.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    values = values.flatMap(value => value && typeof value === 'object'
      ? part === '*' ? Object.values(value) : part in value ? [(value as Record<string, unknown>)[part]] : [] : []);
  }
  return values.filter(value => value !== undefined && value !== null && value !== '');
}
