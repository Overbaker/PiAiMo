// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Offline acceptance math. Receipts and human labels must be independently audited. */
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const key = ref => `${ref.memoryId}@${ref.revision}`;
function unique(values, label) { requireValue(new Set(values).size === values.length, `duplicate ${label}`); }
function identity(value, label) { requireValue(typeof value === 'string' && value.trim().length > 0, `missing ${label}`); return value; }
function reference(ref) { identity(ref?.memoryId, 'memoryId'); requireValue(Number.isSafeInteger(ref.revision) && ref.revision > 0, 'invalid memory revision'); return key(ref); }
const average = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
export function percentile(values, fraction) { if (!values.length) return null; const sorted = [...values].sort((a,b) => a-b); return sorted[Math.max(0,Math.ceil(sorted.length*fraction)-1)]; }
export function wilson(successes, total) {
  if (!total) return null;
  const z = 1.959963984540054, p = successes/total, denominator = 1+z*z/total;
  const center=(p+z*z/(2*total))/denominator, radius=z*Math.sqrt((p*(1-p)+z*z/(4*total))/total)/denominator;
  return {lower:Math.max(0,center-radius),upper:Math.min(1,center+radius)};
}
function evidence(input) {
  requireValue(input?.version === 1, 'unsupported evaluation version');
  identity(input.evidence?.datasetId, 'datasetId');
  requireValue(['fixture','measured'].includes(input.evidence?.kind), 'invalid evidence kind');
  if(input.evidence.kind==='measured') {
    identity(input.evidence.sourceRevision,'sourceRevision'); identity(input.evidence.manifestDigest,'manifestDigest');
    identity(input.evidence.auditedBy,'auditedBy');
  }
  return input.evidence.kind==='measured';
}
export function evaluateTaskObjectives(input) {
  const measured=evidence(input);
  requireValue(Array.isArray(input.tasks),'tasks required');
  unique(input.tasks.map(t=>identity(t.runId,'runId')),'runId');
  unique(input.tasks.map(t=>`${identity(t.configurationId,'configurationId')}:${identity(t.pairId,'pairId')}`),'configuration/pair');
  const rows=input.tasks.map(t=>{
    requireValue(['short','long'].includes(t.taskClass),'invalid taskClass');
    identity(t.workloadId,'workloadId');
    for(const field of ['inputDigest','environmentDigest','modelDigest','policyDigest']) identity(t[field],field);
    requireValue(finite(t.acceptedAtMs),'invalid admission time');
    requireValue(t.finishedAtMs===undefined||(finite(t.finishedAtMs)&&t.finishedAtMs>=t.acceptedAtMs),'invalid finish time');
    requireValue(['succeeded','failed','cancelled','unknown','running'].includes(t.outcome),'invalid outcome');
    requireValue(typeof t.qualityPassed==='boolean','quality result required');
    requireValue(Array.isArray(t.batches),'batches required');
    unique(t.batches.map(b=>identity(b.batchId,'batchId')),'batchId');
    const end=t.finishedAtMs;
    const batches=t.batches.map(b=>{
      requireValue(finite(b.deliveredAtMs)&&b.deliveredAtMs>=t.acceptedAtMs&&(end===undefined||b.deliveredAtMs<=end),'invalid batch time');
      requireValue(typeof b.verified==='boolean','batch verification required');
      requireValue(Array.isArray(b.artifactRefs),'batch artifactRefs required');
      for(const a of b.artifactRefs){identity(a.artifactId,'artifactId');requireValue(Number.isSafeInteger(a.version)&&a.version>0,'invalid artifact version');}
      return b;
    }).filter(b=>b.verified&&b.artifactRefs.length&&typeof b.receiptId==='string'&&b.receiptId.length).sort((a,b)=>a.deliveredAtMs-b.deliveredAtMs);
    const verified=t.outcome==='succeeded'&&t.qualityPassed&&end!==undefined&&typeof t.completionReceiptId==='string'&&t.completionReceiptId.length>0;
    const moments=batches.map(b=>b.deliveredAtMs);if(verified)moments.push(end);moments.sort((a,b)=>a-b);
    const durationMs=end===undefined?null:end-t.acceptedAtMs;
    const firstUsefulMs=moments.length?moments[0]-t.acceptedAtMs:null;
    const gaps=moments.map((value,i)=>value-(i?moments[i-1]:t.acceptedAtMs));
    const maxGapMs=gaps.length?Math.max(...gaps):null;
    const deadlineMs=t.taskClass==='short'?600000:1800000;
    const timeMet=!!verified&&durationMs<=deadlineMs;
    const batchMet=!!verified&&firstUsefulMs<=120000&&maxGapMs<=300000;
    return {...t,verified:!!verified,durationMs,firstUsefulMs,maxGapMs,timeMet,batchMet,passed:timeMet&&batchMet,usefulBatches:batches.length};
  });
  const profiles=Object.fromEntries(['short','long'].map(profile=>{
    const values=rows.filter(r=>r.taskClass===profile);
    return [profile,{count:values.length,verified:values.filter(r=>r.verified).length,withinDeadline:values.filter(r=>r.timeMet).length,progressive:values.filter(r=>r.batchMet).length,successRate:values.length?values.filter(r=>r.passed).length/values.length:null,p50Ms:percentile(values.flatMap(r=>r.durationMs===null?[]:[r.durationMs]),.5),p95Ms:percentile(values.flatMap(r=>r.durationMs===null?[]:[r.durationMs]),.95),firstUsefulP95Ms:percentile(values.flatMap(r=>r.firstUsefulMs===null?[]:[r.firstUsefulMs]),.95),unfinished:values.filter(r=>r.durationMs===null).length}];
  }));
  const configs=[...new Set(rows.map(r=>r.configurationId))];
  for(const config of configs)requireValue(new Set(rows.filter(r=>r.configurationId===config).map(r=>r.policyDigest)).size===1,'configuration policy changed across trials');
  const baseline=input.baselineConfigurationId;
  const comparisons=[];
  if(baseline!==undefined){
    identity(baseline,'baselineConfigurationId');requireValue(configs.includes(baseline),'baseline missing');
    const base=rows.filter(r=>r.configurationId===baseline);
    for(const config of configs.filter(c=>c!==baseline)){
      const candidate=rows.filter(r=>r.configurationId===config);const pairs=[];const invalid=[];
      for(const b of base){const c=candidate.find(r=>r.pairId===b.pairId);if(!c){invalid.push(`missing pair ${b.pairId}`);continue;}
        if(['taskClass','workloadId','inputDigest','environmentDigest','modelDigest'].some(k=>b[k]!==c[k])){invalid.push(`incomparable pair ${b.pairId}`);continue;}
        pairs.push([b,c]);
      }
      if(candidate.some(c=>!base.some(b=>b.pairId===c.pairId)))invalid.push('unmatched candidate samples');
      const enough=['short','long'].every(kind=>pairs.filter(([b])=>b.taskClass===kind).length>=2);
      const qualityNoWorse=pairs.every(([b,c])=>!b.verified||c.verified);
      const ratios=pairs.filter(([b,c])=>b.verified&&c.verified&&b.durationMs>0).map(([b,c])=>c.durationMs/b.durationMs);
      comparisons.push({configurationId:config,matchedPairs:pairs.length,invalid,enough,qualityNoWorse,medianRatio:percentile(ratios,.5),candidateMeets: candidate.length>0&&candidate.every(c=>c.passed),eligible:measured&&enough&&!invalid.length&&qualityNoWorse&&candidate.every(c=>c.passed),p95Ms:percentile(candidate.flatMap(c=>c.durationMs===null?[]:[c.durationMs]),.95)});
    }
  }
  const eligible=comparisons.filter(c=>c.eligible&&c.medianRatio!==null&&c.medianRatio<=1).sort((a,b)=>a.p95Ms-b.p95Ms);
  const completeEvidence=measured&&['short','long'].every(k=>profiles[k].count>=2);
  return {kind:'task-objectives',evidence:input.evidence,acceptance:completeEvidence?(rows.every(r=>r.passed)?'passed':'failed'):'insufficient_evidence',profiles,comparisons,recommendedMeasuredConfiguration:eligible[0]?.configurationId??null,globalOptimalityClaim:false,rows};
}
export function evaluateRecall(input){
  const measured=evidence(input), recall=input.recall;
  requireValue(recall&&Array.isArray(recall.cases)&&Array.isArray(recall.results),'recall cases/results required');
  identity(recall.corpus?.digest,'corpus digest');identity(recall.corpus?.indexVersion,'indexVersion');
  requireValue(Array.isArray(recall.corpus.sourceTaskIds),'source tasks required');
  unique(recall.corpus.sourceTaskIds,'source task');
  unique(recall.cases.map(c=>identity(c.queryId,'queryId')),'queryId');
  unique(recall.cases.map(c=>identity(c.taskId,'taskId')),'taskId');
  // Family repeats are a correlation cluster, not additional independent cases.
  const families=new Set();
  for(const c of recall.cases){identity(c.familyId,'familyId');families.add(c.familyId);requireValue(!recall.corpus.sourceTaskIds.includes(c.taskId),'training/test task overlap');requireValue(['exact','paraphrase','negative'].includes(c.stratum),'invalid recall stratum');requireValue(Array.isArray(c.relevant),'relevance labels required');unique(c.relevant.map(reference),'relevance label');requireValue(c.stratum==='negative'?c.relevant.length===0:c.relevant.length>0,'invalid relevance labels for stratum');}
  unique(recall.results.map(r=>identity(r.queryId,'result queryId')),'result queryId');
  for(const r of recall.results){requireValue(recall.cases.some(c=>c.queryId===r.queryId),'unknown result query');requireValue(finite(r.durationMs),'invalid recall latency');requireValue(['ok','partial','timeout','unavailable'].includes(r.status),'invalid retrieval status');requireValue(Array.isArray(r.candidates),'candidates required');unique(r.candidates.map(reference),'retrieval candidate');for(const c of r.candidates)requireValue(typeof c.usable==='boolean','candidate usability required');}
  const rows=recall.cases.map(c=>{
    const r=recall.results.find(r=>r.queryId===c.queryId),relevant=new Set(c.relevant.map(key));
    // Keep returned rank positions; invalid/revoked candidates consume positions rather than inflate recall.
    const hits=k=>(r?.candidates??[]).slice(0,k).filter(v=>v.usable&&relevant.has(key(v))).length;
    const allowed=r?.status==='ok'||r?.status==='partial';
    const a=allowed?hits(1):0,b=allowed?hits(5):0;
    return {queryId:c.queryId,taskId:c.taskId,familyId:c.familyId,stratum:c.stratum,status:r?.status??'missing',durationMs:r?.durationMs??null,relevant:relevant.size,recall1:relevant.size?a/relevant.size:null,recall5:relevant.size?b/relevant.size:null,hit1:a>0,hit5:b>0,falsePositive:c.stratum==='negative'&&allowed&&(r.candidates.slice(0,5).some(v=>v.usable))};
  });
  const summarize=values=>{
    const positives=values.filter(r=>r.relevant>0),negative=values.filter(r=>r.stratum==='negative');
    // Macro-average by independent task family to avoid counting repeated paraphrases as independent support.
    const groups=[...new Set(positives.map(r=>r.familyId))].map(f=>positives.filter(r=>r.familyId===f));
    const hits=positives.filter(r=>r.hit5).length;
    return {queries:values.length,positiveQueries:positives.length,independentFamilies:groups.length,macroRecall1:average(groups.map(g=>average(g.map(r=>r.recall1)))),macroRecall5:average(groups.map(g=>average(g.map(r=>r.recall5)))),hit1:positives.length?positives.filter(r=>r.hit1).length/positives.length:null,hit5:positives.length?hits/positives.length:null,familyAllHit5Wilson95:wilson(groups.filter(g=>g.every(r=>r.hit5)).length,groups.length),negativeQueries:negative.length,falsePositiveRate:negative.length?negative.filter(r=>r.falsePositive).length/negative.length:null,completeCoverage:values.length?values.filter(r=>r.status==='ok').length/values.length:null,missing:values.filter(r=>r.status==='missing').length,p50Ms:percentile(values.flatMap(r=>r.durationMs===null?[]:[r.durationMs]),.5),p95Ms:percentile(values.flatMap(r=>r.durationMs===null?[]:[r.durationMs]),.95)};
  };
  const metrics=summarize(rows),strata=Object.fromEntries(['exact','paraphrase','negative'].map(s=>[s,summarize(rows.filter(r=>r.stratum===s))]));
  const independentLabels=recall.labels?.kind==='independent-human'&&typeof recall.labels.reviewerId==='string'&&recall.labels.reviewerId.length>0&&typeof recall.labels.digest==='string'&&recall.labels.digest.length>0;
  const enough=measured&&independentLabels&&metrics.independentFamilies>=100&&strata.exact.queries>0&&strata.paraphrase.queries>0&&strata.negative.queries>0;
  const target=metrics.macroRecall5>0.9&&metrics.hit5>0.9&&strata.exact.macroRecall5>0.9&&strata.exact.hit5>0.9&&strata.paraphrase.macroRecall5>0.9&&strata.paraphrase.hit5>0.9;
  // Coverage degradation remains visible; negative false positives are reported, never relabelled positives.
  return {kind:'recall',evidence:input.evidence,corpus:recall.corpus,acceptance:enough?(target?'passed':'failed'):'insufficient_evidence',metrics,strata,threshold:{operator:'>',value:0.9,k:5},rows};
}
export function evaluateRecovery(input){
  evidence(input);requireValue(Array.isArray(input.recovery),'recovery records required');
  unique(input.recovery.map(r=>identity(r.evidenceId,'evidenceId')),'recovery evidence');
  const latencies=[];const now=input.observedAtMs;requireValue(finite(now),'observedAtMs required');
  for(const r of input.recovery){requireValue(finite(r.intakeAtMs)&&r.intakeAtMs<=now,'invalid intake time');if(r.searchableAtMs!==undefined){requireValue(finite(r.searchableAtMs)&&r.searchableAtMs>=r.intakeAtMs&&r.searchableAtMs<=now,'invalid searchable time');latencies.push(r.searchableAtMs-r.intakeAtMs);}requireValue(['pending','searchable','failed'].includes(r.state),'invalid recovery state');requireValue((r.state==='searchable')===(r.searchableAtMs!==undefined),'recovery state/time conflict');}
  const pending=input.recovery.filter(r=>r.state==='pending');return {count:input.recovery.length,searchable:latencies.length,failed:input.recovery.filter(r=>r.state==='failed').length,pending:pending.length,oldestPendingMs:pending.length?Math.max(...pending.map(r=>now-r.intakeAtMs)):0,p50Ms:percentile(latencies,.5),p95Ms:percentile(latencies,.95),acceptance:'measurement_only'};
}
export function evaluatePerformance(input){
  evidence(input);const result={version:1,evidence:input.evidence};
  if(input.tasks)result.tasks=evaluateTaskObjectives(input);
  if(input.recall)result.recall=evaluateRecall(input);
  if(input.recovery)result.recovery=evaluateRecovery(input);
  requireValue(result.tasks||result.recall||result.recovery,'no evaluation records');
  result.acceptance=result.tasks?.acceptance==='passed'&&result.recall?.acceptance==='passed'?'passed':[result.tasks?.acceptance,result.recall?.acceptance].includes('failed')?'failed':'insufficient_evidence';
  return result;
}

