#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {evaluatePerformance,markdownPerformanceReport} from './performance-evaluation.mjs';
const [file,output]=process.argv.slice(2);
if(!file){process.stderr.write('Usage: node scripts/evaluate-task-performance.mjs <frozen-records.json> [report.json]\n');process.exitCode=2;}
else try{
 const text=readFileSync(resolve(file),'utf8');if(Buffer.byteLength(text)>32*1024*1024)throw new Error('evaluation input exceeds 32 MiB');
 const result=evaluatePerformance(JSON.parse(text));const report=JSON.stringify(result,null,2)+'\n';
 if(output){const path=resolve(output);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,report);writeFileSync(path.endsWith('.json')?path.slice(0,-5)+'.md':path+'.md',markdownPerformanceReport(result));}
 process.stdout.write(report);if(result.acceptance!=='passed')process.exitCode=1;
}catch(error){process.stderr.write('Invalid performance evidence: '+error.message+'\n');process.exitCode=2;}
