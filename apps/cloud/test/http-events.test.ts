// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { credentialHash } from '../src/auth.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';

test('an empty SSE replay establishes HTTP response immediately without waiting for a product event or heartbeat', { timeout: 5000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sse-open-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'sse-test', accountName: 'sse-test', displayName: 'SSE test', credentialHash: credentialHash('test-only') }], piFactory: { history: () => [], open: async () => { throw new Error('Reading an event stream must not prompt Pi'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  const controller = new AbortController();
  try {
    const login = service.auth.login('sse-test', 'test-only');
    const cookie = 'aimo_session=' + login.sessionId;
    const actor = service.auth.authenticate(cookie, undefined);
    const project = service.createProject(actor, 'SSE fixture');
    const conversation = service.createConversation(actor, project.projectId, { title: 'No messages' });
    http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
    await http.listen(0);
    const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/conversations/${conversation.conversationId}/events?after=${conversation.eventCursor}`, { headers: { Cookie: cookie, Accept: 'text/event-stream' }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(service.store.cursor(conversation.conversationId), conversation.eventCursor);
    // A host settlement wakes the channel without a product event; an open stream must ignore it, not crash the process.
    assert.doesNotThrow(() => service.store.events.emit(conversation.conversationId));
    await response.body?.cancel();
  } finally { controller.abort(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
});
