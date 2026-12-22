// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ScopeEntry } from '@aimo/host-api';
import type { WorkPackage } from './documents.js';

export const workerTools = new Set(['read', 'write', 'edit', 'bash', 'aimo_execute', 'aimo_execution', 'aimo_scope', 'codemode']);
export function narrowedScope(delegated: readonly ScopeEntry[], current: readonly ScopeEntry[]): ScopeEntry[] {
  const seen = new Set<string>();
  return delegated.map(entry => {
    const parent = current.find(value => value.targetRef === entry.targetRef);
    if (seen.has(entry.targetRef) || !parent || entry.role !== 'reference' && entry.role !== parent.role) throw new Error('worker_scope_unauthorized');
    seen.add(entry.targetRef); return { ...entry };
  });
}
export function orderedPackages(packages: readonly WorkPackage[]): WorkPackage[] {
  const ids = new Set(packages.map(value => value.id));
  if (ids.size !== packages.length || !packages.length || packages.length > 64) throw new Error('worker_packages_invalid');
  const ordered: WorkPackage[] = [], visiting = new Set<string>(), visited = new Set<string>();
  const visit = (value: WorkPackage) => {
    if (visiting.has(value.id)) throw new Error('worker_dependency_cycle');
    if (visited.has(value.id)) return;
    visiting.add(value.id);
    for (const id of value.dependsOn) { const dependency = packages.find(item => item.id === id); if (!dependency) throw new Error('worker_dependency_missing'); visit(dependency); }
    visiting.delete(value.id); visited.add(value.id); ordered.push(value);
  };
  packages.forEach(visit); return ordered;
}
