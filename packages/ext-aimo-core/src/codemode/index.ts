// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type } from '@aimo/host-api';
import type { HostApi, HostContext, JsonValue } from '@aimo/host-api';
import { CodemodeSandbox, parseCodemodeSource, renderDeclarations } from '@earendil-works/pi-codemode';
import type { CodemodeOutputItem, CodemodeResult } from '@earendil-works/pi-codemode';
import type { ToolExecutionResult, ToolRegistration } from '@earendil-works/pi-durable';
import { defineTool } from '@earendil-works/pi-durable';
import { allowedRegistrations, declarationsTools, InnerDispatcher } from './dispatcher.js';
import { CodemodeStore } from './documents.js';
import { CallJournal, journalSummary } from './journal.js';
import { artifactImages, boundedText, writeScratch } from './output.js';
import { commitStore } from './store.js';
import { errorMessage, untilAborted } from './types.js';
import type { InnerEnvironment, InnerToolSet } from './types.js';
import { operationsDeclarations, operationsPrelude } from './operations.js';

export type { InnerToolSet } from './types.js';
export { CodemodeCalls, CodemodeStore } from './documents.js';

const CodemodeInputSchema = Type.Object({ code: Type.String() }, { additionalProperties: false });

export function createCodemodeTool(host: HostApi, tools: InnerToolSet): ToolRegistration<typeof CodemodeInputSchema> {
  const registrations = allowedRegistrations(tools);
  const description = `Run JavaScript with await tools.<name>(args). Host catalog operations use await aimo.operations.search(query, limit) then aimo.operations.call(operationId, target, args). Use text(), image(), or return for output; store()/load() keep JSON values on success. File tools return {text, details, images?}; pass image items to image(). Up to 64 attempts, 8 concurrent calls, 4 images; no wall-clock deadline. Optional first line: // @options: {"max_output_tokens": 8000} (maximum 16000).\n\n${renderDeclarations({ tools: declarationsTools(registrations) })}\n${operationsDeclarations}`;
  if (Math.ceil(description.length / 4) > 3000) throw new Error('codemode declarations exceed 3000 estimated tokens');
  return defineTool({
    name: 'codemode', description, replay: 'safe',
    parameters: CodemodeInputSchema,
    outputLimits: { maxBytes: 1_000_000, maxLines: 100_000 },
    execute: async ({ code }, api, context) => {
      const journal = new CallJournal(api, context);
      const cleanup = journal.context;
      let environment: InnerEnvironment | undefined = api.env;
      const run = async (): Promise<ToolExecutionResult> => {
        const started = await journal.start(code);
        let bound: HostContext | undefined;
        try {
          bound = await untilAborted(Promise.resolve(tools.hostContext(api, context)), context.abortSignal);
          bound = { ...bound, signal: context.abortSignal };
          if (environment) {
            context.abortSignal?.throwIfAborted();
          } else {
            const acquisition = host.environment(bound).then(async result => {
              if (!result.ok) throw new Error(result.error.message);
              const env = result.value as InnerEnvironment;
              if (context.abortSignal?.aborted) {
                await env.cleanup(cleanup);
                context.abortSignal.throwIfAborted();
              }
              return env;
            });
            environment = await untilAborted(acquisition, context.abortSignal);
          }
          const hostContext = { ...bound, signal: undefined };
          if (!started) {
            const record = await journal.settle(host, hostContext, 'interrupted');
            await writeScratch(environment, record.journalPath, JSON.stringify(record), cleanup);
            const summary = journalSummary(record);
            return {
              isError: true,
              output: [
                { type: 'text' as const, text: JSON.stringify(summary) },
                { type: 'text' as const, text: `Journal: ${record.journalPath}` },
              ],
              details: summary as unknown as JsonValue,
              diagnostics: [{ severity: 'warn' as const, code: 'interrupted', message: 'Script already started; returned journal without rerunning it.' }],
            };
          }
          let result: CodemodeResult;
          let budget = 8000;
          const agent = await api.agent(context);
          const innerRegistrations = registrations.map(tool => {
            let wrapped = tool;
            for (const extension of agent.extensions) for (const wrap of extension.wraps ?? []) {
              if ('tool' in wrap && wrap.tool === wrapped.name) wrapped = wrap.wrap(wrapped);
            }
            return wrapped;
          });
          const dispatcher = new InnerDispatcher(host, tools, innerRegistrations, journal, api, context, environment);
          let sandbox: CodemodeSandbox | undefined;
          try {
            const source = parseCodemodeSource(code);
            budget = Math.min(source.options.maxOutputTokens ?? 8000, 16000);
            sandbox = new CodemodeSandbox({ tools: dispatcher.tools, globals: dispatcher.globals, timeoutMs: Infinity, memoryLimitBytes: 268435456 });
            const store = await api.snapshot(CodemodeStore, api.conversationId, context);
            result = await sandbox.execute(operationsPrelude + source.code, { signal: context.abortSignal, store: store?.values });
          } catch (error) {
            result = { ok: false, error: { kind: 'script', message: errorMessage(error) }, output: [], calls: [] };
          } finally {
            try { await sandbox?.close(); } finally { await dispatcher.finish(); }
          }
          const refusedStoreKeys = result.ok ? await commitStore(api, result.storeWrites, cleanup) : [];
          const items: CodemodeOutputItem[] = [...result.output];
          if (result.ok && result.value !== undefined) items.push({ type: 'text', text: JSON.stringify(result.value) });
          const bounded = boundedText(items, budget);
          const outputPath = bounded.spilled ? `/scratch/codemode/${encodeURIComponent(api.callId)}.txt` : undefined;
          if (outputPath) await writeScratch(environment, outputPath, bounded.fullText, cleanup);
          const record = await journal.settle(host, hostContext, result.ok ? 'ok' : 'error', outputPath);
          await writeScratch(environment, record.journalPath, JSON.stringify(record), cleanup);
          const summary = journalSummary(record);
          const images = await artifactImages(host, hostContext, bounded.items, api.callId);
          const output = [...images.output,
            { type: 'text' as const, text: JSON.stringify(summary) },
            { type: 'text' as const, text: `Journal: ${record.journalPath}${outputPath ? `\nFull output: ${outputPath}` : ''}` },
          ];
          if (!result.ok) output.push({ type: 'text', text: (result.error.stack ?? result.error.message).slice(0, 2000) });
          const limited = refusedStoreKeys.length > 0 || images.refusedImages > 0;
          return {
            output, isError: !result.ok || limited,
            details: {
              ...summary, outputPath: outputPath ?? null, artifacts: images.artifacts, refusedStoreKeys, refusedImages: images.refusedImages,
            } as unknown as JsonValue,
            diagnostics: [
              ...(!result.ok ? [{ severity: 'error' as const, code: result.error.kind, message: result.error.message.slice(0, 2000) }] : []),
              ...(limited ? [{ severity: 'warn' as const, code: 'limit', message: `Refused store keys: ${JSON.stringify(refusedStoreKeys)}; excess images: ${images.refusedImages}`.slice(0, 2000) }] : []),
            ],
          };
        } catch (error) {
          const record = await journal.settle(host, bound ? { ...bound, signal: undefined } : undefined, started ? 'error' : 'interrupted');
          const summary = journalSummary(record);
          return {
            isError: true,
            output: [{ type: 'text', text: JSON.stringify(summary) }, { type: 'text', text: errorMessage(error).slice(0, 2000) }],
            details: summary as unknown as JsonValue,
            diagnostics: [{ severity: 'error', code: context.abortSignal?.aborted ? 'aborted' : 'sandbox', message: errorMessage(error).slice(0, 2000) }],
          };
        }
      };
      let result: ToolExecutionResult;
      try {
        result = await run();
      } catch (error) {
        await environment?.cleanup(cleanup).catch(() => undefined);
        throw error;
      }
      try {
        await environment?.cleanup(cleanup);
      } catch (error) {
        const diagnostic = { severity: 'warn' as const, code: 'cleanup', message: errorMessage(error).slice(0, 2000) };
        return { ...result, diagnostics: [...(result.diagnostics ?? []), diagnostic] };
      }
      return result;
    },
  });
}
