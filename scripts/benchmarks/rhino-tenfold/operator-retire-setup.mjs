// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Operator-only retirement of an audited, saved benchmark document. No CLI/remote execution.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {validateNativeProfile,nativeHash} from './native-adapter.mjs';
import {validateEpochHandoff} from './operator-epoch-handoff.mjs';
const template=readFileSync(new URL('./operator-retire-setup.cs.in',import.meta.url),'utf8').replace('__NAMESPACE_PIN_HELPER__',readFileSync(new URL('./namespace-pins.cs.in',import.meta.url),'utf8'));
const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const nonzero=id=>typeof id==='string'&&guid.test(id)&&id!=='00000000-0000-0000-0000-000000000000';
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const fail=m=>{throw Error(m);};
const clean=p=>typeof p==='string'&&/^[A-Za-z]:\\/.test(p)&&win32.normalize(p)===p&&!/[\x00-\x1f*?"<>|]/.test(p)&&!p.slice(2).includes(':')&&!p.split('\\').some(s=>s==='..'||s==='.'||/[. ]$/.test(s));
const inside=(root,path)=>{if(!clean(root)||!clean(path))return false;const r=win32.relative(root,path);return !!r&&!r.startsWith('..')&&!win32.isAbsolute(r);};
function inventory(objects){
 if(!Array.isArray(objects)||objects.length<1||objects.length>10000)fail('bounded nonempty inventory required');
 const seen=new Set();
 for(const o of objects){if(!exact(o,['id','name'])||!nonzero(o.id)||typeof o.name!=='string'||o.name.length>256||seen.has(o.id))fail('invalid/duplicate/zero GUID inventory');seen.add(o.id);}
 return [...objects].sort((a,b)=>a.id.localeCompare(b.id));
}
export function validateRetireEvidence(profile,operator,evidence){
 const profileHash=validateNativeProfile(profile);
 if(profile.phase!=='meters-ready'||!exact(evidence,['kind','currentProfileHash','documentId','finalGeneration','stagingPath','savedSha256','createReceipt','saveReceipt','reader','epochHandoff']))fail('root-issued retire evidence required');
 if(evidence.kind!=='owned-saved-fixture-retirement'||evidence.currentProfileHash!==profileHash||evidence.documentId!==profile.documentId||evidence.finalGeneration!==profile.generation||!hash.test(evidence.savedSha256)||!inside(operator.experimentRoot,evidence.stagingPath)||win32.extname(evidence.stagingPath).toLowerCase()!=='.3dm')fail('retirement profile/path binding');
 const receiptFields=['operation','requestId','leaseId','profileHash','documentId','inputGeneration','targetGeneration','experimentRoot','receiptSha256','requestSha256','stdoutSha256','childExitObserved','exitCode','success','indeterminate'];
 for(const [key,operation] of [['createReceipt','create_objects'],['saveReceipt','save_document']]){
  const r=evidence[key];
  const required=key==='createReceipt'?[...receiptFields,'objectIds']:[...receiptFields,'stagingPath','savedSha256'];
  if(!exact(r,required)||r.operation!==operation||!nonzero(r.requestId)||!nonzero(r.leaseId)||['profileHash','receiptSha256','requestSha256','stdoutSha256'].some(k=>!hash.test(r[k]))||r.documentId!==profile.documentId||r.experimentRoot!==operator.experimentRoot||!Number.isSafeInteger(r.inputGeneration)||r.inputGeneration<1||r.inputGeneration>r.targetGeneration||!Number.isSafeInteger(r.targetGeneration)||r.targetGeneration<1||r.childExitObserved!==true||r.exitCode!==0||r.success!==true||r.indeterminate!==false)fail('nonterminal/unknown/unbound receipt');
 }
 if(evidence.saveReceipt.stagingPath!==evidence.stagingPath||evidence.saveReceipt.savedSha256!==evidence.savedSha256)fail('save receipt path/hash mismatch');
 if(evidence.saveReceipt.targetGeneration!==profile.generation||evidence.createReceipt.targetGeneration!==evidence.saveReceipt.inputGeneration||evidence.createReceipt.requestId===evidence.saveReceipt.requestId||[evidence.createReceipt.requestId,evidence.saveReceipt.requestId].includes(operator.requestId))fail('fresh request/final generation required');
 if(evidence.createReceipt.leaseId!==evidence.saveReceipt.leaseId)fail('historical create/save lease mismatch');
 const reader=evidence.reader;
 if(!exact(reader,['evidenceSha256','savedSha256','objects','inventoryScope'])||!hash.test(reader.evidenceSha256)||reader.savedSha256!==evidence.savedSha256||reader.inventoryScope!=='all-live-including-hidden-offlayer-instance-definition')fail('independent reader binding');
 const objects=inventory(reader.objects);
 if(!Array.isArray(evidence.createReceipt.objectIds)||evidence.createReceipt.objectIds.length!==objects.length||evidence.createReceipt.objectIds.some(id=>!nonzero(id))||new Set(evidence.createReceipt.objectIds).size!==objects.length||JSON.stringify([...evidence.createReceipt.objectIds].sort())!==JSON.stringify(objects.map(o=>o.id).sort()))fail('created/reader inventory mismatch');
 validateEpochHandoff(profile,operator,evidence);
 const evidenceHash=nativeHash(evidence);
 if(operator.expectedRetireEvidenceHash!==evidenceHash)fail('operator evidence pin mismatch');
 return {profileHash,evidenceHash,objectCount:objects.length};
}
export function buildOperatorRetireSetup(profile,operator,retireEvidence){
 const fields=['requestId','leaseId','leasePath','requestDirectory','deadlineUtc','experimentRoot','expectedRetireEvidenceHash','authorityEpochId','admittedAtUtc'];
 if(!exact(operator,fields)||!nonzero(operator.requestId)||!nonzero(operator.leaseId)||!nonzero(operator.authorityEpochId)||!Number.isFinite(Date.parse(operator.admittedAtUtc))||!Number.isFinite(Date.parse(operator.deadlineUtc))||!hash.test(operator.expectedRetireEvidenceHash))fail('invalid operator retirement binding');
 for(const p of [operator.leasePath,operator.requestDirectory,profile.templatePath,profile.ownedOutputRoot,profile.clientPath,profile.nodePath])if(!inside(operator.experimentRoot,p))fail('operator path outside controlled root');
 if(win32.basename(operator.requestDirectory)!==operator.requestId)fail('fresh per-request directory required');
 const {profileHash,evidenceHash}=validateRetireEvidence(profile,operator,retireEvidence);
 const bundle={profile,profileHash,operator,retireEvidence,retireEvidenceHash:evidenceHash};
 const code=template.replace('__OPERATOR_BUNDLE_BASE64__',Buffer.from(JSON.stringify(bundle)).toString('base64'));
 return {operatorOnly:true,code,sourceSha256:createHash('sha256').update(code).digest('hex'),profileHash,retireEvidenceHash:evidenceHash,bundleHash:nativeHash(bundle),requiresRootAuditedTerminalReceipts:true,requiresPinnedExactCodeSha:true,automaticReplay:false};
}
