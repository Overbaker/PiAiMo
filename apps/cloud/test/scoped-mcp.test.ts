// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StreamableHttpTransport, StdioTransport } from '@earendil-works/pi-mcp';
import { ScopedMcpRuntime, type CloudMcpConfig } from '../src/local-agent/mcp.js';
import { Store } from '../src/store.js';

const config:CloudMcpConfig={serverId:'cloud:fixture',name:'Fixture',revision:1,enabled:true,projectIds:['project'],transport:{kind:'http',url:'https://configured.invalid/mcp'}};
const reply=(message:any)=>message.method==='initialize'?{protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:message.method==='tools/list'?{tools:[{name:'write_once',inputSchema:{type:'object'}}]}:message.method==='tools/call'?{content:[{type:'text',text:'recorded'}]}:{};
function store(t:test.TestContext){const path=mkdtempSync(join(tmpdir(),'aimo-mcp-'));const db=new Store(path,true);t.after(()=>{db.close();rmSync(path,{recursive:true,force:true});});return {path,db};}
test('official HTTP transport discovers and calls once, persists result, rejects scope and revision changes',async t=>{
  const {path,db}=store(t);let calls=0;let revision=1;
  const server=createServer(async(req,res)=>{if(req.method!=='POST'){res.writeHead(405).end();return;}const chunks=[];for await(const chunk of req)chunks.push(chunk);const message=JSON.parse(Buffer.concat(chunks).toString());if(message.id===undefined){res.writeHead(202).end();return;}if(message.method==='tools/call')calls++;res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result:reply(message)}));});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));const address=server.address() as {port:number};
  const runtime=new ScopedMcpRuntime(db,path,()=>[{...config,revision}],()=>new StreamableHttpTransport({url:`http://127.0.0.1:${address.port}`,openGetStream:false}));
  const descriptors=await runtime.list('project');assert.equal(descriptors[0]!.status,'connected');assert.equal(descriptors[0]!.tools![0]!.name,'write_once');assert.equal(JSON.stringify(descriptors).includes('configured.invalid'),false);
  const input={requestId:'once',serverId:config.serverId,toolName:'write_once',arguments:{}};
  const [first,second]=await Promise.all([runtime.call('project','run',[config.serverId],input),runtime.call('project','run',[config.serverId],input)]);
  assert.equal(first.status,'succeeded');assert.equal(second.status,'unknown');assert.equal(calls,1);assert.equal((await runtime.call('project','run',[config.serverId],input)).status,'succeeded');
  await assert.rejects(runtime.call('project','run',[],{...input,requestId:'no'}),/not selected/);
  await assert.rejects(runtime.call('project','run',[config.serverId],{...input,arguments:{changed:true}}),/different content/);
  revision=2;await assert.rejects(runtime.call('project','run',[config.serverId],{...input,requestId:'new'}),/configuration changed/i);
});
test('official stdio client completes protocol and consumes typed MCP tool error',async t=>{
  const {path,db}=store(t);
  const code=`const readline=require('node:readline');readline.createInterface({input:process.stdin}).on('line',s=>{const m=JSON.parse(s);if(m.id===undefined)return;const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'write_once',inputSchema:{type:'object'}}]}:{isError:true,content:[{type:'text',text:'fixture refusal'}]};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');});`;
  const runtime=new ScopedMcpRuntime(db,path,()=>[config],()=>new StdioTransport({command:process.execPath,args:['-e',code],inheritEnv:false}));
  const result=await runtime.call('project','run',[config.serverId],{serverId:config.serverId,toolName:'write_once',arguments:{},requestId:'error'});
  assert.equal(result.status,'failed');assert.equal(result.result?.isError,true);
});

test('MCP validates arguments and rechecks configuration and run authorization after asynchronous discovery',async t=>{
  const {path,db}=store(t);let calls=0,revision=1,authorized=true,changed=false;
  let duringList=()=>{};
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(405).end();return;}
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const message=JSON.parse(Buffer.concat(chunks).toString());
    if(message.id===undefined){res.writeHead(202).end();return;}
    let result=reply(message);
    if(message.method==='tools/list'){
      duringList();result={tools:[{name:'write_once',inputSchema:{type:'object',properties:{count:{type:'integer',minimum:1}},required:['count'],additionalProperties:false}}]};
    }
    if(message.method==='tools/call')calls++;
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const address=server.address() as {port:number};
  const runtime=new ScopedMcpRuntime(db,path,()=>[{...config,revision,name:changed?'Changed endpoint owner':config.name}],()=>new StreamableHttpTransport({url:`http://127.0.0.1:${address.port}`,openGetStream:false}));
  const call=(runId:string,args:Record<string,never>|{count:number|string})=>runtime.call('project',runId,[config.serverId],{requestId:'call',serverId:config.serverId,toolName:'write_once',arguments:args},undefined,()=>{if(!authorized)throw new Error('Parent revoked');});
  assert.equal((await call('invalid',{count:'wrong'})).status,'failed');assert.equal(calls,0);
  duringList=()=>{revision=2;};assert.equal((await call('revision',{count:1})).status,'failed');assert.equal(calls,0);
  duringList=()=>{changed=true;};assert.equal((await call('same-revision-content-change',{count:1})).status,'failed');assert.equal(calls,0);
  duringList=()=>{authorized=false;};assert.equal((await call('revoked',{count:1})).status,'failed');assert.equal(calls,0);
});

test('scope-limited MCP discovery never connects to unselected configured servers',async t=>{
  const {path,db}=store(t);const connected:string[]=[];
  const runtime=new ScopedMcpRuntime(db,path,()=>[config,{...config,serverId:'cloud:other'}],value=>{connected.push(value.serverId);throw new Error('fixture unavailable');});
  const descriptors=await runtime.list('project',[config.serverId]);assert.deepEqual(connected,[config.serverId]);assert.deepEqual(descriptors.map(s=>s.serverId),[config.serverId]);
  connected.length=0;assert.deepEqual(await runtime.list('project',[]),[]);assert.deepEqual(connected,[]);
});