export function markdownPerformanceReport(report){
  const value=v=>v===null||v===undefined?'unavailable':String(v).replaceAll('|','\\|').replaceAll('\n',' ');
  const lines=['# Task performance evaluation','',`Evidence: ${value(report.evidence.kind)} (${value(report.evidence.datasetId)})`, `Acceptance: **${value(report.acceptance)}**`, '', 'This report evaluates supplied records; real receipts and independent labels require a separate audit.'];
  if(report.tasks){lines.push('','## Delivery objectives','','| Profile | Tasks | Verified | Within deadline | Progressive | p95 ms |','|---|---:|---:|---:|---:|---:|');for(const [name,p]of Object.entries(report.tasks.profiles))lines.push(`| ${name} | ${p.count} | ${p.verified} | ${p.withinDeadline} | ${p.progressive} | ${value(p.p95Ms)} |`);lines.push('',`Best eligible measured candidate: ${value(report.tasks.recommendedMeasuredConfiguration)}. No global optimality claim.`);for(const c of report.tasks.comparisons)lines.push(`- ${value(c.configurationId)}: ${c.matchedPairs} matched pairs; eligible=${c.eligible}; median ratio=${value(c.medianRatio)}; ${value(c.invalid.join(', '))}`);}
  if(report.recall){lines.push('','## Recall','','| Stratum | Queries | Independent families | Macro Recall@5 | Hit@5 | False positive rate | p95 ms |','|---|---:|---:|---:|---:|---:|---:|');for(const [name,p]of Object.entries({all:report.recall.metrics,...report.recall.strata}))lines.push(`| ${name} | ${p.queries} | ${p.independentFamilies} | ${value(p.macroRecall5)} | ${value(p.hit5)} | ${value(p.falsePositiveRate)} | ${value(p.p95Ms)} |`);lines.push('',`Recall acceptance: ${report.recall.acceptance}. Threshold strictly >0.90; fixture or insufficient independent cases cannot pass.`);}
  if(report.recovery)lines.push('','## Recovery','',`Searchable: ${report.recovery.searchable}; pending: ${report.recovery.pending}; failed: ${report.recovery.failed}; p95=${value(report.recovery.p95Ms)} ms; oldest pending=${report.recovery.oldestPendingMs} ms. Measurement only.`);
  return lines.join('\n')+'\n';
}
