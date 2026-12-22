// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { ConfiguredPi } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';
const path=process.argv[2],agentDir=process.env.AIMO_PI_AGENT_DIR;
if(!path || !agentDir)throw new Error('Pass evidence path and AIMO_PI_AGENT_DIR');
const evidence=JSON.parse(readFileSync(path,'utf8')),data=dirname(dirname(evidence.transcriptPath));
const service=new AiMoSessionService({dataDirectory:data,initialize:false,publicUrl:'http://127.0.0.1:3000',taskProgress:true,piFactory:new ConfiguredPi(agentDir,join(dirname(data),'cache')),accounts:[{principalId:'probe',accountName:'probe',displayName:'Planning acceptance',credentialHash:credentialHash('isolated-probe')}]});
const login=service.auth.login('probe','isolated-probe'),actor=service.auth.authenticate('aimo_session='+login.sessionId,undefined),runId=evidence.run.runId;
try{
 const before=service.getRun(actor,runId).run;
 service.resume(actor,runId,{resumeRequestId:id(),expectedRunRevision:before.revision});
 const deadline=Date.now()+720000;
 while(service.getRun(actor,runId).run.phase!=='terminal' && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,500));
 const record=service.getRun(actor,runId),snapshot=service.conversation(actor,record.run.conversationId);
 const result={...evidence,run:record.run,metrics:record.metrics,plans:snapshot.messages.filter(message=>message.taskPlan).map(message=>message.taskPlan),messages:snapshot.messages.filter(message=>message.role==='assistant'),resumed:true};
 writeFileSync(join(dirname(path),evidence.name+'-resumed.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({phase:record.run.phase,outcome:record.run.outcome,error:record.run.error?.code,steps:result.plans[0]?.steps.map(step=>({title:step.title,status:step.status,review:step.reviewSummary}))}));
 if(record.run.outcome!=='succeeded')process.exitCode=1;
}finally{await service.close();}
