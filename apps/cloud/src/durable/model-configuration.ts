// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { parseJson } from '@aimo/contracts';
import type { AimoModelsConfig } from '@aimo/durable-host';

export function readModelConfiguration(path: string): AimoModelsConfig {
  try { return parseJson<AimoModelsConfig>(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(`Unable to load AiMo model configuration at ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
}
