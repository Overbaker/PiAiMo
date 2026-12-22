// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { SnapshotOperation, SnapshotPage } from '@aimo/host-api';
import type { SnapshotBlob } from './snapshot.js';
import { operationGuidance } from './operation-guidance.js';

export const SNAPSHOT_INDEX_PAGE_BYTES = 24 * 1024;
export const prettySnapshotJson = (value: unknown): string => JSON.stringify(JSON.parse(canonicalJson(value)), null, 2) + '\n';

function parameterSummary(schema: unknown): string {
  if (!schema || typeof schema !== 'object') return 'See schema';
  const { properties, required } = schema as { properties?: Record<string, { type?: string | string[] }>; required?: string[] };
  if (!properties) return 'See schema';
  const summary = Object.entries(properties).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([name, value]) =>
    `${name}${required?.includes(name) ? '!' : '?'}:${Array.isArray(value.type) ? value.type.join('|') : value.type ?? 'value'}`).join(', ') || 'No parameters';
  return summary.replace(/\s+/g, ' ').slice(0, 220);
}

export function catalogSnapshotPages(root: string, item: SnapshotBlob['catalogs'][number]): {
  pages: SnapshotPage[]; operationIndex: SnapshotOperation[]; indexPaths: string[];
} {
  const stem = `catalog-${item.profileKey.slice(7)}`;
  const pages: SnapshotPage[] = [{ path: `${root}/${stem}.json`, content: prettySnapshotJson(item) }];
  const operationIndex: SnapshotOperation[] = [];
  const indexPaths: string[] = [];
  let content = '';
  const flush = () => {
    const path = `${root}/${stem}.index${indexPaths.length ? `-${indexPaths.length + 1}` : ''}.jsonl`;
    indexPaths.push(path);
    pages.push({ path, content });
    content = '';
  };
  for (const [index, operation] of item.catalog.operations.entries()) {
    const file = `${stem}.operation-${index + 1}.json`;
    const schemaRef = `${root}/${file}#/parameterSchema`;
    const description = operationGuidance(operation);
    const guidance = description === undefined ? {} : { description };
    pages.push({ path: `${root}/${file}`, content: prettySnapshotJson({ ...operation, ...guidance }) });
    operationIndex.push({ profileKey: item.profileKey, name: operation.name, version: operation.version,
      scope: operation.scope, lane: operation.source, mutability: operation.mutability, schemaRef, ...guidance });
    const row = JSON.stringify({ name: operation.name, version: operation.version, mutability: operation.mutability,
      scope: operation.scope, lane: operation.source, parameters: parameterSummary(operation.parameterSchema), schemaRef: `${file}#/parameterSchema`, ...guidance }) + '\n';
    if (content && Buffer.byteLength(content + row) > SNAPSHOT_INDEX_PAGE_BYTES) flush();
    content += row;
  }
  flush();
  return { pages, operationIndex, indexPaths };
}
