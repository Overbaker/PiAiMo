// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { ConfiguredPi } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';

const agentDirectory=process.env.AIMO_PI_AGENT_DIR;
if(!agentDirectory)throw new Error('AIMO_PI_AGENT_DIR is required');
const directory=mkdtempSync(join(tmpdir(),'aimo-adaptive-model-'));
const output=join(directory,'evidence');mkdirSync(output);
const service=new AiMoSessionService({dataDirectory:join(directory,'data'),initialize:true,publicUrl:'http://127.0.0.1:3000',taskProgress:true,piFactory:new ConfiguredPi(agentDirectory,join(directory,'cache')),accounts:[{principalId:'probe',accountName:'probe',displayName:'Planning acceptance',credentialHash:credentialHash('isolated-probe')}]});
const login=service.auth.login('probe','isolated-probe'),actor=service.auth.authenticate('aimo_session='+login.sessionId,undefined);
const project=service.createProject(actor,'Isolated architectural planning acceptance');
const scenarios=[
  ['simple','用一句话解释什么是自然采光。'],
  ['concept','这是独立的虚构建筑设计咨询，无需设备。为滨水文化建筑比较三种概念体量方向，梳理场地、公共流线与空间体验的取舍，交付简洁的概念建议。'],
  ['technical','这是独立的虚构建筑设计咨询，无需设备，不生成施工文件。为同一个滨水文化建筑的幕墙施工图深化拟定可执行工作计划，覆盖结构接口、排水、防水、遮阳、可建造性、节点编号、图纸一致性及交付核查。最终交付文字工作计划与检查表，明确尚待专业确认的事项。'],
  ['ambiguous','独立虚构设计评审，无需设备。阶段暂未明确：一个24米高的文化中庭希望采用玻璃天窗。请通过任务计划跟踪工作，先辨识缺失输入，再比较两种天窗方向，最后交付下一步验证建议。按现有信息判断合适的细度，说明假设，每个交付部分简洁。'],
  ['developed','独立虚构的中庭天窗深化评审，无需设备，无真实图纸，不做专业合格认证。请通过任务计划跟踪并完成四项分析：结构接口与位移；排水防水连续路径；遮阳热工及维护；汇总专业冲突和交付前检查。按风险把必要的分支进一步细化，分别交付依据、待确认项及简洁检查表，不要求固定步骤数。'],
  ['revision','独立虚构审查，无需设备。请通过任务计划跟踪：先根据最初简报“概念玻璃天窗”形成简短轮廓；再评估新增资料“已定钢结构节点、正在准备深化图纸交付，排水收口与检修路径未协调”，据此修订任务阶段与计划细度，保留初始判断并说明修订原因；完成结构、防水、维护接口的风险评估，交付一页协调建议。'],
];
console.log(JSON.stringify({evidenceDirectory:output}));
try{
  for(const [name,intent] of scenarios){
    if(process.argv[2] && name!==process.argv[2])continue;
    const conversation=service.createConversation(actor,project.projectId,{title:name!});
    const receipt=service.submit(actor,conversation.conversationId,{clientRequestId:id(),intent:intent!,boardId:project.defaultBoardId,expectedBoardRevision:0,inputArtifactRefs:[],selectionRefs:[],annotations:[]});
    const deadline=Date.now()+720000;
    while(service.getRun(actor,receipt.runId).run.phase!=='terminal' && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,500));
    const record=service.getRun(actor,receipt.runId),snapshot=service.conversation(actor,conversation.conversationId);
    const result={name,intent,run:record.run,metrics:record.metrics,plans:snapshot.messages.filter(message=>message.taskPlan).map(message=>message.taskPlan),messages:snapshot.messages.filter(message=>message.role==='assistant'),transcriptPath:service.conversationRecord(actor,conversation.conversationId).transcriptPath};
    writeFileSync(join(output,name+'.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify({name,phase:record.run.phase,outcome:record.run.outcome,error:record.run.error?.code,steps:result.plans[0]?.steps.map(step=>({title:step.title,kind:step.kind,status:step.status}))}));
    if(record.run.phase!=='terminal') {process.exitCode=1;break;}
    if(record.run.outcome!=='succeeded')process.exitCode=1;
  }
}finally{await service.close();}
