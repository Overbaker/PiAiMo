#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Experimental, operator-launched dispatcher. No remote connection or model loop.
import * as fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';
import {prepareNativeRequest,validateNativeProfile,nativeHash} from './native-adapter.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=m=>{throw Error(m);};
const MAX=24*1024*1024, guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const self=fileURLToPath(import.meta.url);
const within=(root,p)=>{const r=win32.relative(root,p);return r && !r.startsWith('..') && !win32.isAbsolute(r);};
const field=(o,k)=>{const lower=k[0].toLowerCase()+k.slice(1);if(k!==lower && Object.hasOwn(o??{},k)&&Object.hasOwn(o??{},lower))fail('ambiguous report field');return o?.[k]??o?.[lower];};

export function typedReady(profile,request,operator) {
  return {schemaVersion:1,requestId:operator.requestId,leaseId:operator.leaseId,profileHash:validateNativeProfile(profile),requestSha256:sha(Buffer.from(JSON.stringify(request))),requestBytes:Buffer.byteLength(JSON.stringify(request)),operatorHash:nativeHash(operator),committedAtUtc:operator.readyCommittedAtUtc};
}
function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
// Strict PNG syntax, CRC and complete bounded image scanlines; no permissive base64 decoding.
export function decodeCapture(payload,parameters) {
  const s=field(payload,'PngBase64');
  if(typeof s!=='string'||s.length>MAX||!s.length||s.length%4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s))fail('invalid bounded PNG base64');
  const b=Buffer.from(s,'base64');if(b.toString('base64')!==s||!b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))fail('PNG signature/base64');
  let pos=8,head,ended=false,idat=[],started=false,idatEnded=false;
  while(pos<b.length){if(pos+12>b.length)fail('truncated PNG');const n=b.readUInt32BE(pos),type=b.toString('ascii',pos+4,pos+8);if(n>MAX||pos+n+12>b.length)fail('PNG chunk length');const data=b.subarray(pos+8,pos+8+n);if(crc32(b.subarray(pos+4,pos+8+n))!==b.readUInt32BE(pos+8+n))fail('PNG CRC');
    if(!head&&type!=='IHDR')fail('PNG IHDR first');
    if(type==='IHDR'){if(head||n!==13)fail('PNG IHDR');head={width:data.readUInt32BE(0),height:data.readUInt32BE(4),depth:data[8],color:data[9]};if(data[10]||data[11]||data[12]||head.depth!==8||![0,2,4,6].includes(head.color))fail('unsupported PNG encoding');}
    else if(type==='IDAT'){if(idatEnded)fail('noncontiguous PNG IDAT');started=true;idat.push(data);}
    else if(type==='IEND'){if(n||!started||pos+12!==b.length)fail('PNG IEND');ended=true;}
    else {if(started)idatEnded=true;if((type.charCodeAt(0)&32)===0 && type!=='PLTE')fail('unknown PNG critical chunk');}
    pos+=n+12;
  }
  const w=field(payload,'Width'),h=field(payload,'Height');
  if(!ended||!head||!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>4096||h>4096||head.width!==w||head.height!==h||parameters.Width!==undefined&&parameters.Width!==w||parameters.Height!==undefined&&parameters.Height!==h)fail('PNG dimensions');
  const channels={0:1,2:3,4:2,6:4}[head.color],stride=w*channels+1,raw=inflateSync(Buffer.concat(idat),{maxOutputLength:stride*h+1,info:true});
  if(raw.buffer.length!==stride*h||raw.engine.bytesWritten!==Buffer.concat(idat).length)fail('PNG inflated length/trailing zlib');
  for(let y=0;y<h;y++)if(raw.buffer[y*stride]>4)fail('PNG scanline filter');
  return {bytes:b,width:w,height:h,sha256:sha(b)};
}

