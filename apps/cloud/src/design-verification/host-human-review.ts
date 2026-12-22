// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AskInput, HostContext } from '@aimo/host-api';
import type { DesignHumanReviewBinding, DesignHumanReviewReceipt, InputQuestion } from '@aimo/contracts';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { Actor } from '../auth.js';
import type { RunRecord } from '../records.js';
import type { HostQuestionRecord } from '../host/question-service.js';
import { bindHumanReviewQuestions } from './human-review.js';
import { canonicalDesignJson } from './model.js';
import { fail } from '../store.js';
export interface HostDesignReviewScope { runId:string; projectId:string; conversationId:string; bindings:Record<string,DesignHumanReviewBinding> }
/** Durable asks resolve criterion identity against the already accepted task, never model-supplied target/version claims. */
export function bindHostHumanReviews(sessions:AiMoSessionService,context:HostContext,input:AskInput):{input:AskInput;scope?:HostDesignReviewScope} {
  if(!input.questions.some(q=>'designReview' in q&&q.designReview))return {input};
  const runId=sessions.store.get<string>('durable_active_run',context.conversationId);
  const run=runId?sessions.store.get<RunRecord>('run',runId):undefined;
  if(!run||run.projectId!==context.projectId||run.principalId!==context.principalId||run.run.conversationId!==context.conversationId)fail(403,'design_review_scope_invalid','auth','No accepted task owns this review question.');
  const bindings:Record<string,DesignHumanReviewBinding>={};
  const questions=input.questions.map(question=>{
    if(!('designReview' in question)||!question.designReview)return question;
    const requested=question.designReview as {criterionId:string};
    const criterion=run.run.frozenInput.designBasis?.criteria.find(c=>c.criterionId===requested.criterionId);
    if(!criterion||!question.options||question.options.length!==2||!['pass','revise'].every(id=>question.options!.includes(id)))fail(400,'design_review_scope_invalid','validation','Explicit review must name an accepted criterion and offer pass/revise.');
    const converted:InputQuestion={kind:'choice',questionId:question.id,prompt:question.prompt,required:true,options:[{optionId:'pass',label:'pass'},{optionId:'revise',label:'revise'}],designReview:{criterionId:criterion.criterionId,definitionDigest:criterion.definitionDigest,targets:criterion.targets}};
    const bound=bindHumanReviewQuestions(sessions,run,[converted])[0]!;
    if(bound.kind!=='choice'||!bound.designReview)throw new Error('Review binding was not established');
    bindings[question.id]=bound.designReview;
    return {...question,prompt:bound.prompt};
  });
  return {input:{questions},scope:{runId:run.run.runId,projectId:context.projectId,conversationId:context.conversationId,bindings}};
}
/** Reads the existing authorized Durable question receipt; no mirror input_answer or second review ledger. */
export function readHostHumanReviewReceipt(sessions:AiMoSessionService,actor:Actor,projectId:string,key:string):DesignHumanReviewReceipt|undefined {
  sessions.auth.authorize(actor,projectId);
  const [identity,questionId]=key.split('#');if(!identity||!questionId)return;
  const separator=identity.lastIndexOf(':');if(separator<1)return;
  const runId=identity.slice(0,separator),requestId=identity.slice(separator+1);
  const record=sessions.store.get<HostQuestionRecord>('host_question',requestId!);
  if(!record||record.state!=='answered'||!record.designReviewScope||!record.answeredAt)return;
  const scope=record.designReviewScope;if(scope.runId!==runId)return;
  const run=sessions.store.get<RunRecord>('run',scope.runId);
  if(scope.projectId!==projectId||run?.projectId!==projectId||run.principalId!==record.principalId||run.run.conversationId!==scope.conversationId)return;
  const question=record.questions.find(q=>q.id===questionId),answer=record.answers?.find(a=>a.id===questionId),binding=scope.bindings[questionId];
  if(!question||!answer||!['pass','revise'].includes(answer.answer)||!question.options?.includes(answer.answer)||!binding?.artifactRefs?.length)return;
  const criterion=run.run.frozenInput.designBasis?.criteria.find(c=>c.criterionId===binding.criterionId);
  if(!criterion||criterion.method.kind!=='review'||criterion.method.acceptanceMethod!=='human-review'||criterion.method.obligationId!==questionId||criterion.definitionDigest!==binding.definitionDigest||canonicalDesignJson(criterion.targets)!==canonicalDesignJson(binding.targets))return;
  try{for(const ref of binding.artifactRefs){if(!run.run.frozenInputRefs.some(input=>input.artifactId===ref.artifactId&&input.version===ref.version))return;const artifact=sessions.artifacts.authorize(actor,ref);if(artifact.projectId!==projectId||artifact.availability!=='available')return;}}catch{return;}
  return {runId:scope.runId,inputRequestId:requestId!,questionId,principalId:record.principalId,acceptedAt:record.answeredAt,decision:answer.answer as 'pass'|'revise',prompt:question.prompt,binding};
}
