// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parseModelRoles, type ModelRolesConfig } from '../models.js';
import { readFile } from 'node:fs/promises';
import type { EventEmitter } from 'node:events';
import { parseManifest, compareExtensions, object, strings, resolveProfile } from './manifest.js';
import type { ExtensionManifest, InstalledExtension } from './manifest.js';
import { gateHashes } from './gates.js';
import type { ExtensionGateStore, GateInputs } from './gates.js';
import { ExtensionRegistry } from './registry.js';
import { parseOperationExposure, type OperationExposureSettings } from './exposure.js';

export interface ExtensionPackage {
  readonly exposure?: OperationExposureSettings;
  readonly package: string;
  readonly version: string;
  readonly manifest: ExtensionManifest;
}

export interface ExtensionSettings {
  readonly exposure?: OperationExposureSettings;
  readonly models?: ModelRolesConfig;
  readonly installed: readonly ExtensionPackage[];
  readonly defaultProfile: readonly string[];
}

export function parseExtensionSettings(value: unknown): ExtensionSettings {
  const settings = object(value, 'Extension settings');
  if (!Array.isArray(settings.installed)) throw new Error('installed must be an array');
  const installed = settings.installed.map(value => {
    const entry = object(value, 'Installed extension');
    const manifest = parseManifest(entry.manifest);
    if (typeof entry.package !== 'string' || !/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(entry.package)) throw new Error('Invalid extension package');
    if (entry.version !== manifest.version) throw new Error('Installed package must pin the manifest version');
    return { package: entry.package, version: manifest.version, manifest };
  });
  if (new Set(installed.map(entry => entry.manifest.name)).size !== installed.length) throw new Error('Duplicate installed extension');
  return { ...(settings.models === undefined ? {} : { models: parseModelRoles(settings.models) }),
    ...(settings.exposure === undefined ? {} : { exposure: parseOperationExposure(settings.exposure) }), installed, defaultProfile: strings(settings.defaultProfile, 'defaultProfile') };
}

export interface ExtensionSettingsOptions {
  readonly path: string;
  readonly load: (entry: ExtensionPackage) => InstalledExtension | Promise<InstalledExtension>;
  readonly gates: ExtensionGateStore;
  readonly gateInputs: GateInputs;
}

export class ExtensionSettingsFile {
  readonly registry: ExtensionRegistry;
  readonly #startup: ExtensionSettings;
  #defaultProfile: readonly string[] = [];
  #reloads: Promise<unknown> = Promise.resolve();

  private constructor(readonly options: ExtensionSettingsOptions, config: ExtensionSettings, entries: readonly InstalledExtension[]) {
    this.registry = new ExtensionRegistry(entries, async candidate => {
      await this.validateDefault(this.#defaultProfile, candidate);
    });
    this.#startup = config;
  }

  static async open(options: ExtensionSettingsOptions): Promise<ExtensionSettingsFile> {
    const config = parseExtensionSettings(JSON.parse(await readFile(options.path, 'utf8')));
    const entries: InstalledExtension[] = [];
    for (const entry of config.installed) {
      const loaded = await options.load(entry.manifest.name === 'aimo-core' && config.exposure ? { ...entry, exposure: config.exposure } : entry);
      if (JSON.stringify(parseManifest(loaded.manifest)) !== JSON.stringify(entry.manifest)) throw new Error(`Loaded manifest differs from settings: ${entry.manifest.name}`);
      entries.push(loaded);
    }
    const settings = new ExtensionSettingsFile(options, config, entries);
    settings.#defaultProfile = await settings.validateDefault(config.defaultProfile);
    return settings;
  }

  get defaultProfile(): readonly string[] { return [...this.#defaultProfile]; }

  bindSighup(signals: Pick<EventEmitter, 'on' | 'off'>, onError: (error: unknown) => void): () => void {
    const reload = () => { void this.reloadDefaultProfile().catch(onError); };
    signals.on('SIGHUP', reload);
    return () => { signals.off('SIGHUP', reload); };
  }

  async reloadDefaultProfile(): Promise<readonly string[]> {
    const operation = this.#reloads.then(() => this.registry.withSnapshot(async entries => {
      const config = parseExtensionSettings(JSON.parse(await readFile(this.options.path, 'utf8')));
      const identity = (settings: ExtensionSettings) => JSON.stringify([...settings.installed].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name)));
      if (JSON.stringify(config.models) !== JSON.stringify(this.#startup.models)) throw new Error('Model role changes require restart');
      if (JSON.stringify(config.exposure) !== JSON.stringify(this.#startup.exposure)) throw new Error('Operation exposure changes require restart');
      if (identity(config) !== identity(this.#startup)) throw new Error('Installed set changes require restart');
      const next = await this.validateDefault(config.defaultProfile, entries);
      this.#defaultProfile = next;
      return this.defaultProfile;
    }));
    this.#reloads = operation.catch(() => {});
    return operation;
  }

  private async validateDefault(names: readonly string[], entries = this.registry.installed): Promise<readonly string[]> {
    const selected = names.map(name => {
      const entry = entries.find(entry => entry.manifest.name === name);
      if (!entry) throw new Error(`Unknown or unapproved extension: ${name}`);
      return entry;
    }).sort(compareExtensions);
    const ordered = selected.map(entry => entry.manifest.name);
    resolveProfile(entries, ordered);
    const coreVersion = entries.find(entry => entry.manifest.name === 'aimo-core')!.manifest.version;
    const hashes = gateHashes({ ...this.options.gateInputs, coreVersion });
    for (const entry of selected) if (entry.manifest.name !== 'aimo-core') await this.options.gates.require(entry.manifest, hashes);
    return ordered;
  }
}
