// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const out=resolve('.aimo-build/tutorial-replay/overview-audit');await mkdir(out,{recursive:true});
const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'}),errors=[],network=[];
page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))network.push(r.url());});
try{
 await page.goto(process.argv.includes('--homepage')?'http://127.0.0.1:38943':pathToFileURL(resolve('.aimo-build/tutorial-replay/preview/aimo-canvas-loop.html')).href);
 if(process.argv.includes('--homepage'))await page.getByRole('button',{name:/参数化立面百叶/}).click();
 const dialog=page.getByRole('dialog',{name:'一个画布，完成一次设计迭代'}),nodes=dialog.locator('[data-loop-node]');
 await expect(nodes).toHaveCount(4);await expect(dialog.locator('iframe,video')).toHaveCount(0);
 for(let i=0;i<4;i++)await expect(nodes.nth(i)).toBeInViewport({ratio:1});
 const images=dialog.locator('img');await expect.poll(()=>images.evaluateAll(es=>es.every(e=>e.complete&&e.naturalWidth>0))).toBe(true);
 const before=await dialog.innerHTML();await page.waitForTimeout(1200);expect(await dialog.innerHTML()).toBe(before);
 await page.screenshot({path:out+'/desktop.png'});
 await page.setViewportSize({width:1280,height:720});for(let i=0;i<4;i++)await expect(nodes.nth(i)).toBeInViewport({ratio:1});await page.screenshot({path:out+'/laptop.png'});
 await dialog.getByRole('button',{name:'查看实际操作（可选）',exact:true}).click();await expect(page.getByRole('dialog',{name:'从体量到立面 · 5 步教程'})).toBeVisible();await page.getByRole('button',{name:'下一步',exact:true}).waitFor();await page.getByRole('button',{name:'关闭教程',exact:true}).click();await expect(nodes).toHaveCount(4);
 await page.setViewportSize({width:390,height:844});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:out+'/mobile.png'});
 await page.setViewportSize({width:1440,height:900});await expect(nodes.last()).toBeInViewport({ratio:1});expect(errors).toEqual([]);if(!process.argv.includes('--homepage'))expect(network).toEqual([]);
 console.log('PASS four simultaneous nodes, static default, assets, desktop/laptop/mobile, optional replay return, zero page errors');
}catch(e){console.error(e);await page.screenshot({path:out+'/failure.png'});process.exitCode=1;}finally{await browser.close();}
