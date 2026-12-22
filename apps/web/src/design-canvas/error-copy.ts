// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canvasArrangementText } from './canvas-arrangement.text.js';
import { ApiFailure } from '../api.js';
import { errorCopyText } from './error-copy.text.js';

export interface ErrorCopy { line: string; action: string }
type ErrorCode = Exclude<keyof typeof errorCopyText, 'refresh' | 'change' | 'continue' | 'incomplete' | 'systemMessage'>;
const actions: Record<ErrorCode, 'refresh' | 'change' | 'continue'> = {
  target_not_observed: 'refresh',
  target_recovery_pending: 'change',
  blocker_unverified: 'continue',
  completion_unverified: 'continue',
  model_response_incomplete: 'continue',
  device_offline: 'refresh',
  notice_action_forbidden: 'continue',
  notice_not_found: 'refresh',
  notice_action_running: 'continue',
  notice_action_unavailable: 'refresh',
  program_invalid: 'continue',
  program_input_forbidden: 'continue',
  program_template_invalid: 'continue',
  device_input_unprepared: 'refresh',
  service_stopping: 'refresh',
  target_required: 'change',
  target_recovery_not_pending: 'refresh',
  target_recovery_revision_conflict: 'refresh',
  target_choice_invalid: 'change',
  target_recovery_history_only: 'change',
  host_not_ready: 'refresh',
  device_revoked: 'refresh',
  device_owner_unconfirmed: 'continue',
  device_forbidden: 'continue',
  connector_update_required: 'refresh',
  connector_busy: 'continue',
  discovery_timeout: 'refresh',
  connection_stale: 'refresh',
  connection_replaced: 'refresh',
  local_transfer_busy: 'continue',
  local_transfer_timeout: 'refresh',
  pairing_invalid: 'refresh',
  pairing_upgrade_required: 'refresh',
  device_login_expired: 'refresh',
  device_login_forbidden: 'continue',
  device_login_decided: 'refresh',
  device_login_invalid: 'refresh',
  device_login_upgrade_required: 'refresh',
  device_callback_invalid: 'continue',
  device_login_capacity: 'continue',
  authentication_required: 'refresh',
  session_expired: 'refresh',
  session_revoked: 'refresh',
  invalid_credentials: 'continue',
  google_identity_denied: 'continue',
  google_identity_conflict: 'continue',
  user_required: 'refresh',
  project_forbidden: 'continue',
  run_initiator_required: 'continue',
  run_not_running: 'continue',
  conversation_busy: 'continue',
  input_stale: 'refresh',
  input_required: 'continue',
  resume_conflict: 'refresh',
  execution_unresolved: 'refresh',
  reconciliation_pending: 'refresh',
  reconcile_conflict: 'refresh',
  request_conflict: 'refresh',
  board_stale: 'refresh',
  invalid_contract: 'continue',
  internal_error: 'continue',
  not_found: 'refresh',
  network_unavailable: 'refresh',
  pi_run_failed: 'continue',
  model_auth: 'continue',
  model_quota: 'continue',
  content_type_invalid: 'continue',
  request_too_large: 'continue',
  origin_forbidden: 'continue',
  csrf_invalid: 'refresh',
  parameter_invalid: 'continue',
  authentication_rate_limit: 'continue',
  route_not_found: 'refresh',
  design_workflows_disabled: 'continue',
  memory_unavailable: 'continue',
  experience_unavailable: 'continue',
  google_unconfigured: 'continue',
  workers_unavailable: 'continue',
  worker_task_not_owned: 'continue',
  canvas_user_required: 'refresh',
  model_generation_not_found: 'refresh',
  hybrid_generation_unavailable: 'continue',
  knowledge_unavailable: 'continue',
  snapshot_unavailable: 'continue',
  advisory_unavailable: 'continue',
  execution_cancel_unavailable: 'continue',
  artifact_forbidden: 'continue',
  conversation_forbidden: 'continue',
  storage_capacity: 'continue',
};

/** One status line and one action per error code; an unknown code keeps the service message. */
export function errorCopy(code: string | undefined, message: string): ErrorCopy {
  if (message.startsWith('canvas_arrangement_needs_clarification:')) return { line: canvasArrangementText.clarification, action: errorCopyText.continue };
  if (code && Object.hasOwn(actions, code)) {
    const known = code as ErrorCode;
    return { line: errorCopyText[known], action: errorCopyText[actions[known]] };
  }
  return { line: /\p{Script=Han}/u.test(message) ? message : errorCopyText.systemMessage(message), action: errorCopyText.continue };
}

export function actionErrorCopy(error: unknown): ErrorCopy {
  return errorCopy(error instanceof ApiFailure ? error.detail.code : undefined, error instanceof Error ? error.message : errorCopyText.incomplete);
}

/** Map a known API code while preserving other error messages exactly. */
export function errorMessage(error: Error): string {
  return error instanceof ApiFailure && Object.hasOwn(actions, error.detail.code) ? errorCopy(error.detail.code, error.message).line : error.message;
}
