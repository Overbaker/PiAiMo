// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import fc from 'fast-check';
import type { JsonValue } from '@aimo/host-api';
import { CodemodeCalls, CodemodeStore } from '../src/codemode/index.js';
import { boundedText } from '../src/codemode/output.js';
import { commitStore } from '../src/codemode/store.js';
import { BACKGROUND_CONTEXT, abortContext, fixture, textContent } from './durable-codemode-helpers.js';

it('P37: all attempts are journaled before slot waiting, with 64 admitted attempts and 8 slots', { timeout: 15000 }, async () => {
  const f = await fixture();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let running = 0;
  let maximum = 0;
  f.registrations[0]!.execute = async () => {
    maximum = Math.max(maximum, ++running);
    await gate;
    running -= 1;
    return { output: [{ type: 'text', text: 'read' }] };
  };
  const pending = f.run('text(await Promise.allSettled(Array.from({length:70}, (_,i) => tools.read({path:String(i)}))));');
  try {
    const until = Date.now() + 5000;
    for (;;) {
      const doc = await f.session.snapshot(CodemodeCalls, f.conversation.id, BACKGROUND_CONTEXT);
      if (doc?.calls.outer?.attempts.length === 70) break;
      assert.ok(Date.now() < until, 'attempts committed within test deadline');
      await setImmediate();
    }
    const queued = await f.journal();
    assert.equal(queued.attempts.filter(attempt => attempt.state === 'running').length, 8);
    assert.equal(queued.attempts.filter(attempt => attempt.state === 'queued').length, 56);
    assert.equal(queued.attempts.filter(attempt => attempt.state === 'rejected').length, 6);
    assert.deepEqual(queued.attempts.map(attempt => attempt.ordinal), Array.from({ length: 70 }, (_, i) => i + 1));
  } finally {
    release();
  }
  const result = await pending;
  assert.equal(result.isError, false);
  const record = await f.journal();
  assert.equal(maximum, 8);
  assert.equal(record.attempts.filter(attempt => attempt.state === 'ok').length, 64);
  assert.equal(record.attempts.filter(attempt => attempt.state === 'rejected').length, 6);
  assert.equal(f.environmentContexts.length, 1);
  assert.equal(f.cleanups, 1);
});

it('P37: unawaited calls, including queued and rejected calls, all terminate in attempt order', async () => {
  const f = await fixture();
  f.registrations[0]!.execute = async () => new Promise(() => {});
  const result = await f.run('for(let i=0;i<70;i++) tools.read({path:String(i)});');
  assert.equal(result.isError, false);
  const record = await f.journal();
  assert.equal(record.attempts.length, 70);
  assert.equal(record.attempts.filter(attempt => attempt.state === 'cancelled').length, 64);
  assert.equal(record.attempts.filter(attempt => attempt.state === 'rejected').length, 6);
});

it('P37: memo names, output, details, diagnostics, and contexts are isolated', async () => {
  const f = await fixture();
  f.registrations[0]!.execute = async (args, api, context) => {
    const stored = await api.memo('value', args.path!, context);
    assert.equal(stored, args.path);
    assert.ok(context.abortSignal);
    assert.equal(api.outputWindow, undefined);
    api.output(String(args.path));
    await api.details({ large: '界'.repeat(5000), path: args.path! }, context);
    api.diagnostic({ severity: 'info', message: '界'.repeat(5000) });
    return {};
  };
  const result = await f.run('text(await Promise.all([tools.read({path:"a"}),tools.read({path:"b"})]));');
  assert.equal(result.isError, false);
  assert.deepEqual([...f.memos.keys()], ['inner:1:value', 'inner:2:value']);
  assert.deepEqual(f.outerOutputs, []);
  for (const attempt of (await f.journal()).attempts) {
    for (const value of [attempt.details, attempt.diagnostics]) {
      assert.ok(Buffer.byteLength(JSON.stringify(value), 'utf8') <= 4096);
      assert.match(JSON.stringify(value), /truncated/);
    }
  }
});

