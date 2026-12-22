// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { assertContract } from '@aimo/contracts';
import type { ExecutionResult, InputResponseRequest, SessionRunContext } from '@aimo/contracts';
import { AiMoSessionService } from '../../src/sessions.js';
import { CloudHttp } from '../../src/http.js';
import { credentialHash } from '../../src/auth.js';
import type { Actor } from '../../src/auth.js';
import { projectTranscript } from '../../src/pi.js';
import * as piModule from '../../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../../src/pi.js';
import { digest, id, now } from '../../src/store.js';

export const actor: Actor = { kind: 'user', principalId: 'round2', sessionId: '', csrfToken: '' };
export const account = { principalId: 'round2', accountName: 'round2', displayName: 'Round2', credentialHash: credentialHash('round2-test-only', 'round2-fixed-test-salt') };
export const call = { kind: 'operation' as const, name: 'test_write', version: '1.0.0', parameters: {} };
export const assistant = (content: unknown[]) => ({ role: 'assistant', content, timestamp: Date.now(), api: 'openai-responses', provider: 'openai', model: 'fixture', stopReason: 'toolUse', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) as Parameters<SessionManager['appendMessage']>[0];
export const openManager = (options: PiOpenOptions) => { if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, ''); return SessionManager.open(options.transcriptPath, dirname(options.transcriptPath), options.workingDirectory); };

export class ManagedPiFactory implements PiFactory {
  prompts: string[] = []; opens = 0; contexts: SessionRunContext[] = []; recovered: unknown[] = [];
  constructor(readonly work: (manager: SessionManager, callbacks: PiCallbacks, context: SessionRunContext, signal: AbortSignal) => Promise<void> = async (_manager, callbacks) => callbacks.complete('Recovered from durable facts.', []), readonly reconcile = true) {}
  history(path: string) { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    this.opens++; const manager = openManager(options); const abort = new AbortController();
    const recoveries = (options as PiOpenOptions & { recoveredToolResults?: unknown[] }).recoveredToolResults ?? [];
    this.recovered.push(...recoveries);
    if (this.reconcile && recoveries.length) {
      const reconcile = (piModule as unknown as { reconcilePiToolResults?: (manager: SessionManager, recoveries: unknown[]) => unknown }).reconcilePiToolResults;
      if (!reconcile) throw new Error('Missing production Pi ledger-to-transcript reconciliation.');
      reconcile(manager, recoveries);
    }
    return {
      prompt: async (text, context) => {
        this.prompts.push(text); this.contexts.push(context); manager.appendCustomEntry('aimo.run', { runId: context.runId }); manager.appendMessage({ role: 'user', content: text, timestamp: Date.now() }); options.callbacks.syncHistory();
        await this.work(manager, options.callbacks, context, abort.signal);
      },
      abort: async () => abort.abort(), dispose() {},
    };
  }
}
export const waitForAbort = (signal: AbortSignal): Promise<void> => new Promise((_, reject) => { const aborted = () => reject(new Error('Test model stopped')); signal.addEventListener('abort', aborted, { once: true }); if (signal.aborted) aborted(); });
export async function eventually(check: () => boolean, message: string, timeout = 7000): Promise<void> { const end = Date.now() + timeout; while (!check()) { if (Date.now() >= end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 10)); } }
export function serviceAt(directory: string, factory: PiFactory, initialize = false, extra: Partial<ConstructorParameters<typeof AiMoSessionService>[0]> = {}): AiMoSessionService { return new AiMoSessionService({ dataDirectory: directory, initialize, publicUrl: 'http://127.0.0.1:3000', accounts: [account, { ...account, principalId: 'other', accountName: 'other' }], piFactory: factory, ...extra }); }
export function newTask(service: AiMoSessionService) { const project = service.createProject(actor, 'Round2'); const conversation = service.createConversation(actor, project.projectId, { title: 'Crash recovery' }); return { project, conversation, intent: { clientRequestId: id(), intent: 'Original immutable task.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } }; }

export async function connectedDevice(service: AiMoSessionService, projectId: string, onSubmit: (payload: any, result: (value: ExecutionResult) => void) => void) {
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0); const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('Address unavailable');
  const pairing = service.devices.pairing(actor.principalId, 'Round2 test device');
  const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'round2-test-device' });
  const socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  let epoch = ''; const errors: unknown[] = [];
  const send = (kind: string, payload: unknown, commandId = id()) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('error', error => errors.push(error));
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.kind === 'welcome') { epoch = message.connectionEpoch; return; }
    if (message.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId: credentials.deviceId, catalogHash: digest([]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'NotAdvertised', operations: [{ name: call.name, version: call.version, source: 'router', targetKind: 'Any', scope: 'Host', parameterSchema: { type: 'object', additionalProperties: false }, fileParameterPointers: [], description: 'Bounded test operation.' }], codeLanes: [], supportsHostContinuation: false } }, message.commandId);
    if (message.kind === 'execution.submit') onSubmit(message.payload, result => send('execution.result', result, message.commandId));
    if (message.kind === 'execution.cancel') send('execution.cancelAck', { executionId: message.payload.executionId, revision: 2, disposition: 'accepted', cancelState: 'acknowledged' }, message.commandId);
    if (message.kind === 'error') errors.push(message.payload);
  });
  await eventually(() => !!epoch || !!errors.length, 'Device handshake failed'); if (errors.length) throw errors[0];
  return { http, socket, credentials, errors, send, close: async () => { socket.terminate(); await http.close(); } };
}
export function executionResult(executionId: string): ExecutionResult { return { sourceEvidence: 'router_response', snapshot: { executionId, routerRunId: id(), revision: 3, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: now() }, artifactRefs: [] }, report: { success: true, status: 'succeeded', code: '', summary: 'Persisted original result.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } }; }
