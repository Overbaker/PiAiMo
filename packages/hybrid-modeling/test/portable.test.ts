// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
test('compiled package runs outside repository with no AiMo or node_modules',()=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),temporary=mkdtempSync(join(tmpdir(),'hybrid-portable-'));
  try{
    execFileSync(fileURLToPath(new URL('../../../node_modules/.bin/tsc',import.meta.url)),['-p',root+'tsconfig.json','--outDir',temporary]);
    writeFileSync(join(temporary,'package.json'),'{"type":"module"}');
    const script=`import { HybridModuleRegistry, createArchitecturalPatch, evaluatePatch } from './core/index.js';
      import { createPatchFitter } from './adapters/index.js';
      const registry=new HybridModuleRegistry();registry.register(createPatchFitter('analytic-gradient'));
      const p=createArchitecturalPatch({kind:'roof',span:10,depth:10,rise:2},{topologyRevision:'t',objectiveRevision:'o',correspondenceRevision:'c'});
      console.log(JSON.stringify({modules:registry.discover().length,height:evaluatePatch(p,.5,.5)[2]}));`;
    const result=execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:temporary,encoding:'utf8'});
    assert.deepEqual(JSON.parse(result),{modules:1,height:2});
  }finally{rmSync(temporary,{recursive:true,force:true});}
});
