// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HostSnapshot } from '@aimo/host-api';
import type { Actor } from '../src/auth.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import type { DurableAdmission, DurableHttpPorts } from '../src/durable/ports.js';

export async function fixture(options: { designWorkflows?: boolean } = {}) {
  const directory = mkdtempSync(join(import.meta.dirname, '.durable-r-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', experience: false,
    accounts: ['owner', 'foreign'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, google: { email: principalId + '@gmail.com' } })),
    piFactory: { history: () => [], open: async () => { throw new Error('Legacy model must not run'); } },
  });
  const login = service.auth.createSession('owner');
  const foreignLogin = service.auth.createSession('foreign');
  const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const foreign = service.auth.authenticate('aimo_session=' + foreignLogin.sessionId, undefined);
  const project = service.createProject(actor, 'Design project');
  const calls: string[] = [];
  const admissions: DurableAdmission[] = [];
  const profiles = new Map<string, { revision: number; extensions: string[] }>();
  let snapshotNumber = 0;
  let refreshFailure = false;
  let onBuild: (() => void) | undefined;
  const snapshot = (): HostSnapshot => ({ document: { snapshotId: 'snapshot-' + ++snapshotNumber, contentHash: 'sha256:' + 'a'.repeat(64), schemaVersion: 1,
    catalogs: [], completeness: 'complete' }, targets: [], operationIndex: [], pages: [], offlineDeviceIds: [], observedScopeRevision: 0 });
  const ports: DurableHttpPorts = {
    cutover: { abortLegacyRun: (runId, reason) => service.abortLegacyRun(runId, reason),
      closeLegacyQuestions: (conversationId, status) => service.closeLegacyQuestions(conversationId, status) },
    composition: {
      validateProfile(names) { if (names[0] !== 'aimo-core' || names.some(name => !['aimo-core', 'optional'].includes(name))) throw new TypeError('Unknown profile'); },
      async create(input) {
        calls.push('create'); admissions.push(structuredClone(input));
        const durableId = String(admissions.length);
        profiles.set(durableId, { revision: 0, extensions: [...input.extensions ?? ['aimo-core']] });
        return durableId;
      },
      async configure(id, request) {
        calls.push('configure'); const profile = profiles.get(id)!;
        if (profile.revision !== request.expectedRevision) throw Object.assign(new Error('revision conflict'), { code: 'extension_profile_conflict' });
        const next = { revision: profile.revision + 1, extensions: [...request.extensions] }; profiles.set(id, next); return next;
      },
      async profile(id) { return structuredClone(profiles.get(id)!); },
      async reset() { calls.push('reset'); },
    },
    snapshot: { async build() { calls.push('build'); onBuild?.(); return { ok: true, value: snapshot() }; } },
    async snapshotRefresh() { calls.push('refresh'); return refreshFailure ? { ok: false, error: { code: 'refresh_failed', message: 'Refresh failed' } }
      : { ok: true, value: { snapshotId: 'refreshed', contentHash: 'sha256:' + 'b'.repeat(64), changes: { added: [], removed: [], replaced: [] } } }; },
    runtimeStart: {
      async start(context) { calls.push('start'); return { runId: 'run', conversationId: context.conversationId, phase: 'accepted', outcome: null, acceptedAt: new Date(0).toISOString(), revision: 0, eventCursor: 0 }; },
      async stop() { calls.push('stop'); },
      async read(context) { return { messages: [], currentRun: null, eventCursor: service.store.cursor(context.conversationId) }; },
      async answer(context) { calls.push('answer'); return { runId: 'run', conversationId: context.conversationId, phase: 'accepted', outcome: null, acceptedAt: new Date(0).toISOString(), revision: 0, eventCursor: 0 }; },
      async cancelExecution(_context, executionId) { calls.push('cancel'); return { executionId, cancelState: 'requested' }; },
    },
  };
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', durable: ports, ...options });
  await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
  const base = 'http://127.0.0.1:' + address.port + '/api/v1';
  return { directory, service, http, actor, foreign, project, ports, admissions, calls,
    legacy(request: { runtime?: string; title: string; selectedTarget?: import('@aimo/contracts').TargetAddress }) {
      const conversation = service.createConversation(actor, project.projectId, request);
      http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
      return { ...conversation, runtime: 'legacy-0.85' as const, frozen: false };
    },
    setBuildHook(hook?: () => void) { onBuild = hook; }, setRefreshFailure(value: boolean) { refreshFailure = value; },
    async request(path: string, method = 'GET', body?: unknown, as: Actor = actor) {
      if (as.kind !== 'user') throw new Error('Fixture expects a browser session');
      return fetch(base + path, { method, headers: { Cookie: 'aimo_session=' + as.sessionId, 'X-CSRF-Token': as.csrfToken, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    },
    async close() { await http.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
