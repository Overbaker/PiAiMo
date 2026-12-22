// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { DeviceFileRead } from '@aimo/contracts/executor';

type Slot = DeviceFileRead['slot'];

/**
 * Hashes the exact saved file this execution hands to its host (design-workflow 8.6). Only paths the device's own
 * hosts reported as saved documents reach this point, and only as part of a submitted execution: the Cloud cannot
 * ask for arbitrary reads. A missing or unreadable file is not an error here; the host reports it when opening.
 * A file that changed while it was being hashed has no single version and is not reported.
 */
export async function readDeviceFile(slot: Slot, path: string): Promise<DeviceFileRead | undefined> {
  try {
    const before = await stat(path);
    if (!before.isFile()) return undefined;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    const after = await stat(path);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return undefined;
    return { slot: structuredClone(slot), path, version: { size: before.size, mtime: before.mtime.toISOString(), sha256: 'sha256:' + hash.digest('hex') } };
  } catch { return undefined; }
}

/**
 * The reads whose file is still exactly the version hashed before dispatch after the host used it. A file changed
 * in between cannot prove which bytes the host read, so it is dropped rather than reported with a guessed hash.
 */
export async function stableDeviceFileReads(reads: readonly DeviceFileRead[] | undefined): Promise<DeviceFileRead[]> {
  const stable: DeviceFileRead[] = [];
  for (const read of reads ?? []) {
    try {
      const now = await stat(read.path);
      if (now.isFile() && now.size === read.version.size && now.mtime.toISOString() === read.version.mtime) stable.push(structuredClone(read));
    } catch { /* gone after the read: no stable version to report */ }
  }
  return stable;
}
