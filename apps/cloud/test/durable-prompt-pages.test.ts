// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { buildModels } from '@aimo/durable-host';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LocalDirectoryRunner, durableConversationId } from '@aimo/durable-host';
import { BACKGROUND_CONTEXT, createModels, fauxProvider } from '../../../packages/durable-host/test/pi-support.js';
import { publishedSkillBundle } from '../src/durable/skill-index.js';
import { PromptContextDoc } from '../../../packages/ext-aimo-core/src/documents.js';
import { AiMoSessionService } from '../src/sessions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { startCloudDurable } from '../src/durable/startup.js';

async function fixture() {
  const directory = await mkdtemp(join(import.meta.dirname, '.prompt-pages-'));
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0',
    manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1', experience: false,
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }],
    piFactory: { history: () => [], open: async () => { throw new Error('No legacy calls'); } } });
  const faux = fauxProvider();
  const models = createModels(); models.setProvider(faux.provider);
  const ports = await startCloudDurable({ sessions, dataDirectory: directory, settingsPath, runner: new LocalDirectoryRunner(), fixture: { localRunner: true },
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: faux.getModel().id, thinkingLevel: 'off' }, compaction: { provider: faux.provider.id, id: faux.getModel().id, thinkingLevel: 'off' } } }, { registry: models }),
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'test' },
    load: loadDurableExtension, onError(error) { throw error; } });
  const login = sessions.auth.createSession('owner');
  const actor = sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = sessions.createProject(actor, 'Prompt pages');
  const conversations = new DurableConversations(sessions, ports);
  const conversation = await conversations.create(actor, project.projectId, { title: 'Existing', runtime: 'durable-1' });
  const id = durableConversationId(conversations.durableId(conversation.conversationId));
  const context = conversations.authorize(actor, conversation.conversationId);
  const harness = ports.runtime.harness;
  const root = (await harness.conversation(id, BACKGROUND_CONTEXT))!;
  return { sessions, ports, context, id, harness, root,
    async prepare() {
      const result = await ports.runtime.host.environment(context);
      assert.ok(result.ok); return result.value;
    },
    async section(key: string) {
      const agent = await root.agent(BACKGROUND_CONTEXT);
      return (await agent.sections.find(section => section.key === key)!.render({ conversationId: id, agent, shown: {}, read: harness }, BACKGROUND_CONTEXT))!;
    },
    async close() { await ports.close(); sessions.store.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('existing conversations commit the current bundle before advertising mounted skill paths', async () => {
  const f = await fixture();
  try {
    const before = await f.harness.snapshot(PromptContextDoc, f.id, BACKGROUND_CONTEXT);
    const bundle = structuredClone(f.sessions.bundle);
    bundle.manifest.contentHash = 'sha256:' + 'b'.repeat(64);
    const skill = bundle.manifest.skills.find(skill => !/openspec/i.test(skill.name))!;
    bundle.contents[skill.relativePath] = 'Published bundle B';
    Object.defineProperty(f.sessions, 'bundle', { value: bundle });
    const env = await f.prepare();
    const prompt = (await f.harness.snapshot(PromptContextDoc, f.id, BACKGROUND_CONTEXT))!;
    assert.notEqual(prompt.skillBundle!.bundleHash, before!.skillBundle!.bundleHash);
    assert.equal(prompt.skillBundle!.bundleHash, 'b'.repeat(64));
    const body = await f.section('aimo_skill_index');
    assert.match(body, new RegExp(`/aimo/skills/${'b'.repeat(64)}/`));
    for (const skill of prompt.skillBundle!.skills.filter(skill => !/openspec/i.test(skill.name))) {
      for (const path of [skill.path, ...(skill.resources ?? []).map(resource => resource.path)]) {
        const read = await env.readTextFile(path, BACKGROUND_CONTEXT);
        assert.ok(read.ok, path);
      }
    }
    const read = await env.readTextFile(`/aimo/skills/${'b'.repeat(64)}/${skill.relativePath}`, BACKGROUND_CONTEXT);
    assert.ok(read.ok); assert.equal(read.value, 'Published bundle B');
  } finally { await f.close(); }
});

test('oversized skill and workspace sections have readable full pages in the environment mounts', async () => {
  const f = await fixture();
  try {
    const bundle = structuredClone(f.sessions.bundle);
    bundle.manifest.skills.forEach(skill => { skill.description = 'skill details '.repeat(1000); });
    bundle.manifest.contentHash = 'sha256:' + 'c'.repeat(64);
    Object.defineProperty(f.sessions, 'bundle', { value: bundle });
    await f.harness.commit(async tx => { const prompt = await tx.doc(PromptContextDoc, f.id); prompt.workspace.projectName = 'Workspace '.repeat(2000); prompt.skillBundle = publishedSkillBundle(bundle); }, BACKGROUND_CONTEXT);
    const env = await f.prepare();
    for (const [key, expected] of [['aimo_skill_index', 'skill details '], ['aimo_workspace', 'Workspace ']] as const) {
      const body = await f.section(key);
      assert.match(body, /completeness: partial/);
      const path = /; page: ([^\s;]+)/.exec(body)![1]!;
      const read = await env.readTextFile(path, BACKGROUND_CONTEXT);
      assert.ok(read.ok, path); assert.ok(read.value.includes(expected));
      const rows = read.value.trim().split('\n').map(line => JSON.parse(line));
      if (key === 'aimo_skill_index') for (const row of rows) {
        const skill = await env.readTextFile(row.path, BACKGROUND_CONTEXT); assert.ok(skill.ok, row.path);
      }
    }
  } finally { await f.close(); }
});
