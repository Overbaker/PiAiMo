// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Export the installed release's committed source as a disposable recording fixture.
// This never changes the active checkout, release, or production data.
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, symlink, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const root=resolve('.aimo-build/tutorial-replay/source');
const release=await realpath('/opt/aimo/current');
const {sourceCommit}=JSON.parse(await readFile(join(release,'SOURCE.json'),'utf8'));
await mkdir(root,{recursive:true});
const archive=spawn('git',['archive',sourceCommit],{stdio:['ignore','pipe','inherit']});
const extract=spawn('tar',['-x','-C',root],{stdio:['pipe','inherit','inherit']});archive.stdout.pipe(extract.stdin);
await Promise.all([archive,extract].map(child=>new Promise((res,rej)=>{child.on('error',rej);child.on('exit',code=>code===0?res():rej(Error('Source export failed: '+code)));})));
const exists=async path=>{try{await access(path);return true;}catch{return false;}};
const link=async(from,to)=>{if(!await exists(to))await symlink(from,to);};
await mkdir(join(root,'node_modules'),{recursive:true});
for(const modules of [join(release,'node_modules'),resolve('node_modules')])for(const name of await readdir(modules))await link(join(modules,name),join(root,'node_modules',name));
for(const name of await readdir(join(release,'packages')))if(await exists(join(root,'packages',name))&&await exists(join(release,'packages',name,'dist')))await link(join(release,'packages',name,'dist'),join(root,'packages',name,'dist'));
await link(join(release,'apps/web/dist'),join(root,'apps/web/dist'));
await writeFile(join(root,'tutorial-dependencies.mjs'),'export const dep = name => import(name);\n');
const original=await readFile(join(root,'tests/e2e/canvas-helpers.ts'),'utf8');
let fixture=original.slice(original.indexOf('export async function connectViewCaptureDevice('),original.indexOf('/** D14:'));
if(!fixture.includes("const image = scenarioPng('drawing2d'), size = { Width: 480, Height: 320 };"))throw Error('Capture fixture changed; adapt the tutorial host explicitly.');
fixture=fixture.replace('connectViewCaptureDevice(page: Page)','connectTutorialDevice(page: Page, ticket: any, image: Buffer)');
fixture=fixture.slice(0,fixture.indexOf('  const session ='))+fixture.slice(fixture.indexOf('  const credentials ='));
fixture=fixture.replace("const image = scenarioPng('drawing2d'), size = { Width: 480, Height: 320 };",'const size = { Width: 1000, Height: 640 };').replace("displayName: 'Tower.3dm'","displayName: '庭院方案.3dm'");
await writeFile(join(root,'tutorial-host.ts'),`import { expect, type Page } from '@playwright/test';\nimport { createHash, randomUUID } from 'node:crypto';\nimport { WebSocket } from 'ws';\nimport { readFileSync } from 'node:fs';\nimport { resolve } from 'node:path';\nimport { assertContract } from '@aimo/contracts';\n`+fixture);
await writeFile(resolve('.aimo-build/tutorial-replay/source.json'),JSON.stringify({sourceCommit,release,mode:'present',simulation:['device','Rhino','model outputs'],recordedUi:'unmodified release Web with a separate guidance overlay'},null,2)+'\n');
console.log('Prepared tutorial fixture from '+sourceCommit);
