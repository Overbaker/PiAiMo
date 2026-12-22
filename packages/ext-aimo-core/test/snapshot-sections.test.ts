// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CodingTools } from '@earendil-works/pi-durable/tools';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { conversationSnapshotPage } from '@aimo/host-api';
import { createAimoCore, aimoDocuments, IdentityDoc, PromptContextDoc, ScopeDoc, renderCoreSections, sectionBudgets, type CorePromptDocuments } from '../src/index.js';
import { ctx, fakeHost, identity, openCore } from './helpers.js';

function documents(): CorePromptDocuments {
  return {
    identity: { ...identity }, context: PromptContextDoc.definition.initial(),
    snapshot: { ...aimoDocuments['aimo.snapshot'].definition.initial(), snapshotId: 'snapshot', completeness: 'complete' },
    createdTargets: { targets: [] }, scope: { revision: 0, entries: [] }, unresolved: { executions: [] },
  };
}

it('P04: generated oversized documents render identical bounded bytes and lossless page rows', () => {
  fc.assert(fc.property(
    fc.integer({ min: 1, max: 120 }), fc.integer({ min: 1, max: 900 }),
    fc.array(fc.constantFrom('a', '界', '😀', '\n', '"'), { minLength: 1, maxLength: 20 }),
    (count, repeat, characters) => {
      const input = documents();
      const text = characters.join('').repeat(repeat);
      input.identity.projectId = text;
      input.context.workspace.projectName = text;
      input.context.snapshotId = 'snapshot';
      input.context.pageRoot = '/aimo/host/snapshot';
      input.context.targets = Array.from({ length: count }, (_, index) => ({
        targetRef: `target-${index}`, incarnation: `incarnation-${index}`, generation: index,
        deviceId: `device-${index % 3}`, host: 'Rhino', documentId: `document-${index}`, displayName: text, profileKey: 'profile',
      }));
      input.scope.entries = [{ targetRef: 'target-0', role: 'editable' }];
      input.context.skillBundle = {
        bundleHash: 'b'.repeat(64),
        skills: Array.from({ length: count }, (_, index) => ({ name: `skill-${index}`, description: text, path: `/aimo/skills/${'b'.repeat(64)}/skill-${index}/SKILL.md` })),
      };
      input.unresolved.executions = input.context.targets.map(target => ({ executionId: text + target.targetRef, conversationId: 'other', targetRef: target.targetRef, outcome: 'unknown' }));
      const first = renderCoreSections(input);
      assert.deepEqual(renderCoreSections(structuredClone(input)), first);
      assert.deepEqual(renderCoreSections(input), first);
      assert.deepEqual(first.map(section => section.key), Object.keys(sectionBudgets));
      for (const section of first) {
        assert.ok(Buffer.byteLength(section.body) <= sectionBudgets[section.key], section.key);
        assert.match(section.body, /completeness: (complete|partial); included: \d+; omitted: \d+; page: \/aimo\/(host\/|conversation\/)/);
        assert.ok(section.pages.length > 0);
        const page = section.pages[0]!;
        assert.ok(section.body.includes(page.path));
        if (section.key === 'aimo.host_snapshot') {
          const rows = page.content.trim().split('\n').map(line => JSON.parse(line));
          assert.equal(rows.filter(row => row.targetRef).length, count);
          const { generation: _generation, ...first } = input.context.targets[0]!;
          assert.deepEqual(rows[0], { ...first, availability: 'online' });
          for (const line of section.body.split('\n').filter(line => line.startsWith('{'))) {
            const row = JSON.parse(line);
            if (row.targetRef) {
              assert.equal(row.incarnation, row.targetRef.replace('target', 'incarnation'));
              assert.equal(row.displayName, text);
              assert.ok(!('role' in row) && !('generation' in row));
            }
          }
        }
      }
    },
  ), { seed: 504, numRuns: 60 });
});

