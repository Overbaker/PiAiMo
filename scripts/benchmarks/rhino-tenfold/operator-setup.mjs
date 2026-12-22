// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Operator-only source builder; no CLI, dispatch, remote transport or execution.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {win32} from 'node:path';
import {validateNativeProfile,nativeHash} from './native-adapter.mjs';
const template=readFileSync(new URL('./operator-setup.cs.in',import.meta.url),'utf8').replace('__NAMESPACE_PIN_HELPER__',readFileSync(new URL('./namespace-pins.cs.in',import.meta.url),'utf8'));
const guid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function buildOperatorSetup(profile,operator) {
 const profileHash=validateNativeProfile(profile);
 if(profile.phase!=='initial-empty-mm') throw Error('setup only original empty document');
 const fields=['requestId','leaseId','leasePath','requestDirectory','deadlineUtc'];
 if(!operator || Object.keys(operator).length!==fields.length || fields.some(k=>!Object.hasOwn(operator,k)) || !guid.test(operator.requestId) || !guid.test(operator.leaseId) || !Number.isFinite(Date.parse(operator.deadlineUtc))) throw Error('invalid operator setup binding');
 for(const k of ['leasePath','requestDirectory']) if(typeof operator[k]!=='string' || !/^[A-Za-z]:\\/.test(operator[k]) || win32.normalize(operator[k])!==operator[k] || operator[k].split('\\').some(s=>s==='..'||s==='.'||/[. ]$/.test(s)) || /[\x00-\x1f*?"<>|]/.test(operator[k]) || operator[k].slice(2).includes(':')) throw Error('unsafe operator path');
 if(win32.basename(operator.requestDirectory)!==operator.requestId) throw Error('per-request directory required');
 const bundle={profile,profileHash,operator};
 const code=template.replace('__OPERATOR_BUNDLE_BASE64__',Buffer.from(JSON.stringify(bundle)).toString('base64'));
 return {operatorOnly:true,code,sourceSha256:createHash('sha256').update(code).digest('hex'),bundleHash:nativeHash(bundle),profileHash,leaseId:operator.leaseId,requestId:operator.requestId,requiresPinnedExactCodeSha:true,requiresExclusiveBridgeLease:true,automaticReplay:false};
}
