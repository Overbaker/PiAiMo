// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeHash,validateNativeProfile,prepareNativeRequest} from './native-adapter.mjs';
const id='11111111-1111-4111-8111-111111111111';
const p={schemaVersion:1,pid:90704,processStartUtc:'2026-10-21T16:31:23.9607327+00:00',ownerSid:'S-1-5-21-123-456-789-1001',hostId:id,documentId:id,generation:1,clientPath:'D:\\Frozen\\router-client.js',clientSha256:'a'.repeat(64),nodePath:'D:\\Frozen\\node.exe',nodeSha256:'b'.repeat(64),ownedOutputRoot:'D:\\Bench\\owned-run',templatePath:'D:\\Public\\Meters.3dm',templateSha256:'c'.repeat(64),phase:'meters-ready'};
function fixture(){const profile=structuredClone(p),operator={requestId:id,leaseId:id,expectedProfileHash:nativeHash(profile)},facts={...profile,observedAtMs:1000,leaseId:id,exclusiveDocumentLease:true,noReparsePoints:true,ownedRootVerified:true,requestPreviouslySeen:false,units:'Meters',absoluteTolerance:0.001,outputPathExists:false,objectCount:0,modified:false,hasPath:false};return {profile,operator,facts,request:{operation:'get_document_summary',parameters:{}}};}
const run=f=>prepareNativeRequest(f.profile,f.request,f.operator,f.facts,1000);
test('typed target-bound request stays preparation-only and binds operator profile hash',()=>{const f=fixture(),r=run(f);assert.equal(r.dispatchAuthorized,false);assert.equal(r.envelope.profileHash,nativeHash(f.profile));assert.equal(r.envelope.target.pid,90704);assert.equal(r.envelope.operationVersion,'1.0.0');});
for(const [name,mutate] of [
 ['arbitrary code',f=>f.request={operation:'execute',parameters:{code:'anything'}}],
 ['run command',f=>f.request={operation:'run_command',parameters:{}}],
 ['delete',f=>f.request={operation:'delete_objects',parameters:{}}],
 ['extra argv',f=>f.request.argv=['execute']],
 ['target injection',f=>f.request.parameters.DocumentId=id],
 ['PID mismatch',f=>f.facts.pid=15520],['start mismatch',f=>f.facts.processStartUtc='2020-01-01'],
 ['owner mismatch',f=>f.facts.ownerSid='S-1-5-18'],['doc mismatch',f=>f.facts.documentId='22222222-2222-4222-8222-222222222222'],
 ['generation mismatch',f=>f.facts.generation++],['host mismatch',f=>f.facts.hostId='bad'],
 ['client changed',f=>f.facts.clientSha256='d'.repeat(64)],['node changed',f=>f.facts.nodeSha256='d'.repeat(64)],
 ['template changed',f=>f.facts.templateSha256='d'.repeat(64)],['replay',f=>f.facts.requestPreviouslySeen=true],
 ['stale facts',f=>f.facts.observedAtMs=-10000],['future facts',f=>f.facts.observedAtMs=1001],
 ['lease lost',f=>f.facts.exclusiveDocumentLease=false],['wrong lease',f=>f.facts.leaseId='bad'],
 ['reparse root',f=>f.facts.noReparsePoints=false],['unowned root',f=>f.facts.ownedRootVerified=false],
 ['mm geometry',f=>f.facts.units='Millimeters'],['bad tolerance',f=>f.facts.absoluteTolerance=1],
 ['model save path',f=>f.request={operation:'save_document',parameters:{Path:'D:\\user.3dm'}}],
 ['existing output',f=>{f.request={operation:'save_document',parameters:{}};f.facts.outputPathExists=true;}],
 ['nonempty newdoc',f=>{f.profile.phase='initial-empty-mm';f.operator.expectedProfileHash=nativeHash(f.profile);f.facts.objectCount=14;f.request={operation:'new_document',parameters:{TemplatePath:f.profile.templatePath}};}],
 ['template injection',f=>{f.profile.phase='initial-empty-mm';f.operator.expectedProfileHash=nativeHash(f.profile);f.request={operation:'new_document',parameters:{TemplatePath:'D:\\other.3dm'}};}],
 ['profile tamper',f=>f.profile.pid=12345],['profile extra',f=>f.profile.argv=['execute']]
])test(`rejects ${name}`,()=>{const f=fixture();mutate(f);assert.throws(()=>run(f));});
test('save path is derived from operator root and request ID',()=>{const f=fixture();f.request={operation:'save_document',parameters:{}};assert.equal(run(f).envelope.parameters.Path,`D:\\Bench\\owned-run\\${id}.3dm`);});
test('newdoc only prepares from empty unmodified unsaved original',()=>{const f=fixture();f.profile.phase='initial-empty-mm';f.operator.expectedProfileHash=nativeHash(f.profile);f.request={operation:'new_document',parameters:{TemplatePath:f.profile.templatePath}};assert.throws(()=>run(f));for(const key of ['modified','hasPath']){f.facts[key]=true;assert.throws(()=>run(f));f.facts[key]=false;}});
for(const root of ['D:\\','D:\\Bench\\..\\User','D:\\Bench\\user.','\\\\server\\share','D:\\Bench\\file:stream'])test(`profile rejects unsafe root ${root}`,()=>assert.throws(()=>validateNativeProfile({...p,ownedOutputRoot:root})));
test('profile refuses known production PID even with matching hash',()=>assert.throws(()=>validateNativeProfile({...p,pid:15520})));
