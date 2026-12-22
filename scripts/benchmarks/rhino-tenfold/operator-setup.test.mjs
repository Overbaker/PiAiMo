// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildOperatorSetup} from './operator-setup.mjs';
import {prepareNativeRequest} from './native-adapter.mjs';
const id='11111111-1111-4111-8111-111111111111';
const profile={schemaVersion:1,pid:90704,processStartUtc:'2026-10-21T16:31:23.9607327+00:00',ownerSid:'S-1-5-21-1-2-3-1001',hostId:id,documentId:id,generation:1,clientPath:'D:\\Frozen\\client.js',clientSha256:'a'.repeat(64),nodePath:'D:\\Frozen\\node.exe',nodeSha256:'b'.repeat(64),ownedOutputRoot:'D:\\Bench\\owned-run',templatePath:'D:\\Public\\Meters.3dm',templateSha256:'c'.repeat(64),phase:'initial-empty-mm'};
const operator={requestId:id,leaseId:id,leasePath:'D:\\Bridge\\lease',requestDirectory:`D:\\Bench\\requests\\${id}`,deadlineUtc:'2026-10-21T18:00:00Z'};
test('operator source is exact hash-bound and invokes standard typed host only after same-thread bound-doc checks',()=>{
 const a=buildOperatorSetup(profile,operator),b=buildOperatorSetup(profile,operator);
 assert.deepEqual(a,b);assert.equal(a.operatorOnly,true);assert.equal(a.automaticReplay,false);assert.match(a.code,/RhinoDoc.ActiveDoc.RuntimeSerialNumber != serial/);assert.match(a.code,/open.Length != 1/);assert.match(a.code,/doc.Objects.Count != 0 \|\| doc.Modified/);assert.match(a.code,/\["OperationName"\]="new_document", \["OperationVersion"\]="1.0.0"/);assert.match(a.code,/pins.CreateClaim/);assert.doesNotMatch(a.code,/__OPERATOR_BUNDLE_BASE64__|RhinoDoc.Create\(/);
 assert.notEqual(buildOperatorSetup({...profile,generation:2},operator).sourceSha256,a.sourceSha256);
 assert.notEqual(buildOperatorSetup(profile,{...operator,leaseId:'22222222-2222-4222-8222-222222222222'}).sourceSha256,a.sourceSha256);
});
test('model cannot request setup even with exact frozen template',()=>assert.throws(()=>prepareNativeRequest(profile,{operation:'new_document',parameters:{TemplatePath:profile.templatePath}}, {},{},0),/typed operation\/schema rejected/));
test('operator setup rejects model code/argv and post-promotion profile',()=>{
 assert.throws(()=>buildOperatorSetup(profile,{...operator,code:'anything'}));
 assert.throws(()=>buildOperatorSetup(profile,{...operator,argv:[]}));
 assert.throws(()=>buildOperatorSetup({...profile,phase:'meters-ready'},operator));
 assert.throws(()=>buildOperatorSetup(profile,{...operator,requestDirectory:'D:\\Bench\\other'}));
});

test('fixed setup checks every template and lease leaf plus ancestors before and after acquiring read locks',()=>{
 const {code}=buildOperatorSetup(profile,operator);
 for(const statement of ['AssertRegularFile(ownerFile)', 'AssertRegularFile(requestFile)', 'AssertRegularFile((string)p["templatePath"])']) assert.equal(code.split(statement).length-1,3);
 assert.match(code,/file.Attributes & \(FileAttributes.ReparsePoint \| FileAttributes.Directory\)/);
 assert.match(code,/AssertNoReparse\(file.DirectoryName\)/);
});

test('Win32 pin template uses data access, no-delete directory sharing, nofollow opens and handle identity checks',()=>{
 const {code}=buildOperatorSetup(profile,operator);
 assert.match(code,/directory\?0x81u:0x80000000u/);
 assert.match(code,/directory\?3u:1u/);
 assert.match(code,/0x02000000u:0u\)\|0x00200000u/);
 assert.match(code,/GetFileInformationByHandle/);assert.match(code,/GetFinalPathNameByHandleW/);
 assert.match(code,/now.Volume!=entry.Identity.Volume/);
 assert.match(code,/now.IndexHigh!=entry.Identity.IndexHigh/);
 assert.match(code,/now.IndexLow!=entry.Identity.IndexLow/);
 assert.doesNotMatch(code,/__NAMESPACE_PIN_HELPER__/);
});

test('setup does not compile-reference Common namespaces or execution DTO types',()=>{
 const {code}=buildOperatorSetup(profile,operator);
 assert.doesNotMatch(code,/using AiMo\.Common|new ExecutionRequest|\(ExecutionReport\)/);
 assert.match(code,/LoadedAssembly\("AiMo.Common"\)/);
 assert.match(code,/JsonConvert.DeserializeObject\(requestJson.ToString\(Formatting.None\),executionType\)/);
 assert.match(code,/GetAssemblies\(\).*Where/);
});

test('operator bundle disables automatic ISO-date conversion before exact process/deadline checks',()=>{
 const {code}=buildOperatorSetup(profile,operator);
 assert.match(code,/jsonReader.DateParseHandling = DateParseHandling.None/);
 assert.match(code,/frozen = JObject.Load\(jsonReader\)/);
 assert.doesNotMatch(code,/JObject.Parse\(Encoding.UTF8/);
 assert.match(code,/proc.StartTime.ToUniversalTime\(\).Ticks != DateTimeOffset.Parse/);
});
