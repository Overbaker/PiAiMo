// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignBasisScope, DesignCriterion, DesignEvaluation } from '@aimo/contracts';
import { designEvaluationFingerprint, canonicalDesignJson, type AuthorizedDesignEvidence } from './model.js';
export interface EvaluateDesignCriterionInput { scope: DesignBasisScope; criterion: DesignCriterion; evidence: AuthorizedDesignEvidence[]; now?: Date; previous?: DesignEvaluation }
type Result = { verdict: 'satisfied' | 'violated' | 'unknown'; reasonCode: string; observed?: number; expected?: number; unit?: string };
function numeric(c: DesignCriterion, e: AuthorizedDesignEvidence): Result {
  const m = c.method;
  const unknown = (reasonCode: string): Result => ({ verdict: 'unknown', reasonCode });
  if (m.kind !== 'numeric') return unknown('unsupported_method');
  if (![m.threshold,m.tolerance].every(Number.isFinite) || m.tolerance < 0) return unknown('invalid_definition');
  const rows = e.measurements ?? [];
  const values: number[] = [];
  let areaUnit: string | undefined;
  for (const target of c.targets) {
    const targetRows = rows.filter(r => r.resourceId === target.resourceId && r.version === target.version);
    if (m.metric === 'FAR' || m.metric === 'far') {
      if (m.unit !== 'dimensionless' || m.aggregation !== 'ratio') return unknown('unit_or_aggregation_mismatch');
      const areas = targetRows.filter(r => r.metric === 'grossFloorArea');
      const sites = targetRows.filter(r => r.metric === 'siteArea');
      if (areas.length !== 1 || sites.length !== 1) return unknown('incomplete_target_coverage');
      const a = areas[0]!, s = sites[0]!;
      if (!['m2','ft2','mm2','cm2'].includes(a.unit) || a.unit !== s.unit || (areaUnit !== undefined && a.unit !== areaUnit)) return unknown('unit_mismatch');
      areaUnit = a.unit;
      if (![a.value,s.value].every(Number.isFinite) || a.value < 0 || s.value <= 0) return unknown('invalid_measurement');
      // Collect numerator/denominator separately; ratio of totals is not mean of ratios.
      values.push(a.value,s.value);
    } else {
      const found = targetRows.filter(r => r.metric === m.metric);
      if (found.length !== 1) return unknown('incomplete_target_coverage');
      if (found[0]!.unit !== m.unit) return unknown('unit_mismatch');
      if (!Number.isFinite(found[0]!.value)) return unknown('invalid_measurement');
      values.push(found[0]!.value);
    }
  }
  if (!values.length) return unknown('unbound_target');
  let observed: number[];
  if (m.aggregation === 'ratio') {
    if (m.metric !== 'FAR' && m.metric !== 'far') return unknown('unsupported_metric');
    observed = [values.filter((_,i) => i % 2 === 0).reduce((a,b)=>a+b,0) / values.filter((_,i) => i % 2 === 1).reduce((a,b)=>a+b,0)];
  } else if (m.aggregation === 'sum') observed = [values.reduce((a,b)=>a+b,0)];
  else if (m.aggregation === 'mean') observed = [values.reduce((a,b)=>a+b,0)/values.length];
  else observed = values;
  if (!observed.every(Number.isFinite)) return unknown('invalid_measurement');
  const pass = (v: number) => { switch(m.comparator) {
    case '<=': return v <= m.threshold+m.tolerance; case '<': return v < m.threshold+m.tolerance;
    case '>=': return v >= m.threshold-m.tolerance; case '>': return v > m.threshold-m.tolerance;
    case '==': return Math.abs(v-m.threshold) <= m.tolerance;
  }};
  const failed = observed.find(v => !pass(v));
  return {verdict: failed === undefined ? 'satisfied' : 'violated',reasonCode:'measured',observed:failed ?? observed[0],expected:m.threshold,unit:m.unit};
}
export function evaluateDesignCriterion(input: EvaluateDesignCriterionInput): DesignEvaluation {
  const { scope, criterion: c } = input;
  const now = input.now ?? new Date();
  const fingerprint = designEvaluationFingerprint(scope,c);
  const base: DesignEvaluation = {criterionId:c.criterionId,definitionDigest:c.definitionDigest,dependencyFingerprint:fingerprint,verdict:'unknown',reasonCode:'missing_evidence',evidenceRefs:[],evaluatedAt:now.toISOString(),nextAction:'check_condition'};
  if (!c.targets.length || c.targets.some(t=>t.projectId!==scope.projectId)) return {...base,reasonCode:'invalid_target_scope',nextAction:'clarify_definition'};
  const admitted = input.evidence.filter(e=>e.admitted === true);
  const superseded = new Set(admitted.flatMap(e=>e.supersedes ?? []));
  const current = admitted.filter(e=>e.dependencyFingerprint===fingerprint && !superseded.has(e.evidenceRef) && Number.isFinite(Date.parse(e.observedAt)) && Date.parse(e.observedAt)<=now.getTime() && (!e.freshUntil || Date.parse(e.freshUntil)>now.getTime()));
  const unique = new Map<string, AuthorizedDesignEvidence>();
  for (const e of current) {
    const prior=unique.get(e.evidenceRef);
    if(prior && canonicalDesignJson(prior)!==canonicalDesignJson(e)) return {...base,reasonCode:'conflicting_evidence'};
    unique.set(e.evidenceRef,e);
  }
  const results = [...unique.values()].map(e=>({e,result:c.method.kind==='numeric' ? numeric(c,e) : c.method.kind==='review' ?
    e.review && e.review.obligationId===c.method.obligationId && e.review.acceptanceMethod===c.method.acceptanceMethod ? {verdict:e.review.accepted?'satisfied':'violated',reasonCode:'reviewed'} as Result : {verdict:'unknown',reasonCode:'missing_review'} as Result :
    e.fact?.complete && e.fact.acceptanceMethod===c.method.acceptanceMethod ? {verdict:e.fact.accepted?'satisfied':'violated',reasonCode:'observed_fact'} as Result : {verdict:'unknown',reasonCode:'incomplete_observation'} as Result}));
  if(results.length) {
    const signatures=new Set(results.map(r=>canonicalDesignJson({result:r.result,measurements:r.e.measurements ? [...r.e.measurements].sort((a,b)=>canonicalDesignJson(a).localeCompare(canonicalDesignJson(b))) : undefined})));
    if(signatures.size>1) return {...base,reasonCode:'conflicting_evidence',evidenceRefs:[...unique.keys()].sort()};
    const sorted=results.sort((a,b)=>a.e.observedAt.localeCompare(b.e.observedAt));
    const first=sorted[0]!;
    const expiries=sorted.flatMap(r=>r.e.freshUntil?[r.e.freshUntil]:[]).sort();
    return {...base,...first.result,evidenceRefs:[...unique.keys()].sort(),observedAt:first.e.observedAt,...(expiries[0]?{freshUntil:expiries[0]}:{}),nextAction:first.result.verdict==='satisfied'?'inspect_evidence':first.result.verdict==='violated'?'correct_condition':'check_condition'};
  }
  if (input.previous && ['satisfied','violated','stale'].includes(input.previous.verdict)) return {...base,verdict:'stale',reasonCode:input.previous.dependencyFingerprint===fingerprint?'observation_expired':'dependencies_changed',evidenceRefs:input.previous.evidenceRefs,observedAt:input.previous.observedAt};
  return base;
}
