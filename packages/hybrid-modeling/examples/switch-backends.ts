// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { HybridModuleRegistry, type Json, type ModelingInput } from '../src/core/index.js';
import { createPatchFitter } from '../src/adapters/index.js';
import { evaluatePatch, type PatchFitInput } from '../src/core/surfaces.js';

const patch={degreeU:2,degreeV:2,topologyRevision:'roof-1',objectiveRevision:'rise-1',correspondenceRevision:'uv-1',
  points:[0,1,2].flatMap(u=>[0,1,2].map(v=>[u*5,v*5,0] as [number,number,number]))};
const target=structuredClone(patch);target.points[4][2]=4;
const fit:PatchFitInput={patch,samples:[0,.25,.5,.75,1].flatMap(u=>[0,.25,.5,.75,1].map(v=>({u,v,target:evaluatePatch(target,u,v),weight:1}))),
  bounds:patch.points.flatMap((p,i)=>p.map((n,axis)=>i===4&&axis===2?[-5,5]:[n,n])) as [number,number][], maxIterations:1000,tolerance:1e-10};
const input:ModelingInput={schema:'patch-fit/v1',assets:[],representation:'bezier-patch',unit:'m',topology:'open-shell',derivative:'none',
  baselineRevision:'roof-mesh-1',intentRevision:'roof-rise-1',partIds:['roof'],interfaceRevision:'fixed-supports-1',evaluationProfile:'demo-1',payload:fit as unknown as Json};
const registry=new HybridModuleRegistry();
registry.register(createPatchFitter('coordinate-search'));registry.register(createPatchFitter('analytic-gradient'));
registry.select('shape.fit.geometry',{moduleId:'bezier-coordinate-search',version:'1',config:{}});
const admittedBeforeSwitch=registry.bind('shape.fit.geometry',input);
registry.select('shape.fit.geometry',{moduleId:'bezier-analytic-gradient',version:'1',config:{}});
const admittedAfterSwitch=registry.bind('shape.fit.geometry',input);
for(const bound of [admittedBeforeSwitch,admittedAfterSwitch]){
  const output=await bound.execute({signal:new AbortController().signal,checkpoint:async()=>{},
    assets:{read:async()=>{throw Error('No external assets needed');},write:async()=>{throw Error('No external assets needed');}}});
  const result=output.payload as unknown as {initialLoss:number;finalLoss:number;iterations:number;patch:typeof patch};
  console.log(JSON.stringify({module:bound.profile.moduleId,initialLoss:result.initialLoss,finalLoss:result.finalLoss,
    iterations:result.iterations,centerControlHeight:result.patch.points[4][2],boundarySupports:'unchanged'}));
}
