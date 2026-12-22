// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium, expect } from '@playwright/test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tutorialSteps } from '../../apps/web/src/ui/landing/tutorial-steps.ts';
import { tutorialNarration } from '../../apps/web/src/ui/landing/tutorial-narration.ts';
const recording=JSON.parse(await readFile('apps/web/public/tutorials/canvas-loop.dom.json','utf8'));
const steps=tutorialSteps(recording,'zh'),out=resolve('.aimo-build/tutorial-replay/pacing-audit');await mkdir(out,{recursive:true});
const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'}),errors=[],requests=[],report=[];
page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url());});
try {
 await page.goto(pathToFileURL(resolve('.aimo-build/tutorial-replay/preview/aimo-canvas-replay.html')).href);
 const dialog=page.getByRole('dialog'),stage=dialog.locator('[data-tutorial-step]'),caption=dialog.locator('[data-tutorial-caption]'),nav=dialog.getByRole('navigation',{name:'教程步骤'}),play=dialog.getByRole('button',{name:'播放本段',exact:true});
 for(let i=0;i<steps.length;i++){
  await nav.getByRole('button').nth(i).click();await expect(play).toBeEnabled();
  const beats=tutorialNarration(steps[i],recording.cues,'zh');await expect(caption).toHaveText(beats[0].text);
  const started=Date.now();await play.click();let beatStart=started;
  for(let j=0;j<beats.length;j++){
   const beat=beats[j];await expect(caption).toHaveAttribute('data-narration-id',beat.id,{timeout:10000});
   const now=Date.now();if(j)report.at(-1).measuredMs=now-beatStart;beatStart=now;
   expect(await caption.evaluate(el=>getComputedStyle(el).pointerEvents)).toBe('none');
   await page.waitForTimeout(beat.durationMs*.55);
   await expect(stage).toHaveAttribute('data-tutorial-phase','playing');
   await page.screenshot({path:out+`/${i+1}-${j+1}-${beat.id}.png`});
   report.push({chapter:steps[i].id,id:beat.id,text:beat.text,plannedMs:beat.durationMs});
  }
  await expect(stage).toHaveAttribute('data-tutorial-phase','done',{timeout:10000});report.at(-1).measuredMs=Date.now()-beatStart;
  const duration=Date.now()-started,planned=beats.reduce((sum,b)=>sum+b.durationMs,0);expect(Math.abs(duration-planned)).toBeLessThan(1800);
  console.log('PASS chapter',steps[i].id,'planned',planned,'actual',duration);
 }
 // Navigation remains available during playback and cancels old captions/speed changes.
 await nav.getByRole('button').nth(2).click();await expect(play).toBeEnabled();await play.click();await page.waitForTimeout(500);await dialog.getByRole('button',{name:'下一步',exact:true}).click();await expect(stage).toHaveAttribute('data-tutorial-step','anchors');await page.waitForTimeout(1000);await expect(caption).toHaveAttribute('data-narration-id','constraint');await expect(stage).toHaveAttribute('data-tutorial-phase','ready');
 await page.setViewportSize({width:390,height:844});await expect(dialog.getByRole('button',{name:'下一步',exact:true})).toBeInViewport({ratio:1});await page.screenshot({path:out+'/mobile.png'});
 expect(errors).toEqual([]);expect(requests).toEqual([]);await writeFile(out+'/report.json',JSON.stringify(report,null,2));console.log('PASS synchronized narration, uninterrupted playback, free navigation, mobile and zero network');
} catch(e){console.error(e);await page.screenshot({path:out+'/failure.png'});process.exitCode=1;}finally{await browser.close();}
