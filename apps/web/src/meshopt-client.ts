// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { locale } from './i18n.js';
import { meshoptClientText as text } from './meshopt-client.text.js';
/** WebAssembly is confined to a same-origin decoder worker with its own CSP. */
export function createMeshoptWorker() {
  let worker: Worker | undefined; let sequence = 0; let ready: Promise<void> | undefined;
  const pending = new Map<number, { resolve(value: Uint8Array): void; reject(error: Error): void }>();
  let rejectReady: ((error: Error) => void) | undefined;
  const start = () => ready ??= new Promise<void>((resolve, reject) => {
    rejectReady = reject; worker = new Worker('/model-decoders/meshopt-worker.js', { type: 'module' });
    worker.onmessage = event => { if (event.data.ready) { resolve(); return; } const task = pending.get(event.data.id); if (!task) return; pending.delete(event.data.id); if (event.data.error) task.reject(new Error(event.data.error)); else task.resolve(new Uint8Array(event.data.buffer)); };
    worker.onerror = () => { const error = new Error(text.loadFailed); reject(error); for (const task of pending.values()) task.reject(error); pending.clear(); };
  });
  const decoder = { supported: true, get ready() { return start(); }, decodeGltfBufferAsync: async (count: number, size: number, source: Uint8Array, mode: string, filter?: string): Promise<Uint8Array> => {
    await start(); const buffer = new Uint8Array(source).buffer; const id = ++sequence;
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker!.postMessage({ id, count, size, buffer, mode, filter, locale }, [buffer]); });
  } };
  return { decoder: decoder as any, dispose: () => { worker?.terminate(); const error = new Error(text.closed); rejectReady?.(error); for (const task of pending.values()) task.reject(error); pending.clear(); } };
}
