// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import type { Extension, HarnessSettings, Registry, TaskInspection } from '@earendil-works/pi-durable';
import type { Models } from '@earendil-works/pi-ai';
import { acquireOwnerLock } from './owner-lock.js';
import { openDurableStorage } from './storage.js';

export interface DurableHostOptions {
  readonly storagePath: string;
  readonly lockPath: string;
  readonly models: Models;
  readonly settings: HarnessSettings;
  readonly extensions: readonly Extension[];
}

export class MissingTaskDefinitions extends Error {
  constructor(readonly tasks: readonly TaskInspection[]) {
    super(`Refusing to resume Durable host: missing or incompatible task definitions: ${tasks.map(task => `${task.record.kind}@${task.record.version} (task ${task.record.id})`).join(', ')}`);
    this.name = 'MissingTaskDefinitions';
  }
}

export interface DurableHost {
  readonly harness: Harness;
  readonly registry: Registry;
  close(): Promise<void>;
}

export async function startDurableHost(options: DurableHostOptions): Promise<DurableHost> {
  if (resolve(options.storagePath) === resolve(options.lockPath)) throw new Error('Durable storage and owner lock require distinct files');
  const lock = await acquireOwnerLock(options.lockPath);
  const storage = await openDurableStorage(options.storagePath);
  let harness: Harness | undefined;
  try {
    const registry = createRegistry();
    for (const extension of options.extensions) registry.install(extension);
    harness = await Harness.open(storage, { models: options.models, settings: { ...options.settings, progress: { ...options.settings.progress, persistWithinMs: 0 } }, registry }, BACKGROUND_CONTEXT);
    const inspection = await harness.inspect(BACKGROUND_CONTEXT);
    const snapshot = registry.snapshot();
    const missing = inspection.tasks.filter(task => {
      const definition = snapshot.task(task.record.kind);
      if (definition === undefined) return true;
      return definition.definition.version !== task.record.version
        && !(definition.definition.migrate !== undefined && task.record.version < definition.definition.version);
    });
    if (missing.length) throw new MissingTaskDefinitions(missing);
    harness.resume();
    const opened = harness;
    return { harness: opened, registry, close: async () => { try { await opened.close(BACKGROUND_CONTEXT); } finally { lock.release(); } } };
  } catch (error) {
    if (harness) await harness.close(BACKGROUND_CONTEXT).catch(() => {});
    else await storage.close(BACKGROUND_CONTEXT).catch(() => {});
    lock.release();
    throw error;
  }
}
