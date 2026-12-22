// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const out=resolve('.aimo-build/canvas-tutorial');await mkdir(out,{recursive:true});
const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try {
 const url=process.argv[2];await page.goto(url??pathToFileURL(out+'/preview.html').href);
 if(url)await page.getByRole('button',{name:/参数化立面百叶/}).click();
 const dialog=page.getByRole('dialog',{name:'AiMo 画布 · 最小设计循环'}),frame=page.frameLocator('iframe'),explanation=dialog.locator('[data-loop-explanation]');
 await expect(frame.locator('.design-resource-card')).toHaveCount(8);await expect(frame.locator('[data-tutorial-active]')).toHaveCount(2);
 await expect.poll(()=>frame.locator('img').evaluateAll(es=>es.every(e=>e.complete&&e.naturalWidth>0))).toBe(true);
 const geometry=await frame.locator('.react-flow__node').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}));
 const expected=[2,2,2,2];
 for(let i=0;i<4;i++){
  await expect(frame.locator('[data-tutorial-active]')).toHaveCount(expected[i]);
  await expect(explanation.locator('[aria-pressed="true"]')).toHaveText(String(i+1));
  expect(await frame.locator('.react-flow__node').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}))).toEqual(geometry);
  await expect(dialog.getByRole('alert')).toHaveCount(0);await page.screenshot({path:out+`/step-${i+1}.png`});
  if(i<3)await explanation.getByRole('button',{name:'下一步',exact:true}).click();
 }
 await page.waitForTimeout(1200);await expect(explanation.locator('[aria-pressed="true"]')).toHaveText('4');await explanation.getByRole('button',{name:'重新查看',exact:true}).click();
 await page.setViewportSize({width:1280,height:720});await expect(explanation).toBeInViewport({ratio:1});await page.screenshot({path:out+'/laptop.png'});
 await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(explanation.getByRole('button',{name:'下一步',exact:true})).toBeInViewport({ratio:1});await page.screenshot({path:out+'/mobile.png'});expect(errors).toEqual([]);console.log('PASS actual AiMo DOM, one or two highlighted nodes, adjacent explanation, manual progression, unchanged canvas geometry, laptop/mobile');
}finally{await browser.close();}
