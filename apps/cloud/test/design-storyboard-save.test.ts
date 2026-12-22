// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { STORYBOARD_CAS_SCRIPT } from '../src/design-verification/storyboard-save.js';
import { createStoryboardDraft, parseStoryboard, prepareStoryboardSave } from '../src/design-verification/storyboard.js';
function write(root:string,request:unknown):Promise<string> { return new Promise((resolve,reject)=>{const p=spawn('/usr/bin/python3',['-c',STORYBOARD_CAS_SCRIPT,root]);let out='';p.stdout.on('data',b=>out+=b);p.on('error',reject);p.on('close',()=>resolve(JSON.parse(out).status));p.stdin.end(JSON.stringify(request));}); }
test('concurrent storyboard CAS admits one save and preserves the losing draft',async()=>{
 const root=mkdtempSync(join(tmpdir(),'story-cas-'));try{
  mkdirSync(join(root,'design'));const original=createStoryboardDraft('p',[{chapterId:'a',caption:'Original',refs:[]}]);writeFileSync(join(root,'design/storyboard.md'),original);
  const digest=parseStoryboard('p',original).sourceDigest!;
  const requests=['First','Second'].map(caption=>prepareStoryboardSave('p',original,digest,[{chapterId:'a',caption,status:'confirmed'}]));
  assert.ok(requests.every(r=>r.status==='ready'));
  const states=await Promise.all(requests.map(r=>write(root,r)));assert.deepEqual(states.sort(),['conflict','saved']);
  const result=parseStoryboard('p',readFileSync(join(root,'design/storyboard.md'),'utf8'));assert.equal(result.chapters.length,1);assert.ok(['First','Second'].includes(result.chapters[0]!.caption));
  assert.equal(await write(root,requests[0]),'conflict');
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('CAS refuses symlink destinations and cannot write an arbitrary requested path',async()=>{
 const root=mkdtempSync(join(tmpdir(),'story-cas-'));const outside=mkdtempSync(join(tmpdir(),'story-out-'));try{
  writeFileSync(join(outside,'storyboard.md'),'private');symlinkSync(outside,join(root,'design'));
  assert.equal(await write(root,{expectedSourceDigest:'sha256:x',content:'overwritten',path:join(outside,'storyboard.md')}),'unavailable');
  assert.equal(readFileSync(join(outside,'storyboard.md'),'utf8'),'private');
 }finally{rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
