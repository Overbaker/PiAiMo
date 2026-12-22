// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createAgentSession, DefaultResourceLoader, estimateTokens, SessionManager, SettingsManager, resizeImage } from '@earendil-works/pi-coding-agent';
import type { AgentSession, CreateAgentSessionOptions, ModelRuntime, Skill, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ModelRef, RunnerEvent, RunningWorker, TaskRecord, WorkerLive, WorkerOutput, WorkerRunner, WorkerStopFacts, WorkerStopReason } from '../core/types.js';
import { modelKey, OrchestrationError } from '../core/types.js';
import { collectResponseText, finalTurnError, forwardAbortSignal, getLastAssistantText } from './session-output.js';
import { createStructuredCapture, createStructuredOutputTool, structuredRetryPrompt } from './structured-output.js';
import { addUsage, toReportedUsage } from '../vendor/usage.js';
import type { LifetimeUsage } from '../vendor/usage.js';
import type { ProviderResponseModelObserver, ProviderResponseObservation } from './response-model-observer.js';

export interface WorkerSkill { name: string; description: string; content: string; contentHash: string; digest?: string; requires?: SkillRequirement[]; resources?: { name: string; content: string; contentHash: string }[]; }
export interface SkillRequirement { name: string; version: string; scope: string; }
export interface SkillCatalog { catalogHash: string; operations: readonly SkillRequirement[]; }
type ProjectSkill = Pick<Skill, 'name' | 'description' | 'filePath'>;
type SkillWorkspace = { skills: readonly ProjectSkill[]; readText?(path: string): Promise<string> };
export type SkillRead = { name: string; content?: string; contentHash?: string; resource?: string; digest?: string; code?: string; canonicalResource?: string; applicable?: boolean; missing?: SkillRequirement[]; catalogHash?: string };
/** Canonical names are case-sensitive; path spelling is a diagnostic, never an alias or a filesystem read. */
export function resolveSkillResource<T extends { name: string }>(resources: readonly T[], input: string): { resource?: T; code?: string; canonicalResource?: string } {
  const normalized = input.replaceAll('\\', '/');
  if (normalized.split('/').some(part => part === '..' || part === '.' || !part)) return { code: 'skill_resource_unavailable' };
  const resource = resources.find(item => item.name === input);
  if (resource) return { resource };
  const canonical = resources.find(item => normalized === 'references/' + item.name + '.md');
  return canonical ? { code: 'skill_resource_name_required', canonicalResource: canonical.name } : { code: 'skill_resource_unavailable' };
}
export function renderSkillList(skills: readonly WorkerSkill[], project: readonly ProjectSkill[] = []): string {
  return '\nRegistered skills (read with aimo_read_skill):\n' + [...skills.map(s => s.name + ': ' + s.description), ...project.map(s => 'project:' + s.name + ': ' + s.description)].join('\n');
}
/** Both runtimes use this resolver; project reads use only the caller's sandbox reader. Catalogs are never cached here. */
export async function readRegisteredSkill(skills: readonly WorkerSkill[], workspace: SkillWorkspace | undefined, name: string, resourceName?: string, catalog?: SkillCatalog): Promise<SkillRead> {
  if (name.startsWith('project:')) {
    const skill = workspace?.skills.find(s => 'project:' + s.name === name);
    if (!skill || !workspace?.readText || resourceName !== undefined) return { name, code: 'skill_not_allowed' };
    const content = await workspace.readText(skill.filePath);
    return { name, content, contentHash: 'sha256:' + createHash('sha256').update(content).digest('hex') };
  }
  const skill = skills.find(s => s.name === name);
  if (!skill) return { name, code: 'skill_not_allowed' };
  if (resourceName !== undefined) {
    const result = resolveSkillResource(skill.resources ?? [], resourceName);
    if (!result.resource) return { name, code: result.code!, ...(result.canonicalResource ? { canonicalResource: result.canonicalResource } : {}) };
    return { name, resource: result.resource.name, content: result.resource.content, contentHash: result.resource.contentHash };
  }
  const missing = skill.requires?.filter(required => !catalog?.operations.some(op => op.name === required.name && op.version === required.version && op.scope === required.scope));
  return { name, content: skill.content, contentHash: skill.contentHash, ...(skill.digest ? { digest: skill.digest } : {}),
    ...(missing ? { applicable: missing.length === 0, missing, ...(catalog ? { catalogHash: catalog.catalogHash } : {}) } : {}) };
}
export interface SkillDigestRead { name: string; contentHash: string; digest?: string; }
/** The compaction entry ID is the durable context epoch. Reserve space for every read pointer before adding digests. */
export function skillDigestMessage(epoch: string | undefined, reads: readonly SkillDigestRead[], previous: readonly { epoch: string }[]) {
  if (!epoch || previous.some(message => message.epoch === epoch)) return undefined;
  const latest = new Map<string, SkillDigestRead>();
  for (const read of reads) { latest.delete(read.name); latest.set(read.name, read); }
  const skills: { name: string; read: true; contentHash?: string; digest?: string }[] = [...latest.values()].reverse().map(read => ({ name: read.name, read: true }));
  const message: { epoch: string; tool: string; skills: typeof skills; omitted?: { read: string } } = { epoch, tool: 'aimo_read_skill', skills };
  // Defensive fallback for caller-supplied registries larger than the bounded AiMo publication.
  while (Buffer.byteLength(JSON.stringify(message)) > 16384 && skills.length) {
    skills.pop(); message.omitted = { read: 'Read remaining names from the system prompt skill registry with aimo_read_skill.' };
  }
  for (const item of skills) {
    const value = latest.get(item.name)!;
    if (!item.name.startsWith('project:') && value.digest && Buffer.byteLength(value.digest) <= 1024) {
      item.digest = value.digest; item.contentHash = value.contentHash;
      if (Buffer.byteLength(JSON.stringify(message)) > 16384) { delete item.digest; delete item.contentHash; }
    }
  }
  return message;
}
/**
 * The caller's project workspace: Pi's own read/write/edit/bash whose operations the caller already bound to an
 * isolated project sandbox, that sandbox's working directory, its skill files (read with those tools) and prompt text.
 * This package never builds or inspects the sandbox; it only admits these four tools by name.
 */
