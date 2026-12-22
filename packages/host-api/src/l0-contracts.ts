// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { validateToolArguments, type ToolCall } from '@earendil-works/pi-ai';
import type { TSchema } from 'typebox';

export function validateHostInput<T>(schema: TSchema, input: unknown): T {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Host input must be an object.');
  return validateToolArguments({ name: 'host', description: '', parameters: schema },
    { type: 'toolCall', id: 'host', name: 'host', arguments: structuredClone(input) as ToolCall['arguments'] }) as T;
}
