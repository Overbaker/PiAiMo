// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePatch, patchJacobian, patchFromValues, fitBezierPatch, patchLoss, patchGradient, evaluateDetail } from '../src/core/surfaces.js';
import { roofFit } from './helpers.js';

test('analytic surface Jacobian matches independent central differences over all controls', () => {
  const fit=roofFit(), p=fit.patch, values=p.points.flat(), h=1e-5;
  for(const [u,v] of [[0,0],[0.13,0.7],[0.5,0.5],[1,1]]) {
    const j=patchJacobian(p,u,v,p);
    for(let k=0;k<values.length;k++) {
      const a=[...values],b=[...values];a[k]+=h;b[k]-=h;
      const pa=evaluatePatch(patchFromValues(p,a),u,v),pb=evaluatePatch(patchFromValues(p,b),u,v);
      for(let axis=0;axis<3;axis++) assert.ok(Math.abs((pa[axis]-pb[axis])/(2*h)-j[axis][k])<1e-6);
    }
  }
  const g=patchGradient(p,fit.samples,p);
  for(let k=0;k<values.length;k++){const a=[...values],b=[...values];a[k]+=h;b[k]-=h;
    assert.ok(Math.abs((patchLoss(patchFromValues(p,a),fit.samples)-patchLoss(patchFromValues(p,b),fit.samples))/(2*h)-g[k])<1e-6);}
});

test('both actual solvers converge on a roof rise while fixing all boundary supports', () => {
  const fit=roofFit();
  for(const method of ['analytic-gradient','coordinate-search'] as const) {
    const result=fitBezierPatch(fit,method);assert.ok(result.finalLoss<1e-8,JSON.stringify(result));
    assert.ok(Math.abs(result.patch.points[4][2]-4)<0.002);assert.ok(result.finalLoss<result.initialLoss);
    for(let i=0;i<9;i++) if(i!==4)assert.deepEqual(result.patch.points[i],fit.patch.points[i]);
  }
  assert.equal(fit.patch.points[4][2],0,'original is immutable');
});

test('topology, objective or correspondence changes invalidate gradient evidence', () => {
  const fit=roofFit();
  for(const key of ['topologyRevision','objectiveRevision','correspondenceRevision']) assert.throws(()=>patchJacobian(fit.patch,.5,.5,{...fit.patch,[key]:'new'}),/derivative_domain_stale/);
  assert.throws(()=>evaluatePatch(fit.patch,1.1,.5),/parameter_out_of_domain/);
  assert.throws(()=>fitBezierPatch({...fit,bounds:[]},'analytic-gradient'),/invalid_bounds/);
  const limited=fitBezierPatch({...fit,maxIterations:1},'analytic-gradient');assert.equal(limited.reason,'budget');
});

test('detail follows surface coordinates and requires rebinding across topology changes',()=>{
  const fit=roofFit(),result=fitBezierPatch(fit,'analytic-gradient');
  const binding={topologyRevision:fit.patch.topologyRevision,u:.5,v:.5,offset:[0,0,.1] as [number,number,number]};
  const before=evaluateDetail(fit.patch,binding),after=evaluateDetail(result.patch,binding);
  assert.ok(after[2]>before[2]+.9);assert.equal(after[0],before[0]);
  assert.throws(()=>evaluateDetail({...result.patch,topologyRevision:'split'},binding),/detail_requires_rebinding/);
});
