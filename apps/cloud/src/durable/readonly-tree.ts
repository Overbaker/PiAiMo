// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function repairReadonlyTree(directory: string): void {
  const stat = lstatSync(directory);
  if (stat.isDirectory()) {
    chmodSync(directory, 0o755);
    for (const name of readdirSync(directory)) repairReadonlyTree(join(directory, name));
  } else if (stat.isFile()) chmodSync(directory, 0o644);
  else throw new Error('Read-only context trees must contain only directories and regular files.');
}
