// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/validate.js';
const criterion={criterionId:'far',requirementId:'density',importance:'required',targets:[{projectId:'p',resourceId:'r',version:'1'}],method:{kind:'numeric',metric:'FAR',unit:'dimensionless',comparator:'<=',threshold:3.5,tolerance:0,aggregation:'ratio'},definitionDigest:'sha256:d',source:{path:'openspec/specs/density/spec.md',line:1}};
test('design criterion contract requires unit, known method and explicit target identity',()=>{
 assert.doesNotThrow(()=>assertContract('DesignCriterion',criterion));
 for(const method of [{...criterion.method,unit:undefined},{...criterion.method,kind:'agent-confidence'},{...criterion.method,comparator:'approximately'},{...criterion.method,tolerance:-1}])assert.throws(()=>assertContract('DesignCriterion',{...criterion,method}));
 assert.throws(()=>assertContract('DesignCriterion',{...criterion,targets:[criterion.targets[0],criterion.targets[0]]}));
});
test('verification never accepts a fifth verdict or untyped observed value',()=>{
 const value={criterionId:'far',definitionDigest:'d',dependencyFingerprint:'f',verdict:'unknown',reasonCode:'missing_evidence',evidenceRefs:[],evaluatedAt:'2026-01-01T00:00:00Z',nextAction:'check_condition'};
 assert.doesNotThrow(()=>assertContract('DesignEvaluation',value));
 assert.throws(()=>assertContract('DesignEvaluation',{...value,verdict:'completed'}));
 assert.throws(()=>assertContract('DesignEvaluation',{...value,observed:'3.4'}));
});
