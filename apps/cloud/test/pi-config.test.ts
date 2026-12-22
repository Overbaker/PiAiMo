// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfiguredPi, loadLocalPiRuntime } from '../src/pi-config.js';
import { loadBundle, type PiCallbacks } from '../src/pi.js';

function fixture(root: string) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ defaultProvider: 'config-fixture', defaultModel: 'fixture', defaultThinkingLevel: 'medium', modelThinkingLevels: { 'config-fixture/fixture': 'high' }, extensions: ['./unexpected.ts'] }));
  writeFileSync(join(root, 'auth.json'), '{}');
  writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { 'config-fixture': { baseUrl: 'http://127.0.0.1:1', api: 'openai-completions', apiKey: 'fixture-only', models: [{ id: 'fixture', name: 'Fixture', reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 1024 }] } } }));
  writeFileSync(join(root, 'unexpected.ts'), 'throw new Error("GLOBAL_EXTENSION_MUST_NOT_LOAD");');
}

test('explicit Pi configuration selects the configured model without loading global extensions or writing source config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-pi-config-'));
  try {
    const config = join(root, 'config'); fixture(config);
    const original = ['settings.json', 'auth.json', 'models.json'].map(name => readFileSync(join(config, name), 'utf8'));
    const loaded = await loadLocalPiRuntime(config, join(root, 'cache'));
    assert.equal(loaded.provider, 'config-fixture'); assert.equal(loaded.model, 'fixture');
    assert.equal(loaded.thinkingLevel, 'high'); assert.equal(loaded.runtime.hasConfiguredAuth('config-fixture'), true);
    assert.equal(loaded.metadata.globalResourcesLoaded, false); assert.equal(Object.hasOwn(loaded.metadata, 'modelRequests'), false);
    assert.deepEqual(['settings.json', 'auth.json', 'models.json'].map(name => readFileSync(join(config, name), 'utf8')), original);
    await assert.rejects(loadLocalPiRuntime(config, join(config, 'nested-cache')), /local_pi_cache_directory_invalid/);
    symlinkSync(config, join(root, 'cache-link'));
    await assert.rejects(loadLocalPiRuntime(config, join(root, 'cache-link')), /local_pi_cache_directory_invalid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('history works without configuration and a later explicit open retries after configuration is provisioned', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-pi-lazy-'));
  try {
    const config = join(root, 'config'); const cache = join(root, 'cache'); const work = join(root, 'work');
    const factory = new ConfiguredPi(config, cache);
    const transcript = join(work, 'session.jsonl');
    assert.deepEqual(factory.history(transcript), []); assert.equal(existsSync(config), false); assert.equal(existsSync(cache), false);
    const unexpected = async (): Promise<never> => { throw new Error('Opening a session must not execute any tool'); };
    const callbacks: PiCallbacks = { discover: unexpected, execute: unexpected, requestInput: unexpected, createCode: unexpected, complete: unexpected, delta() { assert.fail('No model text expected'); }, syncHistory() {}, modelTurn() { assert.fail('No model turn expected'); } };
    const options = { transcriptPath: transcript, workingDirectory: work, bundle: loadBundle(), callbacks };
    await assert.rejects(factory.open(options), /local_pi_runtime_initialization_failed/);
    fixture(config); mkdirSync(work);
    const session = await factory.open(options);
    try { assert.deepEqual(factory.history(transcript), []); }
    finally { session.dispose(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid configuration errors do not disclose source parser or credential text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-pi-invalid-'));
  try {
    const config = join(root, 'config'); fixture(config);
    writeFileSync(join(config, 'settings.json'), '{"private": SENSITIVE_TEST_MARKER');
    await assert.rejects(loadLocalPiRuntime(config, join(root, 'cache')), error => error instanceof Error && error.message === 'local_pi_runtime_initialization_failed' && !String(error.stack).includes('SENSITIVE_TEST_MARKER'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
