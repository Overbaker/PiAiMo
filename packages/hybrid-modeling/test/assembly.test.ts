// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptShapeCandidates, combineShapeCandidates, snapshot, type ShapeAssembly, type ShapeCandidate } from '../src/core/index.js';
import { asset } from './helpers.js';
const base=():ShapeAssembly=>({revision:'base',intentRevision:'intent',interfaceRevision:'seam',parts:['roof','facade'].map(id=>({id,revision:'1',source:asset(id),active:asset(id),topologyRevision:'t1',parameters:{},editable:[],lineage:[]}))});
const candidate=(id:string):ShapeCandidate=>({id:'candidate-'+id,baselineRevision:'base',intentRevision:'intent',interfaceRevision:'seam',readSet:{[id]:'1'},replaces:[id],parts:[{...base().parts.find(p=>p.id===id)!,revision:'2',active:asset(id+'-new'),editable:['rise'],lineage:[id]}]});

test('combines independent parts, preserves originals and rejects competing or stale candidates',()=>{
  const original=base(),result=combineShapeCandidates(original,[candidate('roof'),candidate('facade')],'v2');
  assert.equal(result.parts.length,2);assert.ok(result.parts.every(p=>p.revision==='2'));
  assert.ok(original.parts.every(p=>p.revision==='1'));assert.equal(result.parts[0].source.id,'roof');
  assert.throws(()=>combineShapeCandidates(original,[candidate('roof'),candidate('roof')],'v2'),/conflicting_candidates/);
  assert.throws(()=>combineShapeCandidates(original,[{...candidate('roof'),interfaceRevision:'old'}],'v2'),/stale_candidate/);
  assert.throws(()=>combineShapeCandidates(original,[{...candidate('roof'),readSet:{}}],'v2'),/missing_replacement_dependency/);
});

test('global evaluation failure or baseline change cannot replace accepted model',async()=>{
  let active=snapshot(base());const store={get:()=>active,compareAndSwap:(rev:string,next:ShapeAssembly)=>{if(active.revision!==rev)return false;active=next;return true;}};
  await assert.rejects(()=>acceptShapeCandidates(store,[candidate('roof')],'v2','profile',async()=>({assemblyRevision:'v2',profile:'profile',passed:false,diagnostics:['seam gap']})),/assembly_verification_failed/);
  assert.equal(active.revision,'base');
  await assert.rejects(()=>acceptShapeCandidates(store,[candidate('roof')],'v2','profile',async()=>{active={...active,revision:'concurrent'};return {assemblyRevision:'v2',profile:'profile',passed:true,diagnostics:[]};}),/stale_candidate/);
  assert.equal(active.revision,'concurrent');
});

test('split part requires lineage and no old face identity is automatically inherited',()=>{
  const c=candidate('roof');c.parts=[{...c.parts[0],id:'roof-left'},{...c.parts[0],id:'roof-right'}];
  const result=combineShapeCandidates(base(),[c],'v2');assert.deepEqual(result.parts.map(p=>p.id),['facade','roof-left','roof-right']);
  c.parts[0].lineage=[];assert.throws(()=>combineShapeCandidates(base(),[c],'v2'),/missing_part_lineage/);
});
