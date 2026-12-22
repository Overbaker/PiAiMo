// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ValidateFunction } from 'ajv';
import { ContractValidationError } from './json.js';

type Schema = Record<string, unknown>;

export function createProjection(protocolSchema: unknown, consumerValidators: Record<string, ValidateFunction>, responseBranchPaths: readonly { readonly path: readonly string[]; readonly name: string }[]) {
  const source = protocolSchema as unknown as Schema;
  const definitions = source.$defs as Record<string, Schema>;
  const validators = consumerValidators;
  const branches = new WeakMap<Schema, ValidateFunction>();
  for (const branch of responseBranchPaths) {
    let schema: unknown = source;
    for (const segment of branch.path) schema = (schema as Record<string, unknown>)[segment];
    const validator = validators[branch.name];
    if (!schema || typeof schema !== 'object' || !validator) throw new ContractValidationError('Missing precompiled response branch.');
    branches.set(schema as Schema, validator);
  }
  function accepts(schema: Schema, value: unknown): boolean {
    const validator = branches.get(schema);
    if (!validator) throw new ContractValidationError('Missing precompiled response branch.');
    return validator(value) as boolean;
  }

  /** Projects known response fields only for reusing the strict cross-field checks. */
  function knownFields(schema: Schema, value: unknown): unknown {
    if (typeof schema.$ref === 'string') {
      const name = schema.$ref.replace('#/$defs/', '');
      const target = definitions[name];
      if (!target) throw new ContractValidationError('Unknown response schema reference.');
      return knownFields(target, value);
    }
    const intersections = schema.allOf as Schema[] | undefined;
    if (intersections) for (const branch of intersections) value = knownFields(branch, value);
    const alternatives = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
    if (alternatives) {
      const selected = alternatives.find(branch => accepts(branch, value));
      if (!selected) throw new ContractValidationError('No compatible response variant.');
      return knownFields(selected, value);
    }
    if (Array.isArray(value) && schema.items && typeof schema.items === 'object') {
      return value.map(item => knownFields(schema.items as Schema, item));
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const properties = (schema.properties ?? {}) as Record<string, Schema>;
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (Object.hasOwn(properties, key)) result[key] = knownFields(properties[key]!, item);
        else if (schema.additionalProperties !== false) result[key] = typeof schema.additionalProperties === 'object'
          ? knownFields(schema.additionalProperties as Schema, item) : item;
      }
      return result;
    }
    return value;
  }
  function closedShape(schema: Schema, value: unknown): boolean {
    if (typeof schema.$ref === 'string') return closedShape(definitions[schema.$ref.replace('#/$defs/', '')]!, value);
    const intersections = schema.allOf as Schema[] | undefined;
    if (intersections && !intersections.every(branch => closedShape(branch, value))) return false;
    const alternatives = (schema.oneOf ?? schema.anyOf) as Schema[] | undefined;
    if (alternatives) {
      const matches = alternatives.filter(branch => accepts(branch, value) && closedShape(branch, value));
      if (schema.oneOf ? matches.length !== 1 : matches.length === 0) return false;
    }
    if (schema.if) {
      const selected = accepts(schema.if as Schema, value) ? schema.then : schema.else;
      if (selected && !closedShape(selected as Schema, value)) return false;
    }
    if (Array.isArray(value)) {
      const prefix = schema.prefixItems as Schema[] | undefined;
      return value.every((item, index) => {
        const child = prefix?.[index] ?? schema.items;
        return child !== false && (!child || typeof child !== 'object' || closedShape(child as Schema, item));
      });
    }
    if (value && typeof value === 'object') {
      const properties = (schema.properties ?? {}) as Record<string, Schema>;
      return Object.entries(value).every(([key, item]) => {
        const child = Object.hasOwn(properties, key) ? properties[key] : schema.additionalProperties;
        return child !== false && (!child || typeof child !== 'object' || closedShape(child as Schema, item));
      });
    }
    return true;
  }

  return { definitions, knownFields, closedShape };
}
