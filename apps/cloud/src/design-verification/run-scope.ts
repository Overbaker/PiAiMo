// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, type DesignBasisSnapshot, type RunIntent } from '@aimo/contracts';
import { fail } from '../store.js';

/** The wire may request a scope, but only the authorized server reader may supply its snapshot. */
export function assertDesignScopeAdmission(projectId: string, input: RunIntent, accepted?: DesignBasisSnapshot): void {
  if (input.designBasis !== undefined) fail(400, 'design_basis_server_owned', 'validation', 'Design basis snapshots are assigned by the server.');
  if (!accepted) return;
  assertContract('DesignBasisSnapshot', accepted);
  if (!input.designVerification || accepted.scope.projectId !== projectId || accepted.scope.directionId !== input.designVerification.directionId
    || accepted.criteria.some(criterion => criterion.targets.some(target => target.projectId !== projectId))) {
    fail(403, 'design_basis_scope_forbidden', 'auth', 'Accepted design basis does not match the requested project and direction.');
  }
}

/** A new continuation observes the current basis; retrying a request uses the existing saved admission. */
export function continuingDesignInput(input: RunIntent): RunIntent {
  const { designBasis: _historicalBasis, ...request } = input;
  return request;
}
