// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createSession, createRegistry, MemoryStorage } from '@earendil-works/pi-durable';
import type { ConversationId, TaskId, ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable';
import { AimoExecuteInputSchema, AimoExecutionInputSchema, Type } from '@aimo/host-api';
import type { HostApi, HostContext, LedgerExecution } from '@aimo/host-api';
import { createCodemodeTool, CodemodeCalls, CodemodeStore } from '../src/codemode/index.js';
import type { InnerContext, InnerEnvironment, InnerToolSet } from '../src/codemode/types.js';

export { BACKGROUND_CONTEXT };
export const executeArgs = {
  targetRef: 'target', call: { kind: 'operation', name: 'write', version: '1', parameters: {}, expectedGeneration: 1 },
};

export async function fixture() {
  const storage = new MemoryStorage();
  const session = createSession(storage);
  const conversation = await session.commit(tx => tx.createConversation({ ownership: { kind: 'root' } }), BACKGROUND_CONTEXT);
  const files = new Map<string, string>();
  const images: { name: string; mimeType: string; bytes: Uint8Array; conversationId: string }[] = [];
  const ledger = new Map<string, LedgerExecution>();
  const environmentContexts: HostContext[] = [];
  const memos = new Map<string, unknown>();
  const outerOutputs: string[] = [];
  let cleanups = 0;
  const environment = {
    id: String(conversation.id), cwd: '/project',
    cleanup: async () => { cleanups++; },
    createDir: async () => ({ ok: true, value: undefined }),
    writeFile: async (path: string, text: string) => { files.set(path, text); return { ok: true, value: undefined }; },
  } as unknown as InnerEnvironment;
  const host = {
    environment: async (context: HostContext) => {
      environmentContexts.push(context);
      return { ok: true, value: { ...environment } };
    },
    artifacts: {
      store: async (context: HostContext, input: { name: string; mimeType: string; bytes: Uint8Array }) => {
        images.push({ ...input, conversationId: context.conversationId });
        return { ok: true, value: { artifactId: `image-${images.length}`, version: 1 } };
      },
    },
    executions: {
      byIdentity: async (_context: HostContext, identityKey: string) => ({ ok: true, value: ledger.get(identityKey) }),
    },
  } as unknown as HostApi;
  const api = {
    taskId: 10 as TaskId, conversationId: conversation.id, callId: 'outer', registry: createRegistry().snapshot(),
    agent: async () => ({ extensions: [] }),
    env: undefined, outputWindow: { maxBytes: 100, maxLines: 10, minIntervalMs: 100, bytesPerSecond: 100 },
    output: (text: string) => { outerOutputs.push(text); },
    details: async () => {}, diagnostic: () => {},
    commit: session.commit.bind(session), snapshot: session.snapshot.bind(session),
    memo: async (name: string, ...rest: unknown[]) => {
      if (rest.length === 2 && !memos.has(name)) memos.set(name, rest[0]);
      return memos.get(name);
    },
  } as unknown as ToolExecutionApi;
  const runs: { name: string; api: ToolExecutionApi; context: InnerContext; args: unknown }[] = [];
  const registrations: ToolRegistration[] = ['read', 'write', 'edit', 'bash', 'aimo_execute', 'aimo_execution'].map(name => ({
    name, description: `Use ${name}`,
    parameters: name === 'aimo_execute' ? AimoExecuteInputSchema : name === 'aimo_execution' ? AimoExecutionInputSchema
      : Type.Object({ path: Type.String() }, { additionalProperties: false }),
    execute: async (args, innerApi, context) => {
      runs.push({ name, api: innerApi, context, args });
      if (name === 'aimo_execute') {
        const identityKey = `identity:${innerApi.callId}`;
        let execution = ledger.get(identityKey);
        const existing = execution !== undefined;
        if (!execution) {
          execution = { executionId: `execution-${ledger.size + 1}`, targetRef: 'target', identityKey } as LedgerExecution;
          ledger.set(identityKey, execution);
        }
        return { output: [{ type: 'text', text: JSON.stringify({ executionId: execution.executionId, identityKey, status: existing ? 'existing' : 'admitted' }) }] };
      }
      if (name === 'aimo_execution') return { output: [{ type: 'text', text: JSON.stringify({ statuses: [] }) }] };
      innerApi.output(`captured:${String(args.path)}`);
      await innerApi.details({ path: String(args.path) }, context);
      innerApi.diagnostic({ severity: 'info', message: 'captured diagnostic' });
      return {};
    },
  }));
  const tools: InnerToolSet = {
    registrations,
    hostContext: (api, context) => ({ tenant: 'tenant', principalId: 'principal', projectId: 'project', conversationId: String(api.conversationId), signal: context.abortSignal }),
    identityKey: async (_context, identity) => `identity:${identity.callId}`,
  };
  const run = (code: string, callId = 'outer', context = BACKGROUND_CONTEXT) =>
    createCodemodeTool(host, tools).execute({ code }, { ...api, callId }, context);
  const journal = async (callId = 'outer') => (await session.snapshot(CodemodeCalls, conversation.id, BACKGROUND_CONTEXT))!.calls[callId]!;
  const store = async () => session.snapshot(CodemodeStore, conversation.id, BACKGROUND_CONTEXT);
  return { get cleanups() { return cleanups; }, storage, session, conversation, files, images, ledger, environmentContexts, memos, outerOutputs, environment, host, api, tools, registrations, runs, run, journal, store };
}

export function textContent(result: { content?: { type: string; text?: string }[] }): string {
  return (result.output ?? []).map(item => item.type === 'text' ? item.text : '').join('\n');
}

export function abortContext(signal: AbortSignal): InnerContext {
  return { abortSignal: signal, value: key => BACKGROUND_CONTEXT.value(key), toString: () => 'test' };
}
