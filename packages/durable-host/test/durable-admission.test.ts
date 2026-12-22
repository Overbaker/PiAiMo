// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { defineDoc } from '@earendil-works/pi-durable';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { ConversationAdmission, ConversationComposition } from '../src/composition/index.js';
import { context, installed, memoryHost } from './composition-helpers.js';
import type { HostSnapshot } from '@aimo/host-api';

const admission = defineDoc({ checkpointWhen: () => false, kind: 'test.admission', version: 1, scope: 'conversation', fork: 'initial',
  initial: () => ({ formalSpecs: false, snapshotId: '', principalId: '' }) });
const snapshot: HostSnapshot = { document: { snapshotId: 'fresh', contentHash: 'sha256:' + 'a'.repeat(64), schemaVersion: 1,
  catalogs: [], completeness: 'complete' }, targets: [], operationIndex: [], pages: [], offlineDeviceIds: [], observedScopeRevision: 0 };

test('P15/P11: admission commits the resolved profile and fresh context before any request, with a passive handoff', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), async (formalSpecs, optional) => {
    const host = await memoryHost([installed('aimo-core', 0), installed('optional', 10)]);
    const composition = new ConversationComposition(host.registry, () => ['aimo-core']);
    const backend = new ConversationAdmission({ harness: host.harness, composition, initialize: input => async (tx, id) => {
      const doc = await tx.doc(admission, id);
      Object.assign(doc, { formalSpecs: input.formalSpecs, snapshotId: input.snapshot.document.snapshotId, principalId: input.context.principalId });
    } });
    try {
      const extensions = optional ? ['aimo-core', 'optional'] : ['aimo-core'];
      const id = await backend.create({ context: { tenant: 'tenant', projectId: 'project', conversationId: 'web', principalId: 'principal' },
        snapshot, projectName: 'Design', formalSpecs, extensions, handoff: 'Frozen handoff text' });
      assert.equal((await host.harness.inspect(context)).scheduling, 'paused');
      assert.deepEqual(await backend.profile(id), { revision: 0, extensions });
      const conversation = await host.harness.conversation(Number(id) as never, context);
      assert.ok(conversation);
      const doc = await host.harness.snapshot(admission, conversation.id, context);
      assert.deepEqual(doc, { formalSpecs, snapshotId: 'fresh', principalId: 'principal' });
      assert.deepEqual((await conversation.context(context)).messages.map(message => message.role), ['user']);
      assert.equal((await conversation.context(context)).messages[0]!.content, 'Frozen handoff text');
      const configured = await backend.configure(id, { expectedRevision: 0, extensions: ['aimo-core'] });
      assert.deepEqual(configured, { revision: 1, extensions: ['aimo-core'] });
      await assert.rejects(backend.configure(id, { expectedRevision: 0, extensions }), /revision conflict/);
      await conversation.configure(host.model, context);
      host.faux.setResponses([fauxAssistantMessage('done')]);
      await (await conversation.submit({ type: 'input', content: 'Continue' }, context)).wait(context);
    } finally { await host.harness.close(context); }
  }), { seed: 1511, numRuns: 12 });
});

test('fork preserves transcript and profile but re-initializes admission state, without replay or scheduling', async () => {
  const host = await memoryHost([installed('aimo-core', 0), installed('optional', 10)]);
  const composition = new ConversationComposition(host.registry, () => ['aimo-core']);
  const backend = new ConversationAdmission({ harness: host.harness, composition, initialize: input => async (tx, id) => {
    Object.assign(await tx.doc(admission, id), { formalSpecs: input.formalSpecs, snapshotId: input.snapshot.document.snapshotId, principalId: input.context.principalId });
  } });
  try {
    const input = { context: { tenant: 'tenant', projectId: 'project', conversationId: 'web', principalId: 'owner' },
      snapshot, projectName: 'Design', formalSpecs: false, extensions: ['aimo-core', 'optional'], handoff: 'Committed source context' };
    const source = await backend.create(input);
    const child = await backend.create({ ...input, handoff: undefined, context: { ...input.context, conversationId: 'child', principalId: 'new-owner' },
      snapshot: { ...snapshot, document: { ...snapshot.document, snapshotId: 'fresh-child' } },
      fork: { durableId: source, extensions: ['aimo-core', 'optional'] } });
    const conversation = await host.harness.conversation(Number(child) as never, context);
    assert.ok(conversation);
    assert.equal((await host.harness.inspect(context)).scheduling, 'paused');
    assert.equal((await host.harness.inspect(context)).tasks.length, 0);
    assert.deepEqual(await backend.profile(child), { revision: 0, extensions: ['aimo-core', 'optional'] });
    assert.deepEqual(await host.harness.snapshot(admission, conversation.id, context), { formalSpecs: false, snapshotId: 'fresh-child', principalId: 'new-owner' });
    assert.equal((await conversation.context(context)).messages[0]!.content, 'Committed source context');
  } finally { await host.harness.close(context); }
});

test('settings startup binds SIGHUP with an injected file and reloads defaults without changing existing selections', async () => {
  const { writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { EventEmitter } = await import('node:events');
  const { startExtensionSettings, ExtensionGateStore } = await import('../src/composition/index.js');
  const { inputs } = await import('./composition-helpers.js');
  const { withDirectory } = await import('./helpers.js');
  await withDirectory(async directory => {
    const core = installed('aimo-core', 0);
    const path = join(directory, 'extensions.json');
    const config = { installed: [{ package: '@aimo/ext-aimo-core', version: core.manifest.version, manifest: core.manifest }], defaultProfile: ['aimo-core'] };
    await writeFile(path, JSON.stringify(config));
    const signals = new EventEmitter();
    const errors: unknown[] = [];
    const opened = await startExtensionSettings({ path, signals, load: () => core, gates: new ExtensionGateStore(join(directory, 'gates')),
      gateInputs: inputs, onReloadError: error => errors.push(error) });
    assert.equal(signals.listenerCount('SIGHUP'), 1);
    signals.emit('SIGHUP');
    assert.deepEqual(await opened.settings.reloadDefaultProfile(), ['aimo-core']);
    assert.deepEqual(errors, []);
    opened.close();
    assert.equal(signals.listenerCount('SIGHUP'), 0);
  });
});
