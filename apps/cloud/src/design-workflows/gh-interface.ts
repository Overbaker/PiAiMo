// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { assertContract } from '@aimo/contracts';
import type { ModuleManifest } from './model.js';
import type { ModuleExecutionContext } from './executors.js';
import { ghArchiveReader, type GhDefinitionFacts, type GhFactsResult } from './gh-archive-reader.js';

/** A deliberately bounded reader for GH_IO XML, not a binary GH reader.
 * Keep chunk/port rules aligned with GhWireGraphBuilder and GhAssetManifestBuilder.
 * Unsupported XML fails closed; no DTD, external entities or geometry deserialization.
 */
export interface GhXmlNode {
  tag: string;
  attributes: Record<string, string>;
  text: string;
  children: GhXmlNode[];
}

function requireFact(value: unknown): asserts value {
  if (!value) throw new Error('Unsupported or malformed GHX archive');
}

function xmlText(value: string): string {
  requireFact(!/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(value));
  return value.replace(/&([^;]+);/g, (_, key: string) => {
    const predefined: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (predefined[key] !== undefined) return predefined[key]!;
    const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    requireFact(code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)));
    return String.fromCodePoint(code);
  });
}

function parseXml(bytes: Uint8Array): GhXmlNode {
  requireFact(bytes.length <= 8 * 1024 * 1024);
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  requireFact(!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(xml));
  const document: GhXmlNode = { tag: '#document', attributes: {}, text: '', children: [] };
  const stack = [document];
  const tokens = /<!--[\s\S]*?-->|<\?xml\s[^?]*\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^<>]*>|[^<]+/gy;
  let offset = 0, count = 0;
  while (offset < xml.length) {
    tokens.lastIndex = offset;
    const match = tokens.exec(xml); requireFact(match && ++count < 200000);
    const token = match[0]; offset = tokens.lastIndex;
    const parent = stack.at(-1)!;
    if (token.startsWith('<!--')) { requireFact(!token.slice(4, -3).includes('--')); continue; }
    if (token.startsWith('<?xml')) {
      requireFact(match.index === 0 && /^<\?xml\s+version="1\.0"(?:\s+encoding="utf-8")?(?:\s+standalone="(?:yes|no)")?\s*\?>$/i.test(token));
      continue;
    }
    if (token.startsWith('<![CDATA[')) { requireFact(stack.length > 1); parent.text += token.slice(9, -3); continue; }
    if (token.startsWith('</')) {
      requireFact(/^<\/[A-Za-z_][\w.-]*\s*>$/.test(token) && stack.length > 1 && token.slice(2, -1).trim() === parent.tag);
      stack.pop(); continue;
    }
    if (!token.startsWith('<')) {
      requireFact(!token.includes(']]>') && (stack.length > 1 || !token.trim()));
      parent.text += xmlText(token); continue;
    }
    const start = /^<([A-Za-z_][\w.-]*)([\s\S]*?)(\/?)>$/.exec(token); requireFact(start);
    const node: GhXmlNode = { tag: start[1]!, attributes: {}, text: '', children: [] };
    let rest = start[2]!;
    while (rest.trim()) {
      const attr = /^\s+([A-Za-z_][\w.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(rest); requireFact(attr);
      requireFact(!Object.hasOwn(node.attributes, attr[1]!));
      Object.defineProperty(node.attributes, attr[1]!, { value: xmlText(attr[2] ?? attr[3]!), enumerable: true });
      rest = rest.slice(attr[0].length);
    }
    parent.children.push(node);
    if (!start[3]) { requireFact(stack.length < 128); stack.push(node); }
  }
  requireFact(stack.length === 1 && document.children.length === 1);
  const root = document.children[0]!;
  requireFact(root.tag === 'Archive' && root.attributes.name === 'Root');
  // Validate collection counts everywhere, including opaque serialized item payloads.
  const visit = (node: GhXmlNode): void => {
    if (node.tag === 'items' || node.tag === 'chunks') {
      requireFact(/^\d+$/.test(node.attributes.count ?? '') && Number(node.attributes.count) === node.children.length);
      requireFact(node.children.every(child => child.tag === (node.tag === 'items' ? 'item' : 'chunk')));
    }
    node.children.forEach(visit);
  };
  visit(root); return root;
}

const chunks = (node: GhXmlNode, name?: string): GhXmlNode[] => node.children.filter(n => n.tag === 'chunks').flatMap(n => n.children).filter(n => name === undefined || n.attributes.name === name);
const items = (node: GhXmlNode, name: string): GhXmlNode[] => node.children.filter(n => n.tag === 'items').flatMap(n => n.children).filter(n => n.attributes.name === name);
const scalarCodes = { gh_string: '10', gh_guid: '9', gh_int32: '3', gh_double: '6' } as const;
function scalar(item: GhXmlNode, type: keyof typeof scalarCodes): string {
  requireFact(item.attributes.type_name === type && item.attributes.type_code === scalarCodes[type] && item.children.length === 0);
  const value = item.text;
  if (type === 'gh_guid') requireFact(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value));
  if (type === 'gh_int32') requireFact(/^-?\d+$/.test(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647);
  if (type === 'gh_double') requireFact(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value)));
  return value;
}
function field(node: GhXmlNode, name: string, type: keyof typeof scalarCodes = 'gh_string'): string | undefined {
  const found = items(node, name); requireFact(found.length <= 1);
  return found[0] ? scalar(found[0], type) : undefined;
}
function archiveVersion(root: GhXmlNode): void {
  const found = items(root, 'ArchiveVersion'); requireFact(found.length === 1);
  const version = found[0]!;
  requireFact(version.attributes.type_name === 'gh_version' && version.attributes.type_code === '80' && !version.text.trim() && version.children.length === 3);
  for (const name of ['Major', 'Minor', 'Revision']) {
    const parts = version.children.filter(child => child.tag === name); requireFact(parts.length === 1);
    const part = parts[0]!;
    requireFact(part.children.length === 0 && Object.keys(part.attributes).length === 0 && /^\d+$/.test(part.text) && Number(part.text) <= 2147483647);
  }
}
function one(node: GhXmlNode, name: string): GhXmlNode | undefined {
  const found = chunks(node, name); requireFact(found.length <= 1); return found[0];
}
function guid(node: GhXmlNode, name: string): string {
  const value = field(node, name, 'gh_guid'); requireFact(value && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)); return value.toLowerCase();
}
function indexed(nodes: GhXmlNode[]): GhXmlNode[] {
  const sorted = [...nodes].sort((a, b) => Number(a.attributes.index) - Number(b.attributes.index));
  requireFact(sorted.every((node, index) => node.attributes.index === String(index))); return sorted;
}

