// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowLaunchModelText } from './workflow-launch-model.text.js';
import type { ConversationWorkingSet, DesignDocumentRole, ErrorDetails, DesignPortSchema, DesignWorkflowNode, DesignWorkflowRelation, DesignWorkflowRunInput, DesignWorkflowSnapshot, DesignWorkflowVersion, JsonValue, WorkingSetEntry } from '@aimo/contracts/web';
import { targetMetadata } from '../target-presentation.js';
import { workflowRefusalText } from './workflow-run-model.js';

/**
 * Pure pieces of "freeze and run": what a frozen snapshot needs before the service can accept a run
 * (document-role bindings, root public inputs, executable leaves), and how refusals map back onto the
 * exact instance path. Nothing here decides admission; the service re-checks everything.
 */

export interface LaunchInstance { instancePath: string[]; node: DesignWorkflowNode; titles: string[] }
export interface LaunchRole { key: string; scopePath: string[]; scopeTitle: string; role: DesignDocumentRole }
export interface LaunchPlan { instances: LaunchInstance[]; leaves: LaunchInstance[]; roles: LaunchRole[]; incomplete: boolean }
export interface LaunchIssue { instancePath?: string[]; title?: string; text: string }

type Definition = Pick<DesignWorkflowSnapshot, 'nodes' | 'documentRoles'>;
export const roleKey = (scopePath: readonly string[], roleId: string): string => JSON.stringify([scopePath, roleId]);
const MAX_DEPTH = 16, MAX_INSTANCES = 2000;

/**
 * Expands the frozen snapshot through its exact subworkflow versions the way the service compiles it:
 * every scope's document roles (all must be bound) and every executable leaf with its instance path.
 */
export async function expandSnapshot(snapshot: Definition & { title: string }, load: (ref: { workflowId: string; version: number }) => Promise<Pick<DesignWorkflowVersion, 'nodes' | 'documentRoles' | 'title'>>): Promise<LaunchPlan> {
  const plan: LaunchPlan = { instances: [], leaves: [], roles: [], incomplete: false };
  const cache = new Map<string, Promise<Pick<DesignWorkflowVersion, 'nodes' | 'documentRoles' | 'title'>>>();
  const visit = async (definition: Definition, prefix: string[], titles: string[], ancestors: string[]): Promise<void> => {
    for (const role of definition.documentRoles ?? []) plan.roles.push({ key: roleKey(prefix, role.roleId), scopePath: [...prefix], scopeTitle: titles.join(' › '), role });
    for (const node of definition.nodes) {
      if (plan.instances.length >= MAX_INSTANCES) { plan.incomplete = true; return; }
      const instance: LaunchInstance = { instancePath: [...prefix, node.instanceId], node, titles: [...titles, node.title] };
      plan.instances.push(instance);
      if (node.kind !== 'subworkflow') { plan.leaves.push(instance); continue; }
      const ref = node.workflowRef, key = ref && JSON.stringify([ref.workflowId, ref.version]);
      if (!ref || !key || ancestors.includes(key) || instance.instancePath.length >= MAX_DEPTH) { plan.incomplete = true; continue; }
      if (!cache.has(key)) cache.set(key, load(ref));
      let child: Awaited<ReturnType<typeof load>>;
      try { child = await cache.get(key)!; } catch { plan.incomplete = true; continue; }
      await visit(child, instance.instancePath, instance.titles, [...ancestors, key]);
    }
  };
  await visit(snapshot, [], [snapshot.title], []);
  return plan;
}

const executable = new Set(['action', 'module']);
/** The service's admission rules that can be checked on the frozen definition, each on its exact instance. */
export function launchIssues(plan: LaunchPlan): LaunchIssue[] {
  const issues: LaunchIssue[] = [];
  if (plan.incomplete) issues.push({ text: workflowLaunchModelText.incomplete });
  if (!plan.leaves.length) issues.push({ text: workflowLaunchModelText.noSteps });
  if (plan.leaves.length > 64) issues.push({ text: workflowLaunchModelText.tooManySteps(plan.leaves.length) });
  for (const leaf of plan.leaves) {
    const title = leaf.titles.slice(1).join(' › ') || leaf.node.title;
    if (!executable.has(leaf.node.kind)) issues.push({ instancePath: leaf.instancePath, title, text: workflowLaunchModelText.resourceStep(title) });
    else if (!leaf.node.documentRoleId) issues.push({ instancePath: leaf.instancePath, title, text: workflowLaunchModelText.missingRole(title) });
  }
  return issues;
}

