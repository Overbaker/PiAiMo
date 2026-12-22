// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, type DesignBasisRequirement, type DesignBasisScope, type DesignCriterion, type DesignVerificationIssue, type DesignVerificationProjection } from '@aimo/contracts';
import { designDigest } from './model.js';
export interface DesignBasisFile { path: string; content: string }
export interface DesignBasisReadResult { requirements: DesignBasisRequirement[]; scope: DesignBasisScope; criteria: DesignCriterion[]; coverage: DesignVerificationProjection['coverage']; issues: DesignVerificationIssue[]; sourceRefs: Array<{path:string;digest:string}> }
interface Section { path:string; line:number; title:string; text:string; mode:string }
/** Pure reader. Caller owns sandboxed reads, consistent manifest, and project authorization. */
export function readDesignBasis(input:{projectId:string;files:DesignBasisFile[];directionId?:string}):DesignBasisReadResult {
  const issues:DesignVerificationIssue[]=[];
  const selected=input.files.filter(f=>/^openspec\/specs\/(?:[^/]+\/)+spec\.md$/.test(f.path) || (input.directionId && f.path.startsWith('openspec/changes/'+input.directionId+'/specs/') && f.path.endsWith('/spec.md'))).sort((a,b)=>a.path.localeCompare(b.path));
  const scope:DesignBasisScope={projectId:input.projectId,...(input.directionId?{directionId:input.directionId}:{}),sourceDigest:designDigest(selected)};
  if(input.directionId&&!selected.some(file=>file.path.startsWith('openspec/changes/'+input.directionId+'/specs/')))issues.push({code:'direction_unavailable',message:'Selected direction has no available specification overlay.'});
  const sourceRefs=selected.map(f=>({path:f.path,digest:designDigest(f.content)}));
  const sections:Section[]=[];
  for(const f of selected) {
    const lines=f.content.split('\n'); let mode='BASE', active:Section|undefined;
    for(let i=0;i<lines.length;i++) {
      const l=lines[i]!; const change=/^## (ADDED|MODIFIED|REMOVED) Requirements\s*$/.exec(l);
      if(change){mode=change[1]!;active=undefined;continue;}
      const title=/^### Requirement:\s*(.+)$/.exec(l);
      if(title){active={path:f.path,line:i+1,title:title[1]!,text:'',mode};sections.push(active);}
      else if(active) active.text+=l+'\n';
    }
  }
  const inventory=new Map<string,DesignBasisRequirement>();
  const effective=new Map<string,{criteria:DesignCriterion[];section:Section}>();
  let undefinedCoverage=false;
  const seenLayer=new Set<string>();
  for(const section of sections.sort((a,b)=>(a.path.includes('/changes/')?1:0)-(b.path.includes('/changes/')?1:0))) {
    const fallback='legacy:'+designDigest({path:section.path.replace(/^openspec\/changes\/[^/]+\/specs\//,'openspec/specs/'),title:section.title}).slice(7);
    const readable=section.text.replace(/```aimo-criteria\s*\n[\s\S]*?```/g,'').trim();
    const item:DesignBasisRequirement={requirementId:fallback,title:section.title,text:readable,source:{path:section.path,line:section.line,title:section.title},coverage:'undefined',criterionIds:[]};
    const previousByTitle=[...inventory].filter(([,v])=>v.title===section.title&&v.source.path.replace(/^openspec\/changes\/[^/]+\/specs\//,'openspec/specs/')===section.path.replace(/^openspec\/changes\/[^/]+\/specs\//,'openspec/specs/'));
    if(section.mode==='MODIFIED'&&previousByTitle.length===1){const oldId=previousByTitle[0]![0];item.requirementId=oldId;}
    inventory.set(item.requirementId,item);
    const blocks=[...section.text.matchAll(/```aimo-criteria\s*\n([\s\S]*?)```/g)];
    const issue=(code:string,message:string)=>{if(section.mode==='MODIFIED')effective.delete(item.requirementId);issues.push({code,message,path:section.path,line:section.line});};
    if(!blocks.length){
      // Standard OpenSpec REMOVED sections identify their baseline requirement by heading.
      if(section.mode==='REMOVED') {
        const matches=previousByTitle;
        inventory.delete(item.requirementId);
        if(matches.length===1){const removed=matches[0]![0];effective.delete(removed);inventory.delete(removed);continue;}
        issue('invalid_overlay','Removed requirement has no unambiguous baseline identity');continue;
      }
      if(section.mode==='MODIFIED')effective.delete(item.requirementId);
      undefinedCoverage=true;issue('undefined_coverage','Requirement has no structured acceptance definition');continue;
    }
    if(blocks.length!==1){issue('ambiguous_definition','Requirement must contain one criteria block');continue;}
    let block:{schemaVersion?:unknown;requirementId?:unknown;criteria?:unknown;coverage?:unknown;definitionStatus?:unknown;intentDigest?:unknown};
    try{block=JSON.parse(blocks[0]![1]!);}catch{issue('malformed_definition','Criteria block is not valid JSON');continue;}
    if(block.schemaVersion!==1 || typeof block.requirementId!=='string' || !block.requirementId || !Array.isArray(block.criteria)){issue('malformed_definition','Criteria block requires schemaVersion 1, stable requirementId and criteria array');continue;}
    const id=block.requirementId;
    inventory.delete(item.requirementId);item.requirementId=id;inventory.set(id,item);
    const layer=(section.path.includes('/changes/')?'overlay:':'base:')+id;
    if(seenLayer.has(layer)){effective.delete(id);issue('duplicate_requirement','Duplicate effective requirement identity: '+id);continue;}
    seenLayer.add(layer);
    if(section.mode==='REMOVED') {inventory.delete(id);if(!effective.delete(id))issue('invalid_overlay','Removed requirement does not exist: '+id);continue;}
    if(section.mode==='MODIFIED' && !effective.has(id)){issue('invalid_overlay','Modified requirement does not exist: '+id);continue;}
    if(section.mode==='ADDED' && effective.has(id)){issue('invalid_overlay','Added requirement already exists: '+id);continue;}
    const prose=section.text.replace(/```aimo-criteria\s*\n[\s\S]*?```/g,'').replace(/^\s*#+\s*/gm,'').replace(/\s+/g,' ').trim();
    if(block.definitionStatus==='conflict' || (block.intentDigest!==undefined && block.intentDigest!==designDigest(prose))){effective.delete(id);issue('definition_conflict','Readable intent and structured acceptance require clarification');continue;}
    const criterionIssueStart=issues.length;
    const criteria:DesignCriterion[]=[];
    for(const raw of block.criteria){
      if(!raw || typeof raw!=='object' || Array.isArray(raw)){issue('malformed_definition','Criterion must be an object');continue;}
      const definition={...raw,requirementId:id};
      const c={...definition,definitionDigest:designDigest({definition,prose}),source:{path:section.path,line:section.line,title:section.title}};
      try{assertContract('DesignCriterion',c);}catch{issue('malformed_definition','Criterion is missing a valid method, identity, unit or target');continue;}
      const valid=c as DesignCriterion;
      if(valid.targets.some(t=>t.projectId!==input.projectId)){issue('cross_project_target','Criterion references a different project');continue;}
      if(new Set(valid.targets.map(t=>t.resourceId+':'+(t.anchorId??''))).size!==valid.targets.length){issue('duplicate_target','Criterion repeats a target identity');continue;}
      criteria.push(valid);
    }
    if(!block.criteria.length && block.coverage!=='known-none'){undefinedCoverage=true;issue('undefined_coverage','Empty criteria do not establish known-none coverage');}
    item.criterionIds=criteria.map(c=>c.criterionId);
    item.coverage=issues.length!==criterionIssueStart?'undefined':criteria.length?'defined':block.coverage==='known-none'?'known-none':'undefined';
    effective.set(id,{criteria,section});
  }
  const all=[...effective.values()].flatMap(v=>v.criteria);
  const duplicateIds=new Set(all.filter((c,i)=>all.findIndex(o=>o.criterionId===c.criterionId)!==i).map(c=>c.criterionId));
  for(const c of all.filter(c=>duplicateIds.has(c.criterionId))) issues.push({code:'duplicate_criterion',message:'Conflicting criterion identity: '+c.criterionId,path:c.source.path,line:c.source.line});
  const criteria=all.filter(c=>!duplicateIds.has(c.criterionId));
  for(const item of inventory.values()){if(item.criterionIds.some(id=>duplicateIds.has(id))){item.coverage='undefined';item.criterionIds=item.criterionIds.filter(id=>!duplicateIds.has(id));}}
  const requirements=[...inventory.values()];
  const coverage=!selected.length || !sections.length || !effective.size || undefinedCoverage || issues.length ? 'undefined' : criteria.length ? 'complete' : 'known-none';
  return {scope,criteria,coverage,issues,sourceRefs,requirements};
}
