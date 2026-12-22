// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tsc = fileURLToPath(new URL('../../../node_modules/typescript/bin/tsc', import.meta.url));
const output = fileURLToPath(new URL('./.durable-r-declarations', import.meta.url));
try {
  execFileSync(process.execPath, [tsc, '-p', 'packages/hybrid-modeling/tsconfig.json', '--emitDeclarationOnly', '--outDir', output + '/hybrid-modeling'], { cwd: root, stdio: 'inherit' });
  execFileSync(process.execPath, [tsc, '-p', 'apps/cloud/test/durable-validation.tsconfig.json', '--noEmit'], { cwd: root, stdio: 'inherit' });
} finally { rmSync(output, { recursive: true, force: true }); }
