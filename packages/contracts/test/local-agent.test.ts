// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/validate.js';

test('connector selection needs device, opaque workspace and grant revision; no arbitrary host path',()=>{
 const valid={location:'connector',deviceId:'device',workspaceId:'workspace',grantRevision:1,mcpServerIds:[]};
 assert.doesNotThrow(()=>assertContract('AgentExecutionContext',valid));
 for(const field of ['deviceId','workspaceId','grantRevision'])assert.throws(()=>assertContract('AgentExecutionContext',{...valid,[field]:undefined}));
 assert.throws(()=>assertContract('AgentExecutionContext',{...valid,path:'/etc'}));
 assert.throws(()=>assertContract('AgentExecutionContext',{...valid,grantRevision:0}));
 assert.doesNotThrow(()=>assertContract('AgentExecutionContext',{location:'cloud'}));
});
test('storyboard write requires source digest and rejects arbitrary destination',()=>{
 const body={expectedSourceDigest:'sha256:abc',draft:[{chapterId:'c',caption:'New caption',status:'draft'}]};
 assert.doesNotThrow(()=>assertContract('DesignStoryboardSave',body));
 assert.throws(()=>assertContract('DesignStoryboardSave',{...body,path:'../../secrets'}));
 assert.throws(()=>assertContract('DesignStoryboardSave',{draft:body.draft}));
});
