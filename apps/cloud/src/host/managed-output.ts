// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { OperationOrCode, TargetAddress } from '@aimo/contracts';
import type { ExecuteInput, HostResult } from '@aimo/host-api';
import { managedOutputError, managedOutputPolicy } from '../managed-output-policy.js';
import { refusal, success } from './conversation-gate.js';

export function bindManagedOutput(input: ExecuteInput, target: TargetAddress): HostResult<void> {
  if (input.call.kind !== 'operation') return success(undefined);
  const call = input.call;
  const parameters = call.parameters ??= {};
  const metadata = target.kind === 'host_handle' ? target.metadata : target.kind === 'host_selector' ? target : undefined;
  const policy = metadata && managedOutputPolicy('host', call.name, call.version, metadata.scope);
  if (!call.managedOutput && policy?.path === 'required' && (parameters.Path === undefined || parameters.Path === '' || parameters.Path === 'aimo-managed-output')) {
    call.managedOutput = { name: `result${policy.suffix}` };
  }
  if (!call.managedOutput) return parameters.Path === 'aimo-managed-output'
    ? refusal('schema_invalid', 'A managed document destination requires managedOutput.name.') : success(undefined);
  if (parameters.Path !== undefined && parameters.Path !== '' && parameters.Path !== 'aimo-managed-output') {
    return refusal('schema_invalid', 'managedOutput requires an allocated document output, not an explicit device path.');
  }
  parameters.Path = 'aimo-managed-output';
  const error = managedOutputError(call as OperationOrCode, target, call.managedOutput);
  return error ? refusal('schema_invalid', error.message) : success(undefined);
}
