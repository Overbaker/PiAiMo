// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Ajv2020 } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import type { AnySchema, ValidateFunction } from 'ajv';
import { canonicalJson, ContractValidationError } from './json.js';

const addFormats = formats as unknown as (instance: Ajv2020) => Ajv2020;
const domainValidators = new Map<string, ValidateFunction>();

/** Node execution consumers only: allocate and compile live catalogs on the first actual call. */
export function assertSchema<T = unknown>(schema: unknown, value: unknown): T {
  const key = canonicalJson(schema);
  canonicalJson(value);
  let validator = domainValidators.get(key);
  if (!validator) {
    try {
      const domainAjv = new Ajv2020({ strict: true, strictRequired: false, allErrors: false, ownProperties: true });
      addFormats(domainAjv);
      validator = domainAjv.compile(schema as AnySchema);
    } catch {
      throw new ContractValidationError('Operation parameter schema is invalid or unsupported.');
    }
    if (domainValidators.size >= 32) domainValidators.delete(domainValidators.keys().next().value!);
    domainValidators.set(key, validator);
  }
  if (!validator(value)) throw new ContractValidationError('Operation parameters do not match the observed schema.', (validator.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? error.keyword}`));
  return value as T;
}
