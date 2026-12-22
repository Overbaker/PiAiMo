// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { Type } from 'typebox';
import { defineExtension, defineTool, Harness, MemoryStorage, section } from '@earendil-works/pi-durable';
import type { Extension } from '@earendil-works/pi-durable';
import { ExtensionRegistry } from '../src/composition/index.js';
import type { ExtensionManifest, GateInputs, InstalledExtension } from '../src/composition/index.js';

export const context = BACKGROUND_CONTEXT;
export const inputs: GateInputs = {
  coreVersion: '1.0.0', runtimePins: { 'pi-durable': '1.4.0', 'pi-ai': '1.4.0', 'pi-codemode': '1.4.0' },
  fixtureSet: { tasks: ['T1', 'T2'], hash: 'fixture-bytes' }, configuration: { thinking: 'high' },
};

export function installed(name: string, order: number, patch: Partial<ExtensionManifest> = {}, code: Partial<Extension> = {}): InstalledExtension {
  return {
    manifest: { name, version: '1.0.0', order, ...(name === 'aimo-core' ? {} : { dependsOn: ['aimo-core'] as const }), ...patch },
    extension: defineExtension({
      name,
      tools: [defineTool({ name: `${name}_tool`, description: name, parameters: Type.Object({}), replay: 'safe', execute: async () => ({ output: [{ type: 'text', text: name }] }) })],
      sections: [section(name, () => `${name} prompt`)],
      ...code,
    }),
  };
}

export async function memoryHost(entries: readonly InstalledExtension[]) {
  const registry = new ExtensionRegistry(entries);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  // Retain the in-memory database across Harness lifetimes for restart tests.
  const storage = new class extends MemoryStorage {
    override async close(): Promise<void> {}
  }();
  const harness = await Harness.open(storage, { models, registry: registry.reader, settings: { progress: { persistWithinMs: 0 }, extensions: [entries.find(entry => entry.manifest.name === 'aimo-core')!.extension] } }, context);
  const model = { model: { provider: faux.provider.id, modelId: faux.getModel().id } };
  return { registry, faux, models, storage, harness, model };
}
