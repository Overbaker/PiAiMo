// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, type HostApi } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';
export function localAgentTools(host:HostApi):ToolRegistration[]{
  const id=Type.String({minLength:1,maxLength:200});
  return [defineTool({name:'aimo_local_agent',description:'Run one of Pi\'s own tools on the user\'s computer, inside the Connector workspace this run authorized, and return its result. operation.kind is a kind listed for this run; operation.arguments are that Pi tool\'s parameters, paths relative to the workspace: read {path, offset?, limit?}; write {path, content}; edit {path, edits:[{oldText, newText}]}; bash or powershell {command, timeout? seconds, default 600}; grep {pattern, path?, glob?, ignoreCase?, literal?, context?, limit?}; find {pattern, path?, limit?}; ls {path?, limit?}. Independent calls may be issued together and run in parallel; writes to the same file apply in call order. start returns the finished job with its result; phase running means it is still going: call result to keep waiting, status to look, or cancel. The cloud bash/read/write tools act on the cloud sandbox, not on this workspace. Local success is not design verification.',replay:'safe',parameters:Type.Object({action:Type.Union(['start','status','cancel','result'].map(v=>Type.Literal(v))),jobId:Type.Optional(id),operation:Type.Optional(Type.Object({kind:Type.String({minLength:1,maxLength:32,description:'One operation kind listed for this run; the Connector refuses any other.'}),arguments:Type.Record(Type.String(),Type.Unknown()),serverId:Type.Optional(id)},{additionalProperties:false}))},{additionalProperties:false}),async execute(args,api,context){
    const bound=await hostContext(api,context);if(!bound.ok)return toolResult(bound);
    if(!host.localAgents)return toolResult({ok:false,error:{code:'local_agent_unavailable',message:'Local agent runtime is not installed.'}});
    return toolResult(await host.localAgents.action(bound.value,{taskId:String(api.taskId),callId:api.callId},args));
  }}),defineTool({name:'aimo_mcp',description:'Discover authorized cloud/Connector MCP tools or call an enabled cloud or Connector tool selected for this run. Local calls return a journaled operation; query its jobId for the result. Never treat MCP success as constraint evidence.',replay:'safe',parameters:Type.Object({action:Type.Union([Type.Literal('list'),Type.Literal('call')]),serverId:Type.Optional(id),toolName:Type.Optional(id),arguments:Type.Optional(Type.Record(Type.String(),Type.Unknown()))},{additionalProperties:false}),async execute(args,api,context){
    const bound=await hostContext(api,context);if(!bound.ok)return toolResult(bound);
    if(!host.localAgents)return toolResult({ok:false,error:{code:'mcp_unavailable',message:'Scoped MCP runtime is not installed.'}});
    return toolResult(await host.localAgents.mcp(bound.value,{taskId:String(api.taskId),callId:api.callId},args));
  }})];
}
