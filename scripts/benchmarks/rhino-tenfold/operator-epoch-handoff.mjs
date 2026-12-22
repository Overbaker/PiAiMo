// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Pure operator-evidence validation. Hash fields authenticate nothing without root's raw audit.
const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const id=x=>typeof x==='string'&&guid.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const fail=message=>{throw Error(message);};
const utc=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):NaN;
const sorted=objects=>JSON.stringify([...objects].sort((a,b)=>a.id.localeCompare(b.id)));
export function validateEpochHandoff(profile,operator,evidence){
 const h=evidence.epochHandoff;
 if(!exact(h,['mode','prior','acquisition','freshObservation'])||!['same-epoch','cross-epoch'].includes(h.mode))fail('handoff shape');
 const a=h.acquisition;
 if(!exact(a,['epochId','leaseId','claimId','ownerSid','experimentRoot','leaseDirectory','acquiredAtUtc','receiptSha256','exclusive'])||!id(a.epochId)||a.epochId!==operator.authorityEpochId||a.leaseId!==operator.leaseId||!id(a.claimId)||a.ownerSid!==profile.ownerSid||a.experimentRoot!==operator.experimentRoot||a.leaseDirectory!==operator.leasePath||!hash.test(a.receiptSha256)||a.exclusive!==true||!Number.isFinite(utc(a.acquiredAtUtc)))fail('new epoch acquisition binding');
 const f=h.freshObservation;
 const fields=['requestId','leaseId','epochId','receiptSha256','observedAtUtc','childExitObserved','exitCode','success','indeterminate','pid','processStartUtc','ownerSid','hostId','documentId','generation','currentProfileHash','modified','documentPath','savedSha256','objects','inventoryScope'];
 if(!exact(f,fields)||!id(f.requestId)||[operator.requestId,evidence.createReceipt.requestId,evidence.saveReceipt.requestId].includes(f.requestId)||f.leaseId!==a.leaseId||f.epochId!==a.epochId||!hash.test(f.receiptSha256)||f.childExitObserved!==true||f.exitCode!==0||f.success!==true||f.indeterminate!==false)fail('fresh epoch receipt binding');
 for(const k of ['pid','processStartUtc','ownerSid','hostId','documentId'])if(f[k]!==profile[k])fail('handoff target continuity');
 if(f.generation!==profile.generation||f.currentProfileHash!==evidence.currentProfileHash||f.modified!==false||f.documentPath!==evidence.stagingPath||f.savedSha256!==evidence.savedSha256||f.inventoryScope!==evidence.reader.inventoryScope||!Array.isArray(f.objects)||sorted(f.objects)!==sorted(evidence.reader.objects))fail('handoff artifact continuity');
 const admitted=utc(operator.admittedAtUtc),observed=utc(f.observedAtUtc),acquired=utc(a.acquiredAtUtc),deadline=utc(operator.deadlineUtc);
 if(!Number.isFinite(deadline)||!Number.isFinite(admitted)||!Number.isFinite(observed)||acquired>observed||observed>admitted||admitted-observed>300000||admitted>=deadline)fail('handoff observation timing');
 const priorLease=evidence.createReceipt.leaseId;
 if(h.mode==='same-epoch'){
  if(h.prior!==null||priorLease!==operator.leaseId)fail('same epoch authority mismatch');
  return {mode:h.mode,authorityEpochId:a.epochId,claimId:a.claimId};
 }
 const p=h.prior;
 if(!exact(p,['epochId','leaseId','closure','restoration','release'])||!id(p.epochId)||p.epochId===a.epochId||p.leaseId!==priorLease||p.leaseId===operator.leaseId)fail('prior epoch identity');
 const c=p.closure;
 if(!exact(c,['complete','completedAtUtc','dispatchInventorySha256','receiptSha256','requests'])||c.complete!==true||!hash.test(c.dispatchInventorySha256)||!hash.test(c.receiptSha256)||!Number.isFinite(utc(c.completedAtUtc))||!Array.isArray(c.requests)||c.requests.length<2||c.requests.length>10000)fail('prior epoch closure incomplete');
 const seen=new Set();
 for(const r of c.requests){
  if(!exact(r,['requestId','leaseId','requestSha256','receiptSha256','childState','exitCode','outcome','resolutionSha256'])||!id(r.requestId)||r.leaseId!==p.leaseId||seen.has(r.requestId)||[operator.requestId,f.requestId].includes(r.requestId)||!hash.test(r.requestSha256)||!hash.test(r.receiptSha256)||!['exited','not-started'].includes(r.childState)||!['succeeded','failed','resolved-unknown'].includes(r.outcome))fail('prior request terminal inventory');
  if(r.childState==='exited'?!Number.isInteger(r.exitCode):r.exitCode!==null)fail('prior request child state');
  if(r.outcome==='succeeded'&&(r.childState!=='exited'||r.exitCode!==0))fail('prior request success contradicts exit');
  if(r.outcome==='resolved-unknown'?!hash.test(r.resolutionSha256):r.resolutionSha256!==null)fail('prior unknown not reconciled');
  seen.add(r.requestId);
 }
 for(const r of [evidence.createReceipt,evidence.saveReceipt]){
  const terminal=c.requests.find(x=>x.requestId===r.requestId);
  if(!terminal||terminal.outcome!=='succeeded'||terminal.receiptSha256!==r.receiptSha256||terminal.requestSha256!==r.requestSha256)fail('historical receipt missing from closure');
 }
 const restored=p.restoration;
 if(!exact(restored,['requestId','casOwnerLeaseId','receiptSha256','restoredAtUtc','files'])||!id(restored.requestId)||seen.has(restored.requestId)||[operator.requestId,f.requestId].includes(restored.requestId)||restored.casOwnerLeaseId!==p.leaseId||!hash.test(restored.receiptSha256)||!Number.isFinite(utc(restored.restoredAtUtc))||!Array.isArray(restored.files)||restored.files.length!==2)fail('prior bridge restoration');
 const paths=new Set();
 for(const file of restored.files){if(!exact(file,['path','expectedSha256','actualSha256'])||typeof file.path!=='string'||!file.path||paths.has(file.path.toLowerCase())||!hash.test(file.expectedSha256)||file.expectedSha256!==file.actualSha256)fail('prior bridge file mismatch');paths.add(file.path.toLowerCase());}
 const release=p.release;
 if(!exact(release,['leaseId','receiptSha256','releasedAtUtc','released','terminal'])||release.leaseId!==p.leaseId||!hash.test(release.receiptSha256)||release.released!==true||release.terminal!==true||!Number.isFinite(utc(release.releasedAtUtc)))fail('prior lease release');
 if(!(utc(c.completedAtUtc)<=utc(restored.restoredAtUtc)&&utc(restored.restoredAtUtc)<=utc(release.releasedAtUtc)&&utc(release.releasedAtUtc)<=acquired))fail('prior closure restoration release ordering');
 return {mode:h.mode,authorityEpochId:a.epochId,claimId:a.claimId};
}
