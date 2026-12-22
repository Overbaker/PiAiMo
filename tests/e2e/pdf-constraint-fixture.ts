// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import type { TranscriptContext, AssistantMessage } from '@earendil-works/pi-ai';
import { canonicalJson } from '@aimo/contracts';
import { ProjectWorkspace } from '../../apps/cloud/src/workspace/index.js';
import type { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import type { RunRecord } from '../../apps/cloud/src/records.js';
import { ANCHOR_SCHEMA, unverifiedAnchorState } from '../../apps/cloud/src/anchor-entities.js';

/** Only the dedicated PDF config enables this empty sandbox; production seeding and Durable remain real. */
export function pdfConstraintWorkspace(): ProjectWorkspace {
  const workspace = new ProjectWorkspace({ projectDirectory: () => '/project', ensure: async () => {}, stop: async () => {}, remove: async () => {}, exec: async () => ({ exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0), timedOut: false }) });
  workspace.prepare = async () => {};
  workspace.session = async () => ({ cwd: '/project', guidance: '', tools: [], skills: [] });
  return workspace;
}

/** A deterministic answer to the service-owned seed prompt, using the real extracted requirement as evidence. */
export function respondPdfConstraint(sessions: AiMoSessionService, transcript: TranscriptContext): AssistantMessage | undefined {
  const textOf = (message: any): string => typeof message.content === 'string' ? message.content : (message.content ?? []).filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n');
  const start = transcript.messages.findLastIndex(message => message.role === 'user' && textOf(message).startsWith('[aimo.brief-anchors]'));
  if (start < 0) return;
  const input = textOf(transcript.messages[start]), metadata = JSON.parse(input.slice(input.indexOf('\n{') + 1));
  const conversationId = /"conversationId":"([^"]+)"/.exec(getCurrentSystemPrompt(transcript.messages))?.[1];
  const request = sessions.store.require<{ runId: string }>('durable_run_request', canonicalJson([conversationId, metadata.clientRequestId]));
  const run = sessions.store.require<RunRecord>('run', request.runId).run;
  const source = run.frozenInputRefs[0]!, brief = JSON.parse(readFileSync(sessions.artifacts.path(source), 'utf8'));
  if (brief.requirements.length !== 1 || brief.requirements[0].text !== '容积率不大于 3.5') throw Error('Unexpected PDF brief fixture');
  const results = transcript.messages.slice(start + 1).filter((message: any) => message.role === 'toolResult');
  const result = (name: string): any => { const found = results.findLast((message: any) => message.toolName === name); if (!found) return; if ((found as any).isError) throw Error(textOf(found)); return JSON.parse(textOf(found)); };
  const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
  if (!result('aimo_declare_delivery')) return call('aimo_declare_delivery', { deliverable: 'cards', expected: 1 });
  const visual = result('aimo_create_visual');
  if (!visual) {
    const requirement = brief.requirements[0], requirementRef = { kind: 'artifact', artifactRef: source, locator: '/requirements/0/text' };
    return call('aimo_create_visual', { name: '容积率', format: 'anchor', content: JSON.stringify({ schemaVersion: ANCHOR_SCHEMA, anchorId: requirement.anchorId, title: '容积率 ≤ 3.5', kind: 'metric', target: { type: 'artifact.scalar', artifactRef: requirement.source.artifactRef, jsonPointer: '/far', valueType: 'number', unit: null }, constraint: { operator: 'lte', value: 3.5, unit: null, sourceRefs: [requirementRef] }, state: unverifiedAnchorState(), projection: null, assetRefs: [{ ref: requirementRef, purpose: 'requirement' }], shared: [], parentAnchorRef: requirement.parentAnchorRef, authors: [{ kind: 'agent', runId: run.runId, toolCallId: 'pdf-brief-fixture', at: new Date().toISOString() }] }) });
  }
  if (!result('aimo_complete')) return call('aimo_complete', { summary: 'PDF brief constraint awaits confirmation.', deliverables: [{ kind: 'file', artifactRef: visual.artifactRef, evidence: visual.evidence }] });
  return fauxAssistantMessage('');
}
