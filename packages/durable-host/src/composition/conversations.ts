// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { AgentDoc, configure, defineDoc, LiveDoc } from '@earendil-works/pi-durable';
import type { Conversation, ConversationCreateOptions, Harness } from '@earendil-works/pi-durable';
import type { ExtensionRegistry } from './registry.js';
import { refusePendingTools } from './pending.js';

export const ExtensionProfileDoc = defineDoc<{ revision: number }>({ checkpointWhen: () => false,
  kind: 'aimo.extension-profile', version: 1, scope: 'conversation', history: 'rewindable', fork: 'asOf',
  initial: () => ({ revision: 0 }),
});

export interface ExtensionProfileChange {
  readonly expectedRevision: number;
  readonly extensions: readonly string[];
}

export interface ConversationCompositionOptions extends Omit<ConversationCreateOptions, 'agent'> {
  readonly agent?: Omit<NonNullable<ConversationCreateOptions['agent']>, 'extensions'>;
  readonly projectProfile?: readonly string[];
}

export class ConversationComposition {
  constructor(readonly registry: ExtensionRegistry, readonly defaults: () => readonly string[]) {}

  async create(harness: Harness, options: ConversationCompositionOptions, context: Context = BACKGROUND_CONTEXT): Promise<Conversation> {
    const extensions = this.registry.resolve(options.projectProfile ?? this.defaults());
    return harness.createConversation({
      ...options, agent: { ...options.agent, extensions },
      init: async (tx, id) => {
        await tx.doc(ExtensionProfileDoc, id);
        await options.init?.(tx, id);
      },
    }, context);
  }

  async change(conversation: Conversation, request: ExtensionProfileChange, context: Context = BACKGROUND_CONTEXT): Promise<number> {
    if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) throw new Error('Invalid expectedRevision');
    return conversation.commit(async tx => {
      const extensions = this.registry.resolve(request.extensions);
      const profile = await tx.doc(ExtensionProfileDoc, conversation.id);
      if (profile.revision !== request.expectedRevision) throw new Error(`Extension profile revision conflict: expected ${request.expectedRevision}, current ${profile.revision}`);
      const agent = await tx.doc(AgentDoc, conversation.id);
      if (!Array.isArray(agent.extensions)) throw new Error('Conversation must store an exact extension selection');
      const selected = extensions.map(extension => extension.name);
      const removed = agent.extensions.filter(name => !selected.includes(name));
      const tools = new Set(removed.flatMap(name => {
        const installed = this.registry.installed.find(entry => entry.manifest.name === name);
        if (!installed) throw new Error(`Cannot resolve removed extension: ${name}`);
        return (installed.extension.tools ?? []).map(tool => tool.name);
      }));
      const taskKinds = new Set(removed.filter(name => name === 'workers').flatMap(name => this.registry.installed.find(entry => entry.manifest.name === name)?.extension.tasks?.map(task => task.definition.name) ?? []));
      if (taskKinds.size) {
        let cursor;
        do {
          const page = await tx.scanTasks({ conversationId: conversation.id }, 100, cursor);
          if (page.items.some(task => taskKinds.has(task.kind) && task.state.status !== 'terminal')) throw new Error('Cannot remove extension with live tasks or child conversations');
          cursor = page.next;
        } while (cursor !== undefined);
      }
      const live = await tx.doc(LiveDoc, conversation.id);
      if (live.tools?.some(slot => slot.status !== 'done' && tools.has(slot.name))) throw new Error('Cannot remove extension with pending or running tool call');
      if (tools.size) await refusePendingTools(tx, conversation.id, tools);
      await configure(tx, conversation.id, { extensions });
      profile.revision++;
      return profile.revision;
    }, context);
  }
}
