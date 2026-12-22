// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';
const plan={schemaVersion:'aimo/task-plan/v1',planId:'plan',runId:'run',revision:1,goal:'整理设计约束',steps:[],updatedAt:'2026-09-08T00:00:00Z'};
test('bounded plan and legacy message contracts',()=>{
  assertContract('TaskPlan',plan);
  const message={messageId:'message',role:'assistant',text:'任务进度',artifactRefs:[],createdAt:plan.updatedAt};
  assertContract('Message',message);assertContract('Message',{...message,taskPlan:plan});
  assert.throws(()=>assertContract('TaskPlan',{...plan,privateData:'secret'}));
  assert.throws(()=>assertContract('TaskPlan',{...plan,goal:'x'.repeat(161)}));
  assert.throws(()=>assertContract('TaskPlan',{...plan,steps:Array(65).fill({})}));
  assert.throws(()=>assertContract('TaskStep',{stepId:'a',title:'test',activity:'',status:'success',proposedStatus:'completed',dependencies:[],artifactRefs:[],messageIds:[],toolCallIds:[]}));
});
test('hierarchical planning fields are additive and bounded',()=>{
  const group={stepId:'group',title:'方案深化',activity:'',kind:'group',proposedStatus:'pending',status:'running',dependencies:[],artifactRefs:[],messageIds:[],toolCallIds:[]};
  const leaf={stepId:'leaf',title:'协调幕墙接口',activity:'核对节点',kind:'execution',parentStepId:'group',checks:['接口无冲突'],deliveries:['协调记录'],proposedStatus:'in_progress',status:'running',dependencies:[],artifactRefs:[],messageIds:[],toolCallIds:[]};
  assertContract('TaskPlan',{...plan,planningBasis:'施工图阶段，重点检查专业协调与交付完整性',steps:[group,leaf]});
  assertContract('TaskPlan',plan);
  assert.throws(()=>assertContract('TaskPlan',{...plan,planningBasis:'x'.repeat(501)}));
  assert.throws(()=>assertContract('TaskStep',{...leaf,checks:Array(5).fill('check')}));
  assert.throws(()=>assertContract('TaskStep',{...leaf,deliveries:['x'.repeat(97)]}));
  assert.throws(()=>assertContract('TaskStep',{...leaf,metadata:{secret:true}}));
});
