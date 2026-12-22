// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { assertContract, canonicalJson, parseJson } from '@aimo/contracts';
import type { ArtifactRef, DesignLiveDocumentIdentity, ViewCaptureRecord } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { fail } from '../store.js';

export function assertViewCapture(value: unknown): ViewCaptureRecord { return assertContract<ViewCaptureRecord>('ViewCaptureRecord', value); }

// Bounded for 1000 objects, including UTF-8 names/layer paths and full host object metadata.
export const VIEW_CAPTURE_MAX_BYTES = 16 * 1024 * 1024;
export const VIEW_CAPTURE_MEDIA_TYPE = 'application/vnd.aimo.view-capture+json';
export function readViewCapture(artifacts: Artifacts, actor: Actor, projectId: string, ref: ArtifactRef): ViewCaptureRecord {
  const artifact = artifacts.authorize(actor, ref);
  if (artifact.projectId !== projectId) fail(403, 'artifact_forbidden', 'auth', 'The view capture belongs to another project.');
  if (artifact.mediaType !== VIEW_CAPTURE_MEDIA_TYPE || artifact.availability !== 'available' || artifact.size > VIEW_CAPTURE_MAX_BYTES) fail(400, 'view_capture_record_invalid', 'validation', 'Choose an available project view-capture record.');
  try { return assertViewCapture(parseJson(readFileSync(artifacts.path(ref), 'utf8'))); }
  catch { fail(400, 'view_capture_record_invalid', 'validation', 'The view-capture record is invalid.'); }
}

export function hostObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(409, 'view_capture_result_invalid', 'execution', 'The host returned invalid view metadata.');
  return value as Record<string, unknown>;
}
export function hostField(value: Record<string, unknown>, key: string): unknown { return value[key] ?? value[key[0]!.toLowerCase() + key.slice(1)]; }
export function hostArray(value: Record<string, unknown>, key: string): unknown[] {
  const items = hostField(value, key);
  if (!Array.isArray(items)) fail(409, 'view_capture_result_invalid', 'execution', `The host did not report ${key}.`);
  return items;
}
export function sequencePayloads(body: Record<string, unknown>, count: number): Record<string, unknown>[] {
  const reports = hostArray(body, 'Reports');
  if (reports.length !== count || hostField(body, 'Ok') !== true) fail(409, 'view_capture_result_invalid', 'execution', 'The host sequence did not complete every step.');
  return reports.map(value => {
    const report = hostObject(value);
    if (hostField(report, 'Success') !== true) fail(409, 'view_capture_result_invalid', 'execution', 'A view action step failed.');
    return hostObject(hostField(report, 'Payload'));
  });
}

