// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const out=resolve('.aimo-build/canvas-tutorial');await mkdir(out,{recursive:true});
const assets={};for(const name of ['initial','reference','result','capture'])assets[`/canvas-tutorial/${name}.png`]='data:image/png;base64,'+(await readFile(`apps/web/public/canvas-tutorial/${name}.png`)).toString('base64');
let scene=await readFile('apps/web/public/canvas-tutorial/scene.html','utf8');for(const[path,url]of Object.entries(assets))scene=scene.split(path).join(url);scene=scene.split('/canvas-tutorial/initial.svg').join('data:image/svg+xml;base64,'+(await readFile('apps/web/public/canvas-tutorial/initial.svg')).toString('base64'));
const entry=`import React from 'react';import{createRoot}from'react-dom/client';import Tutorial from './apps/web/src/ui/landing/canvas-loop-tutorial.tsx';import{TooltipProvider}from'./apps/web/src/ui/tooltip.tsx';const sceneHtml=${JSON.stringify(scene)};createRoot(document.getElementById('root')).render(React.createElement(TooltipProvider,{},React.createElement(Tutorial,{sceneHtml,onClose:()=>{},onStart:()=>location.assign('https://aimo.example.com/')})));`;
const bundled=await build({stdin:{contents:entry,resolveDir:process.cwd(),sourcefile:'preview.tsx',loader:'tsx'},bundle:true,format:'iife',platform:'browser',target:['es2022'],jsx:'automatic',minify:true,write:false});
const css=(await Promise.all(['m3-tokens.css','styles.css','responsive.css','tailwind.css'].map(name=>readFile('apps/web/dist/'+name,'utf8')))).join('\n').replace(/@import\s+url\([^)]*\)[^;]*;/g,'');
await writeFile(out+'/preview.html',`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AiMo · 画布教程</title><style>${css}</style><div id="root"></div><script>${bundled.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></html>`);console.log(out+'/preview.html');
