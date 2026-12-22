// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,cpSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
test('runtime guard checks the effective node_modules copy, not a newer unused workspace copy',t=>{
 const root=mkdtempSync(join(tmpdir(),'connector-runtime-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const app=join(root,'app'),candidate=join(root,'candidate'),installed=join(app,'node_modules/@aimo/contracts');
 mkdirSync(join(installed,'dist'),{recursive:true});mkdirSync(join(candidate,'packages/contracts/dist'),{recursive:true});
 writeFileSync(join(installed,'package.json'),JSON.stringify({name:'@aimo/contracts',type:'module',exports:{'./executor':{import:'./dist/executor.js'}}}));
 writeFileSync(join(installed,'dist/executor.js'),'export function assertContract(){throw Error("old schema")};');
 writeFileSync(join(candidate,'packages/contracts/dist/executor.js'),'export function assertContract(){return true};');
 cpSync(join(candidate,'packages'),join(app,'packages'),{recursive:true});
 const sample=join(root,'sample.json');writeFileSync(sample,'{}');
 const run=()=>spawnSync(process.execPath,[resolve('deploy/workbench/verify-connector-runtime.mjs'),app,candidate,sample],{encoding:'utf8'});
 assert.notEqual(run().status,0);
 cpSync(join(candidate,'packages/contracts/dist'),join(installed,'dist'),{recursive:true});
 assert.equal(run().status,0);assert.equal(JSON.parse(run().stdout).verifiedFiles,1);
 writeFileSync(join(installed,'dist/executor.js'),'export function assertContract(){return true}; // drift');assert.notEqual(run().status,0);
});