export interface GhxInterface {
  contentHash: string;
  objectCount: number;
  parameters: Array<{ id: string; name: string; nickname: string; minimum: number; maximum: number; value: number }>;
  ports: Array<{ id: string; objectId: string; direction: 'input' | 'output'; name: string; nickname: string; sources: string[] }>;
  trees: Array<{ ownerId: string; branches: Array<{ path: number[]; items: GhXmlNode[] }> }>;
  dependencies: {
    libraries: Array<{ id: string; name: string; version: string; assemblyFullName: string }>;
    objectTypes: Array<{ componentId: string; libraryId: string | null }>;
    complete: boolean;
  };
}

/** Actual archived controls/ports; these are not inferred graph boundary candidates. */
export function extractGhxInterface(bytes: Uint8Array): GhxInterface {
  const root = parseXml(bytes), definition = one(root, 'Definition'); requireFact(definition);
  archiveVersion(root);
  const objectChunk = one(definition, 'DefinitionObjects'); requireFact(objectChunk);
  const objects = indexed(chunks(objectChunk, 'Object'));
  requireFact(field(objectChunk, 'ObjectCount', 'gh_int32') === String(objects.length));
  const result: GhxInterface = {
    contentHash: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), objectCount: objects.length,
    parameters: [], ports: [], trees: [], dependencies: { libraries: [], objectTypes: [], complete: false },
  };
  const libraries = one(definition, 'GHALibraries');
  for (const library of libraries ? chunks(libraries, 'Library') : []) {
    const entry = { id: guid(library, 'Id'), name: field(library, 'Name') ?? '', version: field(library, 'Version') ?? '', assemblyFullName: field(library, 'AssemblyFullName') ?? '' };
    // Same identity rule as GhAssetManifestBuilder.ReadLibraries (core has Guid.Empty).
    const same = result.dependencies.libraries.find(v => entry.id === '00000000-0000-0000-0000-000000000000' ? v.id === entry.id && v.name === entry.name && v.version === entry.version : v.id === entry.id);
    if (same) requireFact(JSON.stringify(same) === JSON.stringify(entry)); else result.dependencies.libraries.push(entry);
  }
  const readTrees = (node: GhXmlNode, ownerId: string): void => {
    const persistent = one(node, 'PersistentData');
    if (persistent) {
      const branches = indexed(chunks(persistent, 'Branch'));
      requireFact(field(persistent, 'Count', 'gh_int32') === String(branches.length));
      const paths = new Set<string>();
      result.trees.push({ ownerId, branches: branches.map(branch => {
        const path = field(branch, 'Path'); requireFact(path && /^\{\d+(?:;\d+)*\}$/.test(path) && !paths.has(path)); paths.add(path);
        const values = indexed(chunks(branch, 'Item')); requireFact(field(branch, 'Count', 'gh_int32') === String(values.length));
        const indices = path.slice(1, -1).split(';').map(Number); requireFact(indices.every(n => Number.isSafeInteger(n) && n <= 2147483647));
        return { path: indices, items: values };
      }) });
    }
  };
  for (const object of objects) {
    const container = one(object, 'Container'); requireFact(container);
    const objectId = guid(container, 'InstanceGuid'), componentId = guid(object, 'GUID');
    const libraryId = field(object, 'Lib', 'gh_guid') === undefined ? null : guid(object, 'Lib');
    if (!result.dependencies.objectTypes.some(v => v.componentId === componentId && v.libraryId === libraryId)) result.dependencies.objectTypes.push({ componentId, libraryId });
    readTrees(container, objectId);
    const slider = one(container, 'Slider');
    if (componentId === '57da07bd-ecab-415d-9d86-af36d7073abc') {
      requireFact(slider && field(container, 'SourceCount', 'gh_int32') === '0');
      const number = (key: string): number => { const value = field(slider, key, 'gh_double'); requireFact(value !== undefined); return Number(value); };
      const parameter = { id: objectId, name: field(container, 'Name') ?? '', nickname: field(container, 'NickName') ?? '', minimum: number('Min'), maximum: number('Max'), value: number('Value') };
      requireFact(parameter.minimum <= parameter.value && parameter.value <= parameter.maximum); result.parameters.push(parameter);
    }
    const variable = one(container, 'ParameterData');
    for (const direction of ['input', 'output'] as const) {
      const ports = [...chunks(container, 'param_' + direction), ...(variable ? chunks(variable, direction === 'input' ? 'InputParam' : 'OutputParam') : [])];
      for (const port of ports) {
        const id = guid(port, 'InstanceGuid'), sources = indexed(items(port, 'Source')).map(source => scalar(source, 'gh_guid'));
        requireFact(field(port, 'SourceCount', 'gh_int32') === undefined || field(port, 'SourceCount', 'gh_int32') === String(sources.length));
        result.ports.push({ id, objectId, direction, name: field(port, 'Name') ?? '', nickname: field(port, 'NickName') ?? '', sources });
        readTrees(port, id);
      }
    }
  }
  // Do not certify tree preservation if an unfamiliar container hid persistent data.
  const countTrees = (node: GhXmlNode): number => (node.tag === 'chunk' && node.attributes.name === 'PersistentData' ? 1 : 0) + node.children.reduce((sum, child) => sum + countTrees(child), 0);
  requireFact(countTrees(root) === result.trees.length);
  requireFact(new Set(result.parameters.map(value => value.id)).size === result.parameters.length);
  requireFact(new Set(result.ports.map(value => value.id)).size === result.ports.length);
  // A readable library table is not complete requirements evidence. Without a trusted
  // native/core mapping, every object must explicitly identify a recorded library.
  result.dependencies.complete = !!libraries && result.dependencies.libraries.length > 0
    && result.dependencies.libraries.every(v => !!v.name && !!v.version)
    && result.dependencies.objectTypes.every(v => v.libraryId !== null && result.dependencies.libraries.some(l => l.id === v.libraryId));
  return result;
}