export interface WorkerWorkspace { cwd: string; tools: ToolDefinition[]; skills: Skill[]; guidance: string; readText?(path: string): Promise<string>; }
export const workspaceToolNames: readonly string[] = ['read', 'write', 'edit', 'bash'];
export interface WorkerEnvironment {
  cwd: string; transcriptPath?: string;
  workspace?: WorkerWorkspace;
  publicationHash: string; skills: WorkerSkill[];
  tools: ToolDefinition[];
  context: string;
  skillCatalog?(): Promise<SkillCatalog | undefined>;
  skillRead?(name: string, contentHash: string): void;
  resultRefs?(): unknown[];
  /**
   * First prompt of a resumed session (`TaskInput.resume`), when the caller has facts the stopped transcript lacks
   * (for example, execution receipts recorded since it stopped). Absent means `resume.prompt` as given.
   */
  resumePrompt?: string;
}
export interface PiWorkerOptions {
  wrapStream?(task: TaskRecord, stream: AgentSession['agent']['streamFunction']): AgentSession['agent']['streamFunction'];
  runtime: ModelRuntime;
  environment(task: TaskRecord): Promise<WorkerEnvironment>;
  /** Return only a provider response identity observed independently of Pi's selected-model echo. */
  observeResponseModel?(input: { task: TaskRecord; message: unknown }): ModelRef | undefined;
  /** Optional per-request transport observer; absent or unsupported providers remain unverified. */
  responseModelObserver?: ProviderResponseModelObserver;
  thinkingLevel?: CreateAgentSessionOptions['thinkingLevel'];
  /** Tool-loop guard: after `maxTurns` turns the worker is asked to wrap up; after `graceTurns` more it is stopped. */
  maxTurns?: number; graceTurns?: number;
  /**
   * Explicit per-caller caps (e.g. experience-memory reviews). Unset for AiMo workers: output length and context
   * size are left to Pi, which sizes each request to the model and compacts the session when it nears the window.
   */
  maxOutputTokens?: number; maxContextChars?: number;
}
/** Tool error codes are identifiers; anything else is reported as the generic `tool_error`. */
const toolErrorCode = (result: unknown): string => {
  const code = (result as { details?: { aimoErrorCode?: unknown } } | undefined)?.details?.aimoErrorCode;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'tool_error';
};
const liveTail = (value: string): string => value.length > 8000 ? value.slice(-8000) : value;
/** Mirrors streamed reasoning, text and tool arguments into a bounded live view. */
export function trackLive(session: AgentSession, emit: (live: WorkerLive) => void): () => void {
  let thinking = '', settled = '', current = '', activity = '';
  const publish = () => emit({ thinking, output: liveTail(settled + current), activity });
  const settle = () => { if (current) { settled = liveTail(settled + current + '\n'); current = ''; } };
  return session.subscribe(event => {
    if (event.type === 'tool_execution_start') { activity = 'calling:' + event.toolName; publish(); return; }
    if (event.type === 'tool_execution_end') { activity = 'waiting'; publish(); return; }
    if (event.type !== 'message_update') return;
    const update = event.assistantMessageEvent;
    if (update.type === 'thinking_start') { if (thinking) thinking = liveTail(thinking + '\n\n'); activity = 'thinking'; }
    else if (update.type === 'thinking_delta') { thinking = liveTail(thinking + update.delta); activity = 'thinking'; }
    else if (update.type === 'text_delta') { settle(); settled = liveTail(settled + update.delta); activity = 'writing'; }
    else if (update.type === 'toolcall_start' || update.type === 'toolcall_delta') {
      if (update.type === 'toolcall_start') settle();
      const block = update.partial.content[update.contentIndex] as { type?: string; name?: string; arguments?: Record<string, unknown> } | undefined;
      const name = block?.type === 'toolCall' && block.name ? block.name : 'tool';
      const content = block?.type === 'toolCall' ? block.arguments?.content : undefined;
      const header = '\n[' + name + ']\n';
      current = typeof content === 'string' ? header + content : update.type === 'toolcall_start' ? header : current + update.delta;
      activity = 'tool:' + name;
    } else if (update.type === 'toolcall_end') settle();
    else return;
    publish();
  });
}
const forbidden = new Set(['aimo_execute', 'aimo_complete', 'todo', 'aimo_working_set', 'aimo_visual_review', 'aimo_delegate', 'aimo_subagent_control', 'aimo_subagent_results', 'bash', 'write', 'edit']);
const corePrompt = 'Complete this delegated task using the provided context and registered tools. Return a concise useful result or an immutable candidate. State what was tested and what remains uncertain. When host tools (aimo_host_targets, aimo_host_execute) are registered, you may read targets and execute on the host yourself; write only to documents the working set grants for editing (writes to anything else are refused before dispatch). After a generation conflict or busy rejection, read the target again and retry; after three consecutive rejections stop retrying and report the conflict to the parent. Report only host executions you actually performed, and never claim final visual acceptance. You cannot delegate further work, change the working set, change plan completion or finish the run. Read relevant published methods as needed; skill hints are suggestions, not permission boundaries. Do not repeat the entire parent plan. When saving code, declare its lane so the save can compile-check it; if the result is errors, fix the reported line and column and save again within this task instead of handing the parent something that cannot compile. Compiling is not evidence that the geometry is correct, and a result of not_run means nothing was checked.';

