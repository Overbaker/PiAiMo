// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { gateHashes, type ExtensionGateStore, type ExtensionManifest, type GateInputs } from '@aimo/durable-host';
import type { DurableCompositionPort } from './ports.js';

export async function gatedMemoryProfiles(composition: DurableCompositionPort, manifests: readonly ExtensionManifest[],
  gates: ExtensionGateStore, inputs: GateInputs, defaults: () => readonly string[]): Promise<DurableCompositionPort> {
  const coreVersion = manifests.find(manifest => manifest.name === 'aimo-core')!.version;
  const hashes = gateHashes({ ...inputs, coreVersion });
  const approved = new Set<string>(['aimo-core']);
  for (const manifest of manifests) {
    if (manifest.name === 'aimo-core') continue;
    try { await gates.require(manifest, hashes); approved.add(manifest.name); } catch { /* Definitions remain installed for recovery; selection stays closed. */ }
  }
  const validate = (names: readonly string[]) => {
    composition.validateProfile(names);
    for (const name of names) if (!approved.has(name) && !defaults().includes(name)) throw new Error(`Unknown or unapproved extension: ${name}`);
  };
  return {
    validateProfile: validate,
    async create(input) { validate(input.fork?.extensions ?? input.extensions ?? defaults()); return composition.create(input); },
    async configure(id, request) { validate(request.extensions); return composition.configure(id, request); },
    profile: id => composition.profile(id), reset: (id, handoff) => composition.reset(id, handoff),
  };
}