/** Common facts view of the accepted GHX reader; item fields keep their GH type names. */
export function ghxFacts(bytes: Uint8Array): GhDefinitionFacts {
  const facts = extractGhxInterface(bytes);
  return {
    contentHash: facts.contentHash, format: 'ghx', objectCount: facts.objectCount, parameters: facts.parameters, ports: facts.ports, dependencies: facts.dependencies,
    trees: facts.trees.map(tree => ({ ownerId: tree.ownerId, branches: tree.branches.map(branch => ({ path: branch.path, items: branch.items.map(item => ({ fields: item.children.filter(n => n.tag === 'items').flatMap(n => n.children).map(n => ({ name: n.attributes.name ?? '', type: n.attributes.type_name ?? '' })) })) })) })),
  };
}

/** GHX stays on the bounded TypeScript reader; binary `.gh` uses the offline GH_IO reader when provisioned. */
export function ghDefinitionFacts(bytes: Uint8Array, entryPath: string): GhFactsResult {
  if (/\.ghx$/i.test(entryPath)) {
    try { return { facts: ghxFacts(bytes), reader: 'ghx-ts-v1' }; } catch { return { reason: 'gh_file_format_unverified' }; }
  }
  const reader = ghArchiveReader();
  if (!reader) return { reason: 'gh_archive_reader_unavailable' };
  const facts = reader.read(bytes, 'gh');
  return facts ? { facts, reader: reader.readerHash } : { reason: 'gh_file_format_unverified' };
}

