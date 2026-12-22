// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionQuestionService,type HostQuestionRecord } from '../src/host/question-service.js';
import { bindHostHumanReviews,readHostHumanReviewReceipt } from '../src/design-verification/host-human-review.js';
import { collectDesignEvidence } from '../src/design-verification/evidence-adapters.js';
import { evaluateDesignCriterion } from '../src/design-verification/evaluate.js';
import { context,actor,interactionFixture,value } from './host-interaction-fixture.js';
import type { AiMoSessionService } from '../src/sessions.js';
import type { DesignCriterion } from '@aimo/contracts';
const scope={projectId:context.projectId,sourceDigest:'s'};
const criterion:DesignCriterion={criterionId:'court',requirementId:'court',importance:'required',definitionDigest:'d',source:{path:'openspec/specs/court/spec.md',line:1},targets:[{projectId:context.projectId,resourceId:'image',version:'artifact:preview@1'}],method:{kind:'review',acceptanceMethod:'human-review',obligationId:'review-court'}};
test('Durable default ask/answer validates typed scope and yields restart-safe authorized human review',async()=>{
 const f=interactionFixture();try{
  const sessions={store:f.store,auth:{authorize(a:typeof actor,p:string){assert.equal(a.principalId,actor.principalId);assert.equal(p,context.projectId);}},artifacts:{authorize(){return {projectId:context.projectId,artifactId:'preview',version:1,availability:'available'};}}} as unknown as AiMoSessionService;
  f.store.put('run','run',{projectId:context.projectId,principalId:context.principalId,run:{runId:'run',conversationId:context.conversationId,frozenInputRefs:[{artifactId:'preview',version:1}],frozenInput:{designBasis:{scope,criteria:[criterion],coverage:'complete',sourceRefs:[]}}}});
  f.store.put('durable_active_run',context.conversationId,'run');f.store.put('design_resource','image',{projectId:context.projectId,artifactRef:{artifactId:'preview',version:1}});
  const records:HostQuestionRecord[]=[];const port={async opened(_c:unknown,q:HostQuestionRecord){records.push(q);},async deliver(){}};
  const make=()=>new SessionQuestionService(f.store,f.authority,f.gate,port,f.scope,(ctx,input)=>bindHostHumanReviews(sessions,ctx,input));
  let service=make();const input={questions:[{id:'review-court',kind:'preference' as const,prompt:'请确认庭院',options:['pass','revise'],default:'pass',designReview:{criterionId:'court'}}]};
  value(await service.ask(context,input));const record=records.at(-1)!;
  assert.equal(readHostHumanReviewReceipt(sessions,actor,context.projectId,'run:'+record.requestId+'#review-court'),undefined);
  assert.equal((await service.answer({...context,principalId:'other'},{requestId:record.requestId,expectedRevision:record.revision,answers:[{id:'review-court',answer:'pass'}]})).ok,false);
  value(await service.answer(context,{requestId:record.requestId,expectedRevision:record.revision,answers:[{id:'review-court',answer:'pass'}]}));
  service=make();value(await service.recover(context));
  const receipt=readHostHumanReviewReceipt(sessions,actor,context.projectId,'run:'+record.requestId+'#review-court');assert.equal(receipt?.decision,'pass');assert.equal(readHostHumanReviewReceipt(sessions,actor,context.projectId,'other:'+record.requestId+'#review-court'),undefined);
  const evidence=collectDesignEvidence(sessions,actor,context.projectId,criterion,scope,new Date()).evidence;assert.equal(evidence.length,1);assert.equal(evaluateDesignCriterion({scope,criterion,evidence}).verdict,'satisfied');
  assert.equal((await service.ask(context,{questions:[{...input.questions[0]!,designReview:{criterionId:'court',forged:true}}]} as never)).ok,false);
  assert.equal((await service.ask(context,{questions:[{...input.questions[0]!,designReview:{criterionId:'other'}}]})).ok,false);
 }finally{f.close();}
});
