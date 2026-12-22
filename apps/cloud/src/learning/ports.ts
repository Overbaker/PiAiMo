// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AgentSession, ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { RunRecord } from '../records.js';
import type { Store } from '../store.js';
import type { Auth, Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';

export type ModelStream = AgentSession['agent']['streamFunction'];
export interface LearningHooks {
  capture(record: RunRecord): void;
  attach(runtime: ModelRuntime): void;
  wrapStream(record: Pick<RunRecord, 'principalId' | 'projectId'>, stream: ModelStream): ModelStream;
  /** `null` = recall not permitted (revocation boundary); `undefined` = unavailable. */
  context(record: RunRecord, text: string): Promise<string | null | undefined>;
  resultAllowed?(record: RunRecord, callId: string, content: unknown): Promise<boolean>;
  tools(record: RunRecord): ToolDefinition[];
  call(actor: Actor, projectId: string, method: string, args: unknown): Promise<unknown>;
  close(): Promise<void>;
}
export interface LearningDependencies { store: Store; auth: Auth; artifacts: Artifacts; knowledgeDriver?: { request<T>(action: string, payload: unknown): Promise<T> }; }
export type LearningFactory = (dependencies: LearningDependencies) => LearningHooks;
