// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Preparation-only adapter. No process, filesystem write, remote transport or dispatch entry point.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import Ajv from 'ajv';
const schemas = JSON.parse(readFileSync(new URL('./native-operation-schemas.json', import.meta.url)));
const ajv = new Ajv({strict:false});
const checks = Object.fromEntries(Object.entries(schemas).filter(([k])=>k!=='new_document').map(([k,v])=>[k,ajv.compile(v.parameters)]));
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const fail = message => { throw Error(message); };
const exact = (value,keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k=>keys.includes(k)) && keys.every(k=>Object.hasOwn(value,k));
export function nativeHash(value) {
  function canonical(v) {
    if(v===null || typeof v==='boolean' || typeof v==='string') return JSON.stringify(v);
    if(typeof v==='number' && Number.isFinite(v)) return JSON.stringify(v);
    if(Array.isArray(v)) return '['+v.map(canonical).join(',')+']';
    if(v && typeof v==='object') return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
    fail('non-JSON value');
  }
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function validateNativeProfile(p) {
  const keys=['schemaVersion','pid','processStartUtc','ownerSid','hostId','documentId','generation','clientPath','clientSha256','nodePath','nodeSha256','ownedOutputRoot','templatePath','templateSha256','phase'];
  if(!exact(p,keys) || p.schemaVersion!==1 || !Number.isSafeInteger(p.pid) || p.pid<=0 || p.pid===15520 || !Number.isSafeInteger(p.generation) || p.generation<0 || !/^S-1-\d+(?:-\d+)+$/.test(p.ownerSid) || !guid.test(p.hostId) || !guid.test(p.documentId) || !Number.isFinite(Date.parse(p.processStartUtc)) || !['initial-empty-mm','meters-ready'].includes(p.phase)) fail('invalid operator profile');
  for(const k of ['clientSha256','nodeSha256','templateSha256']) if(!digest.test(p[k])) fail('missing frozen hash');
  for(const k of ['clientPath','nodePath','ownedOutputRoot','templatePath']) {
    if(typeof p[k]!=='string' || !/^[A-Za-z]:\\/.test(p[k]) || /[\x00-\x1f*?"<>|]/.test(p[k]) || p[k].slice(2).includes(':') || p[k].split('\\').some(x=>x==='..'||x==='.'||/[. ]$/.test(x)) || win32.normalize(p[k])!==p[k]) fail('unsafe operator path');
  }
  if(win32.parse(p.ownedOutputRoot).root===p.ownedOutputRoot) fail('output root too broad');
  return nativeHash(p);
}
export function prepareNativeRequest(profile, modelRequest, operator, hostFacts, nowMs) {
  const profileHash=validateNativeProfile(profile);
  if(!exact(modelRequest,['operation','parameters']) || !Object.hasOwn(checks,modelRequest.operation) || !checks[modelRequest.operation](modelRequest.parameters)) fail('typed operation/schema rejected');
  if(!exact(operator,['requestId','leaseId','expectedProfileHash']) || !guid.test(operator.requestId) || !guid.test(operator.leaseId) || operator.expectedProfileHash!==profileHash) fail('operator identity/profile mismatch');
  // Facts must be freshly host-produced under the same exclusive lease, not model assertions.
  if(!hostFacts || !Number.isFinite(nowMs) || !Number.isFinite(hostFacts.observedAtMs) || nowMs-hostFacts.observedAtMs<0 || nowMs-hostFacts.observedAtMs>5000) fail('stale host facts');
  for(const k of ['pid','processStartUtc','ownerSid','hostId','documentId','generation','clientSha256','nodeSha256','templateSha256']) if(hostFacts[k]!==profile[k]) fail(`host mismatch ${k}`);
  if(hostFacts.leaseId!==operator.leaseId || hostFacts.exclusiveDocumentLease!==true || hostFacts.noReparsePoints!==true || hostFacts.ownedRootVerified!==true || hostFacts.requestPreviouslySeen!==false) fail('host authority/filesystem/replay gate');
  const operation=modelRequest.operation;
  const parameters=structuredClone(modelRequest.parameters);
  if(operation==='new_document') {
    if(profile.phase!=='initial-empty-mm' || hostFacts.objectCount!==0 || hostFacts.modified!==false || hostFacts.hasPath!==false || parameters.TemplatePath!==profile.templatePath) fail('new document precondition');
  } else if(profile.phase!=='meters-ready' || hostFacts.units!=='Meters' || hostFacts.absoluteTolerance!==0.001) fail('meters document required');
  // Paths are reserved by host/operator; the model has no path authority.
  const suffix=operation==='save_document'?'.3dm':operation==='capture_viewport'?'.png':null;
  const outputPath=suffix?win32.join(profile.ownedOutputRoot,operator.requestId+suffix):null;
  if(operation==='save_document') {
    if(Object.hasOwn(parameters,'Path')) fail('model output path forbidden');
    parameters.Path=outputPath;
  }
  if(suffix && hostFacts.outputPathExists!==false) fail('output must be new');
  const envelope={schemaVersion:1,...operator,profileHash,target:{pid:profile.pid,processStartUtc:profile.processStartUtc,ownerSid:profile.ownerSid,hostId:profile.hostId,documentId:profile.documentId,generation:profile.generation},operation,operationVersion:schemas[operation].version,parameters,outputPath};
  const stdin=JSON.stringify(envelope);
  return {envelope,requestHash:nativeHash(envelope),stdinSha256:createHash('sha256').update(stdin).digest('hex'),stdin,dispatchAuthorized:false,leasePolicy:'retain-until-correlated-child-exit-and-output-hash-verification; never auto replay'};
}
