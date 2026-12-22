// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * Archived public-interface facts of one GH definition, in either storage format. The shape is the
 * common subset the module assessment consumes; binary `.gh` facts come from the offline C# reader
 * (AiMo.GhArchive.GhDefinitionInterface via AiMo.Compile.Service --gh-interface), GHX facts from the
 * bounded TypeScript reader. Neither is a runtime solve, a plugin install check or an inferred API.
 */
export interface GhDefinitionFacts {
  contentHash: string;
  format: 'gh' | 'ghx';
  objectCount: number;
  parameters: Array<{ id: string; name: string; nickname: string; minimum: number; maximum: number; value: number }>;
  ports: Array<{ id: string; objectId: string; direction: 'input' | 'output'; name: string; nickname: string; sources: string[] }>;
  /** Exact persisted branch paths; items keep their serialized field types, never a flattened list. */
  trees: Array<{ ownerId: string; branches: Array<{ path: number[]; items: Array<{ fields: Array<{ name: string; type: string }> }> }> }>;
  dependencies: {
    libraries: Array<{ id: string; name: string; version: string; assemblyFullName: string }>;
    objectTypes: Array<{ componentId: string; libraryId: string | null }>;
    complete: boolean;
  };
}
export type GhFactsResult = { facts: GhDefinitionFacts; reader: string } | { facts?: undefined; reason: 'gh_archive_reader_unavailable' | 'gh_file_format_unverified' };

const MAX_BYTES = 64 * 1024 * 1024;
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

function text(value: unknown, max = 1024): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('invalid');
  return value;
}
function id(value: unknown): string {
  const result = text(value, 36); if (!guid.test(result)) throw new Error('invalid'); return result;
}
function list<T>(value: unknown, max: number, map: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('invalid');
  return value.map(map);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
  return value as Record<string, unknown>;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('invalid'); return value;
}

/** Strict copy of the reader output: unknown shapes are rejected, never passed through. */
export function parseGhFacts(raw: unknown, bytes: Uint8Array, format: 'gh' | 'ghx'): GhDefinitionFacts {
  const body = record(raw), dependencies = record(body.dependencies);
  const contentHash = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  if (body.contentHash !== contentHash || body.format !== format || body.byteLength !== bytes.length) throw new Error('invalid');
  const objectCount = number(body.objectCount);
  if (!Number.isSafeInteger(objectCount) || objectCount < 0) throw new Error('invalid');
  const facts: GhDefinitionFacts = {
    contentHash, format, objectCount,
    parameters: list(body.parameters, 20000, entry => { const value = record(entry); return { id: id(value.id), name: text(value.name), nickname: text(value.nickname), minimum: number(value.minimum), maximum: number(value.maximum), value: number(value.value) }; }),
    ports: list(body.ports, 200000, entry => {
      const value = record(entry), direction = value.direction;
      if (direction !== 'input' && direction !== 'output') throw new Error('invalid');
      return { id: id(value.id), objectId: id(value.objectId), direction, name: text(value.name), nickname: text(value.nickname), sources: list(value.sources, 100000, id) };
    }),
    trees: list(body.trees, 200000, entry => {
      const value = record(entry);
      return { ownerId: id(value.ownerId), branches: list(value.branches, 100000, branch => {
        const item = record(branch);
        const path = list(item.path, 64, index => { const n = number(index); if (!Number.isSafeInteger(n) || n < 0 || n > 2147483647) throw new Error('invalid'); return n; });
        if (!path.length) throw new Error('invalid');
        return { path, items: list(item.items, 4096, raw => ({ fields: list(record(raw).fields, 256, field => { const f = record(field); return { name: text(f.name, 256), type: text(f.type, 64) }; }) })) };
      }) };
    }),
    dependencies: {
      libraries: list(dependencies.libraries, 4096, entry => { const value = record(entry); return { id: id(value.id), name: text(value.name), version: text(value.version), assemblyFullName: text(value.assemblyFullName) }; }),
      objectTypes: list(dependencies.objectTypes, 100000, entry => { const value = record(entry); return { componentId: id(value.componentId), libraryId: value.libraryId === null ? null : id(value.libraryId) }; }),
      complete: dependencies.complete === true,
    },
  };
  if (new Set(facts.parameters.map(value => value.id)).size !== facts.parameters.length || new Set(facts.ports.map(value => value.id)).size !== facts.ports.length) throw new Error('invalid');
  return facts;
}

/**
 * Operator-provisioned offline reader. The executable is the release's own compile sidecar binary
 * (SOURCE.json `compileSidecar.service`) or an absolute `AIMO_GH_ARCHIVE_READER` path; nothing comes
 * from requests. Results are cached by (reader hash, content hash) because the read is deterministic.
 */
export class GhArchiveFactsReader {
  private readonly cache = new Map<string, GhDefinitionFacts | null>();
  private constructor(private readonly service: string, readonly readerHash: string, private readonly dotnet: string) {}

  static resolve(environment: NodeJS.ProcessEnv = process.env, releaseRoot = resolve(import.meta.dirname, '../../../..')): GhArchiveFactsReader | undefined {
    let service = environment.AIMO_GH_ARCHIVE_READER;
    if (service !== undefined && !isAbsolute(service)) return undefined;
    if (!service) {
      try {
        const source = JSON.parse(readFileSync(join(releaseRoot, 'SOURCE.json'), 'utf8')) as { compileSidecar?: { service?: unknown } };
        if (typeof source.compileSidecar?.service === 'string') service = join(releaseRoot, source.compileSidecar.service);
      } catch { return undefined; }
    }
    if (!service || !existsSync(service)) return undefined;
    return new GhArchiveFactsReader(service, 'sha256:' + createHash('sha256').update(readFileSync(service)).digest('hex'), environment.AIMO_DOTNET ?? 'dotnet');
  }

  read(bytes: Uint8Array, format: 'gh' | 'ghx'): GhDefinitionFacts | undefined {
    if (bytes.length < 1 || bytes.length > MAX_BYTES) return undefined;
    const key = `${format}:${createHash('sha256').update(bytes).digest('hex')}`;
    if (this.cache.has(key)) return this.cache.get(key) ?? undefined;
    const child = spawnSync(this.dotnet, [this.service, '--gh-interface', '--format', format], {
      input: bytes, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
      env: { PATH: process.env.PATH ?? '/usr/bin', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_gcServer: '0', DOTNET_GCHeapHardLimit: '0x40000000', DOTNET_EnableDiagnostics: '0' },
    });
    let facts: GhDefinitionFacts | null = null;
    if (child.status === 0 && !child.error) {
      try { facts = parseGhFacts(JSON.parse(child.stdout.toString('utf8')), bytes, format); } catch { facts = null; }
    }
    // Only a completed read (facts or a definite "unreadable" exit) is cached; timeouts/crashes retry later.
    if (facts || child.status === 3) {
      if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, facts);
    }
    return facts ?? undefined;
  }
}

let shared: GhArchiveFactsReader | undefined | null = null;
/** Lazily resolved process-wide reader; absence is a truthful capability gap, not a parse failure. */
export function ghArchiveReader(): GhArchiveFactsReader | undefined {
  if (shared === null) shared = GhArchiveFactsReader.resolve();
  return shared;
}
