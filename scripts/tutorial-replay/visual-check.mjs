// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Inspect and save every operation, not just a few representative screenshots.
import { chromium, expect } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tutorialSteps } from '../../apps/web/src/ui/landing/tutorial-steps.ts';
const data=JSON.parse(await readFile('apps/web/public/tutorials/canvas-loop.dom.json','utf8')),steps=tutorialSteps(data,'zh');
const offline=process.argv.includes('--offline'),output=resolve('.aimo-build/tutorial-replay/visual-audit');await mkdir(output,{recursive:true});
const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});const errors=[],writes=[],network=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()!=='GET')writes.push(r.url());if(/^https?:/.test(r.url()))network.push(r.url());});const report=[];
try{
 await page.goto(offline?pathToFileURL(resolve('.aimo-build/tutorial-replay/preview/aimo-canvas-replay.html')).href:'http://127.0.0.1:38943');
 if(!offline)await page.getByRole('button',{name:/参数化立面百叶/}).click();
 const dialog=page.getByRole('dialog',{name:'从体量到立面 · 5 步教程'}),stage=dialog.locator('[data-tutorial-step]'),nav=dialog.getByRole('navigation',{name:'教程步骤'}),panel=dialog.getByRole('complementary',{name:'本步操作顺序'});
 const next=dialog.getByRole('button',{name:'下一步',exact:true});await expect(next).toBeEnabled({timeout:15000});
 // Default navigation skips basic action-by-action coaching.
 await expect(panel.locator('ol')).toHaveCount(0);
 await next.click();await expect(stage).toHaveAttribute('data-tutorial-step','initial');
 await expect(panel.getByRole('heading')).toHaveText('输入需求，生成初稿');
 await page.screenshot({path:output+'/chapter-initial.png'});
 await nav.getByRole('button').nth(3).click();await expect(next).toBeEnabled();
 await page.screenshot({path:output+'/chapter-anchors.png'});
 await dialog.getByRole('button',{name:'播放本段',exact:true}).click();
 await expect(stage).toHaveAttribute('data-tutorial-phase','done',{timeout:22000});
 await page.screenshot({path:output+'/chapter-anchors-done.png'});
 await panel.getByRole('button',{name:'操作细节',exact:true}).click();
 await nav.getByRole('button').nth(0).click();
 await expect(page.locator('video')).toHaveCount(0);await expect(dialog.getByRole('slider')).toHaveCount(0);
 for(let s=0;s<steps.length;s++){
  if(s)await nav.getByRole('button').nth(s).click();
  await expect(stage).toHaveAttribute('data-tutorial-operation-index','0');
  for(let a=0;a<steps[s].tips.length;a++){
   const tip=steps[s].tips[a];await expect(stage).toHaveAttribute('data-tutorial-operation',tip.id);await expect(next.or(dialog.getByRole('button',{name:'完成教程',exact:true}))).toBeEnabled();
   const spotlight=stage.locator('[data-tutorial-spotlight]'),pointer=stage.locator('[data-tutorial-pointer]');await expect(spotlight).toBeVisible();await expect(pointer).toBeVisible();
   await expect(panel.getByRole('heading')).toHaveText(tip.label);await page.waitForTimeout(250);
   const bounds=await stage.boundingBox(),target=await spotlight.boundingBox(),marker=await pointer.boundingBox();
   expect(target.width).toBeGreaterThan(30);expect(target.height).toBeGreaterThan(28);
   expect(target.x).toBeGreaterThanOrEqual(bounds.x-1);expect(target.y).toBeGreaterThanOrEqual(bounds.y-1);expect(target.x+target.width).toBeLessThanOrEqual(bounds.x+bounds.width+1);expect(target.y+target.height).toBeLessThanOrEqual(bounds.y+bounds.height+1);
   const overlap=Math.max(0,Math.min(marker.x+marker.width,target.x+target.width)-Math.max(marker.x,target.x))*Math.max(0,Math.min(marker.y+marker.height,target.y+target.height)-Math.max(marker.y,target.y));expect(overlap).toBe(0);
   const file=`${String(s+1).padStart(2,'0')}-${String(a+1).padStart(2,'0')}-${tip.id}.png`;await page.screenshot({path:output+'/'+file});report.push({step:s+1,operation:a+1,id:tip.id,file,target,marker});console.log('VISUAL',s+1,a+1,tip.id);
   if(a<steps[s].tips.length-1)await next.click();
  }
 }
 await nav.getByRole('button').nth(3).click();await panel.getByRole('button',{name:/双击锚点卡标题/}).click();await expect(next).toBeEnabled();await stage.locator('[data-tutorial-hotspot]').dblclick();await expect(stage).toHaveAttribute('data-tutorial-phase','done',{timeout:5000});await expect(page.frameLocator('iframe').locator('.design-anchor-card')).toBeVisible();
 // The annotation demonstration must leave the mark in view rather than crop it away.
 await nav.getByRole('button').nth(2).click();await panel.getByRole('button',{name:/在截图标题上右键/}).click();await expect(next).toBeEnabled();await stage.locator('[data-tutorial-hotspot]').click();await expect(stage).toHaveAttribute('data-tutorial-phase','done',{timeout:5000});
 await expect(page.frameLocator('iframe').locator('.aimo-context-menu')).toHaveCount(0);const pin=page.frameLocator('iframe').locator('.annotation-pin');await expect(pin).toBeVisible();const pinBox=await pin.boundingBox(),canvasBox=await stage.boundingBox();expect(pinBox.x).toBeGreaterThanOrEqual(canvasBox.x);expect(pinBox.y).toBeGreaterThanOrEqual(canvasBox.y);expect(pinBox.y+pinBox.height).toBeLessThanOrEqual(canvasBox.y+canvasBox.height);await page.screenshot({path:output+'/demo-annotation-complete.png'});
 // Returning to a major step must return to its first operation.
 await nav.getByRole('button').nth(2).click();await expect(stage).toHaveAttribute('data-tutorial-operation','capture-button');
 await next.click();await expect(stage).toHaveAttribute('data-tutorial-operation','paste-capture');await expect(panel.locator('kbd')).toHaveText(['Ctrl','V']);
 await stage.locator('[data-tutorial-hotspot]').click();await expect(stage).toHaveAttribute('data-tutorial-phase','playing');await expect(stage).toHaveAttribute('data-tutorial-phase','done',{timeout:5000});
 await next.click();await expect(stage).toHaveAttribute('data-tutorial-operation','open-capture');
 await dialog.getByRole('button',{name:'播放本段',exact:true}).click();await nav.getByRole('button').nth(0).click();await page.waitForTimeout(4200);await expect(stage).toHaveAttribute('data-tutorial-operation','workspace-right-click');await expect(stage).toHaveAttribute('data-tutorial-phase','ready');
 await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(stage.locator('[data-tutorial-pointer]')).toBeVisible();await expect(next).toBeInViewport({ratio:1});await page.screenshot({path:output+'/mobile-first.png'});
 expect(errors).toEqual([]);expect(writes).toEqual([]);if(offline)expect(network).toEqual([]);
 await writeFile(output+'/report.json',JSON.stringify(report,null,2));console.log('PASS',offline?'offline':'homepage',report.length,'visually captured operations; all targets measured, markers clear, major steps start at operation 1, ordered next, clips stop/cancel, mobile');
}catch(e){console.error(e);console.log('page errors',errors);await page.screenshot({path:output+'/failure.png'});process.exitCode=1;}finally{await browser.close();}
