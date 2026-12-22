// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildOperatorRetireSetup} from './operator-retire-setup.mjs';
import {nativeHash} from './native-adapter.mjs';
const id=n=>`${String(n).padStart(8,'0')}-1111-4111-8111-111111111111`;
const root='D:\\Owned\\AiMoTenfold-20261021-'+id(1),H='a'.repeat(64);
function fixture(){
 const profile={schemaVersion:1,pid:90704,processStartUtc:'2026-10-21T16:31:23.9607327+00:00',ownerSid:'S-1-5-21-1-2-3-1001',hostId:id(2),documentId:id(3),generation:2,clientPath:root+'\\deps\\client.mjs',clientSha256:H,nodePath:root+'\\deps\\node.exe',nodeSha256:'b'.repeat(64),ownedOutputRoot:root+'\\outputs',templatePath:root+'\\template.3dm',templateSha256:'c'.repeat(64),phase:'meters-ready'};
 const receipt=(operation,n)=>({...(operation==='create_objects'?{objectIds:[id(21),id(20)]}:{stagingPath:root+'\\staging\\saved.3dm',savedSha256:'e'.repeat(64)}),operation,requestId:id(n),leaseId:id(110),profileHash:(operation==='create_objects'?'d':'b').repeat(64),documentId:profile.documentId,inputGeneration:operation==='create_objects'?1:2,targetGeneration:2,experimentRoot:root,receiptSha256:'e'.repeat(64),requestSha256:'f'.repeat(64),stdoutSha256:H,childExitObserved:true,exitCode:0,success:true,indeterminate:false});
 const evidence={kind:'owned-saved-fixture-retirement',currentProfileHash:nativeHash(profile),documentId:profile.documentId,finalGeneration:2,stagingPath:root+'\\staging\\saved.3dm',savedSha256:'e'.repeat(64),createReceipt:receipt('create_objects',10),saveReceipt:receipt('save_document',11),reader:{evidenceSha256:H,savedSha256:'e'.repeat(64),objects:[{id:id(20),name:'south'},{id:id(21),name:'north'}],inventoryScope:'all-live-including-hidden-offlayer-instance-definition'}};
 const operator={requestId:id(30),leaseId:id(31),leasePath:root+'\\lease',requestDirectory:root+'\\requests\\'+id(30),deadlineUtc:'2026-10-21T19:10:00.0000001+00:00',admittedAtUtc:'2026-10-21T19:05:00+00:00',authorityEpochId:id(201),experimentRoot:root,expectedRetireEvidenceHash:H};
 const requests=[evidence.createReceipt,evidence.saveReceipt].map(r=>({requestId:r.requestId,leaseId:r.leaseId,requestSha256:r.requestSha256,receiptSha256:r.receiptSha256,childState:'exited',exitCode:0,outcome:'succeeded',resolutionSha256:null}));
 requests.push({requestId:id(12),leaseId:id(110),requestSha256:H,receiptSha256:H,childState:'not-started',exitCode:null,outcome:'failed',resolutionSha256:null},{requestId:id(13),leaseId:id(110),requestSha256:H,receiptSha256:H,childState:'exited',exitCode:1,outcome:'resolved-unknown',resolutionSha256:H});
 evidence.epochHandoff={mode:'cross-epoch',prior:{epochId:id(200),leaseId:id(110),closure:{complete:true,completedAtUtc:'2026-10-21T18:30:50+00:00',dispatchInventorySha256:H,receiptSha256:H,requests},restoration:{requestId:id(14),casOwnerLeaseId:id(110),receiptSha256:H,restoredAtUtc:'2026-10-21T18:30:53+00:00',files:[{path:'D:\\Bridge\\dispatch.ps1',expectedSha256:H,actualSha256:H},{path:'D:\\Bridge\\runner.mjs',expectedSha256:H,actualSha256:H}]},release:{leaseId:id(110),receiptSha256:H,releasedAtUtc:'2026-10-21T18:30:55+00:00',released:true,terminal:true}},acquisition:{epochId:operator.authorityEpochId,leaseId:operator.leaseId,claimId:id(202),ownerSid:profile.ownerSid,experimentRoot:root,leaseDirectory:operator.leasePath,acquiredAtUtc:'2026-10-21T19:00:00+00:00',receiptSha256:H,exclusive:true},freshObservation:{requestId:id(203),leaseId:operator.leaseId,epochId:operator.authorityEpochId,receiptSha256:H,observedAtUtc:'2026-10-21T19:04:00+00:00',childExitObserved:true,exitCode:0,success:true,indeterminate:false,pid:profile.pid,processStartUtc:profile.processStartUtc,ownerSid:profile.ownerSid,hostId:profile.hostId,documentId:profile.documentId,generation:profile.generation,currentProfileHash:nativeHash(profile),modified:false,documentPath:evidence.stagingPath,savedSha256:evidence.savedSha256,objects:structuredClone(evidence.reader.objects),inventoryScope:evidence.reader.inventoryScope}};
 operator.expectedRetireEvidenceHash=nativeHash(evidence);
 return {profile,operator,evidence};
}
const build=f=>buildOperatorRetireSetup(f.profile,f.operator,f.evidence);
const repin=f=>{f.operator.expectedRetireEvidenceHash=nativeHash(f.evidence);};
test('new epoch retires prior owned artifact with distinct lease/profile hashes, without model authority',()=>{
 const f=fixture(),a=build(f);assert.notEqual(f.operator.leaseId,f.evidence.createReceipt.leaseId);assert.notEqual(f.evidence.createReceipt.profileHash,f.evidence.saveReceipt.profileHash);assert.equal(a.operatorOnly,true);assert.equal(a.automaticReplay,false);assert.deepEqual(a,build(f));
 assert.match(a.code,/table.CopyTo\(buffer,0\)/);assert.match(a.code,/!o.IsDeleted/);assert.match(a.code,/savedInventory.SequenceEqual\(expected\)/);assert.match(a.code,/DateParseHandling.None/);assert.match(a.code,/epoch.txt/);assert.match(a.code,/claim.txt/);assert.doesNotMatch(a.code,/RhinoDoc.Create\(|Delete\(/);
});
const cases=[
 ['extra code',f=>f.operator.code='anything',/invalid operator retirement binding/],
 ['wrong phase',f=>f.profile.phase='initial-empty-mm',/root-issued retire evidence/],
 ['cross-root saved path',f=>f.evidence.stagingPath='D:\\User\\saved.3dm',/retirement profile\/path binding/],
 ['save receipt path mismatch',f=>f.evidence.saveReceipt.stagingPath=root+'\\staging\\other.3dm',/save receipt path\/hash mismatch/],
 ['saved file hash mismatch',f=>f.evidence.saveReceipt.savedSha256=H,/save receipt path\/hash mismatch/],
 ['profile hash mismatch',f=>f.evidence.currentProfileHash=H,/retirement profile\/path binding/],
 ['wrong doc',f=>f.evidence.documentId=id(99),/retirement profile\/path binding/],
 ['stale finalgen',f=>f.evidence.finalGeneration=1,/retirement profile\/path binding/],
 ['discontinuous generation',f=>f.evidence.saveReceipt.inputGeneration=1,/fresh request\/final generation required/],
 ['historical lease mismatch',f=>f.evidence.saveReceipt.leaseId=id(99),/historical create\/save lease mismatch/],
 ['wrong receipt root',f=>f.evidence.createReceipt.experimentRoot='D:\\Other',/nonterminal\/unknown\/unbound receipt/],
 ['unknown save',f=>f.evidence.saveReceipt.indeterminate=true,/nonterminal\/unknown\/unbound receipt/],
 ['failed create',f=>f.evidence.createReceipt.success=false,/nonterminal\/unknown\/unbound receipt/],
 ['unobserved child',f=>f.evidence.saveReceipt.childExitObserved=false,/nonterminal\/unknown\/unbound receipt/],
 ['nonzero child',f=>f.evidence.saveReceipt.exitCode=1,/nonterminal\/unknown\/unbound receipt/],
 ['missing receipt digest',f=>f.evidence.saveReceipt.receiptSha256='',/nonterminal\/unknown\/unbound receipt/],
 ['replayed request directory',f=>{f.operator.requestId=f.evidence.saveReceipt.requestId;f.operator.requestDirectory=root+'\\requests\\'+f.operator.requestId;},/fresh request\/final generation required/],
 ['duplicate reader GUID',f=>f.evidence.reader.objects[1].id=f.evidence.reader.objects[0].id,/invalid\/duplicate\/zero GUID inventory/],
 ['zero reader GUID',f=>f.evidence.reader.objects[0].id='00000000-0000-0000-0000-000000000000',/invalid\/duplicate\/zero GUID inventory/],
 ['duplicate create GUID',f=>f.evidence.createReceipt.objectIds[1]=f.evidence.createReceipt.objectIds[0],/created\/reader inventory mismatch/],
 ['visible-only reader',f=>f.evidence.reader.inventoryScope='visible-only',/independent reader binding/],
 ['reader artifact differs',f=>f.evidence.reader.savedSha256=H,/independent reader binding/],
 ['template outside root',f=>f.profile.templatePath='D:\\User\\template.3dm',/operator path outside controlled root/],
 ['lease outside root',f=>f.operator.leasePath='D:\\User\\lease',/operator path outside controlled root/],
 ['no epoch packet',f=>delete f.evidence.epochHandoff,/root-issued retire evidence/],
 ['new epoch not exclusive',f=>f.evidence.epochHandoff.acquisition.exclusive=false,/new epoch acquisition binding/],
 ['new principal mismatch',f=>f.evidence.epochHandoff.acquisition.ownerSid='S-1-5-18',/new epoch acquisition binding/],
 ['new root mismatch',f=>f.evidence.epochHandoff.acquisition.experimentRoot='D:\\Other',/new epoch acquisition binding/],
 ['new claim missing',f=>f.evidence.epochHandoff.acquisition.claimId='',/new epoch acquisition binding/],
 ['new lease mismatch',f=>f.evidence.epochHandoff.acquisition.leaseId=id(99),/new epoch acquisition binding/],
 ['fresh read old lease',f=>f.evidence.epochHandoff.freshObservation.leaseId=id(110),/fresh epoch receipt binding/],
 ['fresh read old epoch',f=>f.evidence.epochHandoff.freshObservation.epochId=id(200),/fresh epoch receipt binding/],
 ['fresh read reused RID',f=>f.evidence.epochHandoff.freshObservation.requestId=f.operator.requestId,/fresh epoch receipt binding/],
 ['fresh read nonzero exit',f=>f.evidence.epochHandoff.freshObservation.exitCode=1,/fresh epoch receipt binding/],
 ['fresh read unknown',f=>f.evidence.epochHandoff.freshObservation.indeterminate=true,/fresh epoch receipt binding/],
 ['fresh read process differs',f=>f.evidence.epochHandoff.freshObservation.pid=15520,/handoff target continuity/],
 ['fresh read exact ticks differ',f=>f.evidence.epochHandoff.freshObservation.processStartUtc='2026-10-21T16:31:23+00:00',/handoff target continuity/],
 ['fresh read modified',f=>f.evidence.epochHandoff.freshObservation.modified=true,/handoff artifact continuity/],
 ['fresh read different inventory',f=>f.evidence.epochHandoff.freshObservation.objects[0].name='other',/handoff artifact continuity/],
 ['fresh read stale',f=>f.evidence.epochHandoff.freshObservation.observedAtUtc='2026-10-21T18:59:00+00:00',/handoff observation timing/],
 ['prior epoch same as new',f=>f.evidence.epochHandoff.prior.epochId=f.operator.authorityEpochId,/prior epoch identity/],
 ['prior lease wrong',f=>f.evidence.epochHandoff.prior.leaseId=id(99),/prior epoch identity/],
 ['prior closure incomplete',f=>f.evidence.epochHandoff.prior.closure.complete=false,/prior epoch closure incomplete/],
 ['unresolved unknown',f=>f.evidence.epochHandoff.prior.closure.requests[3].resolutionSha256=null,/prior unknown not reconciled/],
 ['prior duplicate request',f=>f.evidence.epochHandoff.prior.closure.requests[1].requestId=id(10),/prior request terminal inventory/],
 ['prior notstarted has exit',f=>f.evidence.epochHandoff.prior.closure.requests[2].exitCode=0,/prior request child state/],
 ['prior succeeded has error',f=>f.evidence.epochHandoff.prior.closure.requests[0].exitCode=1,/prior request success contradicts exit/],
 ['missing historical terminal receipt',f=>f.evidence.epochHandoff.prior.closure.requests.shift(),/historical receipt missing from closure/],
 ['restore wrong CAS owner',f=>f.evidence.epochHandoff.prior.restoration.casOwnerLeaseId=id(99),/prior bridge restoration/],
 ['restore SHA mismatch',f=>f.evidence.epochHandoff.prior.restoration.files[0].actualSha256='b'.repeat(64),/prior bridge file mismatch/],
 ['restore duplicate file',f=>f.evidence.epochHandoff.prior.restoration.files[1].path=f.evidence.epochHandoff.prior.restoration.files[0].path,/prior bridge file mismatch/],
 ['lease not released',f=>f.evidence.epochHandoff.prior.release.released=false,/prior lease release/],
 ['release unknown',f=>f.evidence.epochHandoff.prior.release.terminal=false,/prior lease release/],
 ['release before restore',f=>f.evidence.epochHandoff.prior.release.releasedAtUtc='2026-10-21T18:30:51+00:00',/prior closure restoration release ordering/],
];
for(const [name,mutate,error] of cases)test('repinned semantic denial: '+name,()=>{const f=fixture();mutate(f);repin(f);assert.throws(()=>build(f),error);});
test('digest mismatch is checked independently of all semantic denials',()=>{const f=fixture();f.operator.expectedRetireEvidenceHash='f'.repeat(64);assert.throws(()=>build(f),/operator evidence pin mismatch/);});
test('same epoch uses active acquisition, not invented historical closure',()=>{const f=fixture();f.evidence.createReceipt.leaseId=f.operator.leaseId;f.evidence.saveReceipt.leaseId=f.operator.leaseId;f.evidence.epochHandoff.mode='same-epoch';f.evidence.epochHandoff.prior=null;repin(f);assert.equal(build(f).operatorOnly,true);});

test('same-epoch fresh read cannot reuse the historical save RID even with a new root evidence pin',()=>{
 const f=fixture();f.evidence.createReceipt.leaseId=f.operator.leaseId;f.evidence.saveReceipt.leaseId=f.operator.leaseId;f.evidence.epochHandoff.mode='same-epoch';f.evidence.epochHandoff.prior=null;f.evidence.epochHandoff.freshObservation.requestId=f.evidence.saveReceipt.requestId;repin(f);assert.throws(()=>build(f),/fresh epoch receipt binding/);
});
