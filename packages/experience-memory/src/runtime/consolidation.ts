// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hash, parse, refKey, MemoryError } from '../contracts/index.js';
import type { ConsolidationOperation, Memory } from '../contracts/index.js';

/** Validate the whole plan before any artifact or library mutation. */
export function validateConsolidation(raw: ConsolidationOperation[], memories: Memory[], limit: number): ConsolidationOperation[] {
  if (raw.length > limit) throw new MemoryError('consolidation_operation_limit');
  const used = new Set<string>(), available = new Map(memories.map(m => [m.id, m]));
  const select = (version: { id: string; revision: number }) => {
    const m = available.get(version.id);
    if (!m || m.revision !== version.revision) throw new MemoryError('consolidation_target_invalid');
    if (used.has(m.id) || m.pinned || ['archived', 'rejected', 'revoked', 'superseded'].includes(m.state)) throw new MemoryError('consolidation_target_protected');
    used.add(m.id); return m;
  };
  return raw.map(value => {
    const op = parse<ConsolidationOperation>('consolidation', value), target = select(op.target);
    if (op.action === 'merge') {
      if (!op.sources?.length || op.body || op.facts || op.abstract || op.overview) throw new MemoryError('consolidation_shape_invalid');
      for (const version of op.sources) {
        const source = select(version);
        if (source.identity !== target.identity || source.kind !== target.kind || source.outcome !== target.outcome || hash(source.environment) !== hash(target.environment)) throw new MemoryError('merge_identity_conflict');
      }
    } else if (op.action === 'patch') {
      if (!op.body || !op.abstract || !op.overview || !op.facts || op.sources) throw new MemoryError('consolidation_shape_invalid');
      if (new Set(op.facts.map(f => f.id)).size !== op.facts.length) throw new MemoryError('duplicate_fact');
      for (const old of target.facts) if (!op.facts.some(f => hash(f) === hash(old))) throw new MemoryError('consolidation_fact_loss');
      for (const fact of op.facts) {
        if (!target.facts.some(f => hash(f) === hash(fact))) throw new MemoryError('consolidation_unverified_fact');
        if (fact.sourceRefs.some(r => !target.sourceRefs.some(old => refKey(old) === refKey(r)))) throw new MemoryError('consolidation_source_changed');
      }
    } else if (op.body || op.facts || op.sources || op.abstract || op.overview) throw new MemoryError('consolidation_shape_invalid');
    return op;
  });
}
