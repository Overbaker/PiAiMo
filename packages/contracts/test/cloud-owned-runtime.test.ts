// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertContract} from '../src/validate.js';
const scope={principalId:'p',projectId:'project',conversationId:'conversation',parentRunId:'run',durableTaskId:'task',durableCallId:'call',deviceId:'device',workspaceId:'workspace',grantRevision:1,readOnly:false,workingSetRevision:1,targets:[],mcpServerIds:[],runtimeVersion:'1.3.0',deadlineUtc:'2026-10-21T12:00:00Z'};
const start={jobId:'job',requestId:'request',operation:{kind:'read',arguments:{path:'README.md'}},scope};
test('local tool admission requires cloud Durable identity and cannot carry a model conversation',()=>{
 assert.doesNotThrow(()=>assertContract('LocalAgentStart',start));
 for(const name of ['durableTaskId','durableCallId'])assert.throws(()=>assertContract('LocalAgentStart',{...start,scope:{...scope,[name]:undefined}}));
 for(const value of [{...start,intent:'autonomously solve this'},{...start,prompt:'continue'}, {...start,messages:[{role:'user',content:'hi'}]},{...start,scope:{...scope,model:{provider:'any',modelId:'any'}}}])assert.throws(()=>assertContract('LocalAgentStart',value));
 assert.throws(()=>assertContract('LocalAgentAction',{requestId:'r',action:'start',intent:'autonomous work'}));
 assert.throws(()=>assertContract('LocalAgentAction',{requestId:'r',action:'steer',jobId:'j',text:'another prompt'}));
});
test('old callback message families and runtime images cannot negotiate as tool execution',()=>{
 const base={schemaVersion:'aimo/v1',commandId:'c',connectionEpoch:'e',sentAt:'2026-10-21T10:00:00Z'};
 assert.doesNotThrow(()=>assertContract('DeviceEnvelope',{...base,kind:'local.agent.command',payload:{requestId:'r',projectId:'project',action:'start',job:start}}));
 for(const kind of ['local.agent.callback','local.agent.callback_result'])assert.throws(()=>assertContract('DeviceEnvelope',{...base,kind,payload:{jobId:'job',callId:'call',kind:'model',payload:{messages:[]}}}));
 assert.doesNotThrow(()=>assertContract('LocalAgentRuntime',{available:true,protocolVersion:2,mode:'tool-executor',sandbox:'docker'}));
 assert.throws(()=>assertContract('LocalAgentRuntime',{available:true,protocolVersion:1,sandbox:'docker'}));
});
test('MCP execution needs an explicit registered identity and cannot forward a provider action',()=>{
 assert.doesNotThrow(()=>assertContract('LocalToolOperation',{kind:'mcp_call',serverId:'connector:device:id',arguments:{toolName:'echo',arguments:{value:1}}}));
 assert.throws(()=>assertContract('LocalToolOperation',{kind:'mcp_call',arguments:{toolName:'echo'}}));
 assert.throws(()=>assertContract('LocalToolOperation',{kind:'model',arguments:{prompt:'hi'}}));
});

test('exploration operations and advertised capabilities validate across the wire', () => {
 for (const kind of ['grep', 'find', 'ls']) {
  assert.doesNotThrow(() => assertContract('LocalAgentStart', { ...start, operation: { kind, arguments: {} }, scope: { ...scope, readOnly: true } }));
  assert.doesNotThrow(() => assertContract('LocalAgentRuntime', { available: true, protocolVersion: 2, mode: 'tool-executor', sandbox: 'srt-windows', operations: ['read', kind] }));
 }
});
