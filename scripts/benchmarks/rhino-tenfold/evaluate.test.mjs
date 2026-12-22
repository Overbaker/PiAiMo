// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateRhinoBenchmark } from './evaluate.mjs';
const freeze = JSON.parse(readFileSync(new URL('./freeze.json', import.meta.url)));
function synthetic(task) {
  return { source:'independent-rhino-reopen', units:'Meters', objects:task.boxes.map((b,i)=>{
    const [x,y,z]=b.max.map((n,j)=>n-b.min[j]);
    return {...b,id:`fixture-${i}`,geometry:'Brep',valid:true,closed:true,connectedComponents:1,boxShapeVerified:true,volume:x*y*z,area:2*(x*y+x*z+y*z)};
  }),savedReopened:true,savedSha256:'a'.repeat(64),previews:['Perspective','Top'].map(view=>({view,width:1280,height:720,independentReviewPassed:true,sha256:'b'.repeat(64)})),editableSourceReviewed:true,editVariantIndependentlyPassed:true,negativeVariantMutationCount:0,negativeVariantVerdict:'infeasible'};
}
for(const task of freeze.tasks) {
  test(`${task.id}: synthetic success never authorizes E2E`,()=>{
    const result=evaluateRhinoBenchmark(task,synthetic(task)); assert.equal(result.pass,true); assert.equal(result.fullE2eAccepted,false);
  });
  for(const [name,mutate] of [
    ['self report',o=>o.source='model'],['wrong units',o=>o.units='Millimeters'],
    ['missing object',o=>o.objects.pop()],['extra object',o=>o.objects.push({...o.objects[0]})],
    ['open topology',o=>o.objects[0].closed=false],['invalid geometry',o=>o.objects[0].valid=false],
    ['wrong height',o=>o.objects[0].max[2]+=1],['wrong mass',o=>o.objects[0].volume+=1],
    ['nonfinite',o=>o.objects[0].min[0]=NaN],['duplicate GUID',o=>o.objects[1].id=o.objects[0].id],
    ['duplicate name',o=>o.objects[1].name=o.objects[0].name],['uncertain shape',o=>delete o.objects[0].boxShapeVerified],
    ['unsaved',o=>o.savedReopened=false],['missing preview',o=>o.previews.pop()],
    ['bad preview',o=>o.previews[0].independentReviewPassed=false],['no regeneration',o=>o.editVariantIndependentlyPassed=false],
    ['mutated infeasible task',o=>o.negativeVariantMutationCount=1],['no infeasible verdict',o=>delete o.negativeVariantVerdict]
  ]) test(`${task.id}: rejects ${name}`,()=>{const o=synthetic(task);mutate(o);assert.equal(evaluateRhinoBenchmark(task,o).pass,false)});
}
