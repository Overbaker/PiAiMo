// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Fixed, read-only operator fixture. Never exposed as a model tool.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {validateNativeProfile,nativeHash} from './native-adapter.mjs';
const template=readFileSync(new URL('./runtime-inspector.cs.in',import.meta.url),'utf8').replace('__NAMESPACE_PIN_HELPER__',readFileSync(new URL('./namespace-pins.cs.in',import.meta.url),'utf8'));
const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const id=x=>typeof x==='string'&&guid.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const clean=p=>typeof p==='string'&&/^[A-Za-z]:\\/.test(p)&&win32.normalize(p)===p&&!/[\x00-\x1f*?"<>|]/.test(p)&&!p.slice(2).includes(':')&&!p.split('\\').some(s=>s==='..'||s==='.'||/[. ]$/.test(s));
const inside=(root,p)=>{if(!clean(root)||!clean(p))return false;const r=win32.relative(root,p);return !!r&&!r.startsWith('..')&&!win32.isAbsolute(r);};
export function buildRuntimeInspection(profile,operator){
 const profileHash=validateNativeProfile(profile);
 const fields=['requestId','leaseId','authorityEpochId','acquisitionClaimId','leasePath','requestDirectory','experimentRoot','deadlineUtc'];
 if(!operator||Object.keys(operator).length!==fields.length||fields.some(k=>!Object.hasOwn(operator,k))||fields.slice(0,4).some(k=>!id(operator[k]))||!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(operator.deadlineUtc)||!Number.isFinite(Date.parse(operator.deadlineUtc)))throw Error('invalid read-only inspection authority');
 if(profile.phase!=='meters-ready')throw Error('saved benchmark phase required');
 for(const p of [operator.leasePath,operator.requestDirectory,profile.clientPath,profile.nodePath,profile.ownedOutputRoot,profile.templatePath])if(!inside(operator.experimentRoot,p))throw Error('inspection outside controlled root');
 if(win32.basename(operator.requestDirectory)!==operator.requestId)throw Error('inspection request directory mismatch');
 const bundle={profile,profileHash,operator};
 const code=template.replace('__OPERATOR_BUNDLE_BASE64__',Buffer.from(JSON.stringify(bundle)).toString('base64'));
 return {operatorOnly:true,readOnly:true,automaticReplay:false,code,sourceSha256:createHash('sha256').update(code).digest('hex'),bundleHash:nativeHash(bundle),profileHash};
}
