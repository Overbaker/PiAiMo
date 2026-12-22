// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildRuntimeInspection} from './runtime-inspector.mjs';
const id='11111111-1111-4111-8111-111111111111';
const root='D:\\Bench';
const profile={schemaVersion:1,pid:90704,processStartUtc:'2026-10-21T16:31:23.9607327Z',ownerSid:'S-1-5-21-1-2-3-1001',hostId:id,documentId:id,generation:2,clientPath:root+'\\client.mjs',clientSha256:'a'.repeat(64),nodePath:root+'\\node.exe',nodeSha256:'b'.repeat(64),ownedOutputRoot:root+'\\outputs',templatePath:root+'\\meters.3dm',templateSha256:'c'.repeat(64),phase:'meters-ready'};
const operator={requestId:id,leaseId:id,authorityEpochId:id,acquisitionClaimId:id,leasePath:root+'\\lease',requestDirectory:root+'\\requests\\'+id,experimentRoot:root,deadlineUtc:'2026-10-21T23:00:00Z'};
test('inspection freezes exact target and request authority',()=>{
 const a=buildRuntimeInspection(profile,operator);
 assert.equal(a.readOnly,true);assert.equal(a.automaticReplay,false);
 assert.deepEqual(a,buildRuntimeInspection(profile,operator));
 assert.notEqual(a.sourceSha256,buildRuntimeInspection(profile,{...operator,acquisitionClaimId:'22222222-2222-4222-8222-222222222222'}).sourceSha256);
 assert.notEqual(a.sourceSha256,buildRuntimeInspection({...profile,generation:3},operator).sourceSha256);
});
for(const [label,patch] of [
 ['arbitrary source',{code:'anything'}],['arbitrary argv',{argv:[]}],
 ['zero authority',{authorityEpochId:'00000000-0000-0000-0000-000000000000'}],
 ['outside lease',{leasePath:'D:\\Other\\lease'}],['sibling prefix',{leasePath:'D:\\BenchEvil\\lease'}],
 ['ADS lease',{leasePath:root+'\\lease:stream'}],['traversal',{leasePath:root+'\\x\\..\\lease'}],
 ['UNC',{leasePath:'\\\\host\\share\\lease'}],['wrong request directory',{requestDirectory:root+'\\requests\\other'}],
 ['local deadline',{deadlineUtc:'2026-10-21T23:00:00'}],['invalid deadline',{deadlineUtc:'invalid'}]
])test('rejects '+label,()=>assert.throws(()=>buildRuntimeInspection(profile,{...operator,...patch})));
test('cannot inspect arbitrary profile files or original setup phase',()=>{
 assert.throws(()=>buildRuntimeInspection({...profile,clientPath:'D:\\Other\\client.mjs'},operator));
 assert.throws(()=>buildRuntimeInspection({...profile,phase:'initial-empty-mm'},operator));
});
