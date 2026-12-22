// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {outputArtifacts} from '../src/reports.js';
test('standalone code delivers captured prints alongside its boolean return',()=>{
 const outputs=outputArtifacts({Success:true,ResultType:'bool',ResultText:'true',Prints:['UNITS Meters','massing: 12 objects']},false);
 const data=JSON.parse(outputs.find(x=>x.key==='script-result')!.bytes.toString());
 assert.deepEqual(data.prints,['UNITS Meters','massing: 12 objects']);assert.equal(data.result,'true');
});
test('prints without a return still deliver a bounded, explicitly truncated artifact',()=>{
 const outputs=outputArtifacts({Prints:Array.from({length:150},()=> 'x'.repeat(1000))},false);
 const data=JSON.parse(outputs.find(x=>x.key==='script-result')!.bytes.toString());
 assert.equal(data.prints.length,128);assert.equal(data.printsTruncated,true);assert.ok(outputs[0]!.bytes.length<70000);
});
