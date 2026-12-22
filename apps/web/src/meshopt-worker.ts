// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { meshoptWorkerTextByLocale } from './meshopt-worker.text.js';
import { pick } from './i18n.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
await MeshoptDecoder.ready;
self.postMessage({ ready: true });
self.onmessage = (event: MessageEvent) => {
  const { id, count, size, buffer, mode, filter } = event.data;
  const text = pick(meshoptWorkerTextByLocale, event.data.locale);
  try {
    if (!Number.isSafeInteger(count) || !Number.isSafeInteger(size) || count < 0 || size < 1 || count * size > 128 * 1024 * 1024) throw new Error(text.geometryLimit);
    const result = new Uint8Array(count * size); MeshoptDecoder.decodeGltfBuffer(result, count, size, new Uint8Array(buffer), mode, filter);
    (self as any).postMessage({ id, buffer: result.buffer }, [result.buffer]);
  } catch (error) { self.postMessage({ id, error: error instanceof Error ? error.message : text.decodeFailed }); }
};