// Only fixed operation argv. No execute/code/script/argv field is ever accepted from model input.
export function clientArguments(profile,operator,operation,version,parameters) {
  return ['operation','--target','Rhino','--target-ref',operator.targetRef,'--agent-id',operator.agentId,'--conversation-id',operator.requestId,'--host-instance-id',profile.hostId,'--document-id',profile.documentId,'--expected-generation',String(profile.generation),'--operation',operation,'--operation-version',version,'--parameters',JSON.stringify(parameters),'--timeout-seconds',String(Math.max(1,Math.min(120,Math.floor((Date.parse(operator.deadlineUtc)-Date.now())/1000)))),...(operator.pipeUser?['--pipe-user',operator.pipeUser]:[])];
}
function defaultClient(profile,args,deadline) {
  return new Promise((resolve,reject)=>{
    const shim='import {pathToFileURL} from "node:url"; const client=await import(pathToFileURL(process.argv[2]).href); process.exitCode=await client.main(process.argv.slice(3));';
    const child=spawn(profile.nodePath,['--input-type=module','--eval',shim,'--','aimo-rhino-typed-client-shim',profile.clientPath,...args],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout=[],stderr=[],size=0,finished=false;
    const finish=(fn,x)=>{if(finished)return;finished=true;clearTimeout(timer);fn(x);};
    const timer=setTimeout(()=>finish(reject,Error('unknown: client deadline; child not killed')),Math.max(1,Date.parse(deadline)-Date.now()));
    for(const [stream,chunks] of [[child.stdout,stdout],[child.stderr,stderr]])stream.on('data',b=>{size+=b.length;if(size>MAX)finish(reject,Error('unknown: bounded client output exceeded'));else chunks.push(b);});
    child.on('error',e=>finish(reject,e));child.on('close',(exitCode,signal)=>finish(resolve,{exitCode,signal,stdout:Buffer.concat(stdout).toString('utf8'),stderr:Buffer.concat(stderr).toString('utf8')}));
  });
}

// Fixed local PowerShell owns real Win32 namespace handles throughout the call. The reviewed
// helper is separately hash-pinned. ACL checks apply to the experiment subtree, not unrelated ACLs.
async function windowsNamespace(profile,operator,io) {
  if(process.platform!=='win32')fail('native runner requires Windows');
  const helper=await io.readFile(operator.namespacePinsPath);if(sha(helper)!==operator.namespacePinsSha256)fail('namespace helper hash');
  const script=String.raw`$ErrorActionPreference='Stop'
$b=([Console]::ReadLine()|ConvertFrom-Json)
function Hash($p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
if((Hash $b.helper)-ne$b.helperHash){throw 'helper changed'}
Add-Type -TypeDefinition ([IO.File]::ReadAllText($b.helper)) -Language CSharp
$pins=[NamespacePins]::new();$streams=New-Object Collections.Generic.List[IDisposable]
$trusted=@('S-1-5-18','S-1-5-32-544',$b.ownerSid)
$evidence=@{}
function CheckAcl($p){
 $a=Get-Acl -LiteralPath $p
 $evidence[$p]=@{owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;sddl=$a.Sddl}
 if($trusted -notcontains $a.GetOwner([Security.Principal.SecurityIdentifier]).Value){throw 'untrusted owner'}
 $mask=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
 foreach($r in $a.Access){if($r.AccessControlType-eq'Allow' -and -not $r.IsInherited -and (($r.FileSystemRights-band$mask)-ne0) -and $trusted -notcontains $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value){throw 'untrusted write ACL'}}
 foreach($r in $a.Access){if($r.AccessControlType-eq'Allow' -and (($r.FileSystemRights-band$mask)-ne0) -and $trusted -notcontains $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value){throw 'untrusted inherited write ACL'}}
}
function CheckTree($p){
 $current=$p
 while($current.Length -ge $b.root.Length){CheckAcl $current;if($current -eq $b.root){break};$current=[IO.Path]::GetDirectoryName($current)}
}
try {
 $expectedRoot=Join-Path $(if([IO.Path]::GetFileName($b.root) -match '^AiMoTenfold-'){$env:ProgramData}else{Join-Path $env:ProgramData 'AiMo'}) ([IO.Path]::GetFileName($b.root))
 if($b.root -ne $expectedRoot -or [IO.Path]::GetFileName($b.root) -notmatch '^(?:(tenfold-[0-9]{8}-)?[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}|AiMoTenfold-[0-9]{8}-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$'){throw 'experiment root must be a system-resolved ProgramData private GUID root'}
 $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$b.pid)
 if($null-eq$p){throw 'process absent'}
 $o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
 if($o.ReturnValue-ne0-or$o.Sid-ne$b.ownerSid){throw 'process owner'}
 if((Get-Process -Id $b.pid).StartTime.ToUniversalTime().Ticks-ne([DateTimeOffset]$b.start).UtcDateTime.Ticks){throw 'process start'}
 foreach($dir in $b.directories){$pins.Directory($dir);CheckTree $dir}
 foreach($f in $b.files){$s=$pins.OpenRead($f.path);$streams.Add($s);CheckTree $f.path;if((Hash $f.path)-ne$f.hash){throw 'pinned file hash'}}
 $pins.VerifyAll();[Console]::WriteLine('PINNED:'+([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($evidence|ConvertTo-Json -Compress -Depth 5)))));[Console]::Out.Flush()
 while($true){$line=[Console]::ReadLine();if($null-eq$line){throw 'controller disappeared'};if($line-eq'RELEASE'){break};if($line-ne'VERIFY'){throw 'namespace protocol'};$pins.VerifyAll();[Console]::WriteLine('VERIFIED');[Console]::Out.Flush()}
} finally {foreach($s in $streams){$s.Dispose()};$pins.Dispose()}`;
  if(!process.env.SystemRoot)fail('system-resolved Windows root unavailable');
  const child=spawn(win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let buffered='',pending=[],failure,diagnostic='';
  child.stderr.on('data',b=>{if(diagnostic.length<8192)diagnostic+=b.toString();});
  child.stdout.on('data',b=>{buffered+=b.toString();let i;while((i=buffered.indexOf('\n'))>=0){const line=buffered.slice(0,i).trim();buffered=buffered.slice(i+1);const p=pending.shift();if(p)p.resolve(line);else failure=Error('unexpected namespace output');}});
  child.on('error',e=>{failure=e;for(const p of pending.splice(0))p.reject(e);});
  child.on('close',()=>{failure=Error('namespace process exited: '+diagnostic);for(const p of pending.splice(0))p.reject(failure);});
  const wait=()=>new Promise((resolve,reject)=>{if(failure)return reject(failure);const timer=setTimeout(()=>reject(Error('unknown: namespace deadline; handle liveness unconfirmed; operator reconciliation required')),Math.max(1,Date.parse(operator.deadlineUtc)-Date.now()));pending.push({resolve:x=>{clearTimeout(timer);resolve(x);},reject:e=>{clearTimeout(timer);reject(e);}});});
  const first=wait();child.stdin.write(JSON.stringify({root:operator.experimentRoot,helper:operator.namespacePinsPath,helperHash:operator.namespacePinsSha256,ownerSid:profile.ownerSid,pid:profile.pid,start:profile.processStartUtc,directories:[operator.experimentRoot,profile.ownedOutputRoot,operator.requestDirectory,...operator.stagingDirectories],files:operator.pinFiles})+'\n');const pinned=await first;if(!pinned.startsWith('PINNED:'))fail('namespace not pinned');const evidence=JSON.parse(Buffer.from(pinned.slice(7),'base64').toString('utf8'));
  return {evidence,pid:child.pid,async verify(){const next=wait();child.stdin.write('VERIFY\n');if(await next!=='VERIFIED')fail('namespace verification');},async release(){child.stdin.end('RELEASE\n');}};
}
function reportOf(raw,profile,operator,exactGeneration=true){
  if(raw.exitCode!==0||raw.signal)fail('unknown: client failed; reconciliation required');
  const r=JSON.parse(raw.stdout),t=field(r,'TargetInfo');
  if(field(r,'ConversationId')!==operator.requestId||field(r,'Success')!==true||field(r,'Status')!=='Succeeded'||field(r,'TargetHandle')!==operator.targetRef||field(t,'RhinoDocumentId')!==profile.documentId||!Number.isSafeInteger(field(t,'TargetGeneration'))||field(t,'TargetGeneration')<profile.generation||exactGeneration&&field(t,'TargetGeneration')!==profile.generation)fail('unknown: unsuccessful or uncorrelated target report');
  const ids=[...(raw.stderr??'').matchAll(/^runId=([a-f0-9-]+)\r?$/gm)].map(x=>x[1]);if(typeof field(r,'RunId')!=='string'||!guid.test(field(r,'RunId'))||ids.length!==1||ids[0]!==field(r,'RunId'))fail('unknown: native run ID correlation');return r;
}

export async function dispatchTypedOperation(bundle,dependencies={}) {
  const io=dependencies.io??fs,call=dependencies.callClient??defaultClient,namespaceFactory=dependencies.namespace??windowsNamespace;
  const {profile,request,operator,ready}=bundle;
  validateNativeProfile(profile);
  if(nativeHash(ready)!==nativeHash(typedReady(profile,request,operator)))fail('ready/request/lease/profile binding');
  if(!guid.test(operator.requestId)||!guid.test(operator.leaseId)||operator.expectedProfileHash!==nativeHash(profile)||profile.phase!=='meters-ready'||profile.generation<1||typeof operator.agentId!=='string'||!operator.agentId.trim()||typeof operator.pipeUser!=='string'||!operator.pipeUser.trim()||/[\\/@]/.test(operator.pipeUser)||!Number.isFinite(Date.parse(operator.deadlineUtc))||Date.parse(operator.deadlineUtc)<=Date.now()||!Number.isFinite(Date.parse(operator.readyCommittedAtUtc))||Date.parse(operator.readyCommittedAtUtc)>Date.now()||Date.parse(operator.readyCommittedAtUtc)>=Date.parse(operator.deadlineUtc))fail('operator dispatch binding');
  const expectedHandle=new RegExp('^aimo:rhino/h='+profile.hostId.replaceAll('-','').slice(0,8)+'/d='+profile.documentId.replaceAll('-','').slice(0,8)+'/t=-/s=[a-f0-9]{8}$');if(!expectedHandle.test(operator.targetRef))fail('operator target handle');
  for(const p of [profile.clientPath,profile.nodePath,profile.templatePath,profile.ownedOutputRoot,operator.requestDirectory,operator.leasePath,operator.requestPath,operator.namespacePinsPath,operator.runnerPath])if(!within(operator.experimentRoot,p))fail('dependency/output outside experiment root');
  if(win32.basename(operator.requestDirectory)!==operator.requestId)fail('request directory identity');
  if(operator.runnerPath!==self && !dependencies.io)fail('runner must be pinned self');
  const files=[[profile.clientPath,profile.clientSha256],[profile.nodePath,profile.nodeSha256],[profile.templatePath,profile.templateSha256],[operator.namespacePinsPath,operator.namespacePinsSha256],[operator.runnerPath,operator.runnerSha256]];
  for(const [p,h] of files)if(sha(await io.readFile(p))!==h)fail('dependency hash mismatch');
  for(const [path,expected] of [[operator.leasePath,{leaseId:operator.leaseId,profileHash:nativeHash(profile)}],[operator.requestPath,{leaseId:operator.leaseId,requestId:operator.requestId,profileHash:nativeHash(profile)}]]){const bytes=await io.readFile(path),actual=JSON.parse(bytes);for(const[k,v]of Object.entries(expected))if(actual[k]!==v)fail('operator lease/request file mismatch');files.push([path,sha(bytes)]);}
  const preliminary={...profile,observedAtMs:Date.now(),leaseId:operator.leaseId,exclusiveDocumentLease:true,noReparsePoints:true,ownedRootVerified:true,requestPreviouslySeen:false,units:'Meters',absoluteTolerance:0.001,outputPathExists:false};
  // Pure preparation validates the complete closed model schema before any client invocation.
  const prepared=prepareNativeRequest(profile,request,{requestId:operator.requestId,leaseId:operator.leaseId,expectedProfileHash:operator.expectedProfileHash},preliminary,preliminary.observedAtMs);
  if(prepared.envelope.outputPath){try{await io.lstat(prepared.envelope.outputPath);fail('output already exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
  let staging;
  if(request.operation==='save_document'){staging=win32.join(operator.requestDirectory,'save-'+randomUUID());await io.mkdir(staging);}
  const pins=await namespaceFactory(profile,{...operator,pinFiles:files.map(([path,hash])=>({path,hash})),stagingDirectories:staging?[staging]:[]},io);
  let claimed=false,dispatchLock;
  try {
    await pins.verify();
    dispatchLock=await io.open(win32.join(profile.ownedOutputRoot,'typed-dispatch.lock'),'wx',0o600);await dispatchLock.writeFile(JSON.stringify({leaseId:operator.leaseId,requestId:operator.requestId})+'\n');
    const claim=await io.open(win32.join(operator.requestDirectory,'typed.claim'),'wx',0o600);claimed=true;await claim.writeFile(JSON.stringify({requestId:operator.requestId,leaseId:operator.leaseId,ready,preparedRequestHash:prepared.requestHash})+'\n');await claim.close();
    const invoke=async(op,version,parameters)=>{await pins.verify();const result=await call(profile,clientArguments(profile,operator,op,version,parameters),operator.deadlineUtc);await pins.verify();return result;};
    const discovery=await call(profile,['list-instances','--pipe-user',operator.pipeUser],operator.deadlineUtc);if(discovery.exitCode!==0||discovery.signal)fail('unknown: discovery exit');const instances=JSON.parse(discovery.stdout);if(!Array.isArray(instances))fail('discovery shape');
    const matching=instances.filter(i=>field(i,'HostInstanceId')===profile.hostId&&field(i,'Kind')==='Rhino');if(matching.length!==1)fail('host not unique');const host=matching[0];if(field(host,'State')!=='Ready'||field(host,'ProcessId')!==profile.pid||Date.parse(field(host,'ProcessStartUtc'))!==Date.parse(profile.processStartUtc))fail('host process changed');
    const docs=field(host,'Documents');if(!Array.isArray(docs)||docs.length!==1||field(docs[0],'DocumentId')!==profile.documentId||field(docs[0],'TargetGeneration')!==profile.generation)fail('document discovery changed');
    const summary=reportOf(await invoke('get_document_summary','1.0.0',{}),profile,operator),payload=field(summary,'Payload');if(field(payload,'ModelUnits')!=='Meters'||field(payload,'AbsoluteTolerance')!==0.001)fail('host document settings changed');
    let parameters=prepared.envelope.parameters;if(staging)parameters={...parameters,Path:win32.join(staging,'native.3dm')};
    if(staging){try{await io.lstat(parameters.Path);fail('staging save exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
    const raw=await invoke(request.operation,prepared.envelope.operationVersion,parameters),report=reportOf(raw,profile,operator,!['create_objects','prepare_viewport','save_document'].includes(request.operation));if(field(field(report,'TargetInfo'),'TargetGeneration')>profile.generation+1)fail('unknown: unexpected generation advance');
    let output=null;
    if(request.operation==='capture_viewport'){const png=decodeCapture(field(report,'Payload'),parameters);const f=await io.open(prepared.envelope.outputPath,'wx',0o600);try{await f.writeFile(png.bytes);}finally{await f.close();}output={path:prepared.envelope.outputPath,sha256:png.sha256,bytes:png.bytes.length,width:png.width,height:png.height};}
    if(staging){const p=field(report,'Payload');if(field(p,'DocumentId')!==profile.documentId||field(p,'DocumentPath')!==parameters.Path)fail('unknown: save receipt binding');const st=await io.lstat(parameters.Path);if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>512*1024*1024)fail('unknown: saved artifact');const bytes=await io.readFile(parameters.Path),f=await io.open(prepared.envelope.outputPath,'wx',0o600);try{await f.writeFile(bytes);}finally{await f.close();}output={path:prepared.envelope.outputPath,sha256:sha(bytes),bytes:bytes.length,stagingPath:parameters.Path};}
    await pins.verify();if(output&&sha(await io.readFile(output.path))!==output.sha256)fail('unknown: output hash');
    const receipt={schemaVersion:1,status:'succeeded',requestId:operator.requestId,leaseId:operator.leaseId,profileHash:nativeHash(profile),ready,preparedRequestHash:prepared.requestHash,actualParametersHash:nativeHash(parameters),actualParametersUtf8Sha256:sha(Buffer.from(JSON.stringify(parameters))),actualParametersBytes:Buffer.byteLength(JSON.stringify(parameters)),nativeRunId:field(report,'RunId'),targetHandle:field(report,'TargetHandle'),targetInfo:field(report,'TargetInfo'),output,report,childExitObserved:true,automaticReplay:false,nativeAcceptanceEstablished:false,namespaceEvidence:pins.evidence??null,namespaceProcessId:pins.pid??null};
    const out=await io.open(win32.join(operator.requestDirectory,'typed.receipt.json'),'wx',0o600);try{await out.writeFile(JSON.stringify(receipt,null,2)+'\n');}finally{await out.close();}await dispatchLock.close();await io.unlink(win32.join(profile.ownedOutputRoot,'typed-dispatch.lock'));await pins.release();return receipt;
  }catch(e){
    // Never remove claims, staging or outputs, release an indeterminate lease, kill or replay.
    if(dispatchLock)await dispatchLock.close();e.leaseRetained=true;e.namespaceProcessId=pins.pid??null;e.requestClaimed=claimed;throw e;
  }
}

export async function main(argv=process.argv.slice(2)) {
  if(argv.length!==4||argv[0]!=='--bundle'||argv[2]!=='--sha256'||!/^[a-f0-9]{64}$/.test(argv[3]))fail('operator usage: --bundle <pinned bundle.json> --sha256 <exact bytes>');
  const bytes=await fs.readFile(argv[1]);if(bytes.length>2*1024*1024||sha(bytes)!==argv[3])fail('operator bundle hash/size');
  const receipt=await dispatchTypedOperation(JSON.parse(bytes));process.stdout.write(JSON.stringify(receipt)+'\n');return 0;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])main().catch(e=>{process.stderr.write(JSON.stringify({status:'indeterminate-or-denied',error:e.message,leaseRetained:e.leaseRetained??false,namespaceProcessId:e.namespaceProcessId??null,automaticReplay:false})+'\n');process.exitCode=1;});
