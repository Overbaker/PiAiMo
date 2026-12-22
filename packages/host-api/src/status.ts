// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export type ConversationState = 'idle' | 'answering' | 'waiting_input' | 'stopping' | 'stopped' | 'delivered';
export type StatusEvent =
  | 'user_input' | 'receipt_input_placed' | 'blocking_ask_started' | 'blocking_question_answered'
  | 'run_ended' | 'provider_failed' | 'delivery_committed' | 'stop_requested' | 'stop_finished';

const transitions: Record<StatusEvent, Partial<Record<ConversationState, ConversationState>>> = {
  user_input: { idle: 'answering', stopped: 'answering', delivered: 'answering', waiting_input: 'answering' },
  receipt_input_placed: { idle: 'answering' },
  blocking_ask_started: { answering: 'waiting_input' },
  blocking_question_answered: { waiting_input: 'answering' },
  run_ended: { answering: 'idle', waiting_input: 'idle' },
  provider_failed: { answering: 'idle', waiting_input: 'idle' },
  delivery_committed: { answering: 'delivered' },
  stop_requested: { answering: 'stopping', waiting_input: 'stopping', idle: 'stopping', delivered: 'delivered' },
  stop_finished: { stopping: 'stopped' },
};

export function nextStatus(state: ConversationState, event: StatusEvent): ConversationState {
  return transitions[event][state] ?? state;
}
