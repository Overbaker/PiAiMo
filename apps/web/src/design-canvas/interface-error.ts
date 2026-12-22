// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ApiFailure } from '../api.js';
import { errorCopy } from './error-copy.js';

/** Keeps the service message verbatim when the shared table has no mapping. */
export function interfaceErrorMessage(code: string | undefined, message: string): string {
  const rendered = errorCopy(code, message).line;
  return rendered === errorCopy(undefined, message).line ? message : rendered;
}

/** Ordinary errors keep their original message; API failures use their stable code. */
export function interfaceError(error: unknown, fallback: string): string {
  return error instanceof ApiFailure ? interfaceErrorMessage(error.detail.code, error.message) : error instanceof Error ? error.message : fallback;
}
