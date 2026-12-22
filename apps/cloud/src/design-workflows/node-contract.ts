// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, CapabilityCatalog, OperationOrCode, TargetAddress } from '@aimo/contracts';
import { executionWrites } from '../execution-tools.js';
import { digest, fail } from '../store.js';
import { targetIdentity } from '../working-set.js';
import type { InstancePortPlan } from './typed-data.js';

/**
 * The fixed outer interface of one executable instance. Planning inside a node may change how it
 * reaches its outputs, never its public ports, target, effect ceiling or parent dependencies.
 */
export interface NodeContract {
  instancePath: string[];
  planning: 'deterministic' | 'adaptive';
  target: TargetAddress;
  effects: 'read_only' | 'writes_host';
  ports: InstancePortPlan;
  dependencyPaths: string[][];
  hash: string;
}

export function nodeContract(value: Omit<NodeContract, 'hash'>): NodeContract {
  return { ...structuredClone(value), hash: digest(value) };
}

export function assertContractIntact(contract: NodeContract): void {
  const { hash, ...body } = contract;
  if (digest(body) !== hash) fail(409, 'workflow_contract_changed', 'conflict', `Instance ${contract.instancePath.join('/')} no longer matches its accepted outer contract.`);
}

interface PlanView { mapping: Record<string, string>; plan: { steps: Array<{ stepId: string; dependencies: string[]; status: string }> } }

/**
 * The parent DAG in the existing task plan must stay exactly the accepted one; a new DAG needs a new accepted snapshot.
 * `steps` are the recorded node→step bindings; without them the plan mapping that created the steps is used.
 */
export function assertOuterDagPreserved(plan: PlanView | undefined, instances: Array<{ instancePath: string[]; dependencies: number[] }>, steps?: string[]): void {
  if (!plan) fail(409, 'workflow_plan_missing', 'conflict', 'The accepted workflow plan is missing.');
  const stepOf = (index: number) => steps ? steps[index] : plan.mapping[String(index + 1)];
  for (const [index, instance] of instances.entries()) {
    const stepId = stepOf(index), step = plan.plan.steps.find(value => value.stepId === stepId);
    const expected = instance.dependencies.map(stepOf).sort();
    if (!step || step.status === 'skipped' || canonicalJson([...step.dependencies].sort()) !== canonicalJson(expected))
      fail(409, 'workflow_outer_dag_changed', 'conflict', `The accepted dependencies of instance ${instance.instancePath.join('/')} were changed; submit a new workflow snapshot instead.`);
  }
}

/** Effect ceiling for a concrete call on the frozen target, evaluated against the current observed catalog. */
export function assertCallWithinContract(contract: NodeContract, call: OperationOrCode, target: TargetAddress | undefined, catalog: CapabilityCatalog | undefined, managedOutput?: unknown): void {
  const where = contract.instancePath.join('/');
  if (!target || targetIdentity(target) !== targetIdentity(contract.target)) fail(409, 'workflow_contract_target', 'auth', `Instance ${where} may only act on its accepted document.`);
  if (managedOutput !== undefined) fail(409, 'workflow_contract_effects', 'auth', `Instance ${where} cannot create documents outside its accepted outputs.`);
  if (contract.effects === 'writes_host') return;
  // Same write rule as the harness: only a catalog-registered read_only operation for this target reads.
  if (executionWrites(call, catalog, target)) fail(409, 'workflow_contract_effects', 'auth', `Instance ${where} is read-only; this call could change the document.`);
}

export function assertTaskDagPreserved(instances: Array<{ instancePath: string[]; dependencies: number[] }>, state: import('@aimo/host-api').WorkflowState): void {
  for (const instance of instances) {
    const node = state.frozen.nodes.find(value => canonicalJson(value.contract.instancePath) === canonicalJson(instance.instancePath));
    const persisted = node && state.nodes[node.id];
    if (!node || !persisted || node.dependencies.some(dependency => !persisted.dependencies.includes(dependency))) fail(409, 'workflow_outer_dag_changed', 'conflict', 'The persisted workflow task graph lost a frozen dependency.');
  }
}