type InterfaceFacts = Pick<GhDefinitionFacts, 'parameters' | 'dependencies'> & { trees: Array<{ ownerId: string; branches: Array<{ path: number[] }> }> };

/** Verify explicit slider bindings only; archive component sockets do not declare a module API.
 * When `provided` is passed (even null) it is the authoritative fact source; otherwise GHX bytes are read here. */
export function assessGhInterface(manifest: ModuleManifest, context?: ModuleExecutionContext, bytes?: Uint8Array, provided?: InterfaceFacts | null): string[] {
  let facts: InterfaceFacts | undefined;
  if (provided !== undefined) facts = provided ?? undefined;
  else if (bytes) { try { facts = extractGhxInterface(bytes); } catch { /* binary/unsupported XML remains unverified */ } }
  const reasons: string[] = [];
  if (!facts) reasons.push('gh_file_format_unverified', 'gh_public_interface_unverified', 'gh_plugin_requirements_unverified', 'gh_data_tree_unverified');
  else {
    if (!facts.dependencies.complete) reasons.push('gh_plugin_requirements_unverified');
    // Port IDs are explicit source InstanceGuids, never labels or inferred graph leaves.
    if (!manifest.ports.length) reasons.push('gh_public_interface_unverified');
    for (const port of manifest.ports) {
      const parameter = facts.parameters.find(value => value.id === port.portId);
      if (!parameter || port.direction !== 'input' || port.schema.dataType !== 'number' || port.schema.collection !== 'single') reasons.push('gh_public_interface_unverified', 'gh_public_interface_mismatch');
      const tree = facts.trees.find(value => value.ownerId === port.portId);
      if (tree && (port.schema.collection !== 'tree' || (port.schema.treeDepth !== undefined && tree.branches.some(branch => branch.path.length !== port.schema.treeDepth)))) reasons.push('gh_data_tree_mismatch');
    }
  }
  if (!context) return [...reasons, 'execution_context_required'];
  assertContract('CapabilityCatalog', context.catalog);
  assertContract('TargetAddress', context.target);
  assertContract('DesignModuleEnvironment', context.environment);
  const at = Date.now();
  const fresh = (value: string | null): boolean => {
    const time = value ? Date.parse(value) : NaN;
    return Number.isFinite(time) && time <= at + 5000 && at - time <= 120000;
  };
  if (!fresh(context.observedAt) || !fresh(context.catalog.observedAt)) return [...reasons, 'environment_observation_stale'];
  const target = context.target.kind === 'host_handle' ? context.target.metadata : context.target.kind === 'host_selector' ? context.target : undefined;
  if (!target || target.targetKind !== 'Grasshopper' || target.scope !== 'GhDocument' || target.hostInstanceId !== context.hostInstanceId || context.target.deviceId !== context.catalog.deviceId)
    return [...reasons, 'execution_target_mismatch'];
  if (context.catalog.routerStatus !== 'Ready' || context.catalog.hostStatus !== 'Ready') return [...reasons, 'executor_unavailable'];
  if (context.environment.runtime !== manifest.environment.runtime || context.environment.runtimeVersion !== manifest.environment.runtimeVersion)
    reasons.push('runtime_version_mismatch');
  // Check every library actually recorded, including requirements omitted by the caller.
  for (const plugin of [...manifest.environment.plugins, ...(facts?.dependencies.libraries ?? [])]) {
    if (!context.environment.plugins.some(value => value.name === plugin.name && value.version === plugin.version)) reasons.push('required_plugin_unavailable');
  }
  return [...new Set(reasons)];
}

