// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, DesignCriterion, InputQuestion } from '@aimo/contracts';
import type { RunRecord } from '../records.js';
import type { CloudServices } from '../services/index.js';
type AiMoSessionService = Pick<CloudServices, 'store' | 'auth' | 'artifacts' | 'devices' | 'project' | 'options' | 'getRun' | 'getExecutionResult' | 'getWorkingSet'>;
import type { ProjectResource } from '../design-workflows/model.js';
import { canonicalDesignJson } from './model.js';
import { fail } from '../store.js';
/** Optional human-review choices must be explicitly bound to the accepted definition and pinned source artifacts. */
export function bindHumanReviewQuestions(sessions:AiMoSessionService,record:RunRecord,questions:InputQuestion[]):InputQuestion[] {
  return questions.map(question=>{
    if(question.kind!=='choice'||!('designReview' in question)||!question.designReview)return question;
    const binding=question.designReview as {criterionId:string;definitionDigest:string;targets:DesignCriterion['targets']};
    const criterion=record.run.frozenInput.designBasis?.criteria.find(c=>c.criterionId===binding.criterionId);
    if(!criterion||criterion.method.kind!=='review'||criterion.method.acceptanceMethod!=='human-review'||criterion.method.obligationId!==question.questionId||criterion.definitionDigest!==binding.definitionDigest||canonicalDesignJson(criterion.targets)!==canonicalDesignJson(binding.targets)||question.options.length!==2||!['pass','revise'].every(id=>question.options.some(o=>o.optionId===id)))fail(400,'design_review_scope_invalid','validation','Review question must match its accepted criterion and offer pass or revise.');
    const artifacts:ArtifactRef[]=[];
    for(const target of criterion.targets){
      const resource=sessions.store.get<ProjectResource>('design_resource',target.resourceId);
      if(target.projectId!==record.projectId||!resource||resource.projectId!==record.projectId||resource.liveDocument||!resource.artifactRef||![String(resource.artifactRef.version),`artifact:${resource.artifactRef.artifactId}@${resource.artifactRef.version}`].includes(target.version))fail(400,'design_review_scope_unavailable','validation','Human review requires pinned immutable artifacts; live review requires a captured immutable result.');
      const artifact=sessions.artifacts.authorize({kind:'user',principalId:record.principalId,sessionId:'',csrfToken:''},resource.artifactRef);
      if(artifact.projectId!==record.projectId||artifact.availability!=='available'||!record.run.frozenInputRefs.some(ref=>ref.artifactId===artifact.artifactId&&ref.version===artifact.version))fail(400,'design_review_source_unavailable','validation','Review source must be one of the accepted immutable run inputs.');
      artifacts.push({artifactId:artifact.artifactId,version:artifact.version});
    }
    const label=(option:{optionId:string;label:string})=>({...option,label:option.optionId==='pass'?'人工审查：满足要求':'人工审查：需要修改'});
    return {...question,designReview:{...binding,artifactRefs:artifacts},prompt:`请审查「${criterion.source.title??criterion.criterionId}」的指定成果是否满足已接受的要求。\n${question.prompt}`,options:[label(question.options[0]),label(question.options[1]!)] as [{optionId:string;label:string},{optionId:string;label:string}]};
  });
}

/** Only an authenticated server answer to the retained, typed question is an explicit human review. */
export function readHumanReviewReceipt(sessions:AiMoSessionService,actor:import('../auth.js').Actor,projectId:string,key:string):import('@aimo/contracts').DesignHumanReviewReceipt|undefined {
  sessions.auth.authorize(actor,projectId);
  const [storageKey,questionId]=key.split('#');
  const answer=sessions.store.get<import('../records.js').InputAnswerRecord>('input_answer',storageKey!);
  if(!answer||storageKey!==answer.runId+':'+answer.inputRequestId)return;
  const run=sessions.store.get<RunRecord>('run',answer.runId);
  if(!run||run.projectId!==projectId||answer.principalId!==run.principalId)return;
  const request=sessions.store.get<import('@aimo/contracts').InputRequest>('deferred_input_request',storageKey!)??run.run.inputRequest;
  const questions=answer.designReviewQuestions ?? (request?.inputRequestId===answer.inputRequestId&&request.status==='answered'&&request.inputRevision===answer.inputRevision+1?request.questions:undefined);
  if(!questions)return;
  for(const response of answer.answers){
    if((questionId&&response.questionId!==questionId)||response.kind!=='choice'||!['pass','revise'].includes(response.optionId))continue;
    const question=questions.find(q=>q.questionId===response.questionId);
    if(question?.kind!=='choice'||!question.designReview||!question.options.some(o=>o.optionId===response.optionId))continue;
    const binding=question.designReview;
    const criterion=run.run.frozenInput.designBasis?.criteria.find(c=>c.criterionId===binding.criterionId);
    if(!criterion||criterion.method.kind!=='review'||criterion.method.acceptanceMethod!=='human-review'||criterion.method.obligationId!==question.questionId||criterion.definitionDigest!==binding.definitionDigest||canonicalDesignJson(criterion.targets)!==canonicalDesignJson(binding.targets)||!binding.artifactRefs?.length)continue;
    try{
      if(binding.artifactRefs.some(ref=>!run.run.frozenInputRefs.some(input=>input.artifactId===ref.artifactId&&input.version===ref.version)))continue;
      for(const ref of binding.artifactRefs){const artifact=sessions.artifacts.authorize(actor,ref);if(artifact.projectId!==projectId||artifact.availability!=='available')throw new Error('Unavailable review input');}
      return {runId:answer.runId,inputRequestId:answer.inputRequestId,questionId:question.questionId,principalId:answer.principalId,acceptedAt:answer.acceptedAt,decision:response.optionId as 'pass'|'revise',prompt:question.prompt,binding};
    }catch{/* Missing/revoked immutable sources cannot support a current review. */}
  }
  return;
}
