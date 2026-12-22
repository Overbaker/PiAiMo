// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeHost, openCore } from './helpers.js';

test('actual Durable tools bind local worker and MCP to committed identity and stable call identity',async()=>{
  const host=fakeHost(),calls:unknown[]=[];
  host.localAgents={async action(context,identity,input){calls.push({context,identity,input});return {ok:true,value:{jobId:'local-job',phase:'accepted'}};},async mcp(context,identity,input){calls.push({context,identity,input});return {ok:true,value:{servers:[]}};}};
  const runtime=await openCore(host);
  try{await runtime.call('aimo_local_agent',{action:'start',operation:{kind:'read',arguments:{path:'README.md'}}});await runtime.call('aimo_mcp',{action:'list'});assert.equal(calls.length,2);for(const value of calls){const call=value as {identity:{taskId:string;callId:string};context:{principalId:string}};assert.ok(call.identity.taskId);assert.ok(call.identity.callId);assert.ok(call.context.principalId);}}
  finally{await runtime.close();}
});
test('legacy HostApi lacking worker service returns an explicit unavailable tool result',async()=>{
  const runtime=await openCore(fakeHost());try{const result=await runtime.call('aimo_local_agent',{action:'status',jobId:'missing'});assert.match(JSON.stringify(result),/local_agent_unavailable/);}finally{await runtime.close();}
});

test('aimo_local_agent parameters stay within the LocalAgentAction contract, so no accepted call is refused as invalid', async () => {
  const { readFileSync } = await import('node:fs');
  const { localAgentTools } = await import('../src/tools/local-agent.js');
  const schema = JSON.parse(readFileSync(new URL('../../contracts/protocol/schema.json', import.meta.url), 'utf8'));
  const contract = Object.keys(schema.$defs.LocalAgentAction.properties);
  const tool = localAgentTools({} as never).find(value => value.name === 'aimo_local_agent') as unknown as { parameters: { properties: Record<string, unknown> } };
  for (const name of Object.keys(tool.parameters.properties)) assert.ok(contract.includes(name), `${name} is not part of LocalAgentAction`);
});