/** Working-set documents that may fill a role: authorized, of the exact software and scope, writable when the role writes. */
export function roleCandidates(role: DesignDocumentRole, scope: ConversationWorkingSet | undefined): WorkingSetEntry[] {
  return (scope?.entries ?? []).filter(entry => {
    if (!entry.target || entry.role === 'reference') return false;
    if (role.use !== 'read' && entry.role !== 'edit' && entry.role !== 'output') return false;
    const metadata = targetMetadata(entry.target);
    return metadata?.targetKind === role.targetKind && metadata.scope === role.scope;
  });
}

const useText: Record<DesignDocumentRole['use'], string> = { read: workflowLaunchModelText.read, edit: workflowLaunchModelText.edit, output: workflowLaunchModelText.output };
export function roleBlocker(role: LaunchRole, candidates: WorkingSetEntry[], selected: string | undefined): string | undefined {
  if (!candidates.length) return workflowLaunchModelText.noRoleDocument(role.role.title, role.role.targetKind, role.role.use === 'read' ? workflowLaunchModelText.readable : workflowLaunchModelText.editable, useText[role.role.use]);
  if (candidates.length > 1 && !candidates.some(entry => entry.entryId === selected)) return workflowLaunchModelText.chooseDocument(role.role.title);
  return undefined;
}

export type LaunchFieldKind = 'number' | 'integer' | 'boolean' | 'string' | 'json';
export interface LaunchField { portId: string; title: string; schema: DesignPortSchema; required: boolean; kind: LaunchFieldKind; initial: string | boolean }
const scalar: Record<string, (value: JsonValue) => boolean> = {
  number: value => typeof value === 'number' && Number.isFinite(value),
  integer: value => typeof value === 'number' && Number.isSafeInteger(value),
  boolean: value => typeof value === 'boolean',
  string: value => typeof value === 'string',
};
const item = (schema: DesignPortSchema, value: JsonValue): boolean => value !== undefined && (!scalar[schema.dataType] || scalar[schema.dataType]!(value));
/** Mirrors the service's typed-port shape check so a wrong value is shown on its field before submitting. */
export function portValueFits(schema: DesignPortSchema, value: JsonValue): boolean {
  if (schema.collection === 'single') return !Array.isArray(value) && item(schema, value);
  if (schema.collection === 'list') return Array.isArray(value) && value.every(entry => item(schema, entry));
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).join() !== 'branches' || !Array.isArray(value.branches)) return false;
  const seen = new Set<string>();
  return value.branches.every(branch => {
    if (!branch || typeof branch !== 'object' || Array.isArray(branch) || Object.keys(branch).sort().join() !== 'items,path') return false;
    const { path, items } = branch as { path: JsonValue; items: JsonValue };
    if (!Array.isArray(path) || path.length !== schema.treeDepth || !path.every(index => typeof index === 'number' && Number.isSafeInteger(index) && index >= 0)) return false;
    const key = JSON.stringify(path); if (seen.has(key)) return false; seen.add(key);
    return Array.isArray(items) && items.every(entry => item(schema, entry));
  });
}

/** Root public inputs of the frozen snapshot; the instance's saved value of the same port is the default. */
export function launchFields(snapshot: Pick<DesignWorkflowSnapshot, 'publicPorts' | 'nodes'>): LaunchField[] {
  return snapshot.publicPorts.filter(port => port.direction === 'input').map(port => {
    const schema = port.schema;
    const kind: LaunchFieldKind = schema.collection === 'single' && scalar[schema.dataType] && schema.representation === undefined && schema.coordinateSystem === undefined ? schema.dataType as LaunchFieldKind : 'json';
    const saved = snapshot.nodes.find(node => node.instanceId === port.target.nodeId)?.parameters?.[port.target.portId];
    const fits = saved !== undefined && portValueFits(schema, saved);
    const initial = kind === 'boolean' ? fits && saved === true : !fits ? '' : kind === 'json' ? JSON.stringify(saved) : String(saved);
    return { portId: port.portId, title: port.title, schema, required: port.required === true, kind, initial };
  });
}

