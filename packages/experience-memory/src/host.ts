#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { JsonlPeer } from './stdio/index.js';
import { remoteAdapters } from './stdio/remote.js';
import { ExperienceMemory } from './runtime/index.js';
import { dispatch } from './runtime/service.js';
import { SqliteMemoryStore } from './sqlite/index.js';

/** Private sidecar entry; no model credentials or arbitrary adapter modules in its environment. */
async function host(): Promise<void> {
  if (!process.argv[2]) throw new Error('data_directory_required');
  const directory = resolve(process.argv[2]); mkdirSync(directory, { recursive: true });
  const peer = new JsonlPeer(process.stdin, process.stdout);
  const adapters = await remoteAdapters(peer, join(directory, 'artifacts'));
  const store = new SqliteMemoryStore(join(directory, 'memory.sqlite'));
  const initial = await peer.call<import('./contracts/index.js').Modules>('port.modules', {});
  const memory = new ExperienceMemory(store, adapters, initial);
  peer.handle('memory', async params => {
    const value = params as { method: string; args: unknown };
    if (typeof value?.method !== 'string') throw new Error('invalid_method');
    return dispatch(memory, value.method, value.args);
  });
  memory.start(500, code => process.stderr.write(code + '\n'));
  await peer.call('port.ready', {});
  await new Promise<void>(resolveStop => { process.stdin.once('end', resolveStop); process.once('SIGTERM', resolveStop); process.once('SIGINT', resolveStop); });
  await memory.close(); peer.close(); store.close();
}
host().catch(() => { process.stderr.write('memory_sidecar_failed\n'); process.exitCode = 1; });
