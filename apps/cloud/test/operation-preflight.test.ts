// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { OperationCapability } from '@aimo/contracts';
import { operationPreflight } from '../src/operation-preflight.js';
const capability={source:'host',scope:'RhinoDocument'} as OperationCapability;
test('known macro parameter errors are identified without native execution',()=>{
  const check=(Macro:string)=>operationPreflight({kind:'operation',name:'run_command',version:'1.0.0',parameters:{Macro}},capability);
  assert.match(check('')!,/empty/);assert.match(check('_Zoom _Extents')!,/shape check/);assert.match(check('! AiMo')!,/internal/);
  assert.equal(check('  ! _Zoom _Extents'),undefined);assert.equal(check('-_Zoom _Extents'),undefined);
});
test('preflight does not invent constraints for another source or version',()=>{
  const call={kind:'operation' as const,name:'run_command',version:'2.0.0',parameters:{Macro:'_Zoom'}};
  assert.equal(operationPreflight(call,capability),undefined);assert.equal(operationPreflight({...call,version:'1.0.0'},{...capability,source:'router'}),undefined);
});