it('D5: targets follow device/host/display-name/identifier order whatever the scope; roles render in the scope section', () => {
  const input = documents();
  input.context.snapshotId = 'snapshot';
  const target = { targetRef: 'z', incarnation: 'z-inc', generation: 1, deviceId: 'z', host: 'Rhino', documentId: 'z', displayName: 'Z', profileKey: 'p' };
  input.context.targets = [target, { ...target, targetRef: 'a', deviceId: 'a' }, { ...target, targetRef: 'b', deviceId: 'b' }];
  input.scope.entries = [{ targetRef: 'z', role: 'reference' }];
  input.createdTargets.targets = [{ ...target, generation: 9, executionId: 'exec', receiptId: 'receipt' }];
  const rows = renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot')!.pages[0]!.content.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.targetRef).map(row => row.targetRef), ['a', 'b', 'z']);
  const scope = renderCoreSections(input).find(section => section.key === 'aimo.scope')!;
  assert.deepEqual(JSON.parse(scope.body.split('\n')[0]!), { targetRef: 'z', role: 'reference' });
  // A role change touches the scope section only; the host snapshot section is byte-identical.
  const snapshotBefore = renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot');
  const unresolved = renderCoreSections(input).find(section => section.key === 'aimo.unresolved');
  input.context.pageRoot = '/aimo/host/different';
  input.scope.entries[0]!.role = 'editable';
  assert.deepEqual(renderCoreSections(input).find(section => section.key === 'aimo.unresolved'), unresolved);
  input.context.pageRoot = '/aimo/host/context';
  assert.deepEqual(renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot'), snapshotBefore);
});

it('P04: an identity larger than the snapshot budget is omitted whole and preserved in its page', () => {
  const input = documents();
  input.context.snapshotId = 'snapshot';
  const target = {
    targetRef: 't'.repeat(33 * 1024), incarnation: 'i'.repeat(33 * 1024), generation: 42,
    deviceId: 'device', host: 'Rhino', documentId: 'document', displayName: 'large identity', profileKey: 'profile',
  };
  input.context.targets = [target];
  input.scope.entries = [{ targetRef: target.targetRef, role: 'editable' }];
  const section = renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot')!;
  assert.match(section.body, /targets included: 0; targets omitted: 1/);
  assert.ok(Buffer.byteLength(section.body) <= sectionBudgets['aimo.host_snapshot']);
  const { generation: _generation, ...identity } = target;
  assert.deepEqual(JSON.parse(section.pages[0]!.content.split('\n')[0]!), { ...identity, availability: 'online' });
});

it('P04: Durable sections read committed documents without consulting host services', async () => {
  const runtime = await openCore();
  try {
    const input = documents();
    input.context.snapshotId = 'snapshot';
    await runtime.root.commit(async tx => {
      Object.assign(await tx.doc(IdentityDoc, runtime.root.id), input.identity);
      Object.assign(await tx.doc(PromptContextDoc, runtime.root.id), input.context);
      Object.assign(await tx.doc(aimoDocuments['aimo.snapshot'], runtime.root.id), input.snapshot);
      Object.assign(await tx.doc(ScopeDoc, runtime.root.id), input.scope);
    }, ctx);
    const agent = await runtime.root.agent(ctx);
    const prompt = { conversationId: runtime.root.id, agent, env: undefined, shown: {}, read: runtime.harness };
    const sections = createAimoCore(fakeHost(), { codingTools: CodingTools.tools! }).sections!;
    const bodies = await Promise.all(sections.map(section => section.render(prompt, ctx)));
    assert.deepEqual(bodies, renderCoreSections(input).map(section => `<${section.key}>\n${section.body}\n</${section.key}>`));
    assert.deepEqual(await Promise.all(sections.map(section => section.render(prompt, ctx))), bodies);
  } finally { await runtime.close(); }
});

it('snapshot rows carry no generation, whatever the refreshed or receipt generation', () => {
  const input = documents();
  input.context.snapshotId = 'snapshot';
  const target = { targetRef: 'target', incarnation: 'inc', generation: 7, deviceId: 'device', host: 'Rhino', documentId: 'doc', displayName: 'Doc', profileKey: 'p' };
  input.context.targets = [target];
  input.createdTargets.targets = [{ ...target, generation: 2, executionId: 'exec', receiptId: 'receipt' }];
  const render = () => renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot')!;
  const first = render();
  assert.equal(JSON.parse(first.pages[0]!.content.split('\n')[0]!).targetRef, 'target');
  input.createdTargets.targets = [];
  input.context.targets = [{ ...target, generation: null }];
  assert.deepEqual(render(), first);
  assert.doesNotMatch(render().body, /generation/);
});

it('committed operation index renders every compact field with lossless overflow and completeness markers', async () => {
  const runtime = await openCore();
  try {
    const input = documents();
    input.context.snapshotId = 'snapshot';
    input.context.snapshotPagePaths = ['/aimo/host/snapshot/inventory.json', '/aimo/host/snapshot/catalogs.json'];
    input.context.operationIndex = Array.from({ length: 300 }, (_, index) => ({
      profileKey: 'p', name: `operation-${index}`, version: '1', scope: 'RhinoDocument', lane: 'Rhino', mutability: 'write',
      schemaRef: `/aimo/host/snapshot/catalog-p.json#/catalog/operations/${index}/parameterSchema`,
    }));
    await runtime.root.commit(async tx => {
      Object.assign(await tx.doc(PromptContextDoc, runtime.root.id), input.context);
      Object.assign(await tx.doc(aimoDocuments['aimo.snapshot'], runtime.root.id), input.snapshot);
    }, ctx);
    const agent = await runtime.root.agent(ctx);
    const rendered = await agent.sections.find(section => section.key === 'aimo_host_snapshot')!.render({
      conversationId: runtime.root.id, agent, env: undefined, shown: {}, read: runtime.harness,
    }, ctx);
    assert.ok(Buffer.byteLength(rendered!) <= 32 * 1024);
    // Page references read through the stable current-snapshot mount.
    const current = input.context.operationIndex.map(operation => ({ ...operation, schemaRef: operation.schemaRef.replace('/aimo/host/snapshot/', '/aimo/host/current/') }));
    const first = JSON.parse(rendered!.split('\n')[2]!);
    assert.deepEqual(first, current[0]);
    assert.match(rendered!, /completeness: partial/);
    assert.match(rendered!, /omitted: [1-9]/);
    const section = renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot')!;
    assert.equal(section.pages[0]!.path, '/aimo/conversation/aimo.host_snapshot.jsonl');
    const rows = section.pages[0]!.content.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.filter(row => row.name), current);
    assert.ok(rows.some(row => row.page === '/aimo/host/current/inventory.json'));
  } finally { await runtime.close(); }
});

