// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 5.7 / H7: the declared Cloud storage defaults are the ones the service enforces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { projectTranscript } from '../src/pi.js';
import type { PiFactory, PiSession } from '../src/pi.js';
import { cloudStorageDeclaration, readStorageLimits } from '../src/storage-limits.js';

class IdlePi implements PiFactory {
  history(path: string): Message[] { return projectTranscript(path); }
  async open(): Promise<PiSession> { return { prompt: async () => undefined, abort: async () => undefined, dispose() {} }; }
}

test('declared Cloud capacity and retention defaults match the running service', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-declared-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('alice-password') }], piFactory: new IdlePi() });
  try {
    assert.equal(service.store.maxDatabaseBytes, cloudStorageDeclaration.database.defaultBytes);
    assert.equal(service.store.maxVolumeBytes, cloudStorageDeclaration.volume.defaultBytes);
    assert.equal(service.store.retainedEvents, cloudStorageDeclaration.events.defaultPerConversation);
    assert.equal(service.artifacts.maxStorageBytes, cloudStorageDeclaration.artifacts.defaultBytes);
    assert.equal(service.artifacts.maxFileBytes, cloudStorageDeclaration.file.defaultBytes);
    const environment: Record<string, string> = {};
    for (const entry of [cloudStorageDeclaration.database, cloudStorageDeclaration.volume, cloudStorageDeclaration.artifacts, cloudStorageDeclaration.file, cloudStorageDeclaration.events]) environment[entry.variable] = '7';
    assert.deepEqual(Object.values(readStorageLimits(environment)), [7, 7, 7, 7, 7], 'Every declared variable is a real deployment setting.');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('the deployment template and guide name every declared storage setting with its default', () => {
  const template = readFileSync(new URL('../../../deploy/workbench/cloud.env.example', import.meta.url), 'utf8');
  const guide = readFileSync(new URL('../../../deploy/workbench/README.md', import.meta.url), 'utf8');
  const entries = [cloudStorageDeclaration.database, cloudStorageDeclaration.volume, cloudStorageDeclaration.artifacts, cloudStorageDeclaration.file];
  for (const entry of entries) {
    assert.match(template, new RegExp(`^# ${entry.variable}=${entry.defaultBytes}$`, 'm'), entry.variable + ' default in cloud.env.example');
    assert.ok(guide.includes('`' + entry.variable + '`'), entry.variable + ' in the deployment guide');
  }
  assert.match(template, new RegExp(`^# ${cloudStorageDeclaration.events.variable}=${cloudStorageDeclaration.events.defaultPerConversation}$`, 'm'));
  assert.ok(guide.includes('`' + cloudStorageDeclaration.events.variable + '`'));
});
