#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { SqliteMemoryStore } from './sqlite/index.js';
import { ExperienceMemory } from './runtime/index.js';
import { dispatch } from './runtime/service.js';
import { JsonlPeer } from './stdio/index.js';
import { MemoryError, parse } from './contracts/index.js';
import type { AdapterRegistry, Modules } from './contracts/index.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2), command = args.shift();
  if (command === '--help' || command === 'help' || !command) {
    process.stdout.write('experience-memory serve --database <file> --config <json> --adapters <module.mjs>\nPrivate JSONL RPC; adapter module exports createAdapters(). No host application required.\n'); return;
  }
  if (command !== 'serve') throw new MemoryError('command_unknown');
  const options = new Map<string, string>();
  while (args.length) { const key = args.shift()!, value = args.shift(); if (!['--database', '--config', '--adapters'].includes(key) || !value || options.has(key)) throw new MemoryError('arguments_invalid'); options.set(key, value); }
  for (const key of ['--database', '--config', '--adapters']) if (!options.has(key)) throw new MemoryError('arguments_missing');
  const modules = parse<Modules>('modules', JSON.parse(readFileSync(options.get('--config')!, 'utf8')));
  // Administrator explicitly chooses this local module. No dynamic imports from event/model data.
  const plugin = await import(pathToFileURL(resolve(options.get('--adapters')!)).href) as { createAdapters(): Promise<AdapterRegistry> };
  if (typeof plugin.createAdapters !== 'function') throw new MemoryError('adapters_invalid');
  const adapters = await plugin.createAdapters();
  const store = new SqliteMemoryStore(resolve(options.get('--database')!));
  const memory = new ExperienceMemory(store, adapters, modules), peer = new JsonlPeer(process.stdin, process.stdout);
  memory.start(1000, code => process.stderr.write(code + '\n'));
  for (const method of ['modules', 'switch', 'tick', 'ingest', 'list', 'jobs', 'read', 'search', 'similar', 'feedback', 'reindex', 'recover', 'retry', 'cancel', 'revoke', 'maintain', 'mutate', 'rollback', 'merge', 'history', 'export', 'backfill.start', 'backfill.append', 'backfill.status', 'backfill.cancel', 'consolidate', 'consolidation.report', 'backup.create', 'backup.restore', 'purge']) peer.handle(method, params => dispatch(memory, method, params));
  const stop = async () => { peer.close(); await memory.close(); store.close(); };
  await new Promise<void>(resolve => { process.stdin.once('end', resolve); process.once('SIGTERM', resolve); process.once('SIGINT', resolve); });
  await stop();
}
main().catch(error => { process.stderr.write((error instanceof MemoryError ? error.code : 'experience_startup_failed') + '\n'); process.exitCode = 1; });
