// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function boundaryViolations(path, text) {
  const targets = [...text.matchAll(/(?:from\s*|import\s*\(|import\s*|require\s*\()\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  const errors = [];
  for (const target of targets) {
    if (/apps\/|@aimo\/(?:cloud|contracts)|hermes|openviking|milvus/i.test(target)) errors.push(`${path}: forbidden dependency ${target}`);
    if (/(^|\/)core\/|(^|\/)contracts\//.test(path) && /pi|sqlite|adapters|runtime|stdio|node:(fs|sqlite)/.test(target)) errors.push(`${path}: core boundary ${target}`);
    const optionalPiPeer = /(^|\/)pi\//.test(path) && (target === '@aimo/agent-orchestrator' || target === '@aimo/agent-orchestrator/pi');
    if (!target.startsWith('.') && !target.startsWith('node:') && !optionalPiPeer) errors.push(`${path}: undeclared runtime package ${target}`);
  }
  return errors;
}
export function check(root) {
  const errors = [];
  function walk(dir) { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) walk(path); else if (entry.name.endsWith('.ts')) errors.push(...boundaryViolations(path, readFileSync(path, 'utf8'))); } }
  walk(join(root, 'src'));
  return errors;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = check(resolve(fileURLToPath(new URL('..', import.meta.url))));
  if (errors.length) { process.stderr.write(errors.join('\n') + '\n'); process.exitCode = 1; }
  else process.stdout.write('Experience memory dependency boundaries passed\n');
}
