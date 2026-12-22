// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parseJson } from '@aimo/contracts';
import type { Artifact } from '@aimo/contracts';
import type { ArtifactContextPort, ArtifactContextResult } from './artifact-context.js';
import { CloudError, fail } from './store.js';

export interface ArtifactSliceRequest { pointer: string; offset?: number; limit?: number; }
export const artifactSliceSchema = {
  type: 'object', additionalProperties: false, required: ['pointer'], properties: {
    pointer: { type: 'string', maxLength: 1024, pattern: '^(?:/(?:[^~]|~[01])*)*$' },
    offset: { type: 'integer', minimum: 0, maximum: 9007199254740991 },
    limit: { type: 'integer', minimum: 1, maximum: 4096 },
  },
};
const escaped = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
const SOURCE_LIMIT = 8 * 1024 * 1024;

/** Retained bytes as text. Not-UTF-8 content is a property of this one artifact, reported with a stable code. */
export function decodeRetained(raw: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { return fail(422, 'artifact_content_not_utf8', 'validation', 'Retained bytes are not valid UTF-8 text.'); }
}
/** Retained JSON text as a value; malformed JSON is reported with a stable code rather than a parser error. */
export function parseRetained<T = unknown>(text: string): T {
  try { return parseJson<T>(text, { maxBytes: SOURCE_LIMIT, maxStringLength: SOURCE_LIMIT }); }
  catch (error) { return fail(422, 'artifact_content_not_json', 'validation', 'Retained bytes are not readable JSON: ' + (error instanceof Error ? error.message : String(error)).slice(0, 200)); }
}

/**
 * Why one artifact cannot be projected at all, or undefined when the error is not about the
 * artifact's own content (authorization, storage, a bad request) and must still propagate.
 * Callers that read a set use this to mark one member instead of failing the set.
 */
export function unreadableReason(error: unknown): 'invalid_utf8' | 'invalid_json' | 'unsupported_media' | 'source_limit' | undefined {
  const code = error instanceof CloudError ? error.error.code : undefined;
  return code === 'artifact_content_not_utf8' ? 'invalid_utf8'
    : code === 'artifact_content_not_json' ? 'invalid_json'
    : code === 'artifact_slice_unsupported' || code === 'worker_content_unsupported' ? 'unsupported_media'
    : code === 'artifact_slice_source_limit' ? 'source_limit'
    : undefined;
}

