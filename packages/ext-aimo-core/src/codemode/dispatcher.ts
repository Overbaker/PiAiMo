// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoExecutionInputSchema, AimoExecuteResultSchema, Type } from '@aimo/host-api';
import type { CodemodeInnerTool, ExecuteInput, HostApi, JsonValue, OperationCatalogBinding } from '@aimo/host-api';
import { validateToolArguments } from '@earendil-works/pi-ai';
import type { CodemodeJsonSchema, CodemodeTool } from '@earendil-works/pi-codemode';
import type { ToolDiagnostic, ToolExecutionApi, ToolExecutionResult, ToolRegistration } from '@earendil-works/pi-durable';
import { CallJournal, journalValue } from './journal.js';
import { callContext, errorMessage, untilAborted } from './types.js';
import type { InnerContext, InnerEnvironment, InnerToolSet } from './types.js';
import { OperationExposure, type OperationArguments, type OperationTarget } from '../exposure/index.js';
import { OperationSearchSchema, OperationSelectionSchema, operationsGlobals } from './operations.js';

export const INNER_TOOL_NAMES = ['read', 'write', 'edit', 'bash', 'aimo_execute', 'aimo_execution', 'aimo_complete'] as const;
const fileResultSchema = Type.Object({
  text: Type.String(), details: Type.Unknown(),
  images: Type.Optional(Type.Array(Type.Object({ type: Type.Literal('image'), data: Type.String(), mimeType: Type.String() }))),
});

export function allowedRegistrations(tools: InnerToolSet): ToolRegistration[] {
  return INNER_TOOL_NAMES.filter(name => name !== 'aimo_complete' || tools.registrations.some(tool => tool.name === name)).map(name => {
    const matches = tools.registrations.filter(tool => tool.name === name);
    if (matches.length !== 1) throw new Error(`codemode requires exactly one ${name} registration`);
    return matches[0]!;
  });
}

export function declarationsTools(registrations: readonly ToolRegistration[]): CodemodeTool[] {
  return registrations.map(tool => ({
    name: tool.name, description: tool.description, inputSchema: (tool.name === 'aimo_execution'
      ? Type.Union([AimoExecutionInputSchema.anyOf[0], AimoExecutionInputSchema.anyOf[1], AimoExecutionInputSchema.anyOf[2]])
      : tool.parameters) as unknown as CodemodeJsonSchema,
    outputSchema: (tool.name === 'aimo_execute' ? AimoExecuteResultSchema : tool.name === 'aimo_execution' || tool.name === 'aimo_complete' ? undefined : fileResultSchema) as unknown as CodemodeJsonSchema | undefined,
    execute: () => { throw new Error('Declaration only'); },
  }));
}

