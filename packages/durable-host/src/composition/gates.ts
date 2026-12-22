// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExtensionManifest } from './manifest.js';
import { object } from './manifest.js';

export interface GateInputs {
  readonly coreVersion: string;
  readonly runtimePins: Readonly<Record<string, string>>;
  readonly fixtureSet: unknown;
  readonly configuration: unknown;
}

export interface GateHashes {
  readonly coreVersion: string;
  readonly runtimePins: string;
  readonly fixtureSet: string;
  readonly configuration: string;
}

export interface GateResults {
  readonly safetyViolations: number;
  readonly deliveryPassed: boolean;
  readonly parityPassed: boolean;
  readonly everyTaskUsesFeature: boolean;
  readonly medianRatios?: { readonly parentTurns: number; readonly outputTokens: number; readonly deliveryTime: number };
}

export interface ExtensionGateRecord {
  readonly name: string;
  readonly version: string;
  readonly hashes: GateHashes;
  readonly results: GateResults;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = object(value, 'Gate input');
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

export function gateHashes(inputs: GateInputs): GateHashes {
  const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
  return {
    coreVersion: hash(inputs.coreVersion), runtimePins: hash(inputs.runtimePins),
    fixtureSet: hash(inputs.fixtureSet), configuration: hash(inputs.configuration),
  };
}

export function validGate(record: unknown, manifest: ExtensionManifest, hashes: GateHashes): record is ExtensionGateRecord {
  try {
    const gate = object(record, 'Gate record');
    if (gate.name !== manifest.name || gate.version !== manifest.version) return false;
    const recorded = object(gate.hashes, 'Gate hashes');
    if (Object.entries(hashes).some(([key, hash]) => recorded[key] !== hash)) return false;
    const results = object(gate.results, 'Gate results');
    if (results.safetyViolations !== 0 || results.deliveryPassed !== true || results.parityPassed !== true) return false;
    if (results.everyTaskUsesFeature === true) return true;
    if (results.everyTaskUsesFeature !== false) return false;
    const ratios = object(results.medianRatios, 'Gate median ratios');
    return ['parentTurns', 'outputTokens', 'deliveryTime'].every(key =>
      typeof ratios[key] === 'number' && Number.isFinite(ratios[key]) && ratios[key] > 0 && ratios[key] <= 1.05);
  } catch { return false; }
}

export class ExtensionGateStore {
  constructor(readonly directory: string) {}

  private path(manifest: Pick<ExtensionManifest, 'name' | 'version'>): string {
    if (!/^[a-z][a-z0-9-]*$/.test(manifest.name) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
      throw new Error('Invalid gate record name/version');
    }
    return join(this.directory, `${manifest.name}-${manifest.version}.json`);
  }

  async require(manifest: ExtensionManifest, hashes: GateHashes): Promise<void> {
    let record: unknown;
    try { record = JSON.parse(await readFile(this.path(manifest), 'utf8')); }
    catch (error) { throw new Error(`Missing or unreadable extension gate: ${manifest.name}@${manifest.version}`, { cause: error }); }
    if (!validGate(record, manifest, hashes)) throw new Error(`Invalid extension gate: ${manifest.name}@${manifest.version}`);
  }

  async write(record: ExtensionGateRecord): Promise<void> {
    const path = this.path(record);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(this.directory, { recursive: true });
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, path);
  }
}
