// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Ajv } from 'ajv';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpClient, StreamableHttpTransport, StdioTransport, type McpTransport } from '@earendil-works/pi-mcp';
import type { ScopedMcpCall, ScopedMcpResult, ScopedMcpServer } from '@aimo/contracts';
import { digest, fail, type Store } from '../store.js';

const argumentValidator = new Ajv({allErrors:true,strict:false,validateFormats:false});

export interface CloudMcpConfig {
  serverId: string; name: string; revision: number; enabled: boolean; projectIds: string[];
  transport: {kind:'http'; url:string; credentialEnv?:string} | {kind:'stdio'; image:string; command:string[]};
}
/** Operator-owned configuration, never loaded from writable project .pi files. */
export class ScopedMcpRuntime {
  constructor(readonly store:Store, readonly dataDirectory:string, readonly configs:()=>CloudMcpConfig[] = () => {
    const path=join(dataDirectory,'mcp-servers.json'); return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):[];
  }, readonly transportFactory?: (config:CloudMcpConfig,projectId:string)=>McpTransport) {}
  private configured(projectId:string, serverId?:string):CloudMcpConfig[] {
    const values=this.configs();
    if(!Array.isArray(values)||values.length>128||values.some(c=>!c||typeof c.serverId!=='string'||!c.serverId.startsWith('cloud:')||typeof c.name!=='string'||!Number.isSafeInteger(c.revision)||c.revision<0||typeof c.enabled!=='boolean'||!Array.isArray(c.projectIds)||c.projectIds.some(id=>typeof id!=='string')||!c.transport||!['http','stdio'].includes(c.transport.kind))||new Set(values.map(c=>c.serverId)).size!==values.length)throw new Error('Invalid operator MCP configuration.');
    return values.filter(value=>value.projectIds?.includes(projectId)&&(!serverId||value.serverId===serverId));
  }
  private async connect(config:CloudMcpConfig,projectId:string):Promise<McpClient>{
    const client=new McpClient({name:'aimo-scoped-mcp',version:'1.0.0',requestTimeoutMs:30_000});
    try {
      if(this.transportFactory){await client.connect(this.transportFactory(config,projectId));}
      else if(config.transport.kind==='http'){
        const url=new URL(config.transport.url);
        if(url.protocol!=='https:'||url.username||url.password)throw new Error('Registered MCP endpoints require HTTPS without URL credentials.');
        const credential=config.transport.credentialEnv?process.env[config.transport.credentialEnv]:undefined;
        if(config.transport.credentialEnv&&!credential)throw new Error('MCP authentication is required.');
        await client.connect(new StreamableHttpTransport({url,headers:credential?{Authorization:'Bearer '+credential}:{},maxMessageBytes:2*1024*1024,
          fetch: (input, init)=>fetch(input,{...init,redirect:'error'})}));
      }else{
        if(!/^[A-Za-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(config.transport.image)||!config.transport.command.length)throw new Error('MCP stdio requires a pinned sandbox image and command.');
        if(!/^[a-zA-Z0-9_-]+$/.test(projectId))throw new Error('Invalid project identity.');
        const path=resolve(this.dataDirectory,'projects',projectId);
        if(/[,:\n\0]/.test(path))throw new Error('Unsupported sandbox project path.');
        await client.connect(new StdioTransport({command:'docker',inheritEnv:false,env:{PATH:'/usr/bin:/bin'},args:['run','--rm','-i','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--user','65534:65534','--pids-limit','128','--memory','512m','--cpus','1','--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--mount',`type=bind,src=${path},dst=/project`,'--workdir','/project',config.transport.image,...config.transport.command],maxMessageBytes:2*1024*1024}));
      }
      return client;
    }catch(error){await client.close().catch(()=>{});throw error;}
  }
  freeze(projectId:string,runId:string,allowed:readonly string[]):void {
    const revisions=Object.fromEntries(this.configured(projectId).filter(c=>allowed.includes(c.serverId)&&c.enabled).map(c=>[c.serverId,digest(c)]));
    const prior=this.store.get<Record<string,string>>('scoped_mcp_scope',runId);
    if(!prior)this.store.put('scoped_mcp_scope',runId,revisions);
  }
  async list(projectId:string, allowed?:readonly string[]):Promise<ScopedMcpServer[]> {
    return Promise.all(this.configured(projectId).filter(config=>!allowed||allowed.includes(config.serverId)).map(async config=>{
      const result:ScopedMcpServer={serverId:config.serverId,name:config.name,revision:config.revision,location:'cloud',enabled:config.enabled,status:config.enabled?'configured':'disabled'};
      if(!config.enabled)return result;
      let client:McpClient|undefined;
      try{client=await this.connect(config,projectId);result.tools=(await client.listTools()).slice(0,1000).map(tool=>({name:tool.name,...(tool.description?{description:tool.description.slice(0,8000)}:{}),inputSchema:JSON.parse(JSON.stringify(tool.inputSchema))}));result.status='connected';}
      catch(error){result.status=/auth|401|403/i.test(String(error))?'needs_auth':'unavailable';result.reason=result.status==='needs_auth'?'MCP authentication is required.':'Registered MCP server is unavailable.';}
      finally{await client?.close().catch(()=>{});}return result;
    }));
  }
  async call(projectId:string,runId:string,allowed:readonly string[],input:ScopedMcpCall,signal?:AbortSignal,stillAuthorized:()=>void=()=>{}):Promise<ScopedMcpResult>{
    stillAuthorized();
    if(!allowed.includes(input.serverId))fail(403,'mcp_scope_forbidden','auth','MCP server was not selected for this run.');
    const config=this.configured(projectId,input.serverId).find(value=>value.enabled);
    if(!config)fail(409,'mcp_server_unavailable','capability','This registered server is unavailable at its authorized execution site.');
    this.freeze(projectId,runId,allowed);
    if(this.store.require<Record<string,string>>('scoped_mcp_scope',runId)[config.serverId]!==digest(config))fail(409,'mcp_configuration_changed','conflict','MCP configuration changed since this run was authorized.');
    const key=digest([runId,input.requestId]),fingerprint=digest([projectId,input,config.revision]);
    const prior=this.store.get<{fingerprint:string;result?:ScopedMcpResult}>('scoped_mcp_call',key);
    if(prior){if(prior.fingerprint!==fingerprint)fail(409,'mcp_identity_conflict','conflict','MCP call identity was reused with different content.');return prior.result??{status:'unknown',error:'The original MCP call may have run; it will not be replayed.'};}
    this.store.put('scoped_mcp_call',key,{fingerprint});
    let dispatched=false;
    let client:McpClient|undefined;
    try{
      client=await this.connect(config,projectId);
      const tools=await client.listTools({signal}),tool=tools.find(tool=>tool.name===input.toolName);
      if(!tool)fail(404,'mcp_tool_unknown','capability','MCP tool is not currently advertised.');
      if(!argumentValidator.compile(tool.inputSchema)(input.arguments))fail(400,'mcp_arguments_invalid','validation','MCP arguments do not match the advertised tool schema.');
      const current=this.configured(projectId,input.serverId).find(value=>value.enabled);
      if(!current||digest(current)!==digest(config)||this.store.require<Record<string,string>>('scoped_mcp_scope',runId)[config.serverId]!==digest(current))fail(409,'mcp_configuration_changed','conflict','MCP configuration changed while preparing the call.');
      // Commit intent before any potentially mutating call. Annotations never enable automatic retries.
      stillAuthorized();
      if(signal?.aborted)throw new Error('MCP call was cancelled before dispatch.');
      dispatched=true;
      const value=await client.callTool(input.toolName,input.arguments,{signal});
      const result:ScopedMcpResult={status:value.isError?'failed':'succeeded',result:value as unknown as Record<string,never>};
      this.store.put('scoped_mcp_call',key,{fingerprint,result});return result;
    }catch(error){
      const result:ScopedMcpResult=dispatched?{status:'unknown',error:'MCP result is unavailable; the original effect may have occurred.'}:{status:'failed',error:'MCP connection or tool validation failed before dispatch.'};
      this.store.put('scoped_mcp_call',key,{fingerprint,result});return result;
    }finally{await client?.close().catch(()=>{});}
  }
}
