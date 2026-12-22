// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Steering delivery facts, read from the requests a worker actually sends.
 *
 * Pi's agent loop delivers a queued steer at the next tool boundary: after the current assistant message's tool
 * calls have all run and their results were appended, before the next model request (`AgentSession.steer`,
 * one message per boundary in order). The steer is therefore consumed exactly when a request first carries it.
 *
 * Identity never comes from the text: identical instructions, a resumed transcript that already holds an earlier
 * task's steers, or a compacted history would all make text matching guess. Each steer carries a stable marker
 * with a token chosen when it is enqueued and persisted with its delivery record; delivery is matched by token.
 */
export interface SteerRecord { steerId: string; seq: number; token: string }
export interface SteerDelivery { steerId: string; seq: number; index: number; boundaryAt: number | null }

const markerPattern = /^\[AiMo steer ([0-9a-z]{8,32})\]\n/;
export const steerMarker = (token: string): string => '[AiMo steer ' + token + ']';
/** The enqueued text: marker line, then the parent's message unchanged. */
export const markedSteer = (token: string, message: string): string => steerMarker(token) + '\n' + message;
/** The parent's message without its marker (for carrying a steer to another task under a new token). */
export const steerBody = (message: string): string => message.replace(markerPattern, '');
export const steerToken = (message: string): string | undefined => markerPattern.exec(message)?.[1];

interface MessageLike { role: string; content: unknown; timestamp?: number }
const text = (message: MessageLike): string | undefined => {
  if (message.role !== 'user') return undefined;
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return undefined;
  const first = message.content[0] as { type?: unknown; text?: unknown } | undefined;
  return first?.type === 'text' && typeof first.text === 'string' ? first.text : undefined;
};

/**
 * Steers present in one outgoing request, in request order, matched by marker token. A token matches at most once;
 * `boundaryAt` is the timestamp of the message the steer follows (the tool result or turn that closed the boundary).
 */
export function steerDeliveries(messages: readonly MessageLike[], steers: readonly SteerRecord[]): SteerDelivery[] {
  const byToken = new Map(steers.map(steer => [steer.token, steer]));
  const seen = new Set<string>();
  const deliveries: SteerDelivery[] = [];
  messages.forEach((message, index) => {
    const value = text(message); if (value === undefined) return;
    const token = steerToken(value); if (!token || seen.has(token)) return;
    const steer = byToken.get(token); if (!steer) return;
    seen.add(token);
    const previous = index > 0 ? messages[index - 1] : undefined;
    deliveries.push({ steerId: steer.steerId, seq: steer.seq, index, boundaryAt: typeof previous?.timestamp === 'number' ? previous.timestamp : null });
  });
  return deliveries;
}
