// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { AgentDoc, ResetEntry } from '@earendil-works/pi-durable';
import type { Conversation, ConversationId, Harness, ConversationInit } from '@earendil-works/pi-durable';
import type { HostContext, HostSnapshot } from '@aimo/host-api';
import { ConversationComposition, ExtensionProfileDoc } from './conversations.js';
import type { Context } from '@earendil-works/chord';

export interface ConversationAdmissionInput {
  context: HostContext;
  snapshot: HostSnapshot;
  formalSpecs: boolean;
  projectName: string;
  extensions?: readonly string[];
  handoff?: string;
  fork?: { durableId: string; extensions?: readonly string[] };
}

export interface ConversationAdmissionOptions {
  writeContext?(): Context;
  harness: Harness;
  composition: ConversationComposition;
  agent?: NonNullable<Parameters<ConversationComposition['create']>[1]>['agent'];
  initialize(input: ConversationAdmissionInput): ConversationInit;
}

export class ConversationAdmission {
  constructor(readonly options: ConversationAdmissionOptions) {}

  validateProfile(names: readonly string[]): void { this.options.composition.registry.resolve(names); }

  async create(input: ConversationAdmissionInput): Promise<string> {
    const commitContext = this.options.writeContext?.() ?? BACKGROUND_CONTEXT;
    const initialize = this.options.initialize(input);
    const options = {
      ownership: { kind: 'ownerless' as const }, agent: this.options.agent, projectProfile: input.fork?.extensions ?? input.extensions,
      init: async (tx: Parameters<ConversationInit>[0], id: Parameters<ConversationInit>[1]) => {
        await initialize(tx, id);
        if (input.handoff !== undefined) await tx.appendEntry(ResetEntry, id, {
          head: 'self', model: [{ role: 'user', content: input.handoff, timestamp: Date.now() }],
        });
      },
    };
    let conversation: Conversation;
    const source = input.fork ? await this.open(input.fork.durableId) : undefined;
    const boundary = source ? (await source.entries({}, 1, undefined, BACKGROUND_CONTEXT)).items[0] : undefined;
    if (source && boundary) {
      const extensions = this.options.composition.registry.resolve(options.projectProfile ?? this.options.composition.defaults());
      conversation = await source.fork(boundary.id, { ...options, agent: { extensions }, init: async (tx, id) => {
        const profile = await tx.doc(ExtensionProfileDoc, id);
        profile.revision = 0;
        await options.init(tx, id);
      } }, commitContext);
    } else conversation = await this.options.composition.create(this.options.harness, options, commitContext);
    return String(conversation.id);
  }

  async configure(id: string, request: { expectedRevision: number; extensions: readonly string[] }): Promise<{ revision: number; extensions: string[] }> {
    const commitContext = this.options.writeContext?.() ?? BACKGROUND_CONTEXT;
    const conversation = await this.open(id);
    try {
      const revision = await this.options.composition.change(conversation, request, commitContext);
      return { revision, extensions: [...request.extensions] };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Extension profile revision conflict:')) {
        throw Object.assign(new Error(error.message, { cause: error }), { code: 'extension_profile_conflict' });
      }
      if (error instanceof Error && /Cannot remove extension with pending|pending tool call/.test(error.message)) {
        throw Object.assign(new Error(error.message, { cause: error }), { code: 'extension_busy' });
      }
      throw error;
    }
  }

  async profile(id: string): Promise<{ revision: number; extensions: string[] }> {
    const conversation = await this.open(id);
    const profile = await this.options.harness.snapshot(ExtensionProfileDoc, conversation.id, BACKGROUND_CONTEXT);
    const agent = await this.options.harness.snapshot(AgentDoc, conversation.id, BACKGROUND_CONTEXT);
    if (!profile || !agent || !Array.isArray(agent.extensions)) throw new Error('Conversation has no exact extension profile');
    return { revision: profile.revision, extensions: agent.extensions.filter(name => name !== CodingTools.name) };
  }

  async reset(id: string, handoff?: string): Promise<void> {
    const commitContext = this.options.writeContext?.() ?? BACKGROUND_CONTEXT;
    await (await this.open(id)).reset(handoff, commitContext);
  }

  private async open(id: string): Promise<Conversation> {
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id))) throw new TypeError('Invalid Durable conversation ID');
    const conversation = await this.options.harness.conversation(Number(id) as ConversationId, BACKGROUND_CONTEXT);
    if (!conversation) throw new Error('Durable conversation is unavailable');
    return conversation;
  }
}