export interface ArtifactSliceOptions {
  /**
   * How the running total is measured against `maxBytes`. Defaults to the raw JSON bytes of the
   * slice. The inline projection embeds the slice inside another JSON string, where every `"`
   * and backslash costs twice; it passes the escaped measure so its bound is the one the contract checks.
   */
  measure?: (value: unknown) => number;
  /** Code points of a text selection to attempt, replacing the request limit (internal callers only). */
  textLimit?: number;
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const kind = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const length = (value: unknown): number => typeof value === 'string' ? Array.from(value).length : Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : 1;

/** Projects retained bytes only. Does not query or modify the live host. */
/**
 * `itemBytes` caps a single value so one large entry cannot eat the whole projection.
 *
 * 🔴 It used to be `Math.min(2048, maxBytes / 4)`, where the second term is dead for any
 * budget above 8 KiB — the cap never grew with the budget. A real `investigate_scene`
 * receipt has `Selectors` at 3206 bytes and `Profiles` at 2447; both were omitted even
 * though the whole artifact was 8165 bytes and the budget was far larger, so the model
 * had to fetch the artifact it had just been handed (Web run 35d40596, 2026-09-16).
 *
 * The caller now states the cap. `aimo_read_artifact` keeps the historical 2048 so its
 * paging behaviour is unchanged; the inline projection raises it, because there the
 * alternative is not "fewer bytes" but "the same bytes, one turn later".
 */
export function readArtifactSlice(port: ArtifactContextPort, artifact: Artifact, request: ArtifactSliceRequest, maxBytes = 32768, itemBytes = Math.min(2048, maxBytes / 4), options: ArtifactSliceOptions = {}): ArtifactContextResult {
  const measure = options.measure ?? size;
  const ref = { artifactId: artifact.artifactId, version: artifact.version };
  port.authorize(ref);
  const offset = request.offset ?? 0;
  if (!request || typeof request.pointer !== 'string' || request.pointer.length > 1024 || !/^(?:\/(?:[^~]|~[01])*)*$/.test(request.pointer)
      || !Number.isSafeInteger(offset) || offset < 0 || request.limit !== undefined && (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 4096)) fail(400, 'artifact_slice_invalid', 'validation', 'Use a JSON pointer, nonnegative offset and a limit between 1 and 4096.');
  const json = artifact.mediaType === 'application/json' || artifact.kind === 'json';
  if (!json && !artifact.mediaType.startsWith('text/')) fail(400, 'artifact_slice_unsupported', 'capability', 'Only retained text or JSON can be sliced.');
  if (artifact.size > SOURCE_LIMIT) fail(413, 'artifact_slice_source_limit', 'capability', 'Source exceeds the bounded slice reader; use retained partitions or metadata.');
  const raw = port.bytes(ref);
  if (raw.length > SOURCE_LIMIT) fail(413, 'artifact_slice_source_limit', 'capability', 'Actual source exceeds the bounded slice reader.');
  const text = decodeRetained(raw);
  let selected: unknown = json ? parseRetained(text) : text;
  if (!json && request.pointer !== '') fail(400, 'artifact_slice_pointer', 'validation', 'Plain text uses the empty pointer.');
  for (const token of request.pointer === '' ? [] : request.pointer.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (selected === null || typeof selected !== 'object' || !Object.hasOwn(selected, key)) fail(404, 'artifact_slice_pointer', 'validation', 'Pointer does not exist in this retained artifact.');
    selected = (selected as Record<string, unknown>)[key];
  }
  const total = length(selected), limit = typeof selected === 'string'
    ? options.textLimit ?? Math.min(request.limit ?? 2048, 4096)
    : Math.min(request.limit ?? 32, 64);
  if (offset > total) fail(400, 'artifact_slice_offset', 'validation', 'Offset exceeds the selected value.');
  const result: { projection: string; artifactRef: typeof ref; contentHash: string; pointer: string; kind: string; offset: number; total: number; unit: string; items: unknown[]; text?: string; complete: boolean; nextOffset: number | null; notice: string } = {
    projection: 'artifact_slice', artifactRef: ref, contentHash: artifact.contentHash, pointer: request.pointer, kind: kind(selected), offset, total,
    unit: typeof selected === 'string' ? 'unicode_codepoints' : Array.isArray(selected) ? 'array_items' : selected && typeof selected === 'object' ? 'object_keys' : 'scalar',
    items: [], complete: false, nextOffset: null, notice: 'Retained immutable evidence only. Omitted nested values have exact pointers; no live host work was repeated.',
  };
  let consumed = 0, nestedOmitted = false;
  if (typeof selected === 'string') {
    const chars = Array.from(selected).slice(offset, offset + limit);
    // Largest prefix that fits. The measure only grows with the prefix, so a binary search finds
    // the same prefix the old one-character-at-a-time loop did, without re-serializing per char.
    const fits = (count: number) => { result.text = chars.slice(0, count).join(''); return measure(result) <= maxBytes - 128; };
    let low = 0, high = chars.length;
    if (!fits(high)) {
      high--;
      while (low < high) { const mid = Math.ceil((low + high) / 2); if (fits(mid)) low = mid; else high = mid - 1; }
      fits(low);
    } else low = high;
    consumed = low;
  } else {
    const entries = Array.isArray(selected) ? selected.slice(offset, offset + limit).map((value, index) => [String(offset + index), value] as const)
      : selected && typeof selected === 'object' ? Object.keys(selected).slice(offset, offset + limit).map(key => [key, (selected as Record<string,unknown>)[key]] as const)
      : offset === 0 ? [['', selected] as const] : [];
    for (const [key, value] of entries) {
      const pointer = result.unit === 'scalar' ? request.pointer : request.pointer + '/' + escaped(key);
      let item: unknown = { pointer, value };
      let omitted = false;
      if (size(item) > itemBytes) { item = { pointer, kind: kind(value), count: length(value), omitted: true }; omitted = true; }
      result.items.push(item);
      if (measure(result) > maxBytes - 128) { result.items.pop(); break; }
      consumed++; nestedOmitted ||= omitted;
    }
  }
  result.nextOffset = offset + consumed < total ? offset + consumed : null;
  result.complete = offset === 0 && result.nextOffset === null && !nestedOmitted;
  if (consumed === 0 && offset < total) fail(413, 'artifact_slice_budget', 'capability', 'Select a narrower pointer to fit the result budget.');
  return { mediaType: 'application/json', text: JSON.stringify(result) };
}
