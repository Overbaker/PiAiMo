// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as files } from 'node:fs';
import { join } from 'node:path';
import { cloudConversationEnvironment } from '../src/durable/environment.js';
import { SessionHostAuthority } from '../src/host/authorization.js';
import { fixture } from './durable-conversations-fixture.js';

for (const change of ['revoke', 'scope', 'none'] as const) test(`skill bundle publication rechecks ${change} after the marker access await`, async () => {
  const f = await fixture();
  const access = files.access;
  let resume!: () => void;
  try {
    const conversation = f.legacy({ title: 'Bundle race', runtime: 'legacy-0.85' });
    const context = f.http.durable.authorize(f.actor, conversation.conversationId);
    const authority = new SessionHostAuthority(f.service, f.service.auth, () => f.actor, () => f.project.projectId);
    const snapshot = { pages: async () => ({ ok: true, value: [] }) };
    let opened = 0;
    const runner = { open: async () => { opened++; return {}; } };
    const factory = cloudConversationEnvironment(f.service, f.directory, authority, snapshot as never, runner as never, async () => ({ snapshotId: 'snapshot', formalSpecs: false, pages: [] }));
    let entered!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const directory = join(f.directory, 'durable-skills', f.service.bundle.manifest.contentHash.replace(/^sha256:/, ''), 'design');
    const marker = join(directory, '.bundle-ready');
    files.access = async (path, mode) => {
      if (path !== marker) return access(path, mode);
      let failure: unknown;
      try { await access(path, mode); } catch (error) { failure = error; }
      entered(); await paused;
      if (failure) throw failure;
    };
    const pending = factory(context);
    const settled = pending.then(value => ({ value }), error => ({ error }));
    await Promise.race([reached, settled.then(() => { throw new Error('Did not reach bundle marker access'); })]);
    const key = 'owner:' + f.project.projectId;
    const membership = f.service.store.get('membership', key)!;
    if (change === 'revoke') f.service.store.delete('membership', key);
    if (change === 'scope') f.service.updateWorkingSet(f.actor, conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [] });
    resume();
    const result = await settled;
    files.access = access;
    if (change === 'none') {
      assert.ok('value' in result); assert.equal(opened, 1);
      assert.equal(await files.readFile(marker, 'utf8'), f.service.bundle.manifest.contentHash);
    } else {
      assert.ok('error' in result); assert.equal(opened, 0);
      await assert.rejects(files.access(directory), { code: 'ENOENT' });
      if (change === 'revoke') f.service.store.put('membership', key, membership);
      await factory(context);
      assert.equal(opened, 1);
      assert.equal(await files.readFile(marker, 'utf8'), f.service.bundle.manifest.contentHash);
    }
    for (const [name, content] of Object.entries(f.service.bundle.contents).filter(([name]) => !/openspec/i.test(name))) {
      assert.equal(await files.readFile(join(directory, name), 'utf8'), content);
    }
  } finally { files.access = access; resume?.(); await f.close(); }
});
