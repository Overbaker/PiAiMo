// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Package a fixture-only DOM recording for entirely local playback, without login or original blob URLs.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
const root=resolve('apps/web/public/tutorials');await mkdir(join(root,'assets'),{recursive:true});
const data=JSON.parse(await readFile('.aimo-build/tutorial-replay/capture/canvas-loop.dom.raw.json','utf8'));
const images=new Map();const pending=new Set();
function visit(value,action){if(value&&typeof value==='object'){action(value);Object.values(value).forEach(child=>visit(child,action));}}
visit(data,node=>{
 if(node.tagName==='img'&&node.attributes?.src){const a=node.attributes;if(a.rr_dataURL)images.set(a.src,a.rr_dataURL);else pending.add(a.src);}
});
for(const url of pending)if(!images.has(url)){
 const target=new URL(url);if(target.origin!=='http://127.0.0.1:38942')throw Error('Unexpected recording image source');
 const response=await fetch(url);if(!response.ok)throw Error('Recorded image unavailable: '+response.status);
 const bytes=Buffer.from(await response.arrayBuffer());
 const media=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes.subarray(0,300).toString().includes('<svg')?'image/svg+xml':undefined;
 if(!media)throw Error('Unsupported recorded image bytes');
 images.set(url,`data:${media};base64,${bytes.toString('base64')}`);
}
const assets=new Map();
for(const [url,encoded] of images){
 const match=/^data:(image\/(?:png|jpeg|svg\+xml));base64,([\s\S]+)$/.exec(encoded);if(!match)throw Error('Unsupported recorded image');
 const bytes=Buffer.from(match[2],'base64');const hash=createHash('sha256').update(bytes).digest('hex').slice(0,20);
 const ext=match[1]==='image/svg+xml'?'svg':match[1]==='image/jpeg'?'jpg':'png';const name=`${hash}.${ext}`;
 await writeFile(join(root,'assets',name),bytes);assets.set(url,'/tutorials/assets/'+name);assets.set(encoded,'/tutorials/assets/'+name);
}
function rewrite(value){
 if(typeof value==='string')return assets.get(value)??value;
 if(Array.isArray(value))return value.map(rewrite);
 if(!value||typeof value!=='object')return value;
 if(value.tagName==='script'){value.tagName='noscript';value.attributes={};value.childNodes=[];}
 if(value.tagName==='link'&&!value.attributes?._cssText){value.tagName='style';value.attributes={};value.childNodes=[];}
 if(value.tagName==='a'&&value.attributes?.href)value.attributes.href='#';
 if(value.tagName==='base')value.attributes={};
 for(const key of Object.keys(value))value[key]=rewrite(value[key]);
 return value;
}
rewrite(data);
for(const event of data.events)if(event.type===4)event.data.href='/';
const json=JSON.stringify(data);
if(/blob:http|127\.0\.0\.1:38942|\/api\/v1\/artifact-content\//.test(json))throw Error('Recording still contains a live resource URL');
await writeFile(join(root,'canvas-loop.dom.json'),json+'\n');
console.log(`Packed ${data.events.length} DOM events, ${new Set(assets.values()).size} images, ${Math.round(json.length/1024)} KB JSON.`);
