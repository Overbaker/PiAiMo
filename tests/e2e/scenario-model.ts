// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { Model, TranscriptContext, AssistantMessage } from '@earendil-works/pi-ai';
import { canonicalJson, materializeCode, materializeOperation, type ParameterProgram } from '@aimo/contracts';
import type { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import type { RunRecord } from '../../apps/cloud/src/records.js';
import { targetReference, targetIncarnation } from '../../apps/cloud/src/host/target-refs.js';
import { scenarioOutputDevice } from './scenario-output-device.js';
import { COMPOSITION_SYSTEM_PROMPT, type CompositionFacts } from '../../apps/cloud/src/row-composition.js';
import { scenarioAnchor } from './scenario-anchor.js';
import { respondPdfConstraint } from './pdf-constraint-fixture.js';
import { scenarioInputText, startsScenario } from './scenario-input.mjs';

const textOf = (message: any): string => typeof message.content === 'string' ? message.content : (message.content ?? []).filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n');
const call = (name: string, args: Record<string, unknown>, text?: string) => fauxAssistantMessage([...(text ? [{ type: 'text' as const, text }] : []), fauxToolCall(name, args)], { stopReason: 'toolUse' });

/** A scripted Pi provider, never a replacement session, tool implementation, or Durable projector. */
export class BrowserScenarioModel {
  private identity?: Promise<{ cookie: string; csrfToken: string }>;
  private devices = new Map<string, Awaited<ReturnType<typeof scenarioOutputDevice>>>();
  constructor(private readonly sessions: AiMoSessionService, private readonly base: string, private readonly requestDirectory = resolve('.aimo-build/e2e-model-inputs')) {}

  async respond(transcript: TranscriptContext, model: Model<string>): Promise<AssistantMessage> {
    // Real transports yield to I/O; the faux model must let dispatch timers and WS replies run between turns.
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    const messages = transcript.messages;
    if (model.id === 'canvasPlanner') {
      if (process.env.AIMO_E2E_CANVAS_FAST !== '1') throw Error('Canvas planner fixture requires explicit opt-in.');
      const input = JSON.parse(textOf(messages.findLast(message => message.role === 'user')));
      const placements = input.snapshot?.placements;
      if (input.mode !== 'canvas-only' || input.snapshot.truncated || !Array.isArray(placements)) throw Error('Canvas planner fixture requires a complete real snapshot.');
      const area = this.sessions.store.require<{ runRefs: string[] }>('canvas_task_area', input.snapshot.areaId);
      const runs = area.runRefs.map(runId => this.sessions.store.require<RunRecord>('run', runId)).filter(run => run.run.phase !== 'terminal' && run.run.frozenInput.intent === input.intent);
      if (runs.length !== 1) throw Error('Fast canvas fixture requires one admitted run in its real area.');
      mkdirSync(this.requestDirectory, { recursive: true });
      const evidence = JSON.stringify({ provider: model.provider, model: model.id, text: input.intent, input, images: [] });
      writeFileSync(join(this.requestDirectory, runs[0]!.run.runId + '.canvas.json'), evidence);
      if (!input.intent?.startsWith('[E2E:canvas-edit] ')) return fauxAssistantMessage('{"status":"defer","reasonCode":"out_of_scope"}');
      const options = JSON.parse(input.intent.slice('[E2E:canvas-edit] '.length));
      const cards = placements.filter((placement: any) => options.names ? options.names.includes(placement.name) : placement.kind === 'task' && placement.turn === 1);
      if (cards.length !== (options.names?.length ?? 1)) throw Error('Fast canvas fixture did not find exact snapshot targets.');
      writeFileSync(join(this.requestDirectory, runs[0]!.run.runId + '.json'), evidence);
      return fauxAssistantMessage(JSON.stringify({ status: 'planned', operations: [{ op: options.op, targets: cards.map((placement: any) => placement.placementId), ...(options.op === 'group' ? { title: options.title } : options.op === 'move' ? { position: options.position } : {}) }] }));
    }
    if (process.env.AIMO_E2E_PDF_CONSTRAINTS === '1' && model.id === 'parent') { const brief = respondPdfConstraint(this.sessions, transcript); if (brief) return brief; }
    if (model.id === 'compaction') return fauxAssistantMessage('E2E continuation summary: preserve scenario markers, exact input versions, accepted scope and committed execution identities.');
    // Composition is a separate model call carrying facts, not the parent run transcript.
    if (getCurrentSystemPrompt(messages) === COMPOSITION_SYSTEM_PROMPT) {
      const facts = JSON.parse(textOf(messages.findLast(message => message.role === 'user'))) as CompositionFacts;
      if (!/^\[E2E:(compose|compare)\]/.test(facts.intent)) return fauxAssistantMessage('E2E auxiliary response');
      const refs = facts.artifacts.map(artifact => artifact.artifactRef);
      return fauxAssistantMessage(JSON.stringify({ primary: refs.slice(0, 2), supporting: refs.slice(2), notes: [],
        compare: facts.intent.startsWith('[E2E:compare]') ? [{ artifactRefs: refs, view: 'plan' }] : [],
        projection: Object.fromEntries(facts.artifacts.filter(artifact => artifact.representations?.includes('table')).map(artifact => [`${artifact.artifactRef.artifactId}@${artifact.artifactRef.version}`, 'table'])),
        inputPurposes: Object.fromEntries((facts.inputs ?? []).map(input => [`${input.artifactRef.artifactId}@${input.artifactRef.version}`, 'constraint'])),
      }));
    }
    if (model.id === 'workerFast') {
      const prompt = textOf(messages.findLast(message => message.role === 'user'));
      const intent = /^Intent: (\[E2E:[^\]]+\].*)$/m.exec(prompt)?.[1];
      if (!intent) throw Error('E2E experience capture requires an explicitly marked run intent.');
      const title = intent.replace(/^\[E2E:[^\]]+\]\s*/, '');
      const key = 'topic-' + createHash('sha256').update(title).digest('hex').slice(0, 12);
      return fauxAssistantMessage(JSON.stringify({ entries: [{ key, kind: 'worked', title: title.slice(0, 80), summary: '测试门：' + title.slice(0, 200), facts: ['e2e fact'], general: false, confidence: 0.9 }], reason: 'e2e scripted' }));
    }
    // Auxiliary calls have their own bounded prompts, not a parent scenario transcript.
    // Keep the explicit marker requirement on the parent and the capture worker above.
    if (model.id !== 'parent') return fauxAssistantMessage('E2E auxiliary response');
    const latestInput = messages.findLast(message => message.role === 'user' && textOf(message).includes('Inputs (reference metadata;'));
    if (latestInput && !startsScenario(textOf(latestInput))) throw Error(`BrowserScenarioModel ${model.id}: latest parent input must start with [E2E:...].`);
    const start = messages.findLastIndex(message => message.role === 'user' && startsScenario(textOf(message)));
    if (start < 0) throw Error(`BrowserScenarioModel ${model.id}: no explicitly marked [E2E:...] parent input.`);
    const input = scenarioInputText(textOf(messages[start]));
    const intent = input.split('\n\nInputs ')[0]!;
    const marker = /^\[E2E:([^\]]+)\]/.exec(intent.replace(/^运行参数程序：/, ''))?.[1];
    if (!['canvas-edit', 'compose', 'compare', 'anchor', 'intent-observation', 'no-file', 'report', 'drawing2d', 'preview-hold', 'progress-claim', 'progress', 'text-question', 'scope-action', 'target-action', 'preview', 'canvas', 'd10', 'program', 'unknown-write'].includes(marker!)) throw Error('Unknown E2E scenario: ' + marker);
    const metadata = JSON.parse(input.slice(input.indexOf('\n{') + 1));
    const identity = getCurrentSystemPrompt(messages);
    const conversationId = /\"conversationId\":\"([^\"]+)\"/.exec(identity)?.[1];
    const request = conversationId && this.sessions.store.get<{ runId: string }>('durable_run_request', canonicalJson([conversationId, metadata.clientRequestId]));
    const run = request && this.sessions.store.get<RunRecord>('run', request.runId);
    if (!run) throw Error('Scenario has no admitted Cloud run');
    mkdirSync(this.requestDirectory, { recursive: true });
    const blocks = messages[start]!.content;
    const images = Array.isArray(blocks) ? blocks.filter((block: any) => block.type === 'image').map((block: any) => ({ mimeType: block.mimeType, bytes: Buffer.byteLength(block.data, 'base64'), sha256: createHash('sha256').update(Buffer.from(block.data, 'base64')).digest('hex') })) : [];
    writeFileSync(join(this.requestDirectory, run.run.runId + '.json'), JSON.stringify({ provider: model.provider, model: model.id, text: input, input: metadata, images }));
    const after = messages.slice(start + 1);
    const results = after.filter((message: any) => message.role === 'toolResult');
    const result = (name: string): any => { const found = results.findLast((message: any) => message.toolName === name); if (!found) return; if ((found as any).isError) throw Error(name + ': ' + textOf(found)); try { return JSON.parse(textOf(found)); } catch { return textOf(found); } };
    const invoked = (name: string) => after.some((message: any) => message.role === 'assistant' && Array.isArray(message.content) && message.content.some((block: any) => block.type === 'toolCall' && block.name === name));
    if (marker === 'canvas-edit') {
      const options = JSON.parse(intent.replace(/^\[E2E:canvas-edit\]\s*/, ''));
      const edits = results.filter((message: any) => message.toolName === 'aimo_canvas_edit');
      if (!edits.length) return call('aimo_canvas_edit', { action: 'list' });
      if (edits.length === 1) {
        const listed = result('aimo_canvas_edit');
        // Targets come only from the real tool's list, never from store mutation or fabricated ids.
        const cards = listed.placements.filter((p: any) => options.names ? options.names.includes(p.name) : p.kind === 'task' && p.turn === 1);
        if (cards.length !== (options.names?.length ?? 1)) throw Error('Canvas edit fixture did not find its exact listed targets');
        return call('aimo_canvas_edit', { action: 'edit', reason: options.reason,
          operations: [{ op: options.op, targets: cards.map((p: any) => p.placementId), ...(options.op === 'group' ? { title: options.title } : { position: options.position }) }] }, '先查看了画布，现在按要求编辑。');
      }
      const edited = result('aimo_canvas_edit');
      const summary = edited.status === 'suggested' ? '涉及人工安排或需要确认，已作为建议。' : '已按要求编辑画布。';
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary, deliverables: [] });
      result('aimo_complete'); return fauxAssistantMessage('');
    }
    if (marker === 'intent-observation') {
      const { parentAnchorRef } = JSON.parse(intent.replace(/^\[E2E:intent-observation\]\s*/, ''));
      const anchor = JSON.parse(readFileSync(this.sessions.artifacts.path(parentAnchorRef), 'utf8'));
      if (anchor.kind !== 'intent') throw Error('Intent observation fixture requires an intent anchor');
      const visual = result('aimo_create_visual');
      if (!visual) return call('aimo_create_visual', { name: 'E2E-intent-judgment', format: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="M40 0V100M80 0V100M120 0V100M160 0V100" stroke="currentColor"/></svg>' });
      if (!result('aimo_set_constraint')) return call('aimo_set_constraint', { name: anchor.title, kind: 'intent', target: anchor.target, constraint: { text: anchor.constraint.text },
        observed: { value: true, unit: null, confidence: .95, evidenceRefs: [{ kind: 'artifact', artifactRef: visual.artifactRef }] } });
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary: 'E2E intent judgment holds on the delivered facade.', deliverables: [{ kind: 'file', artifactRef: visual.artifactRef, evidence: visual.evidence }] });
      result('aimo_complete'); return fauxAssistantMessage('');
    }
    if (marker === 'compare' || marker === 'compose' || marker === 'anchor') {
      const options = marker === 'anchor' ? JSON.parse(intent.replace(/^\[E2E:anchor\]\s*/, '')) : {};
      const visuals = results.filter((message: any) => message.toolName === 'aimo_create_visual').map(message => {
        if ((message as any).isError) throw Error('aimo_create_visual: ' + textOf(message));
        return JSON.parse(textOf(message));
      });
      const format = options.projectionFormat ?? 'svg';
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="currentColor"/></svg>';
      if (marker === 'compare') {
        if (visuals.length < 2) return call('aimo_create_visual', { name: `E2E-compare-${visuals.length + 1}`, format: 'svg', content: svg });
      } else {
        const parent = options.parentAnchorRef && JSON.parse(readFileSync(this.sessions.artifacts.path(options.parentAnchorRef), 'utf8'));
        const projection = format === 'png' ? run.run.frozenInput.inputArtifactRefs.find(ref => this.sessions.artifacts.get(ref).mediaType === 'image/png') : visuals[0]?.artifactRef;
        if (format !== 'png' && !visuals.length) return call('aimo_create_visual', { name: 'E2E-projection', format, content: format === 'html' ? '<table><tr><td>E2E static projection</td></tr></table>' : svg });
        if (!projection) throw Error('Anchor fixture requires an exact projection');
        if (!visuals.some(visual => visual.mediaType === 'application/vnd.aimo.anchor+json')) {
          const basis = run.run.frozenInput.inputArtifactRefs[0] ?? projection;
          const anchor = parent ? { ...parent, projection, parentAnchorRef: options.parentAnchorRef } : scenarioAnchor(basis, projection, run.run.runId, options);
          return call('aimo_create_visual', { name: anchor.title, format: 'anchor', content: JSON.stringify(anchor) });
        }
      }
      const delivered = marker === 'compare' ? visuals : visuals.filter(visual => visual.mediaType === 'application/vnd.aimo.anchor+json');
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary: 'E2E visual delivery.', deliverables: delivered.map(visual => ({ kind: 'file', artifactRef: visual.artifactRef, evidence: visual.evidence })) });
      result('aimo_complete'); return fauxAssistantMessage('');
    }
    if (['preview-hold', 'progress-claim', 'progress', 'text-question', 'target-action'].includes(marker!) && !invoked('aimo_ask')) {
      const question = marker === 'preview-hold' ? { id: 'continue-preview', kind: 'authorization', prompt: '测试Pi：确认继续生成下一版', options: ['继续生成'] }
        : marker === 'progress' ? { id: 'layout', kind: 'authorization', prompt: '请选择布局偏好', options: ['开放布局'] }
        : marker === 'text-question' ? { id: 'facade-name', kind: 'authorization', prompt: '测试Pi：请输入立面名称' }
        : marker === 'target-action' ? { id: 'target', kind: 'target', prompt: '选择要编辑的 Massing 文档', options: JSON.parse(intent.split('\nCandidates: ')[1]).map((target: any) => `Massing · ${target.documentId.slice(0, 8)}`) }
        : { id: 'verify', kind: 'authorization', prompt: '确认是否继续核验', options: ['继续核验'] };
      return call('aimo_ask', { questions: [question] }, marker === 'progress-claim' ? '文字声称：全部完成。' : undefined);
    }
    if (marker === 'scope-action') {
      if (!invoked('aimo_reload_host')) return call('aimo_reload_host', { reason: 'Explicitly observe the requested E2E fixture scope.' });
      const requested = JSON.parse(intent.replace(/^\[E2E:scope-action\]\s*/, ''));
      if (!invoked('aimo_scope')) return call('aimo_scope', { action: 'read' });
      const scopeResults = results.filter((message: any) => message.toolName === 'aimo_scope');
      if (scopeResults.length === 1) return call('aimo_scope', { action: 'propose', expectedRevision: result('aimo_scope').revision, changes: requested.targets.map((target: any) => ({ op: 'add', targetRef: targetReference(target.deviceId, targetIncarnation(target)), role: requested.role ?? 'editable' })) });
      const proposal = result('aimo_scope');
      if (proposal.decision === 'pending_user' && !invoked('aimo_ask')) return call('aimo_ask', { questions: [{ id: 'scope', kind: 'scope', prompt: '确认任务文件范围', proposalId: proposal.proposalId, expectedScopeRevision: proposal.expectedScopeRevision, options: ['accept', 'reject'] }] });
    }
    const textAnswers = marker === 'text-question' ? (result('aimo_ask')?.answers ?? []).map((answer: any) => {
      try { const value = JSON.parse(answer.answer); if (value.schemaVersion === 'aimo/answer-mark/v1') return { ...answer, answer: value.text, mark: value.mark }; } catch {}
      return answer;
    }) : [];
    const sketch = textAnswers.find((answer: any) => answer.mark)?.mark;
    if (sketch && !invoked('read')) return call('read', { path: sketch.readPath });
    if (sketch) {
      const read = results.findLast((message: any) => message.toolName === 'read') as any;
      if (read?.isError || !read?.content.some((block: any) => block.type === 'image')) throw Error('Sketch evidence was not read through the authorized image tool.');
    }
    let summary = marker === 'report' ? `设计说明开始\n${'完整设计依据与取舍。'.repeat(240)}\n设计说明结束`
      : marker === 'progress-claim' ? '权威核验已经完成。' : marker === 'progress' ? '约束与布局建议已交付。'
      : marker === 'target-action' ? '目标身份已固定：' + result('aimo_ask').answers[0].answer : marker === 'scope-action' ? '任务文件范围决定已处理。'
      : marker === 'text-question' ? `已记录回答：${textAnswers.map((answer: any) => `${answer.id}=${answer.answer}`).join('；')}${sketch ? '；圈画图像已读取' : ''}`
      : marker === 'no-file' ? '测试Pi（非真实模型供应商验收）：检查完成，没有生成文件。' : '测试Pi（非真实模型供应商验收）：已交付一份二维成果。';
    if (marker === 'unknown-write') {
      const programRef = run.run.frozenInput.programArtifactRef!;
      if (!invoked('read')) { const artifact = this.sessions.artifacts.get(programRef); return call('read', { path: `/aimo/artifacts/${programRef.artifactId}/${programRef.version}/${artifact.name}` }); }
      const program = result('read') as ParameterProgram;
      if (program.execution.kind !== 'operation') throw Error('Unknown-write fixture requires one declared operation');
      if (!invoked('aimo_execute')) return call('aimo_execute', { targetRef: metadata.selectedTarget.targetRef, call: { kind: 'operation', name: program.execution.name, version: program.execution.version, parameters: materializeOperation(program), expectedGeneration: metadata.selectedTarget.address.targetGeneration } });
      const executionId = result('aimo_execute').executionId;
      const states = results.filter((message: any) => message.toolName === 'aimo_execution');
      if (!states.length) return call('aimo_execution', { action: 'status', executionIds: [executionId] });
      const execution = this.sessions.store.require<any>('execution', executionId);
      if (!invoked('aimo_ask') && (execution.result?.sourceEvidence !== 'unresolved' || execution.snapshot.dispatchState !== 'observed_running')) {
        if (execution.snapshot.outcome !== 'unknown') throw Error('Unknown-write replay did not produce its expected unknown result.');
        return call('aimo_execution', { action: 'status', executionIds: [executionId] });
      }
      if (!invoked('aimo_ask')) return call('aimo_ask', { questions: [{ id: 'reconcile', kind: 'authorization', prompt: '原执行结果待核查；按同一执行身份核查，不重新派发', options: ['核查原执行'] }] });
      const reconciled = after.some((message: any) => message.role === 'assistant' && message.content.some((block: any) => block.type === 'toolCall' && block.name === 'aimo_execution' && block.arguments.action === 'reconcile'));
      if (!reconciled) return call('aimo_execution', { action: 'reconcile', executionIds: [executionId] });
      result('aimo_execution');
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary: '原执行已经核查完成，未重复派发。', deliverables: [] });
      result('aimo_complete'); return fauxAssistantMessage('');
    }
    if (marker === 'program') {
      const programRef = run.run.frozenInput.programArtifactRef!;
      const reads = results.filter((message: any) => message.toolName === 'read');
      const programArtifact = this.sessions.artifacts.get(programRef);
      if (!reads.length) return call('read', { path: `/aimo/artifacts/${programRef.artifactId}/${programRef.version}/${programArtifact.name}` });
      const program = JSON.parse(textOf(reads[0])) as ParameterProgram;
      let executionCall: Record<string, unknown>;
      if (program.execution.kind === 'code') {
        const templateRef = program.execution.templateRef, template = this.sessions.artifacts.get(templateRef);
        if (reads.length < 2) return call('read', { path: `/aimo/artifacts/${templateRef.artifactId}/${templateRef.version}/${template.name}` });
        executionCall = { kind: 'code', lane: program.execution.lane, source: materializeCode(textOf(reads[1]), program), description: 'Run the explicitly selected parameter program fixture.', expectedGeneration: (metadata.selectedTarget.address as any).targetGeneration };
      } else executionCall = { kind: 'operation', name: program.execution.name, version: program.execution.version, parameters: materializeOperation(program), expectedGeneration: (metadata.selectedTarget.address as any).targetGeneration };
      if (!invoked('aimo_execute')) return call('aimo_execute', { targetRef: metadata.selectedTarget.targetRef, call: executionCall });
      const executionId = result('aimo_execute').executionId;
      if (!invoked('aimo_execution')) return call('aimo_execution', { action: 'wait', executionIds: [executionId] });
      result('aimo_execution');
      const execution = this.sessions.store.require<any>('execution', executionId);
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary: '参数方案已交付。', deliverables: execution.snapshot.artifactRefs.map((artifactRef: any) => { const artifact = this.sessions.artifacts.get(artifactRef); return { kind: 'file', artifactRef, evidence: { sha256: artifact.contentHash, size: artifact.size } }; }) });
      result('aimo_complete'); return fauxAssistantMessage('');
    }
    const generated = ['report', 'drawing2d', 'preview', 'preview-hold', 'canvas', 'd10', 'program', 'unknown-write'].includes(marker!);
    if (generated) {
      if (!invoked('aimo_reload_host')) {
        let device = this.devices.get(run.run.conversationId);
        if (!device) {
          device = await scenarioOutputDevice(this.base, (path, body) => this.authenticated(path, body), runId => this.sessions.store.require<RunRecord>('run', runId).run.frozenInputRefs); this.devices.set(run.run.conversationId, device);
          // Explicit test-owner fixture provisioning. Only the replay document is added as a read-only reference.
          const login = this.sessions.auth.createSession('browser-test-designer'), actor = this.sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined);
          const scope = this.sessions.getWorkingSet(actor, run.run.conversationId);
          this.sessions.updateWorkingSet(actor, run.run.conversationId, { expectedRevision: scope.revision, routingMode: scope.routingMode, entries: [...scope.entries, { entryId: randomUUID(), target: device.target, role: 'reference', provenance: 'user', label: 'E2E PNG replay' }] });
        }
        return call('aimo_reload_host', { reason: 'Explicitly observe the offline E2E output replay fixture.' });
      }
      const device = this.devices.get(run.run.conversationId)!;
      if (!invoked('aimo_execute')) return call('aimo_execute', { targetRef: targetReference(device.target.deviceId, targetIncarnation(device.target)), call: { kind: 'operation', name: 'e2e_render', version: '1.0.0', parameters: { Variant: marker === 'drawing2d' ? 'drawing2d' : marker === 'preview-hold' ? 'revision-b' : 'revision-a' } } });
      const executionId = result('aimo_execute')?.executionId;
      if (!invoked('aimo_execution')) return call('aimo_execution', { action: 'wait', executionIds: [executionId] });
      result('aimo_execution');
      const execution = this.sessions.store.require<any>('execution', executionId);
      const ref = execution.snapshot.artifactRefs[0];
      if (!ref) throw Error('Scenario receipt has no artifact');
      const artifact = this.sessions.artifacts.get(ref);
      if (!invoked('read')) return call('read', { path: `/aimo/artifacts/${ref.artifactId}/${ref.version}/${artifact.name}` });
      // read returns images as well as text; actual L0 records parent-read evidence.
      if (!invoked('aimo_complete')) return call('aimo_complete', { summary, deliverables: [{ kind: 'image', artifactRef: ref }] });
    } else if (!invoked('aimo_complete')) return call('aimo_complete', { summary, deliverables: [] });
    result('aimo_complete');
    this.devices.get(run.run.conversationId)?.close();
    this.devices.delete(run.run.conversationId);
    return fauxAssistantMessage('');
  }

  private async authenticated(path: string, body?: unknown): Promise<any> {
    this.identity ??= fetch(this.base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: 'designer', credential: 'test-only-browser-credential' }) }).then(async response => ({ cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrfToken: (await response.json() as any).csrfToken }));
    const identity = await this.identity;
    const response = await fetch(this.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: identity.cookie, Origin: this.base, 'X-CSRF-Token': identity.csrfToken, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw Error(path + ': ' + response.status + ' ' + await response.text()); return response.json();
  }
  async close() { for (const device of this.devices.values()) device.close(); }
}