export type GhPluginStatus = 'observed' | 'missing' | 'version_unrecorded' | 'unobserved';
export interface GhInterfaceReport {
  verified: boolean;
  reason?: string;
  format?: 'gh' | 'ghx';
  contentHash?: string;
  objectCount?: number;
  parameters: GhDefinitionFacts['parameters'];
  portCount: { input: number; output: number };
  /** Every persisted tree keeps its own paths and per-branch item counts; nothing is merged or flattened. */
  trees: Array<{ ownerId: string; branches: Array<{ path: number[]; itemCount: number }> }>;
  plugins: Array<{ id: string; name: string; version: string; status: GhPluginStatus }>;
  objectTypesWithoutLibrary: number;
  dependenciesComplete: boolean;
}

/** Visible plugin/tree facts for one exact definition. `unobserved` means no fresh host observation, not installed. */
export function ghInterfaceReport(result: GhFactsResult, context?: ModuleExecutionContext): GhInterfaceReport {
  if (!result.facts) return { verified: false, reason: result.reason, parameters: [], portCount: { input: 0, output: 0 }, trees: [], plugins: [], objectTypesWithoutLibrary: 0, dependenciesComplete: false };
  const facts = result.facts;
  return {
    verified: true, format: facts.format, contentHash: facts.contentHash, objectCount: facts.objectCount, parameters: structuredClone(facts.parameters),
    portCount: { input: facts.ports.filter(port => port.direction === 'input').length, output: facts.ports.filter(port => port.direction === 'output').length },
    trees: facts.trees.map(tree => ({ ownerId: tree.ownerId, branches: tree.branches.map(branch => ({ path: [...branch.path], itemCount: branch.items.length })) })),
    plugins: facts.dependencies.libraries.map(library => ({
      id: library.id, name: library.name, version: library.version,
      status: !library.version ? 'version_unrecorded' : !context ? 'unobserved' : context.environment.plugins.some(value => value.name === library.name && value.version === library.version) ? 'observed' : 'missing',
    })),
    objectTypesWithoutLibrary: facts.dependencies.objectTypes.filter(value => value.libraryId === null).length,
    dependenciesComplete: facts.dependencies.complete,
  };
}
