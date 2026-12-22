import type { ValidateFunction } from 'ajv';
import { protocolSchema } from './generated/schema.js';
import * as producerValidators from './generated/producer-validators.js';
import type { ExecutionSubmit, ProtocolRegistry } from './generated/types.js';
import { canonicalJson, ContractValidationError } from './json.js';
import { semanticCheck } from './semantics.js';

export const CONTRACT_VERSION = 'aimo/v1' as const;
export const EVENT_VERSION = 'aimo/events/v1' as const;
export type SchemaName = keyof ProtocolRegistry;
export const schemas = protocolSchema.$defs;

const validators = producerValidators as unknown as Record<string, ValidateFunction>;

/** Each returned schema is self-contained for consumers such as Pi tool parameter declarations. */
export function getSchema(name: SchemaName): Record<string, unknown> {
  if (!Object.hasOwn(schemas, name)) throw new ContractValidationError('Unknown contract schema: ' + name);
  return {
    $schema: protocolSchema.$schema,
    $id: protocolSchema.$id.replace('/schema.json', '/' + name + '.json'),
    $defs: schemas,
    $ref: '#/$defs/' + name,
  };
}

/** Validates strict JSON shape and cross-field invariants, returning the same unmodified value. */
export function assertContract<T = unknown>(name: SchemaName, value: unknown): T {
  canonicalJson(value, name === 'CapturePasteRequest' ? { maxBytes: 12 * 1024 * 1024, maxStringLength: 11184812 } : {});
  if (!Object.hasOwn(schemas, name)) throw new ContractValidationError('Unknown contract schema: ' + name);
  const validator = validators[name];
  if (!validator) throw new ContractValidationError('Missing contract validator: ' + name);
  if (!validator(value)) throw new ContractValidationError('Invalid ' + name + '.', (validator.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? error.keyword}`));
  semanticCheck(name, value);
  return value as T;
}

/** Transport command IDs and connection epochs live outside the immutable submit payload. */
export async function executionDigest(submit: Omit<ExecutionSubmit, 'requestDigest'> | ExecutionSubmit): Promise<string> {
  const { requestDigest: _requestDigest, ...immutable } = submit as ExecutionSubmit;
  // Unknown transport fields are rejected instead of silently excluding new immutable fields.
  assertContract('ExecutionSubmit', { ...immutable, requestDigest: 'sha256:' + '0'.repeat(64) });
  const bytes = new TextEncoder().encode(canonicalJson(immutable));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
