// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCode, materializeOperation, validateProgram } from '../src/programs.js';
const program = () => validateProgram({ schemaVersion: 'aimo/parameter-program/v1', title: 'Tower', execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: 'template', version: 1 } }, parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 100, step: .5 }, { name: 'floors', label: '层数', type: 'integer', default: 3, minimum: 1, maximum: 20 }], values: { height: 12, floors: 3 }, inputBindings: [] });
test('saved values produce exact C# literals without rewriting unrelated numbers', () => {
  const p = program(); p.values.height = 15.5; p.values.floors = 6;
  assert.equal(materializeCode('var h={{aimo:height}}; int floors={{aimo:floors}}; double fixedValue=12;', p), 'var h=15.5d; int floors=6; double fixedValue=12;');
  for (const height of [0, 101, 12.2, '12', null, Infinity]) assert.throws(() => validateProgram({ ...p, values: { ...p.values, height } }));
  assert.throws(() => validateProgram({ ...p, values: { ...p.values, floors: 1.5 } }));
  assert.throws(() => validateProgram({ ...p, values: { ...p.values, unlisted: 1 } }));
});
test('placeholders in string or comment contexts cannot turn values into executable code', () => {
  const p = validateProgram({ ...program(), parameters: [{ name: 'label', label: '标题', type: 'string', default: 'x' }], values: { label: '"; System.IO.File.Delete("x"); //' } });
  const result = materializeCode('var label = {{aimo:label}};', p);
  assert.equal(result, 'var label = "\\\"; System.IO.File.Delete(\\\"x\\\"); //";');
  for (const template of ['var s="{{aimo:label}}";', 'var s=@"{{aimo:label}}";', 'var s=$"{{aimo:label}}";', 'var s="""{{aimo:label}}""";', '// {{aimo:label}}', '/* {{aimo:label}} */']) assert.throws(() => materializeCode(template, p), /引号或注释/);
  assert.throws(() => materializeCode('var x={{aimo:missing}};', p), /未声明/);
  assert.throws(() => materializeCode('var x=1;', p), /未使用/);
});
test('operation parameter paths are explicit and cannot mutate prototypes or overlap', () => {
  const p = validateProgram({ ...program(), execution: { kind: 'operation', name: 'design', version: '1', baseParameters: { config: { height: 0 }, floors: [1] } }, parameters: [{ ...program().parameters[0], pointer: '/config/height' }, { ...program().parameters[1], pointer: '/floors/0' }] });
  assert.deepEqual(materializeOperation(p), { config: { height: 12 }, floors: [3] });
  assert.deepEqual(p.execution.kind === 'operation' && p.execution.baseParameters, { config: { height: 0 }, floors: [1] });
  assert.throws(() => validateProgram({ ...p, parameters: p.parameters.map(def => ({ ...def, pointer: '/__proto__/polluted' })) }));
  assert.throws(() => validateProgram({ ...p, parameters: p.parameters.map(def => ({ ...def, pointer: '/config/height' })) }), /重叠/);
});
