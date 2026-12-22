// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AgentOrchestrator, MemoryTaskStore } from '@aimo/agent-orchestrator';
import { PiWorkerRunner } from '@aimo/agent-orchestrator/pi';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';

const [configDirectory, outputArgument, mode = 'initial', priorPath, diagnosisPath] = process.argv.slice(2);
if (!configDirectory || !outputArgument) throw new Error('usage: config-dir output-dir [initial|repair] [prior.cs] [diagnosis.txt]');
const output = resolve(outputArgument); mkdirSync(output, { recursive: true });
const configured = await loadLocalPiRuntime(configDirectory, join(output, 'model-cache'), false);
const model = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
const prior = priorPath ? readFileSync(priorPath, 'utf8') : '';
const diagnosis = diagnosisPath ? readFileSync(diagnosisPath, 'utf8') : '';
const instruction = mode === 'repair'
  ? `Repair the supplied Rhino C# candidate from the parent's actual visual review. Preserve unaffected geometry and all marker user strings. Return only the complete replacement code through the structured result.\n\nParent diagnosis:\n${diagnosis}\n\nPrior candidate:\n${prior}`
  : `Create a compact architectural pavilion in an empty Rhino 8 document. Return only a complete AiMo Rhino C# candidate through the structured result. It must be one root public class Script_Instance : CSharpScriptInstance with Main(), using AiMoCore and Rhino.Geometry. Bake a coherent small pavilion near the origin: a low rectangular base, two offset enclosed box volumes, one thin flat entrance canopy, and a row of five slender columns. Use calm proportions, leave a clear entrance gap, assign useful object names and SetUserStrings including AimoAcceptance=20260910 and Role. Do not save the document. Avoid commands, file IO, namespaces, randomness, unsupported helper assumptions, or claims of execution.`;
const schema = { type: 'object', properties: { code: { type: 'string', minLength: 100 }, notes: { type: 'string' } }, required: ['code', 'notes'], additionalProperties: false };
const runner = new PiWorkerRunner({ runtime: configured.runtime, maxTurns: 8, graceTurns: 2, maxOutputTokens: 8192,
  environment: async () => ({ cwd: output, publicationHash: 'host-acceptance-20260910', skills: [], tools: [], context: 'Rhino 8, empty authorized temporary document. No host tools are available to this child.' }) });
const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID,
  hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), limits: { taskTimeoutMs: 300_000, queueTimeoutMs: 30_000 } });
try {
  const scope = { principalId: 'host-acceptance', projectId: 'host-acceptance', conversationId: 'host-acceptance', runId: randomUUID() };
  const [task] = manager.submit(scope, randomUUID(), [{ purpose: mode === 'repair' ? 'Repair pavilion after visual review' : 'Implement pavilion candidate', instruction, inputRefs: [], model, thinkingLevel: 'medium', dependency: 'required', resultSchema: schema }], { allowed: [model], lockedModel: model, revision: 'host-acceptance-20260910' });
  let result = manager.require(scope, task!.id);
  const deadline = Date.now() + 300_000;
  while (!['succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted'].includes(result.state) && Date.now() < deadline) {
    [result] = await manager.wait(scope, [task!.id], 'all', 30_000);
  }
  if (result!.state !== 'succeeded' || !result!.result?.structured) throw new Error('worker failed: ' + JSON.stringify(result));
  const structured = result!.result.structured as { code: string; notes: string };
  const codePath = join(output, mode + '.cs'); writeFileSync(codePath, structured.code + '\n');
  const evidence = { mode, task: { id: result!.id, state: result!.state, requestedModel: result!.requestedModel, resolvedModel: result!.resolvedModel, observedModel: result!.observedModel, modelVerification: result!.modelVerification, thinkingLevel: result!.thinkingLevel, modelRequestStartedAt: result!.modelRequestStartedAt, finishedAt: result!.finishedAt, usage: result!.usage }, notes: structured.notes, codePath };
  writeFileSync(join(output, mode + '.json'), JSON.stringify(evidence, null, 2) + '\n'); console.log(JSON.stringify(evidence));
} finally { manager.shutdown(); await manager.settled(); }
