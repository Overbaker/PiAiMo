// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignBasisScope } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
import type { ExecutionRecord, RunRecord } from '../records.js';

type Sessions = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
const scannedTables = new Set(['execution', 'visual_read', 'input_answer', 'host_question']);

/** One synchronous projection only. Rows are candidates, never authorization or evidence verdicts. */
export class DesignEvidenceSnapshot {
  readonly sessions: Sessions;
  private executions?: Map<string, ExecutionRecord[]>;

  constructor(private readonly source: Sessions, private readonly actor: Actor, private readonly scope: DesignBasisScope) {
    source.auth.authorize(actor, scope.projectId);
    const scans = new Map<string, unknown[]>();
    const store = new Proxy(source.store, {
      get(target, key) {
        if (key === 'all') return <T>(table: string): T[] => {
          if (!scannedTables.has(table)) return target.all<T>(table);
          if (!scans.has(table)) scans.set(table, target.all(table));
          return scans.get(table)! as T[];
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    this.sessions = Object.assign(Object.create(source), { store }) as Sessions;
  }

  assertScope(source: Sessions, actor: Actor, projectId: string, scope: DesignBasisScope): void {
    if (source !== this.source || actor !== this.actor || projectId !== this.scope.projectId ||
        scope.projectId !== this.scope.projectId || scope.directionId !== this.scope.directionId || scope.sourceDigest !== this.scope.sourceDigest) {
      throw new Error('Design evidence snapshot cannot cross a projection scope.');
    }
  }

  forCriterion(criterionId: string): ExecutionRecord[] {
    if (!this.executions) {
      this.executions = new Map();
      for (const execution of this.sessions.store.all<ExecutionRecord>('execution')) {
        if (execution.submit.projectId !== this.scope.projectId) continue;
        const run = this.sessions.store.get<RunRecord>('run', execution.submit.runId);
        const basis = run?.run.frozenInput.designBasis;
        if (run?.projectId !== this.scope.projectId || basis?.scope.projectId !== this.scope.projectId || basis.scope.directionId !== this.scope.directionId) continue;
        for (const id of new Set(basis.criteria.map(criterion => criterion.criterionId))) {
          const candidates = this.executions.get(id) ?? [];
          candidates.push(execution);
          this.executions.set(id, candidates);
        }
      }
    }
    return this.executions.get(criterionId) ?? [];
  }
}
