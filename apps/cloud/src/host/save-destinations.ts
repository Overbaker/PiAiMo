// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { posix, win32 } from 'node:path';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { targetWithin } from '../working-set.js';

export interface SaveDestination {
  step: number;
  path: string;
  implicit: boolean;
  managed?: boolean;
  sourceTarget?: TargetAddress;
}

const inPlaceSaves = new Set(['save_document', 'gh_save_document', 'save']);
const destinationOperations = new Set([...inPlaceSaves, 'save_document_as', 'gh_save_document_as', 'export_snapshot', 'gh_export_snapshot']);

export function normalizeFilePath(path: string): string {
  const ordinary = path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  return /^[a-z]:|^[\\/]{2}/i.test(ordinary) ? win32.normalize(ordinary).replace(/\\/g, '/').toLowerCase() : posix.normalize(ordinary);
}

export function saveDestinations(name: string, parameters: unknown, pointerPaths: unknown[], step: number,
  target: TargetAddress, discovery?: DiscoveryResult, managedOutput = false): SaveDestination[] | undefined {
  if (!destinationOperations.has(name)) return [];
  if (managedOutput) return [{ step, path: 'aimo-managed-output', implicit: false, managed: true }];
  const paths = new Set<string>();
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (/^(?:path|filepath|destinationpath|outputpath)$/i.test(key.replace(/[_-]/g, '')) && typeof item === 'string' && item.trim()) paths.add(item);
      collect(item);
    }
  };
  collect(parameters);
  for (const path of pointerPaths) if (typeof path === 'string' && path.trim()) paths.add(path);
  if (paths.size) return [...paths].map(path => ({ step, path: normalizeFilePath(path), implicit: false }));
  if (!inPlaceSaves.has(name)) return undefined;
  const source = discovery?.targets.targets.find(document => targetWithin(document.target, target));
  if (!source?.filePath?.trim()) return undefined;
  return [{ step, path: normalizeFilePath(source.filePath), implicit: true }];
}

export function saveDestinationsMatch(destinations: readonly SaveDestination[], target: TargetAddress,
  discovery: DiscoveryResult | undefined, affected: readonly { target: TargetAddress; write: boolean }[]): boolean {
  if (!destinations.length || destinations.every(destination => destination.managed)) return true;
  if (!discovery) return false;
  return destinations.every(destination => {
    if (destination.managed) return true;
    const source = discovery.targets.targets.find(document => targetWithin(document.target, destination.sourceTarget ?? target));
    if (destination.implicit && (!source?.filePath || normalizeFilePath(source.filePath) !== destination.path)) return false;
    return discovery.targets.targets.every(document => !document.filePath || normalizeFilePath(document.filePath) !== destination.path
      || affected.some(effect => effect.write && targetWithin(effect.target, document.target)));
  });
}