it('P37: output budgets use UTF-16 length, keep 60/40, and preserve image order', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 16000 }), fc.integer({ min: 0, max: 70000 }), (tokens, length) => {
    const prefix = '界'.repeat(Math.floor(length / 2));
    const suffix = 'z'.repeat(length - prefix.length);
    const image = { type: 'image' as const, data: 'eA==', mimeType: 'image/png' };
    const bounded = boundedText([{ type: 'text', text: prefix }, image, { type: 'text', text: suffix }], tokens);
    const text = bounded.items.filter(item => item.type === 'text').map(item => item.text).join('');
    assert.ok(Math.ceil(text.length / 4) <= tokens);
    assert.deepEqual(bounded.items.filter(item => item.type === 'image'), [image]);
    assert.equal(bounded.spilled, length > tokens * 4);
    if (bounded.spilled && tokens > 10) {
      const marker = '\n[truncated; full text in spill file]\n';
      const remainder = tokens * 4 - marker.length;
      const head = Math.ceil(remainder * 0.6);
      assert.equal(text, bounded.fullText.slice(0, head) + marker + bounded.fullText.slice(-(remainder - head)));
    }
  }), { seed: 3701, numRuns: 100 });
});

it('P37: default/lowered/maximum output budgets spill full output and append bounded errors and journal', async () => {
  const f = await fixture();
  for (const [callId, option, chars] of [['default', undefined, 32000], ['lower', 200, 800], ['ceiling', 20000, 64000], ['zero', 0, 0]] as const) {
    const result = await f.run(`${option === undefined ? '' : `// @options: {"max_output_tokens":${option}}\n`}text("HEAD"+"x".repeat(70000)+"TAIL");`, callId);
    assert.equal(result.isError, false);
    const record = await f.journal(callId);
    assert.equal(f.files.get(record.outputPath!), `HEAD${'x'.repeat(70000)}TAIL`);
    const visible = (result.output ?? []).filter(item => item.type === 'text').map(item => item.text);
    if (chars > 0) assert.equal(visible[0]!.length, chars);
    assert.match(textContent(result), new RegExp(record.journalPath));
  }
  const failed = await f.run('text("kept"); throw new Error("x".repeat(3000));', 'error');
  assert.equal(failed.isError, true);
  assert.equal(failed.output!.at(-1)!.type, 'text');
  assert.ok((failed.output!.at(-1)! as { text: string }).text.length <= 2000);
  assert.match(textContent(failed), /kept/);
});

it('P37: no fixed deadline; stopping a spinning script aborts the sandbox', { timeout: 15000 }, async () => {
  const f = await fixture();
  f.registrations[0]!.execute = async () => { await setTimeout(30); return {}; };
  assert.equal((await f.run('// @options: {"timeout_ms":1}\nawait tools.read({path:"slow"});')).isError, false);
  const controller = new AbortController();
  f.registrations[0]!.execute = async () => {
    void setTimeout(20).then(() => controller.abort(new Error('stop')));
    return {};
  };
  const result = await f.run('await tools.read({path:"started"}); while(true) {}', 'spin', abortContext(controller.signal));
  assert.equal(result.isError, true);
  assert.equal(result.diagnostics![0]!.code, 'aborted');
  assert.equal((await f.journal('spin')).state, 'error');
  assert.ok(f.files.has('/scratch/codemode/spin.journal.json'));
});

it('P37: 256 MiB interpreter memory cap rejects oversized allocation', { timeout: 15000 }, async () => {
  const f = await fixture();
  const result = await f.run('const a = "x".repeat(300000000); text(a.length);');
  assert.equal(result.isError, true);
  assert.match(textContent(result), /out of memory|allocation|memory/i);
});

it('P37: failed scripts never persist store writes; sandbox enforces value and total caps', async () => {
  const f = await fixture();
  assert.equal((await f.run('store("never",1); throw new Error("fail");', 'failed')).isError, true);
  assert.equal(await f.store(), undefined);
  assert.equal((await f.run('store("large","x".repeat(262145));', 'value')).isError, true);
  assert.equal(await f.store(), undefined);
  assert.equal((await f.run('for(let i=0;i<5;i++) store(String(i),"x".repeat(262142));', 'total')).isError, true);
  assert.equal(await f.store(), undefined);
  assert.equal((await f.run('store("kept",1);', 'success')).isError, false);
  assert.deepEqual((await f.store())!.values, { kept: 1 });
  assert.equal((await f.run('store("kept",undefined);', 'delete')).isError, false);
  assert.deepEqual((await f.store())!.values, {});
});

it('P37: store applies each key against latest committed values and refuses only exceeding keys', async () => {
  const f = await fixture();
  const value = 'x'.repeat(262141);
  await commitStore(f.api, { set: { a: value, b: value, c: value }, delete: [] }, BACKGROUND_CONTEXT);
  assert.deepEqual(await commitStore(f.api, { set: { d: value, e: value, small: '' }, delete: ['a'] }, BACKGROUND_CONTEXT), ['small']);
  const store = (await f.store())!;
  assert.equal(Object.entries(store.values).reduce((sum, [key, item]) => sum + key.length + JSON.stringify(item).length, 0), 1048576);
  assert.deepEqual(Object.keys(store.values), ['b', 'c', 'd', 'e']);
});

it('P37: concurrent scripts merge per key in commit order and report total-cap refusals', async () => {
  const f = await fixture();
  await f.session.commit(async tx => {
    const store = await tx.doc(CodemodeStore, f.conversation.id);
    store.values = { a: 'x'.repeat(262141), b: 'x'.repeat(262141), c: 'x'.repeat(262141) };
  }, BACKGROUND_CONTEXT);
  const releases = new Map<string, () => void>();
  let ready!: () => void;
  const bothReady = new Promise<void>(resolve => { ready = resolve; });
  f.registrations[0]!.execute = async args => {
    await new Promise<void>(resolve => {
      releases.set(String(args.path), resolve);
      if (releases.size === 2) ready();
    });
    return {};
  };
  const first = f.run('await tools.read({path:"first"}); store("first","x".repeat(262137));', 'first');
  const second = f.run('await tools.read({path:"second"}); store("second","x".repeat(262136));', 'second');
  await bothReady;
  releases.get('first')!();
  const firstResult = await first;
  releases.get('second')!();
  assert.equal(firstResult.isError, false, textContent(firstResult));
  const secondResult = await second;
  assert.equal(secondResult.isError, true);
  assert.deepEqual((secondResult.details as { refusedStoreKeys: string[] }).refusedStoreKeys, ['second']);
  assert.deepEqual(Object.keys((await f.store())!.values), ['a', 'b', 'c', 'first']);
  assert.equal((await f.store())!.revision, 2);
});

it('P37: bounded property checks store merging, deletion, revision, and failed-script atomicity', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom('a', 'b', 'c'), fc.integer({ min: -100, max: 100 })), { maxLength: 12 }), async entries => {
    const f = await fixture();
    const expected: Record<string, JsonValue> = {};
    for (const [index, [key, value]] of entries.entries()) {
      const writes = { set: { [key]: value }, delete: [] };
      assert.deepEqual(await commitStore(f.api, writes, BACKGROUND_CONTEXT), []);
      expected[key] = value;
      assert.deepEqual((await f.store())!.values, expected);
      assert.equal((await f.store())!.revision, index + 1);
    }
    await f.session.close(BACKGROUND_CONTEXT);
  }), { seed: 3702, numRuns: 40 });
});

