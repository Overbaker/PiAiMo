// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { crc32, deflateSync } from 'node:zlib';
import type { MeshData } from '@aimo/hybrid-modeling';

/**
 * Deterministic flat-shaded orthographic render of a synthetic mesh to PNG (a "photo" stand-in for image generation
 * inputs). No external image or third-party content is involved.
 */
export function renderMeshPng(mesh: MeshData, size = 512): Uint8Array {
  const yaw = -Math.PI / 5, pitch = Math.PI / 7, light = norm([0.4, -0.6, 0.7]);
  const view = (p: number[]): number[] => {
    const x = p[0]! * Math.cos(yaw) - p[1]! * Math.sin(yaw), y = p[0]! * Math.sin(yaw) + p[1]! * Math.cos(yaw), z = p[2]!;
    return [x, z * Math.cos(pitch) - y * Math.sin(pitch), y * Math.cos(pitch) + z * Math.sin(pitch)];
  };
  const pts = [] as number[][]; for (let i = 0; i < mesh.positions.length; i += 3) pts.push(view(mesh.positions.slice(i, i + 3)));
  const min = [0, 1].map(k => Math.min(...pts.map(p => p[k]!))), max = [0, 1].map(k => Math.max(...pts.map(p => p[k]!)));
  const scale = 0.8 * size / Math.max(max[0]! - min[0]!, max[1]! - min[1]!), off = [0, 1].map(k => size / 2 - scale * (min[k]! + max[k]!) / 2);
  const screen = pts.map(p => [p[0]! * scale + off[0]!, size - (p[1]! * scale + off[1]!), p[2]!]);
  const depth = new Float64Array(size * size).fill(-Infinity), shade = new Uint8Array(size * size).fill(250);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => mesh.positions.slice(mesh.indices[t + k]! * 3, mesh.indices[t + k]! * 3 + 3));
    const n = norm(cross(sub(b!, a!), sub(c!, a!))), value = Math.round(60 + 170 * Math.abs(n[0]! * light[0]! + n[1]! * light[1]! + n[2]! * light[2]!));
    const [p, q, r] = [0, 1, 2].map(k => screen[mesh.indices[t + k]!]!);
    const area = (q![0]! - p![0]!) * (r![1]! - p![1]!) - (q![1]! - p![1]!) * (r![0]! - p![0]!); if (Math.abs(area) < 1e-12) continue;
    for (let y = Math.max(0, Math.floor(Math.min(p![1]!, q![1]!, r![1]!))); y <= Math.min(size - 1, Math.ceil(Math.max(p![1]!, q![1]!, r![1]!))); y++)
      for (let x = Math.max(0, Math.floor(Math.min(p![0]!, q![0]!, r![0]!))); x <= Math.min(size - 1, Math.ceil(Math.max(p![0]!, q![0]!, r![0]!))); x++) {
        const w1 = ((x - p![0]!) * (r![1]! - p![1]!) - (y - p![1]!) * (r![0]! - p![0]!)) / area, w2 = ((q![0]! - p![0]!) * (y - p![1]!) - (q![1]! - p![1]!) * (x - p![0]!)) / area, w0 = 1 - w1 - w2;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * p![2]! + w1 * q![2]! + w2 * r![2]!, i = y * size + x;
        if (z > depth[i]!) { depth[i] = z; shade[i] = value; }
      }
  }
  const raw = new Uint8Array(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw.fill(shade[y * size + x]!, y * (size * 3 + 1) + 1 + x * 3, y * (size * 3 + 1) + 4 + x * 3);
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer); dv.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4); out.set(data, 8); dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length))); return out;
  };
  const ihdr = new Uint8Array(13), h = new DataView(ihdr.buffer); h.setUint32(0, size); h.setUint32(4, size); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array())];
  const png = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let at = 0; for (const p of parts) { png.set(p, at); at += p.length; } return png;
}
const sub = (a: number[], b: number[]) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const norm = (a: number[]) => { const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1; return [a[0]! / l, a[1]! / l, a[2]! / l]; };
