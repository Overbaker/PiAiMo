// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { checkOrchestratorImport, checkOrchestratorPackage } from '../../../scripts/check-agent-orchestrator.mjs';

test('boundary/provenance guards fail on an injected forbidden import or missing source record', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-orchestration-guard-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = resolve(import.meta.dirname, '..');
  for (const part of ['src', 'test', 'vendor']) cpSync(join(root, part), join(directory, part), { recursive: true });
  checkOrchestratorPackage(directory);
  assert.throws(() => checkOrchestratorImport('src/core/queue.ts', '../pi/runner.js'), /Core imports runtime/);
  assert.throws(() => checkOrchestratorImport('src/pi/runner.ts', '@tintinweb/pi-subagents'), /Runtime coupling/);
  const path = join(directory, 'vendor/SOURCE-MANIFEST.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')); manifest.sources = manifest.sources.filter(entry => entry.target !== 'src/pi/runner.ts');
  writeFileSync(path, JSON.stringify(manifest));
  assert.throws(() => checkOrchestratorPackage(directory), /Missing source provenance/);
});
