// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Account state is never release content, including Connector transfer and pin databases. */
export function assertNoReleasePrivateState(directory) {
  const queue = [directory];
  while (queue.length) {
    const current = queue.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) throw new Error('Non-portable link or special file in release: ' + path);
      if (entry.isDirectory()) { queue.push(path); continue; }
      const name = entry.name.toLowerCase();
      if (/\.sqlite(?:-(?:wal|shm))?$/.test(name) || ['pairing.json', 'auth.json', 'accounts.json', 'cloud.env', 'owner.lock'].includes(name)) throw new Error('Private state in release: ' + entry.name);
      if (!lstatSync(path).isFile()) throw new Error('Release file changed during inspection: ' + path);
    }
  }
}
