// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hash, MemoryError } from '../contracts/index.js';
import type { LearningEvent, Source, Snapshot } from '../contracts/index.js';

/** Lossless UTF-16 offsets with UTF-8 request bounds; original refs never change. */
export function snapshotBatches(events: LearningEvent[], sources: Source[], maxBytes: number, maxBatches: number): Snapshot[] {
  if (sources.some(s => s.complete === false)) throw new MemoryError('source_incomplete');
  const snapshots: Snapshot[] = [];
  for (const source of sources) {
    let start = 0;
    const outline = { ref: source.ref, lineage: source.lineage, environment: source.environment, evidence: source.evidence };
    while (start < source.text.length) {
      const make = (end: number) => {
        const text = source.text.slice(start, end), segment = { ref: source.ref, start, end, total: source.text.length, hash: hash(text) };
        return { segment, digest: JSON.stringify({ source: outline, segment, text }) };
      };
      let lo = start + 1, hi = source.text.length, best = start;
      while (lo <= hi) { const mid = Math.floor((lo + hi) / 2); if (Buffer.byteLength(make(mid).digest) <= maxBytes) { best = mid; lo = mid + 1; } else hi = mid - 1; }
      if (best < source.text.length && best > start && /[\uD800-\uDBFF]/.test(source.text[best - 1]!)) best--;
      if (best <= start) throw new MemoryError('snapshot_evidence_over_budget');
      const { segment, digest } = make(best);
      snapshots.push({ events: structuredClone(events), sources: [structuredClone(source)], segments: [segment], digest,
        completeness: start === 0 && best === source.text.length ? 'complete' : 'partial', extractorVersion: 'experience-v2-segments' });
      if (snapshots.length > maxBatches) throw new MemoryError('snapshot_batch_limit');
      start = best;
    }
  }
  return snapshots;
}
