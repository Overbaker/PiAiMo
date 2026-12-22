// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { inferRequirements, namedScopeAuthorized, equivalentScope, isContinuation, rhinoModelingInstruction, chainInstructionAuthorized } from '../src/task-intent.js';
import { bindRhinoOutput } from '../src/working-set.js';
import type { ConversationWorkingSet, TargetAddress, DiscoveredTarget, DiscoveryResult } from '@aimo/contracts';
const host = '11111111-1111-4111-8111-111111111111';
const gh: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222' };
const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '33333333-3333-4333-8333-333333333333' };
const set: ConversationWorkingSet = { conversationId: 'conversation', revision: 0, routingMode: 'auto', entries: [], updatedAt: new Date().toISOString() };
const discovered = (target: TargetAddress): DiscoveredTarget => ({ target, displayName: '立面.gh', availability: 'Ready', observation: { state: 'available', observedAt: set.updatedAt } });
test('whole named instructions authorize one observed role but never ambiguous or negated scope', () => {
  const change = { expectedRevision: 0, routingMode: 'auto' as const, entries: [{ entryId: 'gh', target: gh, label: '立面.gh', role: 'edit' as const, provenance: 'user' as const }], reason: '用户点名' };
  assert.equal(namedScopeAuthorized(set, change, '请修改立面.gh', [discovered(gh)]), true);
  assert.equal(namedScopeAuthorized(set, change, '不要修改立面.gh', [discovered(gh)]), false);
  assert.equal(namedScopeAuthorized(set, change, '修改立面.gh，然后修改另一个文件', [discovered(gh)]), false);
  assert.equal(namedScopeAuthorized(set, change, '修改立面.gh', [discovered(gh), discovered({ ...gh, documentId: rhino.documentId })]), false);
  assert.equal(namedScopeAuthorized({ ...set, routingMode: 'fixed' }, change, '修改立面.gh', [discovered(gh)]), false);
  assert.equal(namedScopeAuthorized(set, { ...change, deliveryMode: 'rhino_geometry' }, '修改立面.gh', [discovered(gh)]), false);
  assert.equal(equivalentScope({ ...set, entries: change.entries }, { ...change, entries: change.entries.map(entry => ({ ...entry, entryId: 'another-label-id', label: 'same file' })) }), true);
  assert.equal(equivalentScope({ ...set, entries: change.entries }, { ...change, entries: change.entries.map(entry => ({ ...entry, role: 'read' })) }), false);
});
test('new-document intent and GH construction retain delivery requirements without interpreting discussion as execution', () => {
  assert.deepEqual(inferRequirements('新建一个rhino和gh，再试一次')?.newDocuments, ['Rhino', 'Grasshopper']);
  assert.equal(inferRequirements('尝试用gh复刻这个建筑的立面')?.ghParametric, true);
  assert.equal(inferRequirements('只讨论用gh复刻立面的方案'), undefined);
  assert.equal(inferRequirements('不要用gh复刻'), undefined);
  assert.equal(inferRequirements('新建Rhino文件，不要真的操作'), undefined);
  assert.deepEqual(inferRequirements('create a new Rhino document')?.newDocuments, ['Rhino']);
});
test('GH association never grants Bake permission and an explicit output is fixed into the target', () => {
  const discovery = { targets: { targets: [discovered(gh), discovered(rhino)], relationships: [{ hostInstanceId: host, ghDocumentId: gh.documentId, rhinoDocumentId: rhino.documentId, source: 'native', observedAt: set.updatedAt }] } } as DiscoveryResult;
  const code = { kind: 'code' as const, lane: 'GhCode' as const, codeArtifactRef: { artifactId: 'code', version: 1 } };
  const entries = [{ entryId: 'gh', target: gh, role: 'edit' as const, label: 'GH', provenance: 'user' as const }, { entryId: 'rhino', target: rhino, role: 'read' as const, label: 'Rhino', provenance: 'user' as const }];
  assert.throws(() => bindRhinoOutput({ ...set, entries }, gh, code, discovery), /Bake permission/);
  assert.throws(() => bindRhinoOutput({ ...set, entries }, gh, { kind: 'operation', name: 'gh_run_solution', version: '1.0.0', parameters: {} }, discovery), /Bake permission/);
  const bound = bindRhinoOutput({ ...set, entries: [entries[0]!, { ...entries[1]!, role: 'output' }] }, gh, code, discovery);
  assert.equal(bound.kind === 'host_selector' && bound.targetKind === 'Grasshopper' && bound.rhinoDocumentId, rhino.documentId);
  assert.equal('rhinoDocumentId' in gh, false);
});

