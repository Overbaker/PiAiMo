// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AssetRef, CoordinateFrame, ModelingInput, Json } from '../src/core/index.js';
import { evaluatePatch, type PatchFitInput } from '../src/core/surfaces.js';
import { MemoryAssets } from '../src/adapters/memory.js';
export const hash = (data: string | Uint8Array) => 'sha256:' + createHash('sha256').update(data).digest('hex');
let sequence = 0;
export const id = () => 'test-' + ++sequence;
export const frame: CoordinateFrame = { unit:'m', origin:[0,0,0], rotation:[[1,0,0],[0,1,0],[0,0,1]], scale:1 };
export const asset = (name = 'mesh'): AssetRef => ({ id:name, version:'1', hash:hash(name), mediaType:'model/gltf-binary', bytes:100_000_000, representation:'mesh', frame, sourceRefs:[] });
export function roofFit(): PatchFitInput {
  const points = [0,1,2].flatMap(u => [0,1,2].map(v => [u * 5,v * 5,0] as [number,number,number]));
  const patch = { topologyRevision:'roof-t1', objectiveRevision:'fit-1', correspondenceRevision:'uv-1', degreeU:2, degreeV:2, points };
  const target = structuredClone(patch); target.points[4][2] = 4;
  const samples = [0,0.25,0.5,0.75,1].flatMap(u => [0,0.25,0.5,0.75,1].map(v => ({u,v,target:evaluatePatch(target,u,v),weight:1})));
  return { patch,samples,bounds:points.flatMap((p,i) => p.map((x,axis) => i===4 && axis===2 ? [-5,5] : [x,x])) as [number,number][],maxIterations:1000,tolerance:1e-10 };
}
export function input(): ModelingInput { return { schema:'patch-fit/v1',assets:[asset()],representation:'bezier-patch',unit:'m',topology:'open-shell',derivative:'none',baselineRevision:'b1',intentRevision:'i1',partIds:['roof'],interfaceRevision:'if1',evaluationProfile:'e1',payload:roofFit() as unknown as Json }; }
export function context(signal = new AbortController().signal) { return {signal, assets:new MemoryAssets(hash,id), checkpoint:async () => {}}; }
/** Test scratch lives inside the package (.test-output, git-ignored), never in a system temp directory. */
export function outputDir(name: string): string {
  const root = fileURLToPath(new URL('../.test-output/', import.meta.url)); mkdirSync(root, { recursive: true });
  return mkdtempSync(root + name + '-');
}
