// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { ConfiguredPi } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';
const agentDirectory=process.env.AIMO_PI_AGENT_DIR;
if(!agentDirectory)throw new Error('Set AIMO_PI_AGENT_DIR to the authorized model configuration directory.');
mkdirSync('.aimo-build/task-progress',{recursive:true});
const directory=mkdtempSync(join(tmpdir(),'aimo-todo-real-'));mkdirSync(join(directory,'cache'));
const service=new AiMoSessionService({dataDirectory:join(directory,'data'),initialize:true,publicUrl:'http://127.0.0.1:3000',taskProgress:true,piFactory:new ConfiguredPi(agentDirectory,join(directory,'cache')),accounts:[{principalId:'probe',accountName:'probe',displayName:'Probe',credentialHash:credentialHash('local-probe-only')}]});
const login=service.auth.login('probe','local-probe-only'),actor=service.auth.authenticate('aimo_session='+login.sessionId,undefined);
const project=service.createProject(actor,'Synthetic progress acceptance'),conversation=service.createConversation(actor,project.projectId,{title:'Synthetic progress acceptance'});
try {
 const run=service.submit(actor,conversation.conversationId,{clientRequestId:id(),intent:'这是独立交互验收，无需连接设备。请分三个步骤完成：1. 整理一个虚构的 6 米乘 8 米阅览室的采光目标；2. 比较两个家具布局思路；3. 给出最终建议。请用中文，每步交付不超过两句话。',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
 const deadline=Date.now()+150000;while(service.getRun(actor,run.runId).run.phase!=='terminal' && Date.now()<deadline)await new Promise(r=>setTimeout(r,500));
 const record=service.getRun(actor,run.runId),snapshot=service.conversation(actor,conversation.conversationId);
 const plans=snapshot.messages.filter(m=>m.taskPlan).map(m=>m.taskPlan);
 if(record.run.phase!=='terminal')throw new Error('Bounded model acceptance timed out; inspect the temporary task store.');
 const simple=service.submit(actor,conversation.conversationId,{clientRequestId:id(),intent:'用一句话解释什么是自然采光。',boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
 const simpleDeadline=Date.now()+90000;while(service.getRun(actor,simple.runId).run.phase!=='terminal' && Date.now()<simpleDeadline)await new Promise(r=>setTimeout(r,500));
 const simpleRun=service.getRun(actor,simple.runId).run;
 const result={simpleOutcome:simpleRun.outcome,simplePlanPresent:!!service.progress.record(simple.runId),date:new Date().toISOString(),phase:record.run.phase,outcome:record.run.outcome,errorCode:record.run.error?.code,plans,planBytes:Buffer.byteLength(JSON.stringify(plans)),metrics:record.metrics,transcriptPath:service.conversationRecord(actor,conversation.conversationId).transcriptPath};
 writeFileSync('.aimo-build/task-progress/real-model-result.json',JSON.stringify(result,null,2));
 process.exitCode = result.outcome === 'succeeded' && result.simpleOutcome === 'succeeded' && !result.simplePlanPresent && plans[0]?.steps.length === 3 && plans[0].steps.every(step => step.status === 'completed') ? 0 : 1;
 console.log(JSON.stringify({phase:result.phase,outcome:result.outcome,errorCode:result.errorCode,steps:plans[0]?.steps.map(s=>({title:s.title,status:s.status})),planBytes:result.planBytes}));
} finally {await service.close();}
