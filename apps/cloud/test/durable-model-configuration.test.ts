// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExtensionSettingsFile } from '@aimo/durable-host';
import { readModelConfiguration } from '../src/durable/model-configuration.js';

test('model configuration fails fast with the configured path for missing and malformed files', () => {
  const directory = mkdtempSync(join(import.meta.dirname, '.model-config-')), path = join(directory, 'models.json');
  try {
    for (const content of [undefined, '{']) {
      if (content) writeFileSync(path, content);
      assert.throws(() => readModelConfiguration(path), (error: unknown) => error instanceof Error && error.message.startsWith('Unable to load AiMo model configuration at ' + path + ':') && error.cause instanceof Error);
    }
    writeFileSync(path, '{"providers":{}}'); assert.deepEqual(readModelConfiguration(path), { providers: {} });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('missing extension settings remain a fatal ENOENT naming the path, as on origin', async () => {
  const path = join(import.meta.dirname, '.missing-extensions', 'extensions.json');
  await assert.rejects(ExtensionSettingsFile.open({ path, load: async () => { throw new Error('No extension may load'); } }),
    (error: unknown) => error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT' && error.message.includes(path));
});
