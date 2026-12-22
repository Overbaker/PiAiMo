// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname } from 'node:path';
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ExecutionResult } from '@aimo/contracts';
import type { PiOpenOptions, PiSession } from './pi.js';
import { reconcilePiToolResults } from './pi.js';
import type { PreparedProgram } from './parameter-programs.js';
import { durableWrite } from './store.js';
import { sealRun } from './transcript-boundaries.js';

/** A user-directed execution uses the same native Pi transcript and ledger callbacks. */
export async function openProgramSession(options: PiOpenOptions, prepared: PreparedProgram): Promise<PiSession> {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  if (!existsSync(options.transcriptPath)) durableWrite(options.transcriptPath, '', true);
  const manager = SessionManager.open(options.transcriptPath, dirname(options.transcriptPath), options.workingDirectory);
  reconcilePiToolResults(manager, options.recoveredToolResults ?? []);
  const controller = new AbortController();
  const sync = () => { const fd = openSync(options.transcriptPath, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } options.callbacks.syncHistory(); };
  const assistant = (content: any[], stopReason: 'stop' | 'toolUse' = 'stop') => manager.appendMessage({ role: 'assistant', content, api: 'openai-responses', provider: 'aimo', model: 'saved-parameter-program', timestamp: Date.now(), stopReason, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  return {
    prompt: async (text, context) => {
      if (controller.signal.aborted) return;
      const toolCallId = 'program-' + context.runId;
      manager.appendCustomEntry('aimo.run', { runId: context.runId });
      manager.appendMessage({ role: 'user', content: text, timestamp: Date.now() }); sync();
      assistant([{ type: 'toolCall', id: toolCallId, name: 'aimo_execute', arguments: { operationOrCode: prepared.call, inputBindings: prepared.bindings, ...(prepared.deviceFileBindings?.length ? { deviceFileBindings: prepared.deviceFileBindings } : {}) } }], 'toolUse'); sync();
      let result: ExecutionResult;
      try {
        const raw = await options.callbacks.execute(toolCallId, prepared.call, prepared.bindings, controller.signal, undefined, undefined, undefined, false, prepared.deviceFileBindings);
        const response = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
        // Session callbacks attach model-facing context alongside the receipt.
        // Validate only the authoritative receipt fields without relaxing them.
        result = assertContract<ExecutionResult>('ExecutionResult', { snapshot: response.snapshot, report: response.report, sourceEvidence: response.sourceEvidence });
      }
      // Keep a pending call at the transcript tail so ledger reconciliation can close it.
      catch (error) { sync(); throw error; }
      manager.appendMessage({ role: 'toolResult', toolCallId, toolName: 'aimo_execute', content: [{ type: 'text', text: canonicalJson(result) }], isError: result.snapshot.outcome !== 'succeeded', timestamp: Date.now() }); sync();
      const succeeded = result.snapshot.outcome === 'succeeded' && result.snapshot.resultCompleteness === 'complete';
      const summary = succeeded ? '已按保存的参数完成运行。请查看成果和执行报告。' : result.snapshot.outcome === 'unknown' ? '执行结果尚未确认，请核查原任务；不会自动重复执行。' : '参数运行未成功完成，请查看执行报告。';
      assistant([{ type: 'text', text: summary }]); sync();
      if (succeeded && !controller.signal.aborted) await options.callbacks.complete(summary, [...prepared.artifactRefs, ...result.snapshot.artifactRefs, ...(result.report?.dataArtifactRef ? [result.report.dataArtifactRef] : [])]);
    },
    seal: runId => sealRun(manager, runId),
    abort: async () => { controller.abort(); },
    dispose: () => { controller.abort(); },
  };
}
