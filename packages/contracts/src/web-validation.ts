import type { ValidateFunction } from 'ajv';
import { protocolSchema } from './generated/web-schema.js';
import * as consumerValidators from './generated/web-consumer-validators.js';
import { responseBranchPaths } from './generated/web-response-branches.js';
import { routeRegistry } from './generated/routes.js';
import type { ProtocolRegistry } from './generated/types.js';
import { canonicalJson, ContractValidationError } from './json.js';
import { createProjection } from './response-projection.js';
import { semanticCheck } from './semantics.js';

export const CONTRACT_VERSION = 'aimo/v1' as const;
export const EVENT_VERSION = 'aimo/events/v1' as const;
export type SchemaName = keyof ProtocolRegistry;
export const schemas = protocolSchema.$defs;
const validators = consumerValidators as unknown as Record<string, ValidateFunction>;
const { definitions, knownFields, closedShape } = createProjection(protocolSchema, validators, responseBranchPaths);
const responses = new Set<string>([
  ...routeRegistry.filter(route => route.auth !== 'pairingCode').map(route => route.responseSchema).filter((name): name is NonNullable<typeof name> => name !== null),
  'ApiError', 'ExecutionSnapshot', 'ReportSummary',
]);

export function getSchema(name: SchemaName): Record<string, unknown> {
  if (!Object.hasOwn(schemas, name)) throw new ContractValidationError('Unknown web contract schema: ' + name);
  return { $schema: protocolSchema.$schema, $id: protocolSchema.$id.replace('/schema.json', '/' + name + '.json'), $defs: schemas, $ref: '#/$defs/' + name };
}

function validate(name: SchemaName, value: unknown): void {
  canonicalJson(value, name === 'CapturePasteRequest' ? { maxBytes: 12 * 1024 * 1024, maxStringLength: 11184812 } : {});
  const validator = validators[name];
  if (!Object.hasOwn(definitions, name) || !validator) throw new ContractValidationError('Unknown web contract schema: ' + name);
  if (!validator(value)) throw new ContractValidationError('Invalid ' + name + '.', (validator.errors ?? []).map(error => `${error.instancePath || '/'} ${error.message ?? error.keyword}`));
}

export function assertContract<T = unknown>(name: SchemaName, value: unknown): T {
  validate(name, value);
  if (!closedShape(definitions[name]!, value)) throw new ContractValidationError('Invalid ' + name + ': unknown contract fields.');
  semanticCheck(name, value);
  return value as T;
}

export function assertResponse<T = unknown>(name: SchemaName, value: unknown): T {
  if (!responses.has(name)) return assertContract<T>(name, value);
  validate(name, value);
  const projected = knownFields(definitions[name]!, value);
  if (!closedShape(definitions[name]!, projected)) throw new ContractValidationError('Invalid compatible ' + name + '.');
  semanticCheck(name, projected);
  return value as T;
}
