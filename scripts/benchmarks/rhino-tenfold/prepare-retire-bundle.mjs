#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// LOCAL root/operator-only preparation. Never acquires a lease or invokes any bridge/client.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {buildOperatorRetireSetup} from './operator-retire-setup.mjs';
const [inputPath,outputPath,...extra]=process.argv.slice(2);
if(!inputPath||!outputPath||extra.length)throw Error('usage: prepare-retire-bundle.mjs OPERATOR_INPUT_JSON NEW_LOCAL_DIRECTORY');
const input=JSON.parse(readFileSync(resolve(inputPath),'utf8'));
if(Object.keys(input).sort().join(',')!=='operator,profile,retireEvidence')throw Error('only operator/profile/retireEvidence input accepted');
const result=buildOperatorRetireSetup(input.profile,input.operator,input.retireEvidence);
const directory=resolve(outputPath);mkdirSync(directory,{mode:0o700});
writeFileSync(join(directory,'source.cs'),result.code,{mode:0o600,flag:'wx'});
const {code,...metadata}=result;
writeFileSync(join(directory,'preparation.json'),JSON.stringify({...metadata,requestId:input.operator.requestId,leaseId:input.operator.leaseId,authorityEpochId:input.operator.authorityEpochId,remoteExecuted:false,nativeExecuted:false},null,2),{mode:0o600,flag:'wx'});
writeFileSync(join(directory,'operator-input.json'),JSON.stringify(input,null,2),{mode:0o600,flag:'wx'});
console.log(JSON.stringify({directory,sourceSha256:result.sourceSha256,preparedOnly:true,executionRequiresRootAdmission:true}));
