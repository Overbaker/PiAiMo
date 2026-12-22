// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {createArchitecturalPatch, evaluatePatch, ruledPatch} from '../src/core/index.js';
const revision={topologyRevision:'family-1',objectiveRevision:'goal-1',correspondenceRevision:'uv-1'};
test('named roof rise equals actual surface height while boundary stays on its supports',()=>{
  const a=createArchitecturalPatch({kind:'roof',span:20,depth:12,rise:3},revision);
  assert.deepEqual(evaluatePatch(a,.5,.5),[10,6,3]);
  const b=createArchitecturalPatch({kind:'roof',span:20,depth:12,rise:5},revision);
  for(const [u,v] of [[0,0],[1,1],[0,.5],[.5,0],[1,.5],[.5,1]])assert.deepEqual(evaluatePatch(a,u,v),evaluatePatch(b,u,v));
  assert.equal(evaluatePatch(b,.5,.5)[2],5);
});
test('facade guide curves and ribbon cross-sections preserve endpoint dimensions',()=>{
  const facade=createArchitecturalPatch({kind:'facade',width:8,height:4},revision);
  assert.deepEqual(evaluatePatch(facade,1,1),[8,0,4]);
  const ribbon=createArchitecturalPatch({kind:'ribbon',length:20,width:4,endTwist:Math.PI/2},revision);
  const a=evaluatePatch(ribbon,1,0),b=evaluatePatch(ribbon,1,1);
  assert.ok(Math.abs(b[2]-a[2]-4)<1e-10);assert.ok(Math.abs(b[1]-a[1])<1e-10);
  assert.throws(()=>ruledPatch([[0,0,0]],[[1,1,1]],revision),/guide_degree_mismatch/);
});
