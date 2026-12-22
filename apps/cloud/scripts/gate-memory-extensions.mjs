// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExtensionGateStore, gateHashes } from '@aimo/durable-host';
import { manifest as knowledge } from '@aimo/ext-aimo-knowledge';
import { manifest as experience } from '@aimo/ext-aimo-experience';

const [inputsPath, outputDirectory] = process.argv.slice(2);
if (!inputsPath || !outputDirectory) throw new Error('Usage: node apps/cloud/scripts/gate-memory-extensions.mjs <gate-inputs.json> <output-directory>');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const inputs = JSON.parse(await readFile(resolve(inputsPath), 'utf8'));
if (inputs.coreVersion !== '0.1.0' || inputs.fixtureSet !== 'phase2-memory-v1'
  || ['pi-ai', 'pi-durable', 'pi-codemode'].some(name => inputs.runtimePins?.[name] !== '1.1.0')) throw new Error('Gate inputs must identify phase2-memory-v1, core 0.1.0 and Pi 1.1.0.');
const hashes = gateHashes(inputs);
for (const [directory, tests] of [
  ['packages/ext-aimo-knowledge', ['test/knowledge.test.ts']],
  ['packages/ext-aimo-experience', ['test/experience.test.ts']],
  ['apps/cloud', ['test/durable-memory.test.ts', 'test/durable-memory-settings.test.ts', 'test/durable-memory-startup.test.ts', 'test/experience-libraries.test.ts', 'test/experience-gate.test.ts']],
]) {
  const result = spawnSync('npx', ['tsx', '--test', '--test-concurrency=1', ...tests], { cwd: resolve(root, directory), stdio: 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`Memory acceptance failed: ${directory}`, { cause: result.error });
}
const gates = new ExtensionGateStore(resolve(outputDirectory));
await mkdir(gates.directory, { recursive: true });
for (const manifest of [knowledge, experience]) await gates.write({ name: manifest.name, version: manifest.version, hashes,
  results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true } });
process.stdout.write(`Recorded phase2-memory-v1 gates in ${gates.directory}. These attest local fixture acceptance; production conversation acceptance is separate.\n`);
