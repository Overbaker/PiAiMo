// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SessionManager, SettingsManager, DefaultResourceLoader, createAgentSession } from '@earendil-works/pi-coding-agent';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { Store } from '../apps/cloud/src/store.js';
import { TaskProgress } from '../apps/cloud/src/task-progress.js';
const agentDirectory=process.env.AIMO_PI_AGENT_DIR;
if(!agentDirectory)throw new Error('Set AIMO_PI_AGENT_DIR to the authorized model configuration directory.');
const evidence=JSON.parse(readFileSync('.aimo-build/task-progress/real-model-result.json','utf8'));
const data=dirname(dirname(evidence.transcriptPath)),cache=join(dirname(data),'compact-cache');mkdirSync(cache,{recursive:true});
const configured=await loadLocalPiRuntime(agentDirectory,cache);
const manager=SessionManager.open(evidence.transcriptPath,dirname(evidence.transcriptPath),data);
const store=new Store(data),progress=new TaskProgress(store,true);
const before=JSON.stringify(progress.record(evidence.plans[0].runId));
const settings=SettingsManager.inMemory({compaction:{enabled:false,keepRecentTokens:100,reserveTokens:8192}});
const loader=new DefaultResourceLoader({cwd:data,agentDir:join(data,'pi-config'),settingsManager:settings,noExtensions:true,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true});await loader.reload();
const {session}=await createAgentSession({cwd:data,agentDir:join(data,'pi-config'),sessionManager:manager,settingsManager:settings,resourceLoader:loader,modelRuntime:configured.runtime,model:configured.runtime.getModel(configured.provider,configured.model),noTools:'all'});
const timer=setTimeout(()=>session.abortCompaction(),90000);
try { const result=await session.compact('Preserve the completed Chinese task outcome briefly.'); const equal=before===JSON.stringify(progress.record(evidence.plans[0].runId));
const target=manager.getBranch().find(entry=>entry.type==='message');
 if(target){await session.navigateTree(target.id,{summarize:false});}
 const branchPlanUnchanged=before===JSON.stringify(progress.record(evidence.plans[0].runId));
 if(!equal || !branchPlanUnchanged)process.exitCode=1;
writeFileSync('.aimo-build/task-progress/compaction-result.json',JSON.stringify({date:new Date().toISOString(),tokensBefore:result.tokensBefore,summaryCharacters:result.summary.length,compactionPersisted:manager.getEntries().some(e=>e.type==='compaction'),planUnchanged:equal,branchPlanUnchanged},null,2));console.log('Actual Pi compaction persisted; plan unchanged:',equal);
}finally{clearTimeout(timer);session.dispose();store.close();}
