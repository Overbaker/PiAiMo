// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getSchema } from '@aimo/contracts';
import type { SchemaName } from '@aimo/contracts';

/** Model-facing projection only. AiMo still validates tool arguments against the
 * full contract before invoking domain callbacks. Providers resolve references
 * from the tool root, so a nested contract document is not a portable schema. */
export function modelToolSchema(name: SchemaName): Record<string, unknown> {
  return modelSchemaDocument(getSchema(name));
}

/** Project a trusted runtime parameter schema using the same provider-safe rules. */
export function modelSchemaDocument(root: Record<string, unknown>): Record<string, unknown> {
  const definitions = (root.$defs ?? {}) as Record<string, unknown>;
  let nodes = 0;
  const expand = (value: unknown, references: readonly string[]): unknown => {
    if (++nodes > 8000 || references.length > 64) throw new Error('model_tool_schema_expansion_limit');
    if (Array.isArray(value)) return value.map(item => expand(item, references));
    if (!value || typeof value !== 'object') return value;
    const schema = value as Record<string, unknown>;
    if (typeof schema.$ref === 'string') {
      const definition = /^#\/\$defs\/([A-Za-z0-9]+)$/.exec(schema.$ref)?.[1];
      if (!definition || !Object.hasOwn(definitions, definition)) throw new Error(`Unsupported model tool schema reference: ${schema.$ref}`);
      if (references.includes(definition)) {
        // {} accepts every JSON value, including arbitrary nested arrays/objects.
        // Recursive limits and reserved keys remain enforced by assertContract.
        if (definition === 'JsonValue') return {};
        throw new Error(`Unexpected recursive model tool schema: ${definition}`);
      }
      const resolved = expand(definitions[definition], [...references, definition]);
      const siblings = expand(Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$ref')), references) as Record<string, unknown>;
      return Object.keys(siblings).length ? { allOf: [resolved, siblings] } : resolved;
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(schema)) {
      if (['$schema', '$id', '$defs', 'title'].includes(key)) continue;
      if (['properties', 'patternProperties', 'dependentSchemas'].includes(key) && child && typeof child === 'object' && !Array.isArray(child)) {
        result[key] = Object.fromEntries(Object.entries(child).map(([property, item]) => [property, expand(item, references)]));
      } else if (['const', 'enum', 'default', 'examples'].includes(key)) result[key] = structuredClone(child);
      else result[key] = expand(child, references);
    }
    return result;
  };
  return expand(root, []) as Record<string, unknown>;
}