test('named facade transfer authorizes only its document and current reference input',()=>{
 const observed={...discovered(rhino),displayName:'11111.3dm'};
 const ref={artifactId:'reference',version:1};
 const change={expectedRevision:0,routingMode:'fixed' as const,deliveryMode:'rhino_geometry' as const,entries:[{entryId:'model',target:rhino,role:'edit' as const,label:'model',provenance:'user' as const},{entryId:'image',artifactRef:ref,role:'reference' as const,label:'image',provenance:'user' as const}],reason:'立面迁移'};
 assert.equal(namedScopeAuthorized(set,change,'把11111.3dm 右边的立面细节，应用到左边',[observed],[ref]),true);
 for(const intent of ['不要把11111.3dm右边细节应用到左边','是否把11111.3dm右边细节应用到左边？','解释“把11111.3dm右边细节应用到左边”','用GH把11111.3dm右边细节应用到左边'])assert.equal(namedScopeAuthorized(set,change,intent,[observed],[ref]),false,intent);
 assert.equal(namedScopeAuthorized(set,change,'把11111.3dm右边细节应用到左边',[observed]),false,'foreign reference');
 assert.equal(namedScopeAuthorized(set,change,'把11111.3dm右边细节应用到左边',[observed,{...observed,target:{...rhino,documentId:'other'}}],[ref]),false,'same-name ambiguity');
 assert.equal(namedScopeAuthorized({...set,deliveryMode:'gh_parametric'},change,'把11111.3dm右边细节应用到左边',[observed],[ref]),false,'explicit GH delivery');
});

test('a short readiness report before a continue command continues the chain; new work or questions do not', () => {
  for (const text of ['继续', '已经打开rhino 8，继续', 'Rhino 已打开, 继续。', '好了，继续', '打开了，继续试一次', 'Rhino is open, continue']) assert.equal(isContinuation(text), true, text);
  for (const text of ['画个方块，继续', '已经打开rhino，新建一个文件', '已打开？继续', '改用gh，继续', '已打开并新建文件，继续', '打开 rhino 继续', '已打开，继续画一个新的',
    '还没打开，继续', 'not ready, continue', '打开另一个模型，继续', 'is Rhino open, continue', '没连上，继续', '先打开gh，继续']) assert.equal(isContinuation(text), false, text);
});