class Slots {
  private running = 0;
  private waiters: (() => void)[] = [];
  async acquire(signal: AbortSignal): Promise<() => void> {
    for (;;) {
      signal.throwIfAborted();
      if (this.running < 8) {
        this.running += 1;
        return () => {
          this.running -= 1;
          this.waiters.shift()?.();
        };
      }
      await new Promise<void>((resolve, reject) => {
        const wake = () => { signal.removeEventListener('abort', abort); resolve(); };
        const abort = () => {
          this.waiters = this.waiters.filter(waiter => waiter !== wake);
          reject(signal.reason);
        };
        this.waiters.push(wake);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
  }
}

function converted(tool: string, result: ToolExecutionResult, output: string, details: JsonValue | undefined) {
  const text = result.output === undefined ? output : result.output
    .filter(block => block.type === 'text').map(block => block.text).join('\n');
  if (result.isError) throw new Error(text || result.diagnostics?.map(item => item.message).join('\n') || 'Inner tool failed');
  if (tool === 'aimo_execute' || tool === 'aimo_execution' || tool === 'aimo_operations_search' || tool === 'aimo_complete') {
    return text ? JSON.parse(text) as JsonValue : details ?? null;
  }
  const images = result.output?.filter(block => block.type === 'image') ?? [];
  return { text, details: details ?? null, ...(images.length > 0 ? { images } : {}) };
}

export class InnerDispatcher {
  private readonly slots = new Slots();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly controller = new AbortController();
  readonly tools: CodemodeTool[];
  readonly globals: CodemodeTool[];
  private readonly exposure: OperationExposure;
  constructor(
    readonly host: HostApi, readonly dependencies: InnerToolSet,
    readonly registrations: readonly ToolRegistration[], readonly journal: CallJournal,
    readonly api: ToolExecutionApi, readonly context: InnerContext, readonly environment: InnerEnvironment,
  ) {
    this.exposure = dependencies.exposure ?? new OperationExposure(host);
    this.tools = declarationsTools(registrations).map((declaration, index) => ({
      ...declaration,
      execute: (args, { signal }) => {
        const work = this.dispatch(registrations[index]!, args, signal);
        this.pending.add(work);
        void work.then(() => this.pending.delete(work), () => this.pending.delete(work));
        return work;
      },
    }));
    const execute = registrations.find(tool => tool.name === 'aimo_execute')!;
    const search: ToolRegistration = {
      name: 'aimo_operations_search', description: 'Search committed operations', parameters: OperationSearchSchema,
      execute: async (args, api, context) => {
        const input = args as { query: string; limit?: number };
        const bound = await this.dependencies.hostContext(api, context);
        const value = await this.exposure.search(bound, input.query, input.limit);
        return { output: [{ type: 'text', text: JSON.stringify(value) }] };
      },
    };
    this.globals = operationsGlobals.map((declaration, index) => ({ ...declaration, execute: (raw, { signal }) => {
      const args = Array.isArray(raw) ? raw : [];
      const work = index === 0 ? this.dispatch(search, { query: args[0], ...(args[1] === undefined ? {} : { limit: args[1] }) }, signal)
        : this.dispatch(execute, { operationId: args[0], target: args[1], args: args[2] }, signal, true);
      this.pending.add(work);
      void work.then(() => this.pending.delete(work), () => this.pending.delete(work));
      return work;
    } }));
  }

  async finish(): Promise<void> {
    this.controller.abort(new Error('Script finished'));
    await Promise.allSettled([...this.pending]);
  }

  private async dispatch(tool: ToolRegistration, rawArgs: unknown, sandboxSignal: AbortSignal, operation = false): Promise<unknown> {
    const signal = AbortSignal.any([
      sandboxSignal, this.controller.signal, ...(this.context.abortSignal ? [this.context.abortSignal] : []),
    ]);
    const context = callContext(this.context, signal);
    const attempt = await this.journal.reserve(tool.name as CodemodeInnerTool, rawArgs);
    if (attempt.state === 'rejected') throw new Error(attempt.error);
    let release: (() => void) | undefined;
    let output = '';
    let details: JsonValue | undefined;
    const diagnostics: ToolDiagnostic[] = [];
    const capture = () => ({
      ...(details === undefined ? {} : { details: journalValue(details) }),
      diagnostics: journalValue(diagnostics as unknown as JsonValue),
    });
    try {
      release = await this.slots.acquire(signal);
      await this.journal.update(attempt.ordinal, { state: 'running' });
      signal.throwIfAborted();
      const prepared = !operation && tool.prepareArguments ? tool.prepareArguments(rawArgs) : rawArgs;
      let args = validateToolArguments(operation ? { ...tool, parameters: OperationSelectionSchema } : tool, {
        type: 'toolCall', id: attempt.callId, name: tool.name, arguments: prepared as Record<string, JsonValue>,
      }) as Record<string, JsonValue>;
      if (tool.name === 'aimo_execution' && !['status', 'wait', 'reconcile'].includes(String(args.action))) {
        throw new Error('aimo_execution cancel is forbidden inside codemode');
      }
      const hostContext = { ...await untilAborted(Promise.resolve(this.dependencies.hostContext(this.api, context)), signal), signal };
      let catalogBinding: OperationCatalogBinding | undefined;
      if (operation) {
        catalogBinding = { operationId: String(args.operationId), catalogHash: (args.target as unknown as OperationTarget).catalogHash, hashSchemaVersion: (args.target as unknown as OperationTarget).hashSchemaVersion ?? 1 };
        args = await untilAborted(this.exposure.input(hostContext, String(args.operationId), args.target as unknown as OperationTarget,
          args.args as unknown as OperationArguments), signal) as Record<string, JsonValue>;
        args = validateToolArguments(tool, { type: 'toolCall', id: attempt.callId, name: tool.name, arguments: args }) as Record<string, JsonValue>;
      }
      if (tool.name === 'aimo_execute') {
        const identityKey = await untilAborted(Promise.resolve(this.dependencies.identityKey(hostContext, {
          taskId: String(this.api.taskId), callId: attempt.callId,
        }, args as ExecuteInput)), signal);
        await this.journal.update(attempt.ordinal, { identityKey });
      }
      signal.throwIfAborted();
      const innerApi: ToolExecutionApi = {
        ...this.api, callId: attempt.callId, env: this.environment,
        output: chunk => { if (!signal.aborted) output += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk); },
        outputWindow: undefined,
        details: async value => { if (!signal.aborted) details = structuredClone(value); },
        diagnostic: value => { if (!signal.aborted) diagnostics.push(structuredClone(value)); },
        memo: ((name: string, ...rest: unknown[]) =>
          (this.api.memo as (...args: unknown[]) => Promise<JsonValue | undefined>)(`inner:${attempt.ordinal}:${name}`, ...rest)) as ToolExecutionApi['memo'],
      };
      signal.throwIfAborted();
      if (catalogBinding) await innerApi.memo('aimo.operation_catalog', catalogBinding, context);
      const result = await untilAborted(tool.execute(args, innerApi, context), signal);
      if (result.details !== undefined) details = result.details;
      diagnostics.push(...(result.diagnostics ?? []));
      const value = converted(tool.name, { ...result, diagnostics }, output, details);
      const executionId = tool.name === 'aimo_execute' && value !== null && typeof value === 'object' && 'executionId' in value
        && typeof value.executionId === 'string' ? value.executionId : undefined;
      await this.journal.update(attempt.ordinal, {
        state: signal.aborted ? 'cancelled' : 'ok', ...capture(),
        ...(executionId ? { executionId } : {}),
      });
      return value;
    } catch (error) {
      await this.journal.update(attempt.ordinal, {
        state: signal.aborted ? 'cancelled' : 'error', error: errorMessage(error).slice(0, 2000), ...capture(),
      });
      throw new Error(errorMessage(error));
    } finally {
      release?.();
    }
  }
}