/** The caller-owned runtime is shared; each invocation owns its session, tools and publication. */
export class PiWorkerRunner implements WorkerRunner {
  constructor(private readonly options: PiWorkerOptions) {}
  validateModel(ref: ModelRef): void {
    if (!this.options.runtime.getModel(ref.provider, ref.id)) throw new OrchestrationError('worker_model_unavailable');
    if (!this.options.runtime.hasConfiguredAuth(ref.provider)) throw new OrchestrationError('worker_model_not_authenticated');
  }
  async run(task: TaskRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void, ready: (worker: RunningWorker) => void): Promise<WorkerOutput> {
    signal.throwIfAborted(); this.validateModel(task.resolvedModel);
    const env = await this.options.environment(task); signal.throwIfAborted();
    const model = this.options.runtime.getModel(task.resolvedModel.provider, task.resolvedModel.id)!;
    if (env.tools.some(tool => forbidden.has(tool.name))) throw new OrchestrationError('worker_tool_not_delegable');
    const sessionManager = env.transcriptPath ? SessionManager.open(env.transcriptPath, undefined, env.cwd) : SessionManager.inMemory(env.cwd);
    const restoreDigest = (epoch?: string) => {
      const branch = sessionManager.getBranch();
      epoch ??= branch.filter(entry => entry.type === 'compaction').at(-1)?.id;
      const reads = branch.flatMap(entry => entry.type === 'custom' && entry.customType === 'aimo.skill-read' ? [entry.data as SkillDigestRead] : []);
      const previous = branch.flatMap(entry => entry.type === 'custom_message' && entry.customType === 'aimo.skill-digest' ? [entry.details as { epoch: string }] : []);
      const message = skillDigestMessage(epoch, reads, previous);
      if (message) sessionManager.appendCustomMessageEntry('aimo.skill-digest', JSON.stringify(message), false, message);
      return sessionManager.getBranch().reverse().find(entry => entry.type === 'custom_message' && entry.customType === 'aimo.skill-digest' && (entry.details as { epoch?: string })?.epoch === epoch);
    };
    const skills = new Map(env.skills.map(skill => [skill.name, { ...skill }]));
    if (env.workspace && (env.workspace.tools.length !== workspaceToolNames.length || env.workspace.tools.some(tool => !workspaceToolNames.includes(tool.name)))) throw new OrchestrationError('worker_tool_not_delegable');
    const tools = [...env.tools, ...(env.workspace?.tools ?? [])];
    const readSkill: ToolDefinition = {
      name: 'aimo_read_skill', label: 'Read method', description: 'Read a published method by name. Other authorized methods may be read during this task.',
      parameters: { type: 'object', properties: { name: { type: 'string' }, resource: { type: 'string' } }, required: ['name'], additionalProperties: false } as never,
      execute: async (_id, raw) => {
        const { name, resource } = raw as { name: string; resource?: string };
        const result = await readRegisteredSkill(env.skills, env.workspace, name, resource, skills.get(name)?.requires ? await env.skillCatalog?.() : undefined);
        if (!result.code && result.contentHash) {
          env.skillRead?.(resource ? name + '/' + resource : name, result.contentHash);
          const skill = skills.get(name);
          sessionManager.appendCustomEntry('aimo.skill-read', { name, contentHash: skill?.contentHash ?? result.contentHash, ...(skill?.digest ? { digest: skill.digest } : {}) });
        }
        return { content: [{ type: 'text', text: result.code || result.applicable !== undefined ? JSON.stringify(result) : result.content! }], details: { ...result, publicationHash: env.publicationHash, ...(result.code ? { aimoWorkerError: true } : {}) } };
      },
    };
    tools.push(readSkill);
    const capture = createStructuredCapture();
    if (task.input.resultSchema) {
      if (JSON.stringify(task.input.resultSchema).length > 65536) throw new OrchestrationError('worker_result_schema_too_large');
      const ajv = new Ajv2020({ strict: true, allErrors: false });
      const validate = ajv.compile(task.input.resultSchema);
      tools.push(createStructuredOutputTool({ schema: task.input.resultSchema, check: value => validate(value) ? true : ajv.errorsText(validate.errors) }, capture));
    }
    const names = tools.map(tool => tool.name);
    if (new Set(names).size !== names.length) throw new OrchestrationError('worker_duplicate_tool');
    let systemPrompt = corePrompt + (env.workspace?.guidance ?? '') + renderSkillList(env.skills, env.workspace?.skills);
    for (const hint of task.input.skillHints ?? []) {
      const skill = skills.get(hint);
      if (skill) systemPrompt += '\nSuggested method: read ' + hint + ' with aimo_read_skill.';
      else emit({ type: 'diagnostic', code: 'worker_optional_skill_missing' });
    }
    const prompt = task.input.instruction + '\nTask context:\n' + env.context;
    if (this.options.maxContextChars !== undefined && systemPrompt.length + prompt.length > this.options.maxContextChars) throw new OrchestrationError('worker_context_too_large');
    // Same context management as the parent session: Pi compacts automatically near the window and on overflow.
    const settings = SettingsManager.inMemory({ retry: { enabled: false, provider: { maxRetries: 0 } }, compaction: { enabled: true } });
    const loader = new DefaultResourceLoader({
      cwd: env.cwd, agentDir: env.cwd, settingsManager: settings,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }), skillsOverride: () => ({ skills: [], diagnostics: [] }),
      systemPromptOverride: () => systemPrompt,
      extensionFactories: [{ name: 'worker-result-errors', hidden: true, factory: api => {
        api.on('session_compact', event => { restoreDigest(event.compactionEntry.id); });
        api.on('context', event => {
          const digest = restoreDigest();
          const messages = event.messages.filter(m => !(m.role === 'custom' && m.customType === 'aimo.skill-digest'));
          if (digest?.type === 'custom_message') messages.unshift({ role: 'custom', customType: 'aimo.skill-digest', content: digest.content, display: false, timestamp: Date.parse(digest.timestamp) });
          return { messages };
        });
        api.on('tool_result', event => (event.details as { aimoWorkerError?: boolean })?.aimoWorkerError ? { isError: true } : undefined);
      } }],
    });
    await loader.reload(); signal.throwIfAborted();

    const { session, modelFallbackMessage } = await createAgentSession({
      cwd: env.workspace?.cwd ?? env.cwd, agentDir: env.cwd, sessionManager, settingsManager: settings, resourceLoader: loader,
      modelRuntime: this.options.runtime, model, noTools: 'builtin', tools: names, customTools: tools,
      ...((task.thinkingLevel ?? this.options.thinkingLevel) ? { thinkingLevel: task.thinkingLevel ?? this.options.thinkingLevel } : {}),
    });
    // No SDK model fallback may change an explicitly requested worker model.
    if (modelFallbackMessage || !session.model || modelKey({ provider: session.model.provider, id: session.model.id }) !== modelKey(task.resolvedModel)) {
      session.dispose(); throw new OrchestrationError('model_mismatch');
    }
    // A `resume` continues the stopped session's transcript; without one (copy missing) the full task prompt is sent.
    const resuming = !!task.input.resume && session.messages.length > 0;
    // A first prompt that alone exceeds the model's window cannot be rescued by compaction (Pi token estimate).
    if (!resuming && model.contextWindow > 0 && estimateTokens({ role: 'user', content: systemPrompt + '\n' + prompt, timestamp: 0 }) >= model.contextWindow) {
      session.dispose(); throw new OrchestrationError('worker_context_too_large');
    }
    session.setSessionName(task.input.purpose ?? 'AiMo worker ' + task.id);
    const allowed = new Set(names);
    session.agent.beforeToolCall = async event => allowed.has(event.toolCall.name) ? undefined : { block: true, reason: 'Tool not delegated to this task.' };
    const stream = session.agent.streamFunction;
    let responseObservation: ProviderResponseObservation | undefined;
    let requestFailure: string | undefined;
    const price = model.cost;
    const pricedWeights = Number.isFinite(price.input) && price.input > 0 && [price.output, price.cacheRead, price.cacheWrite].every(value => Number.isFinite(value) && value >= 0);
    const budgetWeights = pricedWeights
      ? { input: 1, output: price.output / price.input, cacheRead: price.cacheRead / price.input, cacheWrite: price.cacheWrite / price.input, source: 'model-price' as const }
      : { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, source: 'unknown-conservative' as const };
    session.agent.streamFunction = async (selected, context, options) => {
      signal.throwIfAborted();
      // Decode and bound the actual outgoing image so vision input stays within supported dimensions.
      const messages = [] as typeof context.messages;
      try {
        for (const message of context.messages) {
          if (message.role === 'assistant' || message.role === 'system' || typeof message.content === 'string') { messages.push(message); continue; }
          const content = [] as typeof message.content;
          for (const block of message.content) {
            if (block.type !== 'image') { content.push(block); continue; }
            if (!selected.input.includes('image') || !['openai-completions', 'openai-responses', 'azure-openai-responses', 'openai-codex-responses', 'anthropic-messages', 'google-generative-ai', 'google-vertex', 'bedrock-converse-stream'].includes(selected.api))
              throw new OrchestrationError('worker_image_budget_unsupported');
            if (!['image/png', 'image/jpeg', 'image/webp'].includes(block.mimeType) || block.data.length > 8 * 1024 * 1024)
              throw new OrchestrationError('worker_image_budget_unsupported');
            const normalized = await resizeImage(Buffer.from(block.data, 'base64'), block.mimeType, { maxWidth: 1024, maxHeight: 1024, maxBytes: 2 * 1024 * 1024 });
            if (!normalized || !Number.isSafeInteger(normalized.width) || !Number.isSafeInteger(normalized.height)
              || normalized.width < 1 || normalized.height < 1 || normalized.width > 1024 || normalized.height > 1024)
              throw new OrchestrationError('worker_image_dimensions_unknown');
            content.push({ type: 'text', text: `[Worker request image: original ${normalized.originalWidth}x${normalized.originalHeight}; transmitted ${normalized.width}x${normalized.height}${normalized.wasResized ? ' (resized for bounded vision input)' : ' (original dimensions)'}. The authorized original artifact is unchanged.]` });
            content.push({ type: 'image', mimeType: normalized.mimeType, data: normalized.data });
          }
          messages.push({ ...message, content });
        }
      } catch (error) { requestFailure = error instanceof OrchestrationError ? error.code : 'worker_image_dimensions_unknown'; throw new OrchestrationError(requestFailure); }
      signal.throwIfAborted();
      context = { ...context, messages };
      // No token admission: the request is recorded, never refused for usage. Context overflow is Pi's to handle.
      emit({ type: 'model-start' });
      responseObservation = this.options.responseModelObserver?.begin({ task, model: { provider: selected.provider, id: selected.id }, fetch: options?.fetch ?? globalThis.fetch });
      return stream(selected, context, { ...options, ...(responseObservation ? { fetch: responseObservation.fetch, transport: responseObservation.transport } : {}),
        ...(this.options.maxOutputTokens !== undefined ? { maxTokens: Math.min(selected.maxTokens, this.options.maxOutputTokens) } : {}) });
    };
    if (this.options.wrapStream) session.agent.streamFunction = this.options.wrapStream(task, session.agent.streamFunction);
    let turns = 0; let exceeded = false; let overflowFailed = false; let lastToolError: string | null = null;
    const cumulative: LifetimeUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const unsubscribe = session.subscribe(event => {
      if (event.type === 'tool_execution_end' && event.isError) lastToolError = toolErrorCode(event.result);
      if (event.type === 'compaction_end') {
        // Overflow recovery that still failed after compaction ends the session as a context overflow.
        if (event.reason === 'overflow' && !event.aborted && event.errorMessage) overflowFailed = true;
        // Summarization is a billed model call of this worker; record its reported usage like any other.
        const u = event.result?.usage;
        if (u && (u.input > 0 || u.output > 0 || u.cacheRead > 0 || u.cacheWrite > 0)) {
          addUsage(cumulative, { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite });
          emit({ type: 'model-end', usageKnown: true, budgetWeights,
            budgetTokens: Math.ceil(u.input + u.output * budgetWeights.output + u.cacheRead * budgetWeights.cacheRead + u.cacheWrite * budgetWeights.cacheWrite),
            usage: { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: model.cost.input > 0 || model.cost.output > 0 || model.cost.cacheRead > 0 || model.cost.cacheWrite > 0 ? u.cost.total : null } });
        }
      }
      if (event.type === 'turn_end' && ++turns === (this.options.maxTurns ?? 12)) session.steer('Wrap up with the result and remaining gaps now.');
      if (event.type === 'turn_end' && turns >= (this.options.maxTurns ?? 12) + (this.options.graceTurns ?? 2)) { exceeded = true; void session.abort(); }
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const message = event.message; const u = message.usage;
        const hasOutput = message.content.some(content => content.type === 'text' ? !!content.text : content.type === 'thinking' ? !!content.thinking : true);
        const hasUsage = u.input > 0 || u.output > 0 || u.cacheRead > 0 || u.cacheWrite > 0 || u.totalTokens > 0 || Object.values(u.cost).some(value => typeof value === 'number' && value > 0);
        // Pi synthesizes an empty selected-model message when setup fails or an abort
        // happens before a provider response. It is a failure fact, not observed model
        // identity or evidence that the request cost exactly zero.
        if ((message.stopReason === 'error' || message.stopReason === 'aborted') && !hasOutput && !hasUsage) return;
        addUsage(cumulative, { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite });
        // Upstream accumulated helper is used for consistent cache accounting; public price remains unknown if unpriced.
        const delta = toReportedUsage({ input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite });
        const priced = model.cost.input > 0 || model.cost.output > 0 || model.cost.cacheRead > 0 || model.cost.cacheWrite > 0;
        const echo = { provider: message.provider, id: message.model };
        let observedModel: ModelRef | undefined;
        if (modelKey(echo) !== modelKey(task.resolvedModel)) observedModel = echo;
        else {
          try {
            const candidate = responseObservation?.observedModel() ?? this.options.observeResponseModel?.({ task, message });
            if (typeof candidate?.provider === 'string' && candidate.provider && typeof candidate.id === 'string' && candidate.id) observedModel = candidate;
          } catch { /* Observer failure leaves identity unverified; usage remains accounted. */ }
        }
        emit({ type: 'model-end', ...(observedModel ? { observedModel } : {}), usageKnown: hasUsage && message.stopReason !== 'error' && message.stopReason !== 'aborted', budgetWeights,
          budgetTokens: Math.ceil(u.input + u.output * budgetWeights.output + u.cacheRead * budgetWeights.cacheRead + u.cacheWrite * budgetWeights.cacheWrite), usage: {
          input: delta?.input ?? 0, output: delta?.output ?? 0, cacheRead: delta?.cacheRead ?? 0, cacheWrite: delta?.cacheWrite ?? 0,
          cost: priced ? u.cost.total : null,
        } });
      }
    });
    const collector = collectResponseText(session);
    const stopLive = trackLive(session, live => emit({ type: 'progress', live }));
    const stopAbort = forwardAbortSignal(session, signal);
    const startIndex = session.messages.length;
    /** Enumerated end-of-session facts; the reason is set only when the session ended without delivering. */
    const stopFacts = (reason: WorkerStopReason | undefined): WorkerStopFacts => {
      let contextPercent: number | null = null;
      try { const usage = session.getContextUsage(); if (usage && typeof usage.percent === 'number' && Number.isFinite(usage.percent)) contextPercent = Math.max(0, Math.min(100, Math.round(usage.percent))); }
      catch { /* Unknown context usage is reported as null. */ }
      return { ...(reason ? { reason } : {}), turns, lastToolError, contextPercent };
    };
    try {
      await session.bindExtensions({}); signal.throwIfAborted();
      ready({ steer: async message => { await session.steer(message); } });
      await session.prompt(resuming ? env.resumePrompt ?? task.input.resume!.prompt : prompt);
      if (task.input.resultSchema && !capture.json && !signal.aborted && !exceeded && !finalTurnError(session, startIndex)) await session.prompt(structuredRetryPrompt(capture));
      const error = finalTurnError(session, startIndex);
      const text = collector.getText().trim() || getLastAssistantText(session, startIndex);
      const artifactRefs = env.resultRefs?.();
      const last = session.messages.at(-1);
      const overflow = overflowFailed || (!!error && last?.role === 'assistant' && isContextOverflow(last, model.contextWindow));
      // A deliberate stop (deadline, cancellation, model mismatch) arrives as an abort; its cause is the orchestrator's.
      const reason: WorkerStopReason | undefined = signal.aborted ? undefined : requestFailure ? 'execution_error' : exceeded ? 'turn_limit'
        : error ? (overflow ? 'context_overflow' : 'provider_error')
        : (task.input.resultSchema && !capture.json) || (!text && !artifactRefs?.length && !capture.json) ? 'no_result' : undefined;
      return {
        text,
        ...(artifactRefs ? { artifactRefs } : {}),
        ...(capture.json ? { structured: JSON.parse(capture.json) } : {}),
        ...(signal.aborted || exceeded || requestFailure || error ? { partial: true } : {}),
        ...(requestFailure ? { failureCode: requestFailure } : signal.aborted || exceeded ? { failureCode: 'worker_aborted' } : error ? { failureCode: 'worker_model_failed' }
          : task.input.resultSchema && !capture.json ? { failureCode: 'worker_result_invalid' } : {}),
        stop: stopFacts(reason),
      };
    } catch (error) {
      return { text: collector.getText().trim() || getLastAssistantText(session, startIndex),
        ...(env.resultRefs ? { artifactRefs: env.resultRefs() } : {}), partial: true,
        failureCode: requestFailure ?? (error instanceof OrchestrationError ? error.code : signal.aborted ? 'worker_aborted' : 'worker_execution_failed'),
        stop: stopFacts(signal.aborted ? undefined : 'execution_error') };
    } finally { collector.unsubscribe(); stopLive(); unsubscribe(); stopAbort(); session.dispose(); }
  }
}
