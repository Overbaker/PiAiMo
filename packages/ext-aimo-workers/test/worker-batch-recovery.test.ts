// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const helper=fileURLToPath(new URL('./worker-batch-process.ts',import.meta.url));
const run=(directory:string,mode:string)=>new Promise<{code:number|null;stderr:string}>((resolve,reject)=>{const child=spawn(process.execPath,['--import','tsx',helper,directory,mode],{stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',b=>{stderr+=b;});child.on('error',reject);child.on('close',code=>resolve({code,stderr}));});
for(const[mode,exit]of [['started',71],['response',72],['publish',73],['delivery',74]] as const)test(`SQLite WAL/FULL process exit at ${mode} recovers without repeating a model request`,{timeout:20000},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'aimo-worker-batch-crash-'));try{
  const first=await run(directory,mode);assert.equal(first.code,exit,first.stderr);
  const recovered=await run(directory,mode==='delivery'?'recover-delivery':'recover');assert.equal(recovered.code,0,recovered.stderr);
  const result=JSON.parse(readFileSync(join(directory,'recovered.json'),'utf8')),trace=readFileSync(join(directory,'trace.txt'),'utf8').trim().split('\n');
  assert.equal(result.calledInRecovery,0);assert.equal(trace.filter(s=>s==='generate-entered').length,1);
  if(mode==='started'){assert.equal(result.outcome,'failed');assert.equal(result.entries,0);assert.equal(Object.values(result.reservations).some((v:any)=>v.state==='running'&&v.physical==='unknown'),true);}
  else{assert.equal(result.outcome,'completed');assert.equal(result.entries,1);assert.equal(trace.filter(s=>s==='model-result').length,1);assert.equal(trace.filter(s=>s==='published').length,1);assert.equal(trace.filter(s=>s==='delivered').length,1);}
 }finally{rmSync(directory,{recursive:true,force:true});}
});
