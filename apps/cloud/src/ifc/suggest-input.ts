// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ViewCaptureRecord } from '@aimo/contracts';
import { objectFingerprint, type ObjectMetrics } from './fingerprint.js';

export const SUGGEST_INPUT_MAX_BYTES = 8192;
/** Added objects have no view or camera; capture triggers supply the same object metadata. */
export type SuggestionRecord = Pick<ViewCaptureRecord, 'document' | 'selection' | 'units' | 'host' | 'imageRef'>;
export interface SuggestInput {
  document: ViewCaptureRecord['document']; units?: ViewCaptureRecord['units']; host?: ViewCaptureRecord['host']; documentName?: string;
  objects: Array<{ objectId: string; fingerprint: string; type: string; layer: string; name: string; bboxDims?: number[]; metrics?: ObjectMetrics;
    existingUserStrings: Record<string, string>; siblingsOnLayer: { count: number; names: string[] } }>;
}
const significant = (value: number) => Number(value.toPrecision(3));
/** Metadata only. Never serialize the record wholesale (it may contain an image reference). */
export function suggestInput(record: SuggestionRecord, metrics: Readonly<Record<string, ObjectMetrics>> = {}, documentName?: string): SuggestInput {
  const input: SuggestInput = { document: record.document, ...(record.units ? { units: record.units } : {}), ...(record.host ? { host: record.host } : {}), ...(documentName ? { documentName: documentName.slice(0, 160) } : {}), objects: [] };
  for (const object of record.selection.objects.slice(0, 200)) {
    const measured = metrics[object.id], safeMetrics: ObjectMetrics = {};
    for (const key of ['area', 'volume', 'length'] as const) if (typeof measured?.[key] === 'number' && Number.isFinite(measured[key])) safeMetrics[key] = significant(measured[key]!);
    if (typeof measured?.isClosed === 'boolean') safeMetrics.isClosed = measured.isClosed;
    const siblings = record.selection.objects.filter(other => other.id !== object.id && other.layer === object.layer);
    const item: SuggestInput['objects'][number] = { objectId: object.id, fingerprint: objectFingerprint(object, record.units, measured), type: object.type, layer: object.layer.slice(0, 160), name: object.name.slice(0, 160),
      ...(object.bbox ? { bboxDims: (['x', 'y', 'z'] as const).map(axis => significant(object.bbox!.max[axis] - object.bbox!.min[axis])) } : {}),
      ...(Object.keys(safeMetrics).length ? { metrics: safeMetrics } : {}),
      existingUserStrings: Object.fromEntries(Object.entries(object.tags ?? {}).filter(([key]) => /^(IFC\.|AiMo\.|Pset_)/.test(key)).slice(0, 12).map(([key, value]) => [key, value.slice(0, 120)])),
      siblingsOnLayer: { count: siblings.length, names: [...new Set(siblings.map(other => other.name).filter(Boolean))].slice(0, 3).map(name => name.slice(0, 80)) } };
    input.objects.push(item);
    if (Buffer.byteLength(JSON.stringify(input)) > SUGGEST_INPUT_MAX_BYTES) { input.objects.pop(); break; }
  }
  return input;
}