test('the chain instruction authorizes only its single observed Rhino document and chain references', () => {
  const root = '在rhino 中尝试建模，你可以用tripo3d先生成一个尺度类似的底模用于参考，要求内部结构也要分图层还原. 不要使用gh';
  assert.equal(rhinoModelingInstruction(root), true);
  for (const text of ['可以在rhino中建模吗？', '不要在rhino中建模', '新建rhino文件，在rhino中建模', '用gh来建模', '解释一下如何在rhino中建模',
    '在Rhino中建模吗', '先不要操作，在Rhino中建模只是示例', 'model a house in Rhino but do not modify anything', '在Rhino中建模，使用GH来建模',
    '比如在rhino中建模', '他说“在rhino中建模”', 'model it in Rhino without modifying the document']) assert.equal(rhinoModelingInstruction(text), false, text);
  assert.equal(rhinoModelingInstruction('在rhino中建模，不要使用gh'), true, 'a negated GH mention is not a GH requirement');
  const image = { artifactId: '44444444-4444-4444-8444-444444444444', version: 1 };
  const doc = (target: TargetAddress): DiscoveredTarget => ({ target, displayName: 'Rhino document', availability: 'Ready', observation: { state: 'available', observedAt: set.updatedAt } });
  const edit = { entryId: 'rhino', target: rhino, label: 'Rhino document', role: 'edit' as const, provenance: 'model' as const };
  const reference = { entryId: 'image', artifactRef: image, label: 'image', role: 'reference' as const, provenance: 'model' as const };
  const change = { expectedRevision: 0, routingMode: 'auto' as const, entries: [edit, reference], reason: 'continue modeling' };
  const intents = [root, '继续', '已经打开rhino 8，继续'];
  assert.equal(chainInstructionAuthorized(set, change, intents, [doc(rhino)], [image]), true);
  assert.equal(chainInstructionAuthorized(set, change, ['继续', '已经打开rhino 8，继续'], [doc(rhino)], [image]), false, 'no instruction');
  assert.equal(chainInstructionAuthorized(set, change, intents, [doc(rhino), doc({ ...rhino, documentId: gh.documentId })], [image]), false, 'two Rhino documents');
  assert.equal(chainInstructionAuthorized(set, change, intents, [doc(rhino)], []), false, 'reference outside the chain inputs');
  assert.equal(chainInstructionAuthorized(set, { ...change, entries: [{ ...edit, role: 'output' as const }] }, intents, [doc(rhino)], [image]), false, 'another role');
  assert.equal(chainInstructionAuthorized(set, { ...change, deliveryMode: 'rhino_geometry' }, intents, [doc(rhino)], [image]), false, 'changed delivery medium');
  assert.equal(chainInstructionAuthorized(set, change, [...intents, '用gh来建模'], [doc(rhino)], [image]), false, 'GH requirement in the chain');
  assert.equal(chainInstructionAuthorized({ ...set, entries: [reference] }, { ...change, entries: [edit] }, intents, [doc(rhino)], [image]), false, 'removes a confirmed entry');
  assert.equal(chainInstructionAuthorized(set, change, [...intents, '在Rhino中建模，使用GH来建模'], [doc(rhino)], [image]), false, 'GH mention in a later clause');
  const other = { entryId: 'other', target: { ...rhino, documentId: gh.documentId }, label: 'Other', role: 'edit' as const, provenance: 'user' as const };
  assert.equal(chainInstructionAuthorized({ ...set, entries: [other] }, { ...change, entries: [other, edit, reference] }, intents, [doc(rhino)], [image]), false, 'a second edit target is never accumulated');
  assert.equal(chainInstructionAuthorized({ ...set, entries: [{ ...other, role: 'read' as const }] }, { ...change, entries: [{ ...other, role: 'read' as const }, edit, reference] }, intents, [doc(rhino)], [image]), true, 'a read-only entry does not block the single edit target');
});

test('declining Grasshopper does not cancel a new Rhino document; other negations still cancel everything', () => {
  const rhino = (intent: string) => inferRequirements(intent)?.newDocuments ?? [];
  assert.deepEqual(rhino('在rhino 中尝试建模，要求内部结构也要分图层还原. 不要使用gh，请新建一个 Rhino 文档来建模'), ['Rhino'], 'run 252ba7f9: "不要使用gh" no longer cancels the creation');
  assert.deepEqual(rhino('新建一个 Rhino 文档，不要使用gh'), ['Rhino']);
  for (const text of ['新建 Rhino 文件，don\'t use GH。', '不要使用gh！新建 Rhino 文件', 'Don\'t use GH. Create a new Rhino file.']) assert.deepEqual(rhino(text), ['Rhino'], text);
  assert.deepEqual(rhino('不要新建 Rhino 文档，在当前文档中建模'), [], 'the negated creation clause itself stays cancelled');
  for (const text of ['别用gh新建GH文件', '不要使用gh新建 Rhino 文件', '不要使用gh来新建 Rhino 文件', '不要新建文档。比如，新建 Rhino 文档用于建模', '不要新建文档。提示文字是『操作成功，创建 Rhino 文档，然后继续』', '新建Rhino文件，不新建了', 'Create a new Rhino file, but do not actually create it.'])
    assert.deepEqual(rhino(text), [], text);
  assert.deepEqual(rhino('请新建一个 Rhino 文档，不要修改当前已打开的文档'), ['Rhino']);
  assert.deepEqual(rhino('先别新建 Rhino 文档，我们讨论一下'), [], 'discussion still cancels the whole request');
  assert.deepEqual(rhino('可以新建一个 Rhino 文档吗？'), []);
  assert.equal(inferRequirements('新建一个 Rhino 文档，但不要执行'), undefined, 'a no-execution instruction still cancels everything');
});
