// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Prepare a scoped review artifact, never a release or a deployment bypass.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir, copyFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { sourceProvenance, previousReleaseCommit } from '../release-provenance.mjs';
const root=process.cwd(),out=resolve('.aimo-build/tutorial-replay/release-review');await mkdir(out,{recursive:true});
const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),previous=previousReleaseCommit('/opt/aimo/current');
const baselineIncluded=spawnSync('git',['merge-base','--is-ancestor',previous,head]).status===0;
let guard;try{sourceProvenance(root,[previous]);guard={passed:true};}catch(error){guard={passed:false,reason:error.message};}
const tracked=['apps/web/build.mjs','apps/web/package.json','apps/web/src/ui/landing/landing-page.tsx'];
const files=[...tracked,'apps/web/src/ui/landing/canvas-loop-tutorial.tsx','apps/web/src/ui/landing/canvas-tutorial.tsx','apps/web/src/ui/landing/tutorial-focus.ts','apps/web/src/ui/landing/tutorial-steps.ts','apps/web/src/ui/landing/tutorial-narration.ts','apps/web/test/tutorial-steps.test.ts'];
async function collect(dir){for(const item of await readdir(dir,{withFileTypes:true})){const path=join(dir,item.name);if(item.isDirectory())await collect(path);else files.push(path);}}
await collect('apps/web/public/tutorials');await collect('scripts/tutorial-replay');
const hashes=[];
for(const path of files){const bytes=await readFile(path),target=join(out,'source',path);await mkdir(dirname(target),{recursive:true});await copyFile(path,target);hashes.push({path,sha256:createHash('sha256').update(bytes).digest('hex')});}
await writeFile(join(out,'tracked.patch'),execFileSync('git',['diff','--binary','--',...tracked]));
const lock=JSON.parse(await readFile('package-lock.json','utf8'));
const lockSubset=Object.fromEntries(Object.entries(lock.packages).filter(([name])=>/node_modules\/(?:@rrweb\/|rrweb|rrdom|@xstate\/|xstate|fflate|mitt|base64-arraybuffer|@types\/css-font-loading-module)/.test(name)));
await writeFile(join(out,'dependency-review.json'),JSON.stringify({note:'Reference only. Regenerate the lockfile on the integrated release baseline; do not replace the shared lockfile with this subset.',webAdditions:{dependencies:{'@rrweb/replay':'2.1.7'},devDependencies:{'@rrweb/record':'2.1.7'}},entries:lockSubset},null,2));
await writeFile(join(out,'manifest.json'),JSON.stringify({kind:'review-only-not-deployable',head,previousReleaseCommit:previous,baselineIncluded,releaseGuard:guard,files:hashes,remaining:['Integrate on a commit containing the deployed source commit.','Commit only reviewed changes with a consistent lockfile and clean release source.','Run unit/build/guards and package with --previous-release /opt/aimo/current.'],rollback:'Keep current release pointer and data untouched; retain its release directory for rollback.'},null,2));
console.log(JSON.stringify({reviewDirectory:out,files:files.length,baselineIncluded,releaseGuard:guard},null,2));
