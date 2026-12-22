// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextStatus, type ConversationState, type StatusEvent } from '../src/index.js';

test('nextStatus exhaustively matches every state/event cell of D6', () => {
  const states: ConversationState[] = ['idle', 'answering', 'waiting_input', 'stopping', 'stopped', 'delivered'];
  const rows: [StatusEvent, ConversationState[]][] = [
    ['user_input', ['answering', 'answering', 'answering', 'stopping', 'answering', 'answering']],
    ['receipt_input_placed', ['answering', 'answering', 'waiting_input', 'stopping', 'stopped', 'delivered']],
    ['blocking_ask_started', ['idle', 'waiting_input', 'waiting_input', 'stopping', 'stopped', 'delivered']],
    ['blocking_question_answered', ['idle', 'answering', 'answering', 'stopping', 'stopped', 'delivered']],
    ['run_ended', ['idle', 'idle', 'idle', 'stopping', 'stopped', 'delivered']],
    ['provider_failed', ['idle', 'idle', 'idle', 'stopping', 'stopped', 'delivered']],
    ['delivery_committed', ['idle', 'delivered', 'waiting_input', 'stopping', 'stopped', 'delivered']],
    ['stop_requested', ['stopping', 'stopping', 'stopping', 'stopping', 'stopped', 'delivered']],
    ['stop_finished', ['idle', 'answering', 'waiting_input', 'stopped', 'stopped', 'delivered']],
  ];
  for (const [event, expected] of rows) for (const [index, state] of states.entries()) {
    assert.equal(nextStatus(state, event), expected[index], `${state} + ${event}`);
  }
});
