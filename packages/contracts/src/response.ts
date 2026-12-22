import type { ValidateFunction } from 'ajv';
import { createProjection } from './response-projection.js';
import { protocolSchema } from './generated/schema.js';
import { routeRegistry } from './generated/routes.js';
import * as consumerValidators from './generated/consumer-validators.js';
import { responseBranchPaths } from './generated/response-branches.js';
import { assertContract } from './validate.js';
import type { SchemaName } from './validate.js';
import { canonicalJson, ContractValidationError } from './json.js';

const validators = consumerValidators as unknown as Record<string, ValidateFunction>;
const { definitions, knownFields } = createProjection(protocolSchema, validators, responseBranchPaths);
const responseNames = new Set<string>([
  ...routeRegistry.map(route => route.responseSchema).filter((name): name is NonNullable<typeof name> => name !== null),
  'ApiError', 'ProductEvent', 'ExecutionResult', 'ExecutionSnapshot', 'ReportSummary',
  'ConnectorWelcome', 'DiscoveryResult', 'DeviceEnvelope',
]);
const requestKinds = new Set(['execution.submit', 'execution.query', 'execution.cancel', 'discovery.request', 'result.stored', 'local.transfer.install', 'local.transfer.authorize', 'local.transfer.revoke', 'local.files.pin', 'local.files.release']);

/** Accepts additive response fields while retaining required fields, variants and invariants. */
export function assertResponse<T = unknown>(name: SchemaName, value: unknown): T {
  canonicalJson(value);
  if (!responseNames.has(name) || (name === 'DeviceEnvelope' && value && typeof value === 'object' && requestKinds.has(String((value as Record<string, unknown>).kind)))) {
    return assertContract<T>(name, value);
  }
  const schema = definitions[name];
  const validator = validators[name];
  if (!schema || !validator || !validator(value)) throw new ContractValidationError('Invalid compatible ' + name + '.', (validator?.errors ?? []).map(error => `${error.instancePath || '/'} ${error.message ?? error.keyword}`));
  assertContract(name, knownFields(schema, value));
  return value as T;
}