/** Validate the read before issuing a capture; only the active model viewport is eligible. */
export function captureContext(body: Record<string, unknown>, document: DesignLiveDocumentIdentity, offset = 0): Omit<ViewCaptureRecord, 'imageRef' | 'size' | 'labelled' | 'capturedAt'> {
  const [display, selection] = sequencePayloads(body, offset + 2).slice(offset) as [Record<string, unknown>, Record<string, unknown>];
  const viewport = hostArray(display, 'Viewports').map(hostObject).find(view => hostField(view, 'Id') === hostField(display, 'ActiveViewportId'));
  if (hostField(display, 'ActiveViewKnown') !== true || !viewport) fail(409, 'view_capture_viewport_unavailable', 'execution', 'The active Rhino viewport could not be observed.');
  if (hostField(viewport, 'IsPageView') === true) fail(409, 'view_capture_page_viewport', 'validation', 'Capture a model viewport; page and layout viewports are not supported.');
  const point = (key: string) => {
    const value = hostObject(hostField(viewport, key));
    return { x: hostField(value, 'X'), y: hostField(value, 'Y'), z: hostField(value, 'Z') };
  };
  let camera: ViewCaptureRecord['camera'];
  try {
    const lens = hostField(viewport, 'LensLengthMillimeters');
    camera = { location: point('CameraLocation'), target: point('CameraTarget'), up: point('CameraUp'), ...(lens != null ? { lensLengthMillimeters: lens } : {}) } as ViewCaptureRecord['camera'];
    const vectors = [camera.location, camera.target, camera.up];
    const direction = { x: camera.target.x - camera.location.x, y: camera.target.y - camera.location.y, z: camera.target.z - camera.location.z }, up = camera.up;
    const cross = [direction.y * up.z - direction.z * up.y, direction.z * up.x - direction.x * up.z, direction.x * up.y - direction.y * up.x];
    if (hostField(viewport, 'CameraValid') !== true || vectors.some(v => Object.values(v).some(n => typeof n !== 'number' || !Number.isFinite(n))) || !cross.some(n => n !== 0) || lens != null && (typeof lens !== 'number' || !Number.isFinite(lens) || lens <= 0)) throw Error('Invalid camera');
  } catch { fail(409, 'view_capture_camera_invalid', 'execution', 'The active viewport has no valid camera to capture and restore.'); }
  const objects = hostArray(selection, 'Objects'), total = hostField(selection, 'TotalCount');
  if (!Number.isSafeInteger(total) || Number(total) < objects.length || typeof hostField(selection, 'Truncated') !== 'boolean') fail(409, 'view_capture_result_invalid', 'execution', 'The selection count is invalid.');
  const mode = hostField(viewport, 'DisplayModeId');
  const context = { schemaVersion: 'aimo/view-capture/v2', document, trigger: 'web', view: { kind: 'model' }, viewportId: hostField(viewport, 'Id'), viewportName: hostField(viewport, 'Name'), displayMode: { name: hostField(viewport, 'DisplayMode'), ...(mode ? { id: mode } : {}) }, projection: hostField(viewport, 'Projection'), camera,
    selection: { objects: objects.slice(0, 1000).map(value => { const item = hostObject(value); return { id: hostField(item, 'Id'), type: hostField(item, 'ObjectType'), layer: hostField(item, 'Layer'), name: hostField(item, 'Name'), ...captureObjectGeometry(item, viewport) }; }), total, truncated: hostField(selection, 'Truncated') === true || Number(total) > Math.min(objects.length, 1000) } };
  try {
    const checked = assertViewCapture({ ...context, imageRef: { artifactId: 'validation', version: 1 }, size: { width: 1, height: 1 }, labelled: 0, capturedAt: '2026-01-01T00:00:00.000Z' });
    const { imageRef: _image, size: _size, labelled: _labels, capturedAt: _time, ...result } = checked; return result;
  } catch { fail(409, 'view_capture_result_invalid', 'execution', 'The host view metadata does not satisfy the view-capture contract.'); }
}

/** Selection order and object labels are not view state; compare the retained IDs as a set. */
export function captureFingerprint(context: ReturnType<typeof captureContext>): string {
  return canonicalJson({ viewportId: context.viewportId, displayMode: context.displayMode, projection: context.projection, camera: context.camera,
    selection: { ids: context.selection.objects.map(object => object.id.toLowerCase()).sort(), total: context.selection.total, truncated: context.selection.truncated } });
}

/** Host screen boxes are pixels in the observed viewport; retain only clipped normalized boxes. */
export function captureObjectGeometry(item: Record<string, unknown>, viewport: Record<string, unknown>): Pick<ViewCaptureRecord['selection']['objects'][number], 'bbox' | 'screenBox' | 'tags'> {
  const point = (value: unknown) => { const p = hostObject(value); return { x: Number(hostField(p, 'X')), y: Number(hostField(p, 'Y')), z: Number(hostField(p, 'Z')) }; };
  const min = hostField(item, 'BoundingBoxMin'), max = hostField(item, 'BoundingBoxMax');
  const result: ReturnType<typeof captureObjectGeometry> = {};
  if (min && max) result.bbox = { min: point(min), max: point(max) };
  const box = hostField(item, 'ScreenBox'), width = Number(hostField(viewport, 'Width')), height = Number(hostField(viewport, 'Height'));
  if (box && width > 0 && height > 0) {
    const b = hostObject(box), x = Number(hostField(b, 'X')), y = Number(hostField(b, 'Y'));
    const w = Number(hostField(b, 'Width') ?? hostField(b, 'W')), h = Number(hostField(b, 'Height') ?? hostField(b, 'H'));
    const left = Math.max(0, x), top = Math.max(0, y), right = Math.min(width, x + w), bottom = Math.min(height, y + h);
    if ([left, top, right, bottom].every(Number.isFinite) && right > left && bottom > top) result.screenBox = { x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height };
  }
  const strings = hostField(item, 'UserStrings');
  if (strings && typeof strings === 'object' && !Array.isArray(strings)) result.tags = Object.fromEntries(Object.entries(strings).filter(([key, value]) => /^(IFC\.(Class|PredefinedType|Name)|AiMo\.(Function|Tag\.Source|Tag\.Fingerprint)|Pset_[A-Za-z0-9]+\.[A-Za-z0-9]+)$/.test(key) && typeof value === 'string' && value.trim())) as Record<string, string>;
  return result;
}
