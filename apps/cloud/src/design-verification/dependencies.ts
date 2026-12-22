// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export type DesignDependencyKind='definition'|'target'|'binding'|'input'|'method'|'observation';
export interface DesignDependency { identity:string; version:string; kind:DesignDependencyKind }
/** Disposable reverse index; navigation/reference relations must never be inserted as dependencies. */
export class DesignDependencyIndex {
  private readonly reverse=new Map<string,Set<string>>();
  private readonly dependencies=new Map<string,DesignDependency[]>();
  register(criterionId:string, dependencies:DesignDependency[]):void {
    this.remove(criterionId);
    this.dependencies.set(criterionId,dependencies.map(d=>({...d})));
    for(const dependency of dependencies){const set=this.reverse.get(dependency.identity)??new Set<string>();set.add(criterionId);this.reverse.set(dependency.identity,set);}
  }
  remove(criterionId:string):void {
    for(const dependency of this.dependencies.get(criterionId)??[]){const set=this.reverse.get(dependency.identity);set?.delete(criterionId);if(!set?.size)this.reverse.delete(dependency.identity);}
    this.dependencies.delete(criterionId);
  }
  affected(change:{identity:string;version?:string}):Array<{criterionId:string;reasonCode:string}> {
    const result=new Map<string,string>();const visited=new Set<string>();const queue=[change.identity];
    while(queue.length){const identity=queue.shift()!;if(visited.has(identity))continue;visited.add(identity);
      for(const criterionId of this.reverse.get(identity)??[]){
        const dep=this.dependencies.get(criterionId)?.find(d=>d.identity===identity);
        if(!dep || (identity===change.identity && change.version!==undefined && dep.version===change.version))continue;
        if(!result.has(criterionId))result.set(criterionId,dep.kind+'_changed');queue.push('criterion:'+criterionId);
      }
    }
    return [...result].map(([criterionId,reasonCode])=>({criterionId,reasonCode}));
  }
}
