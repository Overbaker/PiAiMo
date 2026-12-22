// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat } from './contracts.js';
import { bounds, meshPoints, validateMesh, type MeshData } from './mesh.js';

/** Minimal glTF 2.0 binary preview (positions + uint32 indices). A preview, not the analytic surface itself. */
export function encodeGlb(mesh: MeshData, name = 'hybrid-preview'): Uint8Array {
  validateMesh(mesh); requireThat(mesh.indices.length > 0, 'empty_geometry');
  const b = bounds(meshPoints(mesh)), positions = new Float32Array(mesh.positions), indices = new Uint32Array(mesh.indices);
  const posBytes = positions.byteLength, idxBytes = indices.byteLength, binLength = posBytes + idxBytes;
  const json = {
    asset: { version: '2.0', generator: 'aimo-hybrid-modeling' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 }, { buffer: 0, byteOffset: posBytes, byteLength: idxBytes, target: 34963 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [...b.min].map(Math.fround), max: [...b.max].map(Math.fround) },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - jsonBytes.length % 4) % 4, total = 12 + 8 + jsonBytes.length + jsonPad + 8 + binLength;
  const out = new Uint8Array(total), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length + jsonPad, true); view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20); out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  const bin = 20 + jsonBytes.length + jsonPad;
  view.setUint32(bin, binLength, true); view.setUint32(bin + 4, 0x004e4942, true);
  out.set(new Uint8Array(positions.buffer), bin + 8); out.set(new Uint8Array(indices.buffer), bin + 8 + posBytes);
  return out;
}
/** Reads back the positions and indices written by encodeGlb (used to verify a delivered preview). */
export function decodeGlb(data: Uint8Array): MeshData {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  requireThat(data.byteLength >= 28 && view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2, 'glb_invalid');
  const jsonLength = view.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + jsonLength)));
  const bin = 20 + jsonLength + 8, [pv, iv] = json.bufferViews;
  const positions = [...new Float32Array(data.slice(bin + pv.byteOffset, bin + pv.byteOffset + pv.byteLength).buffer)];
  const indices = [...new Uint32Array(data.slice(bin + iv.byteOffset, bin + iv.byteOffset + iv.byteLength).buffer)];
  return { positions, indices };
}

/** What a general glTF import kept and dropped; recorded as provenance next to the neutral mesh. */
export interface GltfImportReport {
  generator: string | null; meshes: number; primitives: number; triangles: number; vertices: number;
  skippedPrimitives: { mode: number; count: number }[]; extensionsUsed: string[];
  /** glTF is Y-up; the neutral mesh is Z-up: (x, y, z)_gltf -> (x, -z, y). Reversible, no scaling. */
  axisConversion: 'gltf-y-up-to-z-up';
}
type Mat4 = number[];
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Column-major 4x4 product a*b (glTF convention). */
function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
function nodeMatrix(node: Record<string, unknown>): Mat4 {
  if (Array.isArray(node.matrix)) { requireThat(node.matrix.length === 16 && node.matrix.every(Number.isFinite), 'glb_invalid_node'); return node.matrix as number[]; }
  const [tx, ty, tz] = (node.translation as number[] | undefined) ?? [0, 0, 0];
  const [x, y, z, w] = (node.rotation as number[] | undefined) ?? [0, 0, 0, 1];
  const [sx, sy, sz] = (node.scale as number[] | undefined) ?? [1, 1, 1];
  requireThat([tx, ty, tz, x, y, z, w, sx, sy, sz].every(Number.isFinite), 'glb_invalid_node');
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
const UNSUPPORTED_EXTENSIONS = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_mesh_quantization'];
const COMPONENT_BYTES: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 };
type GltfObject = Record<string, any>;
/**
 * General glTF 2.0 binary (GLB) geometry reader for externally generated models: walks the default scene graph with
 * node transforms, reads float positions and u8/u16/u32 (or implicit) indices, converts strips/fans to triangles and
 * converts Y-up glTF to the Z-up neutral mesh. Materials, textures, normals and UVs are not part of the neutral mesh.
 * Compressed or quantized geometry and external buffers are refused explicitly rather than guessed.
 */