it('W1/W3: prompt budget and overflow page preserve the shared host-api rows byte for byte', () => {
  const input = documents();
  input.context.snapshotId = input.snapshot.snapshotId;
  input.context.snapshotPagePaths = ['/aimo/host/snapshot/inventory.json', '/aimo/host/snapshot/catalogs.json'];
  input.context.offlineDeviceIds = ['offline'];
  input.snapshot.catalogs = [{ profileKey: 'p', catalogHash: 'hash' }];
  input.context.targets = Array.from({ length: 250 }, (_, index) => ({
    targetRef: `target-${index}`, incarnation: `inc-${index}`, generation: index === 0 ? null : index,
    deviceId: 'device', host: 'Rhino', documentId: `document-${index}`, displayName: '树'.repeat(60), profileKey: 'p',
  }));
  input.scope.entries = [{ targetRef: 'target-249', role: 'output' }];
  const section = renderCoreSections(input).find(section => section.key === 'aimo.host_snapshot')!;
  assert.ok(Buffer.byteLength(section.body) <= sectionBudgets['aimo.host_snapshot']);
  assert.match(section.body, /targets omitted: [1-9]/);
  // Order ignores scope; a truncated in-scope target stays named in aimo.scope and complete in the overflow page.
  assert.equal(JSON.parse(section.body.split('\n')[0]!).targetRef, 'target-0');
  assert.match(renderCoreSections(input).find(section => section.key === 'aimo.scope')!.body, /target-249/);
  assert.deepEqual(section.pages[0], conversationSnapshotPage({ snapshot: input.snapshot, targets: input.context.targets,
    createdTargets: input.createdTargets, scope: input.scope, operationIndex: input.context.operationIndex,
    offlineDeviceIds: input.context.offlineDeviceIds, pagePaths: input.context.snapshotPagePaths }));
  const rows = section.pages[0]!.content.trim().split('\n').map(row => JSON.parse(row));
  assert.ok(!('generation' in rows.find(row => row.targetRef === 'target-0')));
  assert.ok(rows.some(row => row.availability === 'offline'));
  assert.ok(rows.some(row => row.page === '/aimo/conversation/created-targets.json'));
});
