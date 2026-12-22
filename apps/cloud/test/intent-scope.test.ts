// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract, routeRegistry, type AnchorScopeSuggestionRequest } from '@aimo/contracts';
import { consultIntentScope, createDurableIntentScopePort, INTENT_SCOPE_CACHE_LIMIT, type IntentScopeFacts } from '../src/decisions/intent-scope.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { constraintAnchor } from '../src/anchor-entities.js';
import { GATE_REASONING } from '../src/decisions/generation-options.js';

const facts: IntentScopeFacts = { text: '保持竖向节奏', targetType: 'artifact.whole', cardName: '立面', cardKind: 'image/png', excerptOrBoxSummary: null, existingIntentConstraints: [], recentIntents: [] };
const answer = (scope = 'persistent', confidence = 0.9, reason = '贯穿后续方案') => JSON.stringify({ scope, confidence, reason });

test('intent scope accepts either option at 0.7; malformed, unavailable and failed answers fall back with reason codes', async () => {
  for (const scope of ['persistent', 'turn']) {
    const result = await consultIntentScope(async () => answer(scope, 0.7), facts);
    assert.equal(result.scope, scope); assert.equal(result.fallback, false); assert.equal(result.confidence, 0.7);
    assertContract('AnchorScopeSuggestion', result);
  }
  for (const [raw, code] of [[answer('persistent', 0.69), 'low_confidence'], [answer('project'), 'invalid_option'], ['not json', 'invalid_option'], [answer('persistent', 2), 'low_confidence'], [answer('persistent', 0.9, 'x'.repeat(61)), 'invalid_option'], ['{"scope":"persistent","confidence":0.9}', 'invalid_option']] as const) {
    const result = await consultIntentScope(async () => raw, facts);
    assert.equal(result.scope, 'turn'); assert.equal(result.reasonCode, code); assert.equal(result.fallback, true);
  }
  assert.equal((await consultIntentScope(undefined, facts)).reasonCode, 'gate_unavailable');
  assert.equal((await consultIntentScope(async () => undefined, facts)).reasonCode, 'gate_unavailable');
  assert.equal((await consultIntentScope(async () => { throw new Error('no provider'); }, facts)).reasonCode, 'gate_failed');
});

test('intent scope deadline aborts the port and discards late answers; caller abort is bounded too', async () => {
  let signal: AbortSignal | undefined, finish!: (value: string) => void;
  const result = await consultIntentScope(async (_facts, received) => { signal = received; return new Promise(resolve => { finish = resolve; }); }, facts, 5);
  assert.equal(result.reasonCode, 'timeout'); assert.equal(signal?.aborted, true);
  finish(answer()); await Promise.resolve(); assert.equal(result.scope, 'turn');
  const controller = new AbortController();
  const pending = consultIntentScope(async () => new Promise(() => {}), facts, 2000, controller.signal);
  controller.abort(); assert.equal((await pending).reasonCode, 'gate_failed');
  assert.equal((await consultIntentScope(async () => answer(), facts, 2000, controller.signal)).reasonCode, 'gate_failed');
});

test('Durable intent scope uses the same fast role and reasoning as composition with 256 max tokens', async () => {
  let options: any, context: any;
  const model = { provider: 'faux', id: 'fast' };
  const models = { roles: { workerFast: model }, models: {
    getModel: (provider: string, id: string) => { assert.equal(provider, 'faux'); assert.equal(id, 'fast'); return model; },
    checkAuth: async () => true,
    completeSimple: async (_model: unknown, c: unknown, o: unknown) => { context = c; options = o; return { stopReason: 'stop', content: [{ type: 'text', text: answer() }] }; },
  } };
  const port = createDurableIntentScopePort(models as any);
  assert.equal((await consultIntentScope(port, facts)).scope, 'persistent');
  assert.equal(options.maxTokens, 256); assert.equal(options.reasoning, GATE_REASONING); assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(context.messages[0].content[0].text), facts);
  assert.equal((await consultIntentScope(createDurableIntentScopePort({ ...models, roles: {} } as any), facts)).reasonCode, 'gate_unavailable');
  assert.equal((await consultIntentScope(createDurableIntentScopePort({ ...models, models: { ...models.models, checkAuth: async () => false } } as any), facts)).reasonCode, 'gate_unavailable');
});

function fixture(t: import('node:test').TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-intent-scope-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost:3000', experience: false,
    accounts: ['owner', 'outsider'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, google: { subject: principalId } })),
    piFactory: { history: () => [], open: async () => { throw new Error('no model'); } },
  });
  const login = service.auth.createSession('owner'), cookie = 'aimo_session=' + login.sessionId;
  const actor = service.auth.authenticate(cookie, undefined), project = service.createProject(actor, 'Intent');
  const ref = service.artifacts.createManaged(project.projectId, undefined, '参考图', 'image', 'image', 'image/png', [], actor.kind === 'user' ? actor.principalId : 'owner');
  const input: AnchorScopeSuggestionRequest = { kind: 'intent', target: { type: 'artifact.whole', artifactRef: ref }, text: facts.text };
  let close = () => service.close();
  t.after(async () => { await close(); rmSync(directory, { recursive: true, force: true }); });
  return { service, login, cookie, actor, project, ref, input, setClose: (handler: () => Promise<void>) => { close = handler; } };
}

