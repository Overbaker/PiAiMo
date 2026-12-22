// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AccountUsageReader } from '../src/account-usage.js';

test('one real batch receipt is billed once through ownership, not once per derived draft', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-batch-billing-'));
  const cloud = new DatabaseSync(join(directory,'aimo.sqlite')), durable = new DatabaseSync(join(directory,'durable.sqlite'));
  cloud.exec('CREATE TABLE records(bucket TEXT,id TEXT,data TEXT); CREATE TABLE durable_conversations(conversation_id TEXT,runtime TEXT,durable_id TEXT)');
  durable.exec('CREATE TABLE conversations(id INTEGER PRIMARY KEY,owner_conversation_id INTEGER); CREATE TABLE entries(id INTEGER PRIMARY KEY,conversation_id INTEGER,record TEXT)');
  const root=(id:number,principal:string)=>{cloud.prepare('INSERT INTO records VALUES(?,?,?)').run('conversation',String(id),JSON.stringify({principalId:principal}));cloud.prepare('INSERT INTO durable_conversations VALUES(?,?,?)').run(String(id),'durable-1',String(id));};
  durable.exec('INSERT INTO conversations VALUES(1,NULL),(2,1),(3,2),(4,NULL),(5,4)');root(1,'alice');root(2,'alice');root(4,'bob');
  const usage={input:10,output:20,cacheRead:0,cacheWrite:0,totalTokens:30,cost:{total:0.3}};
  const receipt=(id:number,conversation:number,stopReason:string)=>durable.prepare('INSERT INTO entries VALUES(?,?,?)').run(id,conversation,JSON.stringify({kind:'aimo.worker_batch_model',data:{taskId:String(id),model:[{provider:'faux',model:'batch',timestamp:1790000000000+id,stopReason,usage}]}}));
  receipt(1,3,'stop');receipt(2,5,'stop');
  // Eight stage/anchor projections referencing the same real response must not become charges.
  for(let i=0;i<8;i++)durable.prepare('INSERT INTO entries VALUES(?,?,?)').run(10+i,2,JSON.stringify({kind:'aimo.worker_batch_result',data:{modelReceipt:{conversationId:3,entryId:1},anchorId:'a'+i,usage}}));
  const reader=new AccountUsageReader(join(directory,'aimo.sqlite'));
  try{const result=await reader.read('alice');assert.equal(result.calls,1);assert.equal(result.totalTokens,30);assert.equal(result.estimatedCostUsd,0.3);assert.equal((await reader.read('bob')).calls,1);}finally{await reader.close();cloud.close();durable.close();rmSync(directory,{recursive:true,force:true});}
});

test('aborted/error batch receipts retain actual usage and do not masquerade as zero-cost drafts',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'aimo-batch-partial-billing-')),cloud=new DatabaseSync(join(directory,'aimo.sqlite')),durable=new DatabaseSync(join(directory,'durable.sqlite'));
  cloud.exec('CREATE TABLE records(bucket TEXT,id TEXT,data TEXT);CREATE TABLE durable_conversations(conversation_id TEXT,runtime TEXT,durable_id TEXT)');
  durable.exec('CREATE TABLE conversations(id INTEGER PRIMARY KEY,owner_conversation_id INTEGER);CREATE TABLE entries(id INTEGER PRIMARY KEY,conversation_id INTEGER,record TEXT);INSERT INTO conversations VALUES(1,NULL),(2,1)');
  cloud.prepare('INSERT INTO records VALUES(?,?,?)').run('conversation','1',JSON.stringify({principalId:'alice'}));cloud.prepare('INSERT INTO durable_conversations VALUES(?,?,?)').run('1','durable-1','1');
  for(const [i,stopReason]of ['aborted','error'].entries())durable.prepare('INSERT INTO entries VALUES(?,?,?)').run(i+1,2,JSON.stringify({kind:'aimo.worker_batch_model',data:{model:[{provider:'faux',model:'batch',stopReason,timestamp:1790000000000+i,usage:{input:5,output:1,cacheRead:0,cacheWrite:0,totalTokens:6}}]}}));
  const reader=new AccountUsageReader(join(directory,'aimo.sqlite'));try{const result=await reader.read('alice');assert.equal(result.calls,2);assert.equal(result.totalTokens,12);assert.equal(result.missingCostCalls,2);}finally{await reader.close();cloud.close();durable.close();rmSync(directory,{recursive:true,force:true});}
});