export function readGltfMesh(data: Uint8Array, limits: { maxTriangles?: number } = {}): { mesh: MeshData; report: GltfImportReport } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  requireThat(data.byteLength >= 20 && view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2, 'glb_invalid');
  requireThat(view.getUint32(8, true) <= data.byteLength, 'glb_truncated');
  let json: GltfObject | undefined, bin: Uint8Array | undefined;
  for (let offset = 12; offset + 8 <= data.byteLength;) {
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true), start = offset + 8;
    requireThat(start + length <= data.byteLength, 'glb_truncated');
    if (type === 0x4e4f534a && !json) json = JSON.parse(new TextDecoder().decode(data.subarray(start, start + length))) as GltfObject;
    else if (type === 0x004e4942 && !bin) bin = data.subarray(start, start + length);
    offset = start + length + ((4 - length % 4) % 4);
  }
  requireThat(json, 'glb_missing_json');
  const root: GltfObject = json;
  const extensionsUsed = Array.isArray(root.extensionsUsed) ? (root.extensionsUsed as unknown[]).map(String) : [];
  const required = Array.isArray(root.extensionsRequired) ? (root.extensionsRequired as unknown[]).map(String) : [];
  const unsupported = [...required, ...extensionsUsed].find(e => UNSUPPORTED_EXTENSIONS.includes(e));
  requireThat(!unsupported, 'glb_compression_unsupported', unsupported);
  const list = (key: string) => (Array.isArray(root[key]) ? root[key] : []) as GltfObject[];
  const accessors = list('accessors'), views = list('bufferViews'), buffers = list('buffers'), meshes = list('meshes'), nodes = list('nodes');
  requireThat(buffers.every((b, i) => i === 0 && b.uri === undefined), 'glb_external_buffer_unsupported');
  const read = (index: number, allowed: number[], type: string): number[] => {
    const a = accessors[index]; requireThat(a && a.sparse === undefined, 'glb_accessor_unsupported');
    requireThat(allowed.includes(a.componentType) && a.type === type && Number.isInteger(a.count) && a.count >= 0, 'glb_accessor_unsupported');
    const bv = views[a.bufferView]; requireThat(bv && bin && (bv.buffer ?? 0) === 0, 'glb_accessor_unsupported');
    const width = type === 'VEC3' ? 3 : 1, size = COMPONENT_BYTES[a.componentType], stride = bv.byteStride ?? width * size;
    const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0), end = base + (a.count > 0 ? (a.count - 1) * stride + width * size : 0);
    requireThat(end <= (bv.byteOffset ?? 0) + bv.byteLength && end <= bin.byteLength, 'glb_accessor_out_of_range');
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength), out = new Array<number>(a.count * width);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < width; c++) {
      const at = base + i * stride + c * size;
      out[i * width + c] = a.componentType === 5126 ? dv.getFloat32(at, true) : a.componentType === 5125 ? dv.getUint32(at, true) : a.componentType === 5123 ? dv.getUint16(at, true) : dv.getUint8(at);
    }
    return out;
  };
  const positions: number[] = [], indices: number[] = [], skipped = new Map<number, number>(), usedMeshes = new Set<number>();
  const maxTriangles = limits.maxTriangles ?? 5_000_000;
  let primitiveCount = 0;
  const emit = (meshIndex: number, m: Mat4) => {
    const mesh = meshes[meshIndex]; requireThat(mesh && Array.isArray(mesh.primitives), 'glb_invalid_mesh'); usedMeshes.add(meshIndex);
    // A mirroring transform flips winding; keep the triangle orientation consistent.
    const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
    for (const p of mesh.primitives as GltfObject[]) {
      const mode = p.mode ?? 4;
      if (![4, 5, 6].includes(mode) || p.attributes?.POSITION === undefined) { skipped.set(mode, (skipped.get(mode) ?? 0) + 1); continue; }
      const local = read(p.attributes.POSITION, [5126], 'VEC3'), base = positions.length / 3, count = local.length / 3;
      for (let i = 0; i < count; i++) {
        const x = local[i * 3], y = local[i * 3 + 1], z = local[i * 3 + 2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12], wy = m[1] * x + m[5] * y + m[9] * z + m[13], wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        positions.push(wx, -wz, wy);
      }
      const order = p.indices !== undefined ? read(p.indices, [5121, 5123, 5125], 'SCALAR') : [...new Array<number>(count).keys()];
      requireThat(order.every(i => i < count), 'glb_index_out_of_range');
      const tri: number[] = [];
      if (mode === 4) for (let i = 0; i + 2 < order.length; i += 3) tri.push(order[i], order[i + 1], order[i + 2]);
      else if (mode === 5) for (let i = 0; i + 2 < order.length; i++) tri.push(...(i % 2 === 0 ? [order[i], order[i + 1], order[i + 2]] : [order[i + 1], order[i], order[i + 2]]));
      else for (let i = 1; i + 1 < order.length; i++) tri.push(order[0], order[i], order[i + 1]);
      requireThat(indices.length / 3 + tri.length / 3 <= maxTriangles, 'glb_too_many_triangles');
      for (let t = 0; t < tri.length; t += 3) {
        if (det < 0) indices.push(tri[t] + base, tri[t + 2] + base, tri[t + 1] + base); else indices.push(tri[t] + base, tri[t + 1] + base, tri[t + 2] + base);
      }
      primitiveCount++;
    }
  };
  const scenes = list('scenes'), sceneIndex = typeof root.scene === 'number' ? root.scene : 0;
  if (scenes[sceneIndex]) {
    const visit = (index: number, parent: Mat4, depth: number) => {
      requireThat(depth < 64 && nodes[index], 'glb_invalid_node');
      const node = nodes[index], matrix = multiply(parent, nodeMatrix(node));
      if (typeof node.mesh === 'number') emit(node.mesh, matrix);
      for (const child of (node.children ?? []) as number[]) visit(child, matrix, depth + 1);
    };
    for (const node of (scenes[sceneIndex].nodes ?? []) as number[]) visit(node, IDENTITY, 0);
  } else meshes.forEach((_, i) => emit(i, IDENTITY));
  requireThat(indices.length > 0, 'glb_no_triangles');
  const mesh = { positions, indices }; validateMesh(mesh);
  const asset = (root.asset ?? {}) as GltfObject;
  return { mesh, report: { generator: typeof asset.generator === 'string' ? asset.generator.slice(0, 120) : null, meshes: usedMeshes.size, primitives: primitiveCount,
    triangles: indices.length / 3, vertices: positions.length / 3, skippedPrimitives: [...skipped].map(([mode, count]) => ({ mode, count })), extensionsUsed, axisConversion: 'gltf-y-up-to-z-up' } };
}
