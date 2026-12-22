// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/validate.js';
test('recovery public data is bounded and rejects diagnostics or unknown fields',()=>{
  const value={state:'waiting',cause:'transport',attempt:1,transportAttempts:1,message:'正在恢复'};
  assert.doesNotThrow(()=>assertContract('WorkflowRecovery',value));
  for(const change of [{attempt:9},{transportAttempts:3},{stack:'private stack'},{message:'x'.repeat(241)}])assert.throws(()=>assertContract('WorkflowRecovery',{...value,...change}));
});
test('review requests have bounded user-visible content and cannot grant filesystem authority',()=>{
  assert.doesNotThrow(()=>assertContract('VisualReviewRequest',{action:'declare',title:'模型',criteria:['完整可见'],referenceRefs:[]}));
  for(const value of [{action:'review',thoughts:'hidden'},{action:'declare',criteria:Array(17).fill('x')},{action:'declare',targetRef:'x',path:'D:\\model.gh'}])assert.throws(()=>assertContract('VisualReviewRequest',value));
});
test('older messages remain valid and interrupted text can be explicitly marked',()=>{
  const message={messageId:'old',role:'assistant',text:'original',artifactRefs:[],createdAt:new Date().toISOString()};
  assert.doesNotThrow(()=>assertContract('Message',message));assert.doesNotThrow(()=>assertContract('Message',{...message,incomplete:true}));
});
