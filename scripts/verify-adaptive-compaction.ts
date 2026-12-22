// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SessionManager, SettingsManager, DefaultResourceLoader, createAgentSession } from '@earendil-works/pi-coding-agent';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { Store } from '../apps/cloud/src/store.js';
import { TaskProgress } from '../apps/cloud/src/task-progress.js';

const evidencePath=process.argv[2],agentDir=process.env.AIMO_PI_AGENT_DIR;
if(!evidencePath || !agentDir)throw new Error('Pass an acceptance evidence file and AIMO_PI_AGENT_DIR');
const evidence=JSON.parse(readFileSync(evidencePath,'utf8'));
const data=dirname(dirname(evidence.transcriptPath)),cache=join(dirname(data),'compaction-cache');mkdirSync(cache,{recursive:true});
const configured=await loadLocalPiRuntime(agentDir,cache);
const store=new Store(data),progress=new TaskProgress(store,true);
const before=JSON.stringify(progress.stateForModel(evidence.run.runId));
const manager=SessionManager.open(evidence.transcriptPath,dirname(evidence.transcriptPath),data);
const settings=SettingsManager.inMemory({compaction:{enabled:false,keepRecentTokens:100,reserveTokens:8192}});
const loader=new DefaultResourceLoader({cwd:data,agentDir:join(data,'pi-config'),settingsManager:settings,noExtensions:true,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true});await loader.reload();
const {session}=await createAgentSession({cwd:data,agentDir:join(data,'pi-config'),sessionManager:manager,settingsManager:settings,resourceLoader:loader,modelRuntime:configured.runtime,model:configured.runtime.getModel(configured.provider,configured.model),noTools:'all'});
const timer=setTimeout(()=>session.abortCompaction(),90000);
try{
  const result=await session.compact('Preserve the architectural task, hierarchy, checks, deliverables and actual completion state.');
  const after=JSON.stringify(progress.stateForModel(evidence.run.runId));
  const report={date:new Date().toISOString(),configuredModel:configured.model,tokensBefore:result.tokensBefore,summaryCharacters:result.summary.length,planUnchanged:before===after,hasHierarchy:before.includes('"parent"'),compactionPersisted:manager.getEntries().some(entry=>entry.type==='compaction')};
  writeFileSync(join(dirname(evidencePath),'compaction.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  if(!report.planUnchanged || !report.hasHierarchy || !report.compactionPersisted)process.exitCode=1;
}finally{clearTimeout(timer);session.dispose();store.close();}
