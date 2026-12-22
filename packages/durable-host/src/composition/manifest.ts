// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createRegistry } from '@earendil-works/pi-durable';
import type { Extension, JsonObject, Harness, ConversationId } from '@earendil-works/pi-durable';

export interface ExtensionManifest {
  readonly name: string;
  readonly version: string;
  readonly order: number;
  readonly dependsOn?: readonly ['aimo-core'];
  readonly overrides?: { readonly tools?: readonly string[]; readonly sections?: readonly string[] };
  readonly continues?: readonly string[];
}

export interface ExtensionDocument {
  readonly definition: {
    readonly kind: string;
    readonly version: number;
    readonly migrate?: (value: JsonObject, fromVersion: number) => JsonObject;
  };
}

export interface InstalledExtension {
  readonly manifest: ExtensionManifest;
  readonly extension: Extension;
  readonly documents?: readonly ExtensionDocument[];
  readonly onRunStart?: (harness: Harness, conversationId: ConversationId, runId: string, context: Parameters<Harness['commit']>[1]) => Promise<unknown>;
}

export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

export function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())
    || new Set(value).size !== value.length) throw new Error(`${label} must be a list of unique nonempty strings`);
  return [...value];
}

const namePattern = /^[a-z][a-z0-9-]*$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseManifest(value: unknown): ExtensionManifest {
  const manifest = object(value, 'Extension manifest');
  if (typeof manifest.name !== 'string' || !namePattern.test(manifest.name)) throw new Error('Invalid extension name');
  if (typeof manifest.version !== 'string' || !versionPattern.test(manifest.version)) throw new Error('Extension version must be exact');
  if (!Number.isSafeInteger(manifest.order)) throw new Error('Extension order must be a safe integer');
  const dependsOn = manifest.dependsOn === undefined ? undefined : strings(manifest.dependsOn, 'dependsOn');
  const overrides = manifest.overrides === undefined ? undefined : object(manifest.overrides, 'overrides');
  const continues = manifest.continues === undefined ? undefined : strings(manifest.continues, 'continues');
  if (continues?.some(version => !versionPattern.test(version) || version === manifest.version)) throw new Error('Invalid continues version');
  return {
    name: manifest.name, version: manifest.version, order: manifest.order as number,
    ...(dependsOn === undefined ? {} : { dependsOn: dependsOn as unknown as readonly ['aimo-core'] }),
    ...(overrides === undefined ? {} : { overrides: {
      ...(overrides.tools === undefined ? {} : { tools: strings(overrides.tools, 'overrides.tools') }),
      ...(overrides.sections === undefined ? {} : { sections: strings(overrides.sections, 'overrides.sections') }),
    } }),
    ...(continues === undefined ? {} : { continues }),
  };
}

export function compareExtensions(left: InstalledExtension, right: InstalledExtension): number {
  return left.manifest.order - right.manifest.order
    || (left.manifest.name < right.manifest.name ? -1 : left.manifest.name > right.manifest.name ? 1 : 0);
}

function validatePrecedence(entries: readonly InstalledExtension[]): void {
  for (const kind of ['tools', 'sections'] as const) {
    const intrinsic = kind === 'tools' ? (CodingTools.tools ?? []).map(tool => tool.name)
      : (CodingTools.sections ?? []).map(section => section.key);
    const owners = new Map<string, string>(intrinsic.map(key => [key, CodingTools.name]));
    for (const { manifest, extension } of entries) {
      const keys = kind === 'tools' ? (extension.tools ?? []).map(tool => tool.name)
        : (extension.sections ?? []).map(section => section.key);
      const overrides = manifest.overrides?.[kind] ?? [];
      for (const key of overrides) {
        if (!keys.includes(key) || !owners.has(key)) throw new Error(`Override ${manifest.name}/${kind}/${key} must replace an earlier extension`);
      }
      for (const key of keys) {
        if (owners.has(key) && !overrides.includes(key)) throw new Error(`Undeclared ${kind} collision: ${key} in ${owners.get(key)} and ${manifest.name}`);
        owners.set(key, manifest.name);
      }
    }
  }
}

export function validateRegistry(entries: readonly InstalledExtension[]): readonly InstalledExtension[] {
  const normalized = entries.map(entry => ({ ...entry, manifest: parseManifest(entry.manifest) })).sort(compareExtensions);
  const names = new Set<string>();
  for (const { manifest, extension } of normalized) {
    if (manifest.name === CodingTools.name) throw new Error('CodingTools is intrinsic to AiMo profiles');
    if (names.has(manifest.name)) throw new Error(`Duplicate extension name: ${manifest.name}`);
    if (extension.name !== manifest.name) throw new Error(`Manifest/extension name mismatch: ${manifest.name}`);
    names.add(manifest.name);
  }
  if (!names.has('aimo-core')) throw new Error('Registry requires aimo-core');
  for (const { manifest } of normalized) {
    for (const dependency of manifest.dependsOn ?? []) {
      if (!names.has(dependency)) throw new Error(`Unknown dependency: ${dependency}`);
      if (dependency !== 'aimo-core' || manifest.name === 'aimo-core') throw new Error(`Invalid optional extension dependency: ${manifest.name} -> ${dependency}`);
    }
  }
  if (normalized[0]?.manifest.name !== 'aimo-core') throw new Error('aimo-core must sort first');
  validatePrecedence(normalized);
  const candidate = createRegistry();
  for (const entry of normalized) candidate.install(entry.extension);
  return normalized;
}

export function resolveProfile(entries: readonly InstalledExtension[], names: readonly string[]): Extension[] {
  strings(names, 'Extension profile');
  if (names[0] !== 'aimo-core') throw new Error('Extension profile requires aimo-core first');
  const selected = names.map(name => {
    const entry = entries.find(entry => entry.manifest.name === name);
    if (!entry) throw new Error(`Unknown or unapproved extension: ${name}`);
    return entry;
  });
  validatePrecedence(selected);
  return [CodingTools, ...selected.map(entry => entry.extension)];
}
