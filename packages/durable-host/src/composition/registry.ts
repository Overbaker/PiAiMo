// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createRegistry } from '@earendil-works/pi-durable';
import type { Extension, Harness, RegistryReader } from '@earendil-works/pi-durable';
import { parseManifest, resolveProfile, validateRegistry } from './manifest.js';
import type { InstalledExtension } from './manifest.js';
import { hasPendingTools, liveTasks } from './pending.js';

export class ExtensionRegistry {
  readonly #registry = createRegistry();
  #entries: readonly InstalledExtension[];
  #changes: Promise<unknown> = Promise.resolve();

  constructor(entries: readonly InstalledExtension[], readonly beforeChange?: (entries: readonly InstalledExtension[]) => Promise<void>) {
    this.#entries = validateRegistry(entries);
    this.#registry.install(CodingTools);
    for (const entry of this.#entries) this.#registry.install(entry.extension);
  }

  get reader(): RegistryReader { return this.#registry; }
  get installed(): readonly InstalledExtension[] { return this.#entries; }
  resolve(names: readonly string[]): Extension[] { return resolveProfile(this.#entries, names); }

  withSnapshot<T>(read: (entries: readonly InstalledExtension[]) => Promise<T>): Promise<T> {
    return this.change(() => read(this.#entries));
  }

  async replace(next: InstalledExtension, harness: Pick<Harness, 'inspect' | 'commit'>, context: Context = BACKGROUND_CONTEXT): Promise<void> {
    return this.change(async () => {
      const old = this.#entries.find(entry => entry.manifest.name === next.manifest.name);
      if (!old) throw new Error(`Installed set changes require restart: ${next.manifest.name}`);
      next = { ...next, manifest: parseManifest(next.manifest) };
      if (next.manifest.version === old.manifest.version) throw new Error('Extension replacement requires a new version');
      if (next.manifest.order !== old.manifest.order) throw new Error('Extension replacement must keep its position');
      const candidate = validateRegistry(this.#entries.map(entry => entry === old ? next : entry));
      const inspection = await harness.inspect(context);
      await harness.commit(async tx => {
        const current = await liveTasks(tx);
        const taskNames = new Set(old.extension.tasks?.map(task => task.definition.name));
        const toolNames = new Set(old.extension.tools?.map(tool => tool.name));
        const pending = current.some(record => taskNames.has(record.kind)) || await hasPendingTools(tx, current, toolNames);
        if (pending) {
          if (!next.manifest.continues?.includes(old.manifest.version)) throw new Error(`Pending tasks require continues: ${old.manifest.name}@${old.manifest.version}`);
          for (const task of old.extension.tasks ?? []) {
            const replacement = next.extension.tasks?.find(item => item.definition.name === task.definition.name);
            const pendingVersions = current.filter(record => record.kind === task.definition.name).map(record => record.version);
            pendingVersions.push(...inspection.tasks.filter(item => item.record.kind === task.definition.name
              && current.some(record => record.id === item.record.id)).map(item => item.record.version));
            const versions = [task.definition.version, ...pendingVersions];
            if (!replacement || versions.some(version => replacement.definition.version < version
              || (replacement.definition.version > version && !replacement.definition.migrate))) {
              throw new Error(`Upgrade drops or cannot migrate task: ${task.definition.name}`);
            }
          }
          for (const doc of old.documents ?? []) {
            const replacement = next.documents?.find(item => item.definition.kind === doc.definition.kind);
            if (!replacement || replacement.definition.version < doc.definition.version
              || (replacement.definition.version > doc.definition.version && !replacement.definition.migrate)) {
              throw new Error(`Upgrade drops or cannot migrate document: ${doc.definition.kind}`);
            }
          }
          for (const tool of toolNames) {
            if (!next.extension.tools?.some(item => item.name === tool)) throw new Error(`Upgrade drops tool: ${tool}`);
          }
        }
        await this.beforeChange?.(candidate);
        this.#registry.install(next.extension);
        this.#entries = candidate;
      }, context);
    });
  }

  async uninstall(name: string, harness: Pick<Harness, 'inspect' | 'commit'>, context: Context = BACKGROUND_CONTEXT): Promise<void> {
    return this.change(async () => {
      if (name === 'aimo-core' || name === CodingTools.name) throw new Error(`Cannot uninstall ${name}`);
      const old = this.#entries.find(entry => entry.manifest.name === name);
      if (!old) throw new Error(`Unknown extension: ${name}`);
      const taskNames = new Set(old.extension.tasks?.map(task => task.definition.name));
      const toolNames = new Set(old.extension.tools?.map(tool => tool.name));
      await harness.inspect(context);
      await harness.commit(async tx => {
        const current = await liveTasks(tx);
        if (current.some(record => taskNames.has(record.kind)) || await hasPendingTools(tx, current, toolNames)) throw new Error(`Cannot uninstall extension with pending work: ${name}`);
        const candidate = validateRegistry(this.#entries.filter(entry => entry !== old));
        await this.beforeChange?.(candidate);
        this.#registry.uninstall(old.extension);
        this.#entries = candidate;
      }, context);
    });
  }

  private change<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#changes.then(operation);
    this.#changes = result.catch(() => {});
    return result;
  }
}