export function schemaText(schema: DesignPortSchema): string {
  const collection = { single: '', list: workflowLaunchModelText.list, tree: workflowLaunchModelText.tree(schema.treeDepth ?? 0) }[schema.collection];
  return [schema.dataType, collection, schema.unit, schema.coordinateSystem].filter(Boolean).join(' · ');
}

/** A field's typed value, or why it cannot be sent. Empty optional fields are omitted. */
export function parseLaunchInput(field: LaunchField, raw: string | boolean | undefined): { value?: JsonValue; error?: string } {
  if (field.kind === 'boolean') return { value: raw === true };
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return field.required ? { error: workflowLaunchModelText.required } : {};
  if (field.kind === 'string') return { value: typeof raw === 'string' ? raw : '' };
  if (field.kind === 'number' || field.kind === 'integer') {
    const value = Number(text);
    if (!Number.isFinite(value)) return { error: workflowLaunchModelText.enterNumber };
    if (field.kind === 'integer' && !Number.isSafeInteger(value)) return { error: workflowLaunchModelText.enterInteger };
    return { value };
  }
  let value: JsonValue;
  try { value = JSON.parse(text) as JsonValue; } catch { return { error: workflowLaunchModelText.enterJson }; }
  return portValueFits(field.schema, value) ? { value } : { error: workflowLaunchModelText.invalidPortValue(schemaText(field.schema)) };
}

export function launchInputs(fields: LaunchField[], values: Record<string, string | boolean>): { inputs: DesignWorkflowRunInput[]; errors: Record<string, string> } {
  const inputs: DesignWorkflowRunInput[] = [], errors: Record<string, string> = {};
  for (const field of fields) {
    const parsed = parseLaunchInput(field, values[field.portId]);
    if (parsed.error) errors[field.portId] = parsed.error;
    else if (parsed.value !== undefined) inputs.push({ portId: field.portId, schema: structuredClone(field.schema), value: parsed.value });
  }
  return { inputs, errors };
}

/**
 * The instance paths a service refusal names. The structured `details` (instancePath/instancePaths, or a document
 * role with its scope path) are preferred; only refusals without them fall back to the message
 * ("Node x …", "Relation r …", "Input a/b:port …", "x: …"). Either way candidates are kept only when they are
 * real instances of the frozen definition.
 */
