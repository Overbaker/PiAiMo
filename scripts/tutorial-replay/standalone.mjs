// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Export the same React replay component as one offline HTML preview, with embedded DOM events and assets.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
const overview=process.argv.includes('--overview');
const output=resolve('.aimo-build/tutorial-replay/preview');await mkdir(output,{recursive:true});
const recording=await readFile('apps/web/public/tutorials/canvas-loop.dom.json','utf8');
const paths=[...new Set(recording.match(/\/tutorials\/assets\/[a-z0-9.]+/g)??[])];
const assets={};
for(const path of paths){const bytes=await readFile(join('apps/web/public',path));const mime=path.endsWith('.svg')?'image/svg+xml':path.endsWith('.jpg')?'image/jpeg':'image/png';assets[path]={mime,base64:bytes.toString('base64')};}
const vendor=await readFile('node_modules/@rrweb/replay/dist/style.css','utf8');
const entry=`import React, {useState} from 'react';import{createRoot}from'react-dom/client';import CanvasTutorial from './apps/web/src/ui/landing/${overview?'canvas-loop-tutorial':'canvas-tutorial'}.tsx';import{TooltipProvider}from'./apps/web/src/ui/tooltip.tsx';
const objectUrls=[];const publicAssetUrls={};const assetMap=${JSON.stringify(assets)};let recording=${JSON.stringify(recording)};for(const[path,asset]of Object.entries(assetMap)){const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(asset.base64),c=>c.charCodeAt(0))],{type:asset.mime}));objectUrls.push(url);publicAssetUrls[path]=url;recording=recording.split(path).join(url);}const recordingUrl=URL.createObjectURL(new Blob([recording],{type:'application/json'}));const stylesheetUrl=URL.createObjectURL(new Blob([${JSON.stringify(vendor)}],{type:'text/css'}));objectUrls.push(recordingUrl,stylesheetUrl);addEventListener('pagehide',()=>objectUrls.forEach(url=>URL.revokeObjectURL(url)));
function Preview(){const[open,setOpen]=useState(true);return React.createElement(TooltipProvider,{},React.createElement('main',{style:{padding:32,fontFamily:'sans-serif'}},React.createElement('h1',{},'AiMo · 画布动态回放'),React.createElement('button',{onClick:()=>setOpen(true)},'打开动态演示'),open&&React.createElement(CanvasTutorial,{recordingUrl,stylesheetUrl,assetUrl:path=>publicAssetUrls[path]??path,onClose:()=>setOpen(false),onStart:()=>location.assign('https://aimo.example.com/#projects')})));}createRoot(document.getElementById('root')).render(React.createElement(Preview));`;
const bundled=await build({stdin:{contents:entry,resolveDir:process.cwd(),sourcefile:'tutorial-preview.tsx',loader:'tsx'},bundle:true,format:'iife',platform:'browser',target:['es2022'],jsx:'automatic',minify:true,write:false,legalComments:'inline'});
const styles=(await Promise.all(['m3-tokens.css','styles.css','responsive.css','tailwind.css'].map(name=>readFile('apps/web/dist/'+name,'utf8')))).join('\n').replace(/@import\s+url\([^)]*\)[^;]*;/g,'');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AiMo · HTML 动态回放</title><style>${styles.replaceAll('</style','<\\/style')}</style><body><div id="root"></div><script>${bundled.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></body></html>`;
const filename=overview?'aimo-canvas-loop.html':'aimo-canvas-replay.html';
await writeFile(join(output,filename),html);console.log('Standalone HTML:',join(output,filename),Math.round(Buffer.byteLength(html)/1024)+' KB');
