// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/// <reference types="node" />
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HybridError, type Json } from '../core/contracts.js';
import { evaluateGeometry, type EvaluationProfile } from '../core/evaluation.js';
import { fitBezierPatch, type FitResult, type PatchFitInput } from '../core/surfaces.js';
import type { MeshData } from '../core/mesh.js';
import { object } from '../core/validation.js';

/** Operations available inside the isolated compute process. Each is pure geometry: no network, model or host access. */
const operations: Record<string, (input: Json) => Json> = {
  'fit-bezier-patch': input => {
    const i = object(input); return fitBezierPatch(i.fit as unknown as PatchFitInput, i.method as FitResult['method']) as unknown as Json;
  },
  'evaluate-geometry': input => {
    const i = object(input);
    return evaluateGeometry(i.profile as unknown as EvaluationProfile, i.reference as unknown as MeshData, i.candidate as unknown as MeshData, String(i.candidateId)) as unknown as Json;
  },
};
const testOperations: Record<string, (input: Json) => Json> = {
  // Busy CPU work that leaves a scratch file behind, used to verify cancellation and cleanup.
  'selftest.spin': input => {
    const ms = Number(object(input).ms), end = Date.now() + ms; writeFileSync(join(process.env.AIMO_COMPUTE_SCRATCH!, 'partial.bin'), 'x'.repeat(1024));
    let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); return { spun: ms, pid: process.pid, x: x > 0 };
  },
  'selftest.crash': () => process.exit(3),
};
process.on('message', (message: { operation: string; input: Json }) => {
  const table = process.env.AIMO_COMPUTE_TEST_OPS === '1' ? { ...operations, ...testOperations } : operations;
  const run = Object.hasOwn(table, message.operation) ? table[message.operation] : undefined;
  try {
    if (!run) throw new HybridError('compute_operation_unsupported', message.operation);
    const output = run(message.input);
    process.send!({ ok: true, output }, () => process.exit(0));
  } catch (error) {
    process.send!({ ok: false, code: error instanceof HybridError ? error.code : 'compute_failed', detail: error instanceof Error ? error.message.slice(0, 512) : undefined }, () => process.exit(0));
  }
});