export function locateFailure(message: string, nodes: DesignWorkflowNode[], relations: DesignWorkflowRelation[], known?: LaunchInstance[], details?: ErrorDetails): string[][] {
  const root = new Set(nodes.map(node => node.instanceId)), full = new Set((known ?? []).map(value => JSON.stringify(value.instancePath)));
  const found = new Map<string, string[]>();
  const add = (path: string[]): void => {
    if (!path.length || !root.has(path[0]!)) return;
    if (path.length > 1 && known && !full.has(JSON.stringify(path))) return;
    found.set(JSON.stringify(path), path);
  };
  for (const path of [...(details?.instancePath ? [details.instancePath] : []), ...(details?.instancePaths ?? [])]) add(path);
  if (!found.size && details?.roleId && details.scopePath) {
    // A role refusal names its scope: every leaf in that scope that uses the role, else the scope's own instance.
    const scope = JSON.stringify(details.scopePath);
    const leaves = known
      ? known.filter(value => value.node.documentRoleId === details.roleId && JSON.stringify(value.instancePath.slice(0, -1)) === scope).map(value => value.instancePath)
      : details.scopePath.length ? [] : nodes.filter(node => node.documentRoleId === details.roleId).map(node => [node.instanceId]);
    for (const path of leaves) add(path);
    if (!found.size) add(details.scopePath);
  }
  if (found.size) return [...found.values()];
  const id = '[A-Za-z0-9._:-]+';
  for (const match of message.matchAll(new RegExp(`\\b(?:Node|Subworkflow|Module|Resource) (${id})`, 'g'))) add([match[1]!]);
  for (const match of message.matchAll(new RegExp(`\\bRelation (${id})`, 'g'))) {
    const relation = relations.find(value => value.relationId === match[1]);
    if (relation) { add([relation.source.nodeId]); add([relation.target.nodeId]); }
  }
  for (const match of message.matchAll(/\b(?:Input|Literal|Instance|Port) ([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)(?::| port)/g)) add(match[1]!.split('/'));
  const prefix = new RegExp(`^(${id}): `).exec(message); if (prefix) add([prefix[1]!]);
  return [...found.values()];
}

const refusals: Record<string, string> = {
  workflow_stale: workflowLaunchModelText.staleDraft,
  workflow_request_conflict: workflowLaunchModelText.requestConflict,
  workflow_binding_required: workflowLaunchModelText.bindingRequired,
  workflow_binding_ambiguous: workflowLaunchModelText.bindingAmbiguous,
  workflow_binding_invalid: workflowLaunchModelText.bindingInvalid,
  workflow_binding_conflict: workflowLaunchModelText.bindingConflict,
  workflow_binding_forbidden: workflowLaunchModelText.bindingForbidden,
  workflow_handle_refresh_required: workflowLaunchModelText.handleRefresh,
  workflow_device_unavailable: workflowLaunchModelText.deviceUnavailable,
  workflow_observation_stale: workflowLaunchModelText.observationStale,
  workflow_observation_mismatch: workflowLaunchModelText.observationMismatch,
  workflow_document_unavailable: workflowLaunchModelText.documentUnavailable,
  workflow_target_stale: workflowLaunchModelText.targetStale,
  workflow_capability_unavailable: workflowLaunchModelText.capabilityUnavailable,
  working_set_stale: workflowLaunchModelText.workingSetStale,
  workflow_binding_stale: workflowLaunchModelText.bindingStale,
  workflow_connection_changed: workflowLaunchModelText.connectionChanged,
  board_revision_conflict: workflowLaunchModelText.boardConflict,
  workflow_role_required: workflowLaunchModelText.roleRequired,
  workflow_input_required: workflowLaunchModelText.inputRequired,
  workflow_input_unknown: workflowLaunchModelText.inputUnknown,
  workflow_input_invalid: workflowLaunchModelText.inputInvalid,
  workflow_input_value_invalid: workflowLaunchModelText.inputValueInvalid,
  workflow_input_schema_mismatch: workflowLaunchModelText.inputSchemaMismatch,
  workflow_plan_limit: workflowLaunchModelText.planLimit,
  workflow_node_executor_unavailable: workflowLaunchModelText.nodeExecutorUnavailable,
  workflow_module_executor_unavailable: workflowLaunchModelText.moduleExecutorUnavailable,
  workflow_executor_unavailable: workflowLaunchModelText.executorUnavailable,
  workflow_port_contract_mismatch: workflowLaunchModelText.portContractMismatch,
  workflow_port_adapter_unavailable: workflowLaunchModelText.portAdapterUnavailable,
  workflow_port_type_mismatch: workflowLaunchModelText.portTypeMismatch,
  workflow_port_unit_mismatch: workflowLaunchModelText.portUnitMismatch,
  workflow_effects_forbidden: workflowLaunchModelText.effectsForbidden,
  workflow_parameters_invalid: workflowLaunchModelText.parametersInvalid,
  workflow_module_ports_stale: workflowLaunchModelText.modulePortsStale,
  workflow_input_duplicate: workflowLaunchModelText.inputDuplicate,
  workflow_binding_incompatible: workflowLaunchModelText.bindingIncompatible,
  workflow_execution_cycle: workflowLaunchModelText.executionCycle,
  progress_disabled: workflowLaunchModelText.progressDisabled,
};
/** A refusal in the words shown on the panel; unknown codes keep the service code and message. */
export function launchRefusalText(code: string | undefined, message?: string): string {
  if (code && refusals[code]) return refusals[code]!;
  if (code?.startsWith('workflow_') && !code.startsWith('workflow_rerun')) return workflowLaunchModelText.validationFailed(code, message ? workflowLaunchModelText.messageSuffix(message) : '');
  return workflowRefusalText(code, message);
}
