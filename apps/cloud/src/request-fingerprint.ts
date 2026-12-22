// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {createHash} from 'node:crypto';
// Provider payloads can contain base64 images larger than protocol string limits.
// Hash their actual JSON representation without running the domain contract validator.
const itemKind = (item: unknown): string => {
  const value = item && typeof item === 'object' ? item as Record<string, unknown> : {};
  const kind = typeof value.type === 'string' ? value.type : typeof value.role === 'string' ? value.role : 'unknown';
  return kind.slice(0, 64);
};
const wireHash = (value: unknown): string => 'sha256:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface RequestFingerprint { kind:'request'; requestId?:string; observedAt?:string; headerHash:string; inputItems:number; inputBytes:number; commonPrefixItems:number; commonPrefixBytes:number; headerChanged:boolean;
  /** First earlier-sent input item that is no longer byte-identical at its position; absent when the prior request is a prefix. */
  firstChangedIndex?:number;
  /** Wire kind of that item (`type`, else `role`), or `removed` when the request is shorter; never its content. */
  firstChangedType?:string; }
/** Retains hashes and lengths only; never returns or persists prompt content or credentials. */
export function requestFingerprinter(): (payload: unknown) => RequestFingerprint {
  let prior:{hash:string;bytes:number;kind:string}[]=[];let previousHeader:string|undefined;
  return payload=>{
    const body=payload && typeof payload==='object' ? payload as Record<string,unknown> : {};
    const messages=body.input??body.messages;
    const input=Array.isArray(messages)?messages:[];
    const items=input.map(item=>({hash:wireHash(item),bytes:Buffer.byteLength(JSON.stringify(item)),kind:itemKind(item)}));
    const headerHash=wireHash({model:body.model??null,instructions:body.instructions??null,tools:body.tools??null,cacheKey:body.prompt_cache_key??null});
    let common=0;while(common<prior.length && common<items.length && prior[common]!.hash===items[common]!.hash)common++;
    const event:RequestFingerprint={kind:'request',headerHash,inputItems:items.length,inputBytes:items.reduce((n,i)=>n+i.bytes,0),commonPrefixItems:common,commonPrefixBytes:items.slice(0,common).reduce((n,i)=>n+i.bytes,0),headerChanged:previousHeader!==undefined && previousHeader!==headerHash,
      ...(common<prior.length?{firstChangedIndex:common,firstChangedType:items[common]?.kind??'removed'}:{})};
    prior=items;previousHeader=headerHash;return event;
  };
}
