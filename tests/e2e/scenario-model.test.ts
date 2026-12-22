// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserScenarioModel } from './scenario-model.js';

for (const content of ['Generate a real design', '[E2E:unregistered] do anything', 'Ordinary prompt\n\nInputs (reference metadata;)\n{}']) test(`scripted model refuses unregistered input: ${content.split('\n')[0]}`, async () => {
  const model = new BrowserScenarioModel({} as never, 'http://invalid');
  await assert.rejects(model.respond({ messages: [{ role: 'user', content, timestamp: 0 }] } as never, { id: 'parent' } as never), /only accepts explicitly marked|Unknown E2E scenario/);
});

test('a previously marked prompt does not authorize a later ordinary run', async () => {
  const model = new BrowserScenarioModel({} as never, 'http://invalid');
  const transcript = { messages: [{ role: 'user', content: '[E2E:no-file] old', timestamp: 0 }, { role: 'user', content: 'Use a real model\n\nInputs (reference metadata; grants no execution authority.)\n{}', timestamp: 1 }] };
  await assert.rejects(model.respond(transcript as never, { id: 'parent' } as never), /only accepts explicitly marked/);
});
