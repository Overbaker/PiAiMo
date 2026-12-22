// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, Harness, type HarnessOptions } from '@earendil-works/pi-durable';
import { MissingTaskDefinitions, type DurableHost, type DurableHostOptions } from '../bootstrap.js';
import { acquireOwnerLock } from '../owner-lock.js';
import { openDurableStorage } from '../storage.js';
import { initializeDeferredTools, initializeExistingDeferredTools } from '../composition/exposure.js';

export async function openExecutionHost(options: DurableHostOptions & Pick<HarnessOptions, 'env' | 'onReport'>): Promise<DurableHost & { storage: Awaited<ReturnType<typeof openDurableStorage>> }> {
  if (resolve(options.storagePath) === resolve(options.lockPath)) throw new Error('Durable storage and owner lock require distinct files.');
  const lock = await acquireOwnerLock(options.lockPath);
  let harness: Harness | undefined;
  let storage: Awaited<ReturnType<typeof openDurableStorage>> | undefined;
  try {
    storage = await openDurableStorage(options.storagePath);
    const registry = createRegistry();
    for (const extension of options.extensions) registry.install(extension);
    harness = await Harness.open(storage, { models: options.models, settings: { ...options.settings, progress: { ...options.settings.progress, persistWithinMs: 0 } }, registry,
      env: options.env, onReport: options.onReport,
      conversationCreated: (tx, conversation) => initializeDeferredTools(tx, conversation.id, registry.snapshot(), true) }, BACKGROUND_CONTEXT);
    const inspection = await harness.inspect(BACKGROUND_CONTEXT);
    const definitions = registry.snapshot();
    const missing = inspection.tasks.filter(task => {
      const definition = definitions.task(task.record.kind)?.definition;
      return !definition || (definition.version !== task.record.version
        && !(definition.migrate && task.record.version < definition.version));
    });
    if (missing.length) throw new MissingTaskDefinitions(missing);
    await initializeExistingDeferredTools(harness, registry.snapshot(), BACKGROUND_CONTEXT);
    const opened = harness;
    return { harness: opened, registry, storage, async close() {
      try { await opened.close(BACKGROUND_CONTEXT); } finally { lock.release(); }
    } };
  } catch (error) {
    try {
      if (harness) await harness.close(BACKGROUND_CONTEXT);
      else await storage?.close(BACKGROUND_CONTEXT);
    } finally { lock.release(); }
    throw error;
  }
}
