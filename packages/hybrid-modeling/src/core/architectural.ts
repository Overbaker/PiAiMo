// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { type BezierPatch, type DerivativeDomain, validatePatch } from './surfaces.js';
import { snapshot } from './validation.js';

/** Two Bezier guide curves define cross-sections by linear interpolation (a ruled surface). */
export function ruledPatch(left: Vec3[], right: Vec3[], revision: DerivativeDomain): BezierPatch {
  requireThat(left.length === right.length && left.length >= 2 && left.length <= 9, 'guide_degree_mismatch');
  const patch={...revision,degreeU:left.length-1,degreeV:1,points:left.flatMap((p,i)=>[p,right[i]])};
  validatePatch(patch);return snapshot(patch);
}
export type ArchitecturalParameters =
  | {kind:'roof';span:number;depth:number;rise:number}
  | {kind:'facade';width:number;height:number}
  | {kind:'ribbon';length:number;width:number;endTwist:number};
/** Bounded example families, not an automatic general mesh reconstruction algorithm. */
export function createArchitecturalPatch(parameters: ArchitecturalParameters, revision: DerivativeDomain): BezierPatch {
  if(parameters.kind==='roof'){
    const {span,depth,rise}=parameters;
    requireThat([span,depth,rise].every(Number.isFinite)&&span>0&&depth>0&&rise>=0,'invalid_architectural_parameters');
    // B_1^2(0.5)^2 = 1/4, so the actual midpoint height equals rise.
    const points=[0,1,2].flatMap(u=>[0,1,2].map(v=>[u*span/2,v*depth/2,u===1&&v===1?4*rise:0] as Vec3));
    const patch={...revision,degreeU:2,degreeV:2,points};validatePatch(patch);return snapshot(patch);
  }
  if(parameters.kind==='facade'){
    const {width,height}=parameters;requireThat([width,height].every(Number.isFinite)&&width>0&&height>0,'invalid_architectural_parameters');
    return ruledPatch([[0,0,0],[width,0,0]],[[0,0,height],[width,0,height]],revision);
  }
  requireThat(parameters.kind==='ribbon','architectural_family_unsupported');
  const {length,width,endTwist}=parameters;
  requireThat([length,width,endTwist].every(Number.isFinite)&&length>0&&width>0&&Math.abs(endTwist)<=Math.PI/2,'invalid_architectural_parameters');
  const guide=(sign:number):Vec3[]=>[0,1,2,3].map(i=>{
    const t=i/3,angle=endTwist*t;return [length*t,sign*width/2*Math.cos(angle),sign*width/2*Math.sin(angle)];
  });
  // Cubic guide approximation, exact width and twist at the endpoints only.
  return ruledPatch(guide(-1),guide(1),revision);
}
