// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { locale } from '../i18n.js';
import { hashText as text } from './hash.text.js';
/** Incremental SHA-256 so a large original never needs a full-size ArrayBuffer copy. */
export class DraftSha256 {
  private readonly state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private readonly block = new Uint8Array(64);
  private readonly words = new Uint32Array(64);
  private length = 0;
  private filled = 0;
  update(bytes: Uint8Array): void {
    this.length += bytes.length;
    for (let offset = 0; offset < bytes.length;) {
      const count = Math.min(64 - this.filled, bytes.length - offset);
      this.block.set(bytes.subarray(offset, offset + count), this.filled); this.filled += count; offset += count;
      if (this.filled === 64) { this.compress(); this.filled = 0; }
    }
  }
  digest(): string {
    const bits = this.length * 8;
    this.block[this.filled++] = 0x80;
    if (this.filled > 56) { this.block.fill(0, this.filled); this.compress(); this.filled = 0; }
    this.block.fill(0, this.filled, 56);
    const data = new DataView(this.block.buffer); data.setUint32(56, Math.floor(bits / 0x100000000)); data.setUint32(60, bits >>> 0); this.compress();
    return 'sha256:' + [...this.state].map(value => value.toString(16).padStart(8, '0')).join('');
  }
  private compress(): void {
    const words = this.words, data = new DataView(this.block.buffer), rotate = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));
    for (let i = 0; i < 16; i++) words[i] = data.getUint32(i * 4);
    for (let i = 16; i < 64; i++) { const a = words[i - 15]!, b = words[i - 2]!; words[i] = ((rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)) + words[i - 16]! + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10)) + words[i - 7]!) >>> 0; }
    let [a, b, c, d, e, f, g, h] = this.state as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) { const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i]! + words[i]!) >>> 0; const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0; h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0; }
    for (const [index, value] of [a, b, c, d, e, f, g, h].entries()) this.state[index] = (this.state[index]! + value) >>> 0;
  }
}
const SHA256_K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

export async function hashDraftBlob(blob: Blob, signal?: AbortSignal): Promise<string> {
  const hash = new DraftSha256();
  for (let offset = 0; offset < blob.size; offset += 1024 * 1024) { signal?.throwIfAborted(); hash.update(new Uint8Array(await blob.slice(offset, offset + 1024 * 1024).arrayBuffer())); }
  signal?.throwIfAborted(); return hash.digest();
}

let hashing = 0;
const waitingHashes: Array<() => void> = [];
/** File selection and task preparation share two worker slots, including concurrent drops. */
export async function workerHashDraft(blob: Blob, signal?: AbortSignal): Promise<string> {
  await new Promise<void>(resolve => { const start = () => { hashing++; resolve(); }; if (hashing < 2) start(); else waitingHashes.push(start); });
  try { signal?.throwIfAborted(); return await hashInWorker(blob, signal); }
  finally { hashing--; waitingHashes.shift()?.(); }
}

function hashInWorker(blob: Blob, signal?: AbortSignal): Promise<string> {
  if (typeof Worker === 'undefined') return hashDraftBlob(blob, signal);
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted(); const worker = new Worker('/local-draft-worker.js', { type: 'module' });
    const finish = () => { worker.terminate(); signal?.removeEventListener('abort', aborted); };
    const aborted = () => { finish(); reject(new DOMException(text.cancelled, 'AbortError')); };
    signal?.addEventListener('abort', aborted, { once: true });
    worker.onmessage = event => { finish(); if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.hash); };
    worker.onerror = () => { finish(); reject(new Error(text.failed)); };
    worker.postMessage({ blob, locale });
  });
}
