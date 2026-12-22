// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, parseJson } from '@aimo/contracts';
import type { JsonValue, ParameterDefinition } from '@aimo/contracts';
import { digest, fail } from '../store.js';
import type { PortSchema, WorkflowPort } from './model.js';

/**
 * Runtime typed port values. A value always travels with its exact port schema, so unit,
 * coordinate system and collection/tree shape are part of the identity, never inferred.
 * Canonical HTTP fields for runtime inputs are pending (see report); these are domain types.
 */
export interface WorkflowRunInput { portId: string; schema: PortSchema; value: JsonValue }
export type PortValueSource =
  | { kind: 'literal' | 'public_input'; valueHash: string }
  | { kind: 'binding'; sourcePath: string[]; sourcePortId: string };
export interface InstancePortPlan {
  inputs: Array<{ portId: string; schema: PortSchema; source: PortValueSource }>;
  outputs: Array<{ portId: string; schema: PortSchema; consumed: boolean }>;
}
export interface PortValueRecord { portId: string; schema: PortSchema; value: JsonValue; valueHash: string }

const MAX_VALUE_BYTES = 256 * 1024;
const SCALAR: Record<string, (value: JsonValue) => boolean> = {
  number: value => typeof value === 'number' && Number.isFinite(value),
  integer: value => typeof value === 'number' && Number.isSafeInteger(value),
  boolean: value => typeof value === 'boolean',
  string: value => typeof value === 'string',
};

function item(schema: PortSchema, value: JsonValue): boolean {
  const scalar = SCALAR[schema.dataType];
  return value !== undefined && (!scalar || scalar(value));
}

/** Data Tree values keep their branch paths; nothing is flattened into a list. */
export function portValueValid(schema: PortSchema, value: JsonValue): boolean {
  if (canonicalJson(value).length > MAX_VALUE_BYTES) return false;
  if (schema.collection === 'single') return !Array.isArray(value) && item(schema, value);
  if (schema.collection === 'list') return Array.isArray(value) && value.length <= 100_000 && value.every(entry => item(schema, entry));
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).join() !== 'branches' || !Array.isArray(value.branches)) return false;
  const seen = new Set<string>();
  return value.branches.every(branch => {
    if (!branch || typeof branch !== 'object' || Array.isArray(branch) || Object.keys(branch).sort().join() !== 'items,path') return false;
    const { path, items } = branch as { path: JsonValue; items: JsonValue };
    if (!Array.isArray(path) || path.length !== schema.treeDepth || !path.every(index => typeof index === 'number' && Number.isSafeInteger(index) && index >= 0)) return false;
    const key = canonicalJson(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return Array.isArray(items) && items.every(entry => item(schema, entry));
  });
}

export const portValueHash = (schema: PortSchema, value: JsonValue): string => digest({ schema, value });

/** Explicit declaration from the submitter; any schema, unit, frame or tree difference is rejected before dispatch. */
export function checkedRunInput(port: { portId: string; schema: PortSchema }, input: WorkflowRunInput): PortValueRecord {
  if (canonicalJson(input.schema) !== canonicalJson(port.schema)) fail(409, 'workflow_input_schema_mismatch', 'validation', `Input ${port.portId} does not match the exact public port schema, unit, coordinate system or tree shape.`);
  if (!portValueValid(port.schema, input.value)) fail(400, 'workflow_input_value_invalid', 'validation', `Input ${port.portId} does not satisfy its typed port shape.`);
  return { portId: port.portId, schema: structuredClone(port.schema), value: structuredClone(input.value), valueHash: portValueHash(port.schema, input.value) };
}

/**
 * The only registered value adapter: a single scalar port maps to the same-named program parameter.
 * Units must be declared identically on both sides; frames and lists/trees need an explicit adapter module.
 */
export function assertScalarParameter(instance: string, port: WorkflowPort, definition: ParameterDefinition | undefined): void {
  const where = `${instance}:${port.portId}`;
  if (!definition) fail(409, 'workflow_port_adapter_unavailable', 'capability', `Port ${where} has no same-named program parameter.`);
  const type = definition.type === 'enum' ? 'string' : definition.type;
  if (port.schema.collection !== 'single' || !SCALAR[port.schema.dataType] || port.schema.coordinateSystem !== undefined || port.schema.representation !== undefined)
    fail(409, 'workflow_port_adapter_unavailable', 'capability', `Port ${where} needs an explicit list/tree/geometry adapter; values are never flattened or reinterpreted.`);
  if (port.schema.dataType !== type && !(port.schema.dataType === 'integer' && type === 'number')) fail(409, 'workflow_port_type_mismatch', 'validation', `Port ${where} type differs from its program parameter.`);
  if ((port.schema.unit ?? null) !== (definition.unit ?? null)) fail(409, 'workflow_port_unit_mismatch', 'validation', `Port ${where} unit differs from its program parameter; no implicit unit conversion is applied.`);
}

/** Output values come only from the execution's own report data artifact: `{ "outputs": { portId: value } }`. */
export function readOutputValues(bytes: Buffer, ports: InstancePortPlan['outputs'], instance: string): PortValueRecord[] {
  let outputs: Record<string, JsonValue> | undefined;
  try {
    const body = parseJson<Record<string, JsonValue>>(bytes.toString('utf8'), { maxBytes: 4 * 1024 * 1024, maxStringLength: 1024 * 1024 });
    const value = body && typeof body === 'object' && !Array.isArray(body) ? body.outputs ?? body.Outputs : undefined;
    if (value && typeof value === 'object' && !Array.isArray(value)) outputs = value as Record<string, JsonValue>;
  } catch { /* reported below with the exact instance */ }
  const records: PortValueRecord[] = [];
  for (const port of ports) {
    const value = outputs?.[port.portId];
    if (value === undefined) {
      if (port.consumed) fail(409, 'workflow_output_missing', 'execution', `Instance ${instance} did not return consumed output ${port.portId}.`);
      continue;
    }
    if (!portValueValid(port.schema, value)) fail(409, 'workflow_output_invalid', 'execution', `Instance ${instance} returned output ${port.portId} outside its typed port contract.`);
    records.push({ portId: port.portId, schema: structuredClone(port.schema), value: structuredClone(value), valueHash: portValueHash(port.schema, value) });
  }
  return records;
}