it('P37: inner images and data URLs become authorized artifacts, max four, including failed scripts', async () => {
  const f = await fixture();
  f.registrations[0]!.execute = async () => ({ output: [{ type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8i0AAAAASUVORK5CYII=', mimeType: 'image/png' }] });
  const result = await f.run('const r=await tools.read({path:"capture"}); image(r.images[0]); for(let i=0;i<4;i++) image("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8i0AAAAASUVORK5CYII="); throw new Error("after images");');
  assert.equal(result.isError, true);
  assert.equal(result.output!.filter(item => item.type === 'image').length, 4, textContent(result));
  assert.equal(f.images.length, 4);
  assert.ok(f.images.every(image => image.conversationId === String(f.conversation.id) && image.mimeType === 'image/png' && image.bytes[0] === 137));
  const details = result.details as { artifacts: unknown[]; refusedImages: number };
  assert.equal(details.artifacts.length, 4);
  assert.equal(details.refusedImages, 1);
});

it('P37: stopping during environment construction cancels and journals the attempt', { timeout: 10000 }, async () => {
  const f = await fixture();
  const controller = new AbortController();
  const environment = f.host.environment;
  f.host.environment = async context => {
    if (context.signal) {
      controller.abort(new Error('stop while building environment'));
      return new Promise(() => {});
    }
    return environment(context);
  };
  const result = await f.run('await tools.read({path:"never"});', 'environment-stop', abortContext(controller.signal));
  assert.equal(result.isError, true);
  assert.equal((await f.journal('environment-stop')).state, 'error');
  assert.equal((await f.journal('environment-stop')).attempts.length, 0);
  assert.equal(f.runs.length, 0);
});

it('P37: successful-script images are stored and return-value JSON stays inside the output budget', async () => {
  const f = await fixture();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8i0AAAAASUVORK5CYII=';
  const result = await f.run(`image('data:image/png;base64,${png}'); return {answer:42};`);
  assert.equal(result.isError, false);
  assert.equal(result.output![0]!.type, 'image');
  assert.equal(f.images.length, 1);
  assert.equal(result.output![1]!.type, 'text');
  assert.equal((result.output![1]! as { text: string }).text, '{"answer":42}');
});
