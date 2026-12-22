// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Capability, type ModelingModule, type ModelingInput, type ModuleContext, type ModuleManifest, type ModuleOutput, type ModuleProfile } from './contracts.js';
import { snapshot, validateInput, validateManifest, validateAsset, canonical } from './validation.js';

export interface BoundModule {
  readonly profile: ModuleProfile; readonly manifest: ModuleManifest;
  execute(context: ModuleContext): Promise<ModuleOutput>;
  /** Present when the implementation can reconcile a recorded receipt without new external work. */
  recover?(receipt: import('./contracts.js').Json, context: ModuleContext): Promise<ModuleOutput>;
}
export class HybridModuleRegistry {
  private readonly modules = new Map<string, ModelingModule>();
  private readonly profiles = new Map<Capability, ModuleProfile>();
  register(module: ModelingModule): void {
    validateManifest(module.manifest);
    const key = this.key(module.manifest.id, module.manifest.version);
    requireThat(!this.modules.has(key), 'module_already_registered');
    // Capture methods as well as metadata so caller mutation cannot replace an admitted implementation.
    this.modules.set(key, Object.freeze({ manifest: snapshot(module.manifest), validateInput: module.validateInput.bind(module),
      validateConfig: module.validateConfig.bind(module), validateOutput: module.validateOutput.bind(module), execute: module.execute.bind(module),
      ...(module.recover ? { recover: module.recover.bind(module) } : {}) }));
  }
  select(capability: Capability, profile: ModuleProfile): void {
    const module = this.resolve(profile); requireThat(module.manifest.capability === capability, 'capability_mismatch');
    canonical(profile.config); module.validateConfig(profile.config);
    this.profiles.set(capability, snapshot(profile));
  }
  discover(): ModuleManifest[] { return [...this.modules.values()].map(m => snapshot(m.manifest)); }
  bind(capability: Capability, input: ModelingInput, explicit?: ModuleProfile): BoundModule {
    const selected = explicit ?? this.profiles.get(capability); requireThat(selected, 'profile_not_configured');
    const profile = snapshot(selected), module = this.resolve(profile), frozen = snapshot(input);
    requireThat(module.manifest.capability === capability, 'capability_mismatch');
    validateInput(frozen, module.manifest); module.validateInput(frozen.payload); module.validateConfig(profile.config);
    const check = (output: ModuleOutput): ModuleOutput => {
      requireThat(output.schema === module.manifest.outputSchema, 'output_schema_mismatch');
      requireThat(Array.isArray(output.assets) && Array.isArray(output.diagnostics) && output.diagnostics.every(x => typeof x === 'string'), 'invalid_output');
      output.assets.forEach(validateAsset); requireThat(canonical(output.payload).length <= 262144, 'output_too_large');
      module.validateOutput(output); return snapshot(output);
    };
    const recover = module.recover;
    return Object.freeze({ profile, manifest: module.manifest, execute: async (context: ModuleContext) => {
      context.signal.throwIfAborted();
      const output = await module.execute(frozen, profile.config, context);
      context.signal.throwIfAborted();
      return check(output);
    }, ...(recover ? { recover: async (receipt: import('./contracts.js').Json, context: ModuleContext) => {
      context.signal.throwIfAborted(); const output = await recover(frozen, profile.config, receipt, context); context.signal.throwIfAborted(); return check(output);
    } } : {}) });
  }
  private key(id: string, version: string): string { return JSON.stringify([id, version]); }
  private resolve(profile: ModuleProfile): ModelingModule {
    const found = this.modules.get(this.key(profile.moduleId, profile.version));
    requireThat(found, 'module_unavailable', `${profile.moduleId}@${profile.version}`); return found;
  }
}
