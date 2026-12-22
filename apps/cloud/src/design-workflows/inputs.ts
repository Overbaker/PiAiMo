// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, ContractValidationError } from '@aimo/contracts';
import type { SchemaName } from '@aimo/contracts';
import { fail } from '../store.js';

/** Validate callers at the service boundary as well as at HTTP ingress. */
export function checked<T>(schema: SchemaName, value: unknown): T {
  try { return assertContract<T>(schema, value); }
  catch (error) {
    if (!(error instanceof ContractValidationError)) throw error;
    return fail(400, 'workflow_invalid_contract', 'validation', `Invalid ${schema} input.`);
  }
}
export function exactRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) fail(400, 'workflow_revision_invalid', 'validation', 'Expected revision must be a nonnegative safe integer.');
}
export function stableIdentity(value: string): void {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) fail(400, 'workflow_id_invalid', 'validation', 'A stable resource identity is required.');
}
export const recordKey = (...values: (string | number)[]): string => JSON.stringify(values);
