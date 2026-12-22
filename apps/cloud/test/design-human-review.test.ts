// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DesignCriterion, InputQuestion } from '@aimo/contracts';
import type { AiMoSessionService } from '../src/sessions.js';
import type { RunRecord } from '../src/records.js';
import { bindHumanReviewQuestions,readHumanReviewReceipt } from '../src/design-verification/human-review.js';
import { collectDesignEvidence } from '../src/design-verification/evidence-adapters.js';
import { evaluateDesignCriterion } from '../src/design-verification/evaluate.js';
const scope={projectId:'p',sourceDigest:'s'};
const actor={kind:'user' as const,principalId:'u',sessionId:'s',csrfToken:'c'};
const c:DesignCriterion={criterionId:'court',requirementId:'courtyard',definitionDigest:'d',importance:'required',targets:[{projectId:'p',resourceId:'image',version:'artifact:image-art@1'}],method:{kind:'review',acceptanceMethod:'human-review',obligationId:'court-review'},source:{path:'openspec/specs/court/spec.md',line:1,title:'保留庭院'}};
const question:InputQuestion={questionId:'court-review',kind:'choice',prompt:'庭院是否满足要求？',required:true,options:[{optionId:'pass',label:'pass'},{optionId:'revise',label:'revise'}],designReview:{criterionId:c.criterionId,definitionDigest:c.definitionDigest,targets:c.targets}};
function harness(){
 const artifact={artifactId:'image-art',version:1,projectId:'p',availability:'available'};
 const resource:any={projectId:'p',artifactRef:{artifactId:'image-art',version:1}};
 const run:any={projectId:'p',principalId:'u',run:{runId:'run',frozenInputRefs:[{artifactId:'image-art',version:1}],frozenInput:{designBasis:{scope,criteria:[c],coverage:'complete',sourceRefs:[]}}}};
 const answer:any={runId:'run',inputRequestId:'request',inputRevision:0,principalId:'u',acceptedAt:'2026-01-01T00:00:00Z',answers:[{questionId:'court-review',kind:'choice',optionId:'pass'}]};
 const sessions={auth:{authorize(_a:unknown,p:string){assert.equal(p,'p');}},store:{get(kind:string){return kind==='run'?run:kind==='design_resource'?resource:kind==='input_answer'?answer:undefined;},all(kind:string){return kind==='input_answer'?[answer]:[];}},artifacts:{authorize(){return artifact;}}} as unknown as AiMoSessionService;
 const questions=bindHumanReviewQuestions(sessions,run as RunRecord,[question]);
 run.run.inputRequest={inputRequestId:'request',runId:'run',inputRevision:1,status:'answered',questions};
 return {sessions,run,answer,resource};
}
test('explicit typed human question and initiator receipt support pinned static review',()=>{
 const h=harness();const receipt=readHumanReviewReceipt(h.sessions,actor,'p','run:request#court-review');assert.equal(receipt?.decision,'pass');assert.equal(receipt?.binding.artifactRefs?.[0]?.artifactId,'image-art');
 const result=collectDesignEvidence(h.sessions,actor,'p',c,scope,new Date('2026-01-01T00:00:10Z'));assert.equal(result.evidence.length,1);assert.equal(evaluateDesignCriterion({scope,criterion:c,evidence:result.evidence,now:new Date('2026-01-02')}).verdict,'satisfied');
 h.answer.answers[0].optionId='revise';assert.equal(evaluateDesignCriterion({scope,criterion:c,evidence:collectDesignEvidence(h.sessions,actor,'p',c,scope,new Date('2026-01-02')).evidence}).verdict,'violated');
});
test('unrelated choice, wrong signer, changed scope, assumed choice and reviewer text never sign acceptance',()=>{
 for(const mutate of [(h:ReturnType<typeof harness>)=>delete h.run.run.inputRequest.questions[0].designReview,(h:ReturnType<typeof harness>)=>h.answer.principalId='other',(h:ReturnType<typeof harness>)=>h.run.run.inputRequest.questions[0].designReview.definitionDigest='wrong',(h:ReturnType<typeof harness>)=>h.run.run.inputRequest.status='open',(h:ReturnType<typeof harness>)=>h.answer.answers=[{questionId:'court-review',kind:'text',text:'Alice says pass'}]]){const h=harness();mutate(h);assert.equal(readHumanReviewReceipt(h.sessions,actor,'p','run:request#court-review'),undefined);}
});
test('binder rejects live or incorrectly versioned objects and preserves ordinary questions',()=>{
 const h=harness();const ordinary:InputQuestion={questionId:'ordinary',kind:'text',prompt:'Which material?',required:false};assert.deepEqual(bindHumanReviewQuestions(h.sessions,h.run,[ordinary]),[ordinary]);
 h.resource.liveDocument={documentId:'doc'};assert.throws(()=>bindHumanReviewQuestions(h.sessions,h.run,[question]),/pinned immutable/);
 delete h.resource.liveDocument;h.resource.artifactRef.version=2;assert.throws(()=>bindHumanReviewQuestions(h.sessions,h.run,[question]),/pinned immutable/);
});
test('authenticated question snapshot survives subsequent prompts and restart reconstruction',()=>{
 const h=harness();h.answer.designReviewQuestions=structuredClone(h.run.run.inputRequest.questions);
 h.run.run.inputRequest={inputRequestId:'next',status:'open',inputRevision:0,questions:[]};
 assert.equal(readHumanReviewReceipt(h.sessions,actor,'p','run:request#court-review')?.decision,'pass');
 const copied=JSON.parse(JSON.stringify(h.answer));h.answer.designReviewQuestions=copied.designReviewQuestions;
 assert.equal(readHumanReviewReceipt(h.sessions,actor,'p','run:request#court-review')?.binding.definitionDigest,'d');
});
test('human approval stays bound to artifact A when resource now points to B with same version or is deleted',()=>{
 const h=harness();h.answer.designReviewQuestions=structuredClone(h.run.run.inputRequest.questions);
 h.resource.artifactRef={artifactId:'B',version:1};
 const current={...c,targets:[{...c.targets[0]!,version:'artifact:B@1'}]};
 const got=collectDesignEvidence(h.sessions,actor,'p',current,scope,new Date('2026-01-02'));assert.equal(got.evidence.length,1);
 assert.equal(got.evidence[0]!.criterion?.targets[0]!.version,'artifact:image-art@1');
 const old=evaluateDesignCriterion({scope,criterion:c,evidence:got.evidence,now:new Date('2026-01-02')});assert.equal(old.verdict,'satisfied');assert.equal(evaluateDesignCriterion({scope,criterion:current,evidence:got.evidence,previous:old,now:new Date('2026-01-02')}).verdict,'stale');
 const get=h.sessions.store.get.bind(h.sessions.store);(h.sessions.store as any).get=(kind:string,id:string)=>kind==='design_resource'?undefined:get(kind,id);
 assert.equal(collectDesignEvidence(h.sessions,actor,'p',current,scope,new Date('2026-01-02')).evidence.length,1);
});