test('suggestions cache at most 256 input summaries, clear on configure, and never persist or publish an anchor', async t => {
  const f = fixture(t); let calls = 0;
  f.service.intentScope.configure(async () => { calls++; return answer(); });
  const before = f.service.artifacts.list(f.project.projectId).length;
  const first = await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input);
  const again = await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input);
  assert.deepEqual(again, first); assert.equal(calls, 1);
  again.scope = 'turn'; assert.equal((await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input)).scope, 'persistent');
  for (let i = 0; i < INTENT_SCOPE_CACHE_LIMIT; i++) await f.service.suggestAnchorScope(f.actor, f.project.projectId, { ...f.input, text: '要求 ' + i });
  await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input);
  assert.equal(calls, INTENT_SCOPE_CACHE_LIMIT + 2, 'oldest summary was evicted');
  assert.equal(f.service.artifacts.list(f.project.projectId).length, before);
  assert.equal(f.service.store.all('decision_override').length, 0);
  f.service.intentScope.configure(undefined);
  assert.equal((await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input)).reasonCode, 'gate_unavailable');
});

test('human persistent publication records a turn suggestion override once without extending decision gate names', async t => {
  const f = fixture(t);
  f.service.intentScope.configure(async () => answer('turn'));
  await f.service.suggestAnchorScope(f.actor, f.project.projectId, f.input);
  const anchor = constraintAnchor({ name: '节奏', kind: 'intent', target: f.input.target, constraint: { text: f.input.text } }, { kind: 'artifact', artifactRef: f.ref }, {
    anchorId: 'intent-1', author: { kind: 'human', principalId: 'owner', at: new Date().toISOString() }, parentAnchorRef: null, observedAt: new Date().toISOString(),
  });
  f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify(anchor) });
  const records = f.service.store.all<any>('decision_override');
  assert.equal(records.length, 1); assert.equal(records[0].gate, 'intent_scope'); assert.equal(records[0].suggested, 'turn'); assert.equal(records[0].chosen, 'persistent');
});

test('scope HTTP route enforces session, CSRF, project, area and target validation, and returns the published contract', async t => {
  const f = fixture(t), http = new CloudHttp(f.service, { publicUrl: 'http://localhost:3000' });
  f.setClose(() => http.close()); await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const route = routeRegistry.find(r => r.operationId === 'suggestAnchorScope')!;
  const url = `http://127.0.0.1:${address.port}${route.path.replace('{id}', f.project.projectId)}`;
  const post = (input: unknown = f.input, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { Cookie: f.cookie, Origin: 'http://localhost:3000', 'X-CSRF-Token': f.login.session.csrfToken, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input) });
  const result = await post(); assert.equal(result.status, 200); assertContract('AnchorScopeSuggestion', await result.json());
  assert.equal((await post(f.input, { Cookie: '' })).status, 401);
  assert.equal((await post(f.input, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await post(f.input, { 'X-CSRF-Token': 'bad' })).status, 403);
  assert.equal((await post(f.input, { Origin: 'https://untrusted.example' })).status, 403);
  const outsider = f.service.auth.createSession('outsider');
  assert.equal((await post(f.input, { Cookie: 'aimo_session=' + outsider.sessionId, 'X-CSRF-Token': outsider.session.csrfToken })).status, 403);
  assert.equal((await post({ ...f.input, scope: 'persistent' })).status, 400);
  assert.equal((await post({ ...f.input, target: { ...f.input.target, extra: 1 } })).status, 400);
  assert.equal((await post({ ...f.input, target: { type: 'artifact.region', artifactRef: f.ref, pageId: 'page-1', box: { x: 0.9, y: 0, w: 0.2, h: 1 } } })).status, 400);
  f.service.store.put('canvas_task_area', 'foreign-area', { projectId: 'foreign', runRefs: [] });
  assert.equal((await post({ ...f.input, areaId: 'foreign-area' })).status, 403);
  const other = f.service.createProject(f.actor, 'Other'), otherRef = f.service.artifacts.createManaged(other.projectId, undefined, 'private', 'text', 'file', 'text/plain', [], 'owner');
  assert.equal((await post({ ...f.input, target: { type: 'artifact.whole', artifactRef: otherRef } })).status, 400);
  f.service.store.put('artifact', `${f.ref.artifactId}:${f.ref.version}`, { ...f.service.artifacts.get(f.ref), availability: 'missing' });
  assert.equal((await post()).status, 400);
});

test('suggestion facts contain only bounded current target titles and three local intent sentences', async t => {
  const f = fixture(t);
  const base = constraintAnchor({ name: 'Existing rhythm', kind: 'intent', target: f.input.target, constraint: { text: '节奏' } }, { kind: 'artifact', artifactRef: f.ref }, {
    anchorId: 'existing', author: { kind: 'human', principalId: 'owner', at: new Date().toISOString() }, parentAnchorRef: null, observedAt: new Date().toISOString(),
  });
  const previous = f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify(base) });
  f.service.publishAnchor(f.actor, f.project.projectId, { content: JSON.stringify({ ...base, title: 'Latest rhythm', parentAnchorRef: previous }), parentAnchorRef: previous });
  f.service.store.put('canvas_task_area', 'local-area', { projectId: f.project.projectId, runRefs: ['r0', 'r1', 'r2', 'r3'] });
  for (let i = 0; i < 4; i++) f.service.store.put('run', 'r' + i, { projectId: f.project.projectId, run: { frozenInput: { intent: `Intent ${i}。Do not include the rest.` } } });
  let received: IntentScopeFacts | undefined;
  f.service.intentScope.configure(async input => { received = input; return answer(); });
  await f.service.suggestAnchorScope(f.actor, f.project.projectId, { ...f.input, areaId: 'local-area' });
  assert.deepEqual(received?.existingIntentConstraints, ['Latest rhythm']);
  assert.deepEqual(received?.recentIntents, ['Intent 1', 'Intent 2', 'Intent 3']);
  assert.equal(received?.cardName, '参考图'); assert.equal(received?.cardKind, 'image');
});
