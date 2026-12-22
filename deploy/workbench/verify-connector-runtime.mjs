// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve,join,dirname,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

// Run with the installed Connector Node executable. This performs no host call.
const [appArgument,candidateArgument,submitArgument]=process.argv.slice(2);
if(!appArgument||!candidateArgument||!submitArgument)throw Error('Usage: node verify-connector-runtime.mjs APP_ROOT CANDIDATE_ROOT SAMPLE_SUBMIT_JSON');
const app=resolve(appArgument),candidate=resolve(candidateArgument),sample=resolve(submitArgument);
const child=spawnSync(process.execPath,['--input-type=module','-e',`
import fs from 'node:fs';
const entry=import.meta.resolve('@aimo/contracts/executor');
const {assertContract}=await import(entry);
assertContract('ExecutionSubmit',JSON.parse(fs.readFileSync(process.env.AIMO_VERIFY_SUBMIT,'utf8')));
console.log(JSON.stringify({entry,accepted:true}));
`],{cwd:app,env:{...process.env,AIMO_VERIFY_SUBMIT:sample},encoding:'utf8',timeout:15000});
if(child.status!==0)throw Error('Installed Connector protocol rejected the sample or could not load; no host call was made.');
const loaded=JSON.parse(child.stdout.trim());const installed=dirname(fileURLToPath(loaded.entry));
const expected=join(candidate,'packages/contracts/dist');let checked=0;
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const walk=directory=>{for(const item of readdirSync(directory,{withFileTypes:true})){const path=join(directory,item.name);if(item.isDirectory())walk(path);else if(item.isFile()){const rel=relative(expected,path);if(hash(path)!==hash(join(installed,rel)))throw Error('Loaded contract differs from candidate: '+rel);checked++;}}};
walk(expected);
console.log(JSON.stringify({accepted:true,contractEntry:loaded.entry,verifiedFiles:checked}));
