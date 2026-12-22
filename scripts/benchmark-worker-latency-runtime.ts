// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import assert from 'node:assert/strict';
import { resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { workerModelFixtures, evaluateWorkerReport } from './worker-model-fixtures.mjs';
import { maxConcurrency } from './benchmark-worker-concurrency.mjs';

const SELF = fileURLToPath(import.meta.url);
const RELEASE = '993b310bbf8cf439f83a165f94492fe15f1d1a9e';
const digestBytes = (bytes: any) => createHash('sha256').update(bytes).digest('hex');
const digest = (value: any) => digestBytes(JSON.stringify(value));
const fileDigest = (path: string) => digestBytes(readFileSync(path));
const catalog = [
  { key: 'astra-high', provider: 'openai-codex', id: 'gpt-6-astra', thinkingLevel: 'high', latencyRouting: false },
  { key: 'deepseek-low-latency', provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', thinkingLevel: 'low', latencyRouting: true },
];

// A request-local view: no setProvider, registry edits, global model aliases or online config writes.
export function createScopedWorkerModels(base: any, candidate: any, observer: (event: any) => void, authorizeWorker: (sessionId: string) => Promise<any>) {
  const original = base.streamSimple.bind(base);
  return new Proxy(base, { get(target, key) {
    if (key !== 'streamSimple') { const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; }
    return (model: any, transcript: any, options: any = {}) => {
      if (model.provider !== candidate.provider || model.id !== candidate.id) throw new Error('benchmark_nonworker_model_call');
      const originalDigest = digest(model);
      const scoped = candidate.latencyRouting ? { ...model, compat: { ...model.compat, openRouterRouting: { ...model.compat?.openRouterRouting, sort: 'latency' } } } : model;
      return original(scoped, transcript, { ...options, onPayload: async (payload: any, actualModel: any) => {
        const identity = await authorizeWorker(options.sessionId);if(!identity || identity.role!=='workerFast')throw Error('benchmark_nonworker_session');
        const replacement = await options.onPayload?.(payload, actualModel), wire = replacement === undefined ? payload : replacement;
        if (!wire || typeof wire !== 'object' || wire.model !== candidate.id || digest(model) !== originalDigest) throw new Error('benchmark_wire_identity_or_mutation');
        if (candidate.latencyRouting && (wire.provider?.sort !== 'latency' || wire.reasoning?.effort !== 'low')) throw new Error('benchmark_latency_wire_not_applied');
        observer({ workerIdentity:identity, sessionId:options.sessionId, model: wire.model, providerRouting: wire.provider ?? null, reasoning: wire.reasoning ?? null, payloadDigest: digest(wire), messagesDigest: digest(wire.messages ?? wire.input ?? null), upstreamProvider: null, upstreamStatus: 'unknown: no authenticated upstream-provider receipt' });
        return replacement;
      } });
    };
  } });
}
function snapshot(root: string) {
  const files: Record<string,string> = {};
  function walk(relative: string) { const full = resolve(root, relative), info = lstatSync(full); if (info.isSymbolicLink()) { files[relative] = 'symlink:' + readlinkSync(full); return; } if (info.isDirectory()) { for (const name of readdirSync(full).sort()) walk(relative + '/' + name); } else if (info.isFile()) files[relative] = fileDigest(full); else throw new Error('Unsupported snapshot entry'); }
  for (const path of ['SOURCE.json','SHA256SUMS','package.json','package-lock.json','apps','packages', 'node_modules/@earendil-works/pi-ai','node_modules/@earendil-works/pi-durable','node_modules/@earendil-works/pi-codemode']) walk(path);
  return { files, digest: digest(files) };
}
function frozenInputs(root: string, models: string) {
  const source = JSON.parse(readFileSync(resolve(root,'SOURCE.json'),'utf8'));
  if (source.sourceCommit !== RELEASE) throw new Error('Exact immutable 993b310b source required');
  const packageVersions = Object.fromEntries(['pi-ai','pi-durable','pi-codemode'].map(name => [name, JSON.parse(readFileSync(resolve(root,'node_modules/@earendil-works',name,'package.json'),'utf8')).version]));
  if (Object.values(packageVersions).some(v=>v!=='1.1.0')) throw new Error('Frozen SDK1.1 required');
  return { source, sourceFileSha256: fileDigest(resolve(root,'SOURCE.json')), sdkVersions: packageVersions, workspace: snapshot(root), runnerSha256: fileDigest(SELF), originalRunnerSha256: fileDigest(resolve(dirname(SELF),'benchmark-worker-model-runtime.ts')), fixturesSha256: fileDigest(resolve(dirname(SELF),'worker-model-fixtures.mjs')), concurrencyHelperSha256: fileDigest(resolve(dirname(SELF),'benchmark-worker-concurrency.mjs')), configSha256: fileDigest(models), fixtureInputDigest: digest(workerModelFixtures.map(f=>f.packages)), scorerGoldenDigest: digest(workerModelFixtures.map(f=>f.expected)) };
}
async function verifyFauxWire(root: string) {
  if(JSON.parse(readFileSync(resolve(root,'node_modules/@earendil-works/pi-ai/package.json'),'utf8')).version!=='1.1.0')throw Error('Frozen SDK1.1 required');
  const {streamSimple} = await import(pathToFileURL(resolve(root,'node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js')).href);
  const model: any = { id:catalog[1].id, name:'public faux wire', api:'openai-completions', provider:'openrouter', baseUrl:'https://openrouter.invalid/api/v1', reasoning:true, input:['text'], cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:4096,maxTokens:512,thinkingLevelMap:{off:'none',low:'low'},compat:{thinkingFormat:'openrouter',openRouterRouting:{allow_fallbacks:false}} };
  const before=digest(model), bodies:any[]=[], observed:any[]=[];
  const fakeFetch=async (_url:any,options:any)=>{bodies.push(JSON.parse(options.body));const event={id:'faux',object:'chat.completion.chunk',created:0,model:model.id,choices:[{index:0,delta:{content:'{"ok":true}'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}};return new Response('data: '+JSON.stringify(event)+'\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});};
  const base={streamSimple,getModel:()=>model}, local=createScopedWorkerModels(base,catalog[1],e=>observed.push(e),async sessionId=>sessionId==='faux-worker'?{role:'workerFast',taskId:'faux',packageId:'public-faux'}:null);
  const result=await local.streamSimple(model,{messages:[{role:'user',content:'Public faux wire only.',timestamp:0}]},{apiKey:'faux-not-a-credential',sessionId:'faux-worker',fetch:fakeFetch,reasoning:'low',maxRetries:0,timeoutMs:1000}).result();
  assert.notEqual(result.stopReason,'error');assert.equal(bodies.length,1);assert.equal(bodies[0].provider.sort,'latency');assert.equal(bodies[0].provider.allow_fallbacks,false);assert.equal(bodies[0].reasoning.effort,'low');assert.equal(before,digest(model));assert.equal(observed.length,1);assert.equal(observed[0].payloadDigest,digest(bodies[0]));assert.equal(base.getModel(),model);
  // The same original concrete model still sends no sort when called outside this scoped view.
  await base.streamSimple(model,{messages:[{role:'user',content:'Control request.',timestamp:0}]},{apiKey:'faux-not-a-credential',sessionId:'faux-worker',fetch:fakeFetch,reasoning:'low',maxRetries:0,timeoutMs:1000}).result();
  assert.equal(bodies[1].provider.sort,undefined);
  const denied=await local.streamSimple(model,{messages:[{role:'user',content:'Same model, wrong role.',timestamp:0}]},{apiKey:'faux-not-a-credential',sessionId:'not-a-worker',fetch:fakeFetch,reasoning:'low',maxRetries:0,timeoutMs:1000}).result();assert.equal(denied.stopReason,'error');assert.equal(bodies.length,2);assert.equal(before,digest(model));assert.throws(()=>local.streamSimple({...model,id:'another-role-model'},{messages:[]},{}),/nonworker/);
  console.log(JSON.stringify({scope:'local-faux-wire-no-network-or-paid-calls',passed:true,sdkVersion:JSON.parse(readFileSync(resolve(root,'node_modules/@earendil-works/pi-ai/package.json'),'utf8')).version,scopedLatencyWire:true,unscopedUnchanged:true,registryUnchanged:true,otherModelDenied:true,sameModelNonworkerDenied:true,actualFetchBodySha256: digest(bodies[0]),observerMatchesActualFetchBody:true,upstreamProvider:null}));
}
async function authorizeActualWorkerSession(harness:any,sessionId:string,candidate:any,fixture:any,ProviderDoc:any,IdentityDoc:any,context:any) {
  if(typeof sessionId!=='string')return null;
  const conversations=await harness.commit((tx:any)=>tx.scanConversations({},64),context);
  for(const child of conversations.items){
    if(!child.owner?.taskId)continue;
    const provider=await harness.snapshot(ProviderDoc,child.id,context);if(provider?.sessionId!==sessionId)continue;
    const task=await harness.getTask(child.owner.taskId,context),identity=await harness.snapshot(IdentityDoc,child.id,context);
    if(task?.kind!=='aimo.worker'||String(child.owner.taskId)!==identity?.workerTaskId||task.input.model.role!=='workerFast'||task.input.model.provider!==candidate.provider||task.input.model.id!==candidate.id||!fixture.packages.some((pack:any)=>pack.id===task.input.package.id))return null;
    return {role:'workerFast',taskId:String(task.id),conversationId:String(child.id),packageId:task.input.package.id};
  }return null;
}
async function verifyWorkerHarness(root:string) {
  const sdk=JSON.parse(readFileSync(resolve(root,'node_modules/@earendil-works/pi-durable/package.json'),'utf8')).version;if(sdk!=='1.1.0')throw Error('Frozen SDK1.1 required');
  const load=(p:string)=>import(pathToFileURL(resolve(root,p)).href);
  const {Harness,createRegistry,defineExtension,MemoryStorage,configure,ProviderDoc}=await load('node_modules/@earendil-works/pi-durable/dist/index.js');
  const {BACKGROUND_CONTEXT:context}=await load('node_modules/@earendil-works/chord/dist/context/index.js');
  const {buildModels,validateModels}=await load('packages/durable-host/dist/index.js');
  const {workerServices}=await load('packages/durable-host/dist/workers.js');
  const {createExtension,IdentityDoc,ScopeDoc,StatusDoc,WorkerResults}=await load('packages/ext-aimo-workers/dist/index.js');
  const candidate=catalog[1],fixture=workerModelFixtures[2],events:any[]=[],wireBodies:any[]=[];
  const choice={provider:candidate.provider,id:candidate.id,thinkingLevel:'low'};
  const configuration={providers:{openrouter:{api:'openai-completions',apiKey:'faux-not-a-credential',models:[{id:candidate.id,name:'public faux',api:'openai-completions',reasoning:true,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:32768,maxTokens:2048,thinkingLevelMap:{off:'none',low:'low'},compat:{thinkingFormat:'openrouter'}}]}},models:{parent:choice,compaction:choice,workerFast:choice}};
  const runtime=buildModels(configuration);await validateModels(runtime,AbortSignal.timeout(1000));
  const fakeFetch=async(_url:any,options:any)=>{const body=JSON.parse(options.body);wireBodies.push(body);const index=wireBodies.length-1;if(index>2)throw Error('faux budget');const pack=fixture.packages[index],value=(fixture.expected as any)[pack.id];const data={id:'faux',object:'chat.completion.chunk',created:0,model:candidate.id,choices:[{index:0,delta:{content:JSON.stringify(value)},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}};return new Response('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
  let harness:any;
  const scoped=createScopedWorkerModels(runtime.models,candidate,e=>events.push(e),sessionId=>authorizeActualWorkerSession(harness,sessionId,candidate,fixture,ProviderDoc,IdentityDoc,context));
  const models=new Proxy(scoped,{get(target,key){if(key==='streamSimple')return(model:any,transcript:any,options:any)=>target.streamSimple(model,transcript,{...options,fetch:fakeFetch,maxRetries:0,timeoutMs:1000});const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;}});
  const registry=createRegistry();registry.install(defineExtension({name:'aimo-core'}));const host:any={scope:{read:async()=>({ok:true,value:{revision:1,entries:[]}})},artifacts:{authorize:async()=>({ok:true,value:undefined})}};const extension=createExtension(host);registry.install(extension);
  harness=await Harness.open(new MemoryStorage(),{models,registry,settings:{model:runtime.parent.model}},context);
  host.workers=workerServices({harness,models:runtime,runKey:()=> 'public-faux',authorize:()=>true});
  try {
    const conversation=await harness.createConversation({ownership:{kind:'ownerless'},init:async(tx:any,id:any)=>{Object.assign(await tx.doc(IdentityDoc,id),{tenant:'synthetic',principalId:'benchmark',projectId:'public-fixture',conversationId:'benchmark-parent'});Object.assign(await tx.doc(ScopeDoc,id),{revision:1,entries:[]});await tx.doc(StatusDoc,id);await configure(tx,id,{extensions:registry.snapshot().installed()});}},context);
    await extension.tools[0].execute({packages:fixture.packages.map(pack=>({...pack,scope:[],inputRefs:[],role:'workerFast'}))},{conversationId:conversation.id,callId:'faux-delegate',registry:registry.snapshot(),snapshot:harness.snapshot.bind(harness),commit:(change:any)=>conversation.commit(change,context)},context);
    harness.resume();await conversation.waitForIdle(context);
    const results=Object.values((await harness.snapshot(WorkerResults,conversation.id,context))?.tasks??{}) as any[];
    assert.equal(wireBodies.length,3);assert.equal(events.length,3);assert.equal(new Set(events.map(e=>e.workerIdentity.taskId)).size,3);
    for(const pack of fixture.packages)assert(results.some(r=>r.packageId===pack.id&&r.state==='completed'&&evaluateWorkerReport(r.text,(fixture.expected as any)[pack.id])));
    for(const b of wireBodies)assert.equal(b.provider.sort,'latency');assert.deepEqual(events.map(e=>e.payloadDigest),wireBodies.map(digest));
    console.log(JSON.stringify({scope:'local-faux-harness-no-network-or-paid-calls',passed:true,actualSdk:'1.1.0',realWorkerTaskSessionBinding:true,dependencyStages:3,deterministicOriginalScorerPassed:true,wirePayloadDigests:events.map(e=>e.payloadDigest),actualFetchBodyDigests:wireBodies.map(digest),observerMatchesActualFetchBody:true,workerIdentities:events.map(e=>e.workerIdentity)}));
  } finally {await harness.close(context);}
}
const args=process.argv.slice(2);
if(args[0]==='--verify-faux-harness'){if(args.length!==2||!isAbsolute(args[1]))throw Error('Usage --verify-faux-harness <SDK1.1 root>');await verifyWorkerHarness(realpathSync(args[1]));process.exit(0);}
if(args[0]==='--verify-faux-wire') { if(args.length!==2||!isAbsolute(args[1]))throw Error('Usage --verify-faux-wire <SDK1.1 root>');await verifyFauxWire(realpathSync(args[1]));process.exit(0); }
if(args[0]==='--freeze') {
  if(args.length!==4||args.slice(1).some(p=>!isAbsolute(p)))throw Error('Usage --freeze <immutable release root> <models.json> <new protocol.json>');
  const root=realpathSync(args[1]), models=realpathSync(args[2]), output=args[3];
  if(output.startsWith(root+'/')||resolve(output)===models)throw Error('Protocol output must be outside immutable runtime/config');
  const protocol={schemaVersion:1,mode:'proposal-not-authorized-to-call-models',createdAt:new Date().toISOString(),runtimeRoot:root,modelsFile:models,rounds:3,candidates:catalog,trialOrder:'rotate candidate order by (round + fixtureIndex) modulo 2',expectedTrials:18,expectedModelCalls:42,budget:{maxModelStarts:42,maxModelStartsPerTrial:'exact fixture package count (1/3/3)',maxTokensPerModelStart:2048,maxAggregateOutputTokenCeiling:86016,maxRetries:0,perModelTimeoutMs:45000,acceptedWorkerPhaseTimeoutMs:90000,authenticationPreflightTimeoutMs:30000,wholeTrialWallIncludesSetupAndAuthentication:true,automaticReplay:false},freeze:frozenInputs(root,models),boundaries:['No old Astra timings; both arms run anew in each matched round.','Original fixtures, stage dependency inputs and scorer unchanged.','Request-local worker Model compat clone; no shared registry or online-role mutation.','Synthetic MemoryStorage runtime scope; no native Rhino or full product acceptance.','Provider cache uncontrolled; report observed usage; upstream provider unknown unless independently evidenced.','All attempted failures remain; quality failure prevents speed acceptance.','Canvas latency gain cannot be multiplied into worker/runtime results.'],executionCommand:'node --experimental-strip-types scripts/benchmark-worker-latency-runtime.ts --execute <protocol.json> <exact protocol SHA256> <auth.json> <new output.json>'};
  writeFileSync(output,JSON.stringify(protocol,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({protocol:output,sha256:fileDigest(output),expectedTrials:18,expectedModelCalls:42,modelCalls:0}));process.exit(0);
}
if(args[0]!=='--execute'||args.length!==5||![args[1],args[3],args[4]].every(isAbsolute)||!/^[a-f0-9]{64}$/.test(args[2])) throw Error('Freeze/review first. Modes: --freeze, --verify-faux-wire, --execute <protocol> <exact SHA256> <auth> <new output>');
if(fileDigest(args[1])!==args[2])throw Error('Reviewed protocol exact bytes mismatch');
const protocol=JSON.parse(readFileSync(args[1],'utf8'));
const runtimeRoot=protocol.runtimeRoot,modelsFile=protocol.modelsFile,authFile=args[3],outputFile=args[4],rounds=protocol.rounds,setupOnly=false;
if(rounds!==3||digest(protocol.candidates)!==digest(catalog)||digest(frozenInputs(runtimeRoot,modelsFile))!==digest(protocol.freeze)||[authFile,modelsFile,args[1],SELF].some(path=>resolve(path)===resolve(outputFile))||outputFile.startsWith(runtimeRoot+'/')||existsSync(outputFile))throw Error('Protocol, frozen files or destination changed');
const preSnapshot=protocol.freeze.workspace;
let postSnapshot:any=null,postInputs:any=null,activeTrial:any=null,activeHarness:any=null,activeTimer:any=null,fatalFailure:any=null,cleanupFailures:any[]=[],postHashFailure:any=null,persistenceFailure:any=null,totalModelStarts=0;
const load = (path: string) => import(pathToFileURL(resolve(runtimeRoot, path)).href);
const sdkVersion = JSON.parse(readFileSync(resolve(runtimeRoot, 'node_modules/@earendil-works/pi-durable/package.json'), 'utf8')).version;
if (sdkVersion !== '1.1.0') throw new Error('Benchmark requires frozen production SDK1.1.0');
const { Harness, createRegistry, defineExtension, MemoryStorage, configure, ProviderDoc } = await load('node_modules/@earendil-works/pi-durable/dist/index.js');
const { cleanupSessionResources } = await load('node_modules/@earendil-works/pi-ai/dist/index.js');
const { BACKGROUND_CONTEXT: context } = await load('node_modules/@earendil-works/chord/dist/context/index.js');
const { buildModels, validateModels, FileModelCredentials } = await load('packages/durable-host/dist/index.js');
const { workerServices } = await load('packages/durable-host/dist/workers.js');
const { createExtension, IdentityDoc, ScopeDoc, StatusDoc, Reservations, WorkerResults } = await load('packages/ext-aimo-workers/dist/index.js');
const configured = JSON.parse(readFileSync(modelsFile, 'utf8'));
const sourceCredentials = new FileModelCredentials(authFile);
const credentials = { read: sourceCredentials.read.bind(sourceCredentials), list: sourceCredentials.list.bind(sourceCredentials),
  async modify() { throw new Error('benchmark_credential_refresh_disallowed'); }, async delete() { throw new Error('benchmark_credential_write_disallowed'); } };
const candidates = protocol.candidates;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const percentile = (values: number[], p: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null; };
const rows: any[] = [], startedAt = new Date().toISOString();
const runtimeDigest = hash(['packages/ext-aimo-workers/dist/tasks.js', 'packages/ext-aimo-workers/dist/index.js', 'packages/durable-host/dist/workers.js'].map(path => [path, readFileSync(resolve(runtimeRoot, path), 'utf8')]));
const manifest = { reviewedProtocolSha256:args[2], freeze:protocol.freeze, requestRouting:'request-scoped local Model compat clone, never shared registry', runtimeDigest, storage: "official-MemoryStorage", providerCacheControl: "uncontrolled-observe-usage-cacheRead", modelConfigDigest: hash(configured), credentialPolicy: "read-only-no-refresh", nodeVersion: process.version, fixtures: workerModelFixtures, candidates, rounds, sdkVersion, limits: { concurrent: 4, perRun: 4, perPrincipal: 4, perProvider: 4, queued: 256, perRunQueued: 32, queueTimeoutMs: 90000, taskTimeoutMs: 60000 }, stream: { maxTokens: 2048, timeoutMs: 45000, maxRetries: 0 }, toolCount: 0 };
const summary = () => candidates.flatMap(candidate => workerModelFixtures.map(fixture => {
  const attempts = rows.filter(row => row.candidate === candidate.key && row.fixtureId === fixture.id);
  const pairs = attempts.map(row => ({ row, baseline: rows.find(base => base.candidate === 'astra-high' && base.fixtureId === fixture.id && base.round === row.round) }));
  return { candidate: candidate.key, fixtureId: fixture.id, attempted: attempts.length, passed: attempts.filter(row => row.passed).length, setupFailures: attempts.filter(row => ['delegation', 'authentication-preflight'].includes(row.failureStage)).length, modelTrials: attempts.filter(row => row.modelCalls > 0).length,
    p50Ms: percentile(attempts.map(row => row.wallMs), .5), p95Ms: percentile(attempts.map(row => row.wallMs), .95),
    pairedSuccessfulSpeedup: percentile(pairs.flatMap(({ row, baseline }) => row.passed && baseline?.passed ? [baseline.wallMs / row.wallMs] : []), .5),
    eligibleForThisSyntheticTask: attempts.length === rounds && attempts.every(row => row.passed) };
}));
const report = () => ({ version: 1, scope: setupOnly ? 'setup-only-no-model-calls' : 'real-model-worker-runtime-synthetic-workloads', startedAt, observedAt: new Date().toISOString(), manifest, manifestDigest: hash(manifest),
  fullGenerationGoalAccepted: false, workerTenfoldAccepted:false, dagTenfoldAccepted:false, workspaceIntegrity:{pre:preSnapshot,post:postSnapshot,unchanged:postSnapshot?preSnapshot.digest===postSnapshot.digest:null}, frozenInputIntegrity:{post:postInputs,unchanged:postInputs?digest(protocol.freeze)===digest(postInputs):null}, fatalFailure, cleanupFailures,postHashFailure,persistenceFailure, actualModelStarts:totalModelStarts, automaticReplay:false, note: 'Actual SDK1.1 Harness/model calls, worker host capacity port, queue/dependency handoff and final deterministic output checks. Synthetic arithmetic/constraint tasks only; no real Rhino, independent visual quality, parent planning or full product delivery. No 10x whole-generation claim.',
  expectedTrials: rounds * workerModelFixtures.length * candidates.length, completedTrials: rows.length, summary: summary(), rows });
mkdirSync(dirname(outputFile), { recursive: true, mode: 0o700 });
const save = () => writeFileSync(outputFile, JSON.stringify(report(), null, 2), { mode: 0o600 });
writeFileSync(outputFile,JSON.stringify(report(),null,2),{flag:'wx',mode:0o600});
try {
for (let round = 0; round < rounds; round++) for (let fixtureIndex = 0; fixtureIndex < workerModelFixtures.length; fixtureIndex++) {
  const fixture = workerModelFixtures[fixtureIndex]!;
  for (let offset = 0; offset < candidates.length; offset++) {
    const candidate = candidates[(offset + round + fixtureIndex) % candidates.length]!;
    const trialStartedAt = Date.now();
    activeTrial={candidate:candidate.key,fixtureId:fixture.id,round,trialStartedAt,passed:false,failed:true,failureStage:'runner-interrupted',modelCalls:null,expectedModelCalls:fixture.packages.length,inputDigest:hash(fixture.packages),qualityDigest:hash(fixture.expected),quality:[]};
    const runtime = buildModels(configured, { credentials, roles: { ...configured.models, workerFast: { provider: candidate.provider, id: candidate.id, thinkingLevel: candidate.thinkingLevel } } });
    try { await validateModels(runtime, AbortSignal.timeout(30000)); if (!runtime.roles.workerFast || !runtime.health.workerFast?.available) throw new Error('worker_model_role_unavailable'); } catch {
      rows.push({ candidate: candidate.key, fixtureId: fixture.id, round, passed: false, failed: true, failureStage: 'authentication-preflight', failureCode: 'benchmark_authentication_preflight_failed', modelCalls: 0, wallMs: Date.now() - trialStartedAt });
      activeTrial=null;save(); continue;
    }
    const calls: any[] = [], reservations: Record<string, { queuedAt: number; runningAt?: number; releasedAt?: number }> = {};
    const wireEvents:any[]=[];activeTrial.calls=calls;activeTrial.wireEvents=wireEvents;
    const registryDigest=()=>hash(Object.values(runtime.roles).map((role:any)=>({role:role.role,model:runtime.registry.getModel(role.provider,role.id)})));
    const registryBefore=registryDigest();
    let harness:any;
    const authorizeWorker=(sessionId:string)=>authorizeActualWorkerSession(harness,sessionId,candidate,fixture,ProviderDoc,IdentityDoc,context);
    const requestView=createScopedWorkerModels(runtime.models,candidate,event=>wireEvents.push(event),authorizeWorker);
    const stream=requestView.streamSimple.bind(requestView);
    const modelsView=new Proxy(requestView,{get(target,key){
      if(key!=='streamSimple'){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}
      return (model:any,transcript:any,options:any={})=>{
        if(totalModelStarts>=42||calls.length>=fixture.packages.length)throw Error('benchmark_model_call_budget_exhausted');
        const call:any={startedAt:Date.now(),model:candidate.id,sessionId:options.sessionId,transcriptDigest:hash(transcript),callOrdinal:++totalModelStarts,trialCallOrdinal:calls.length+1};calls.push(call);
        const events=stream(model,transcript,{...options,...manifest.stream,signal:AbortSignal.any([options.signal,AbortSignal.timeout(45000)].filter(Boolean))});
        void events.result().then((message:any)=>Object.assign(call,{finishedAt:Date.now(),stopReason:message.stopReason,returnedModel:message.model,usage:message.usage})).catch(()=>{call.finishedAt=Date.now();call.failed=true;});
        return events;
      };
    }});
    const storage = new MemoryStorage(), registry = createRegistry();
    registry.install(defineExtension({ name: 'aimo-core' }));
    const host: any = { scope: { read: async () => ({ ok: true, value: { revision: 1, entries: [] } }) }, artifacts: { authorize: async () => ({ ok: true, value: undefined }) } };
    const extension = createExtension(host); registry.install(extension);
    harness = await Harness.open(storage, { models: modelsView, registry, settings: { model: runtime.parent.model } }, context);
    activeHarness=harness;
    host.workers = workerServices({ harness, models: runtime, limits: manifest.limits, runKey: () => 'synthetic-benchmark', authorize: () => true });
    if (!host.workers.waitForCapacity) throw new Error('Actual worker host capacity port required');
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx: any, id: any) => {
      Object.assign(await tx.doc(IdentityDoc, id), { tenant: 'synthetic', principalId: 'benchmark', projectId: 'public-fixture', conversationId: 'benchmark-parent' });
      Object.assign(await tx.doc(ScopeDoc, id), { revision: 1, entries: [] });
      await tx.doc(StatusDoc, id); await configure(tx, id, { extensions: registry.snapshot().installed() });
    } }, context);
    const unsubscribe = harness.observeCommits({ advance: (publication: any) => {
      try {
        for (const change of publication.changes) if (change.type === 'document' && change.kind === 'change' && change.record.kind === Reservations.definition.kind) {
          for (const entry of Object.values(change.value.entries) as any[]) {
            const row = reservations[entry.packageId] ??= { queuedAt: entry.createdAt };
            if (entry.startedAt) row.runningAt = entry.startedAt;
            if (entry.state === 'released' && !row.releasedAt) row.releasedAt = Date.now();
          }
        }
      } catch (error) { console.error('Benchmark commit observer:', error); }
    }, end: () => {} });
    const acceptedAt = Date.now(); let timedOut = false, failed = false, failureStage: string | undefined, failureCode: string | undefined, errorName: string | undefined, stage = 'delegation';
    const timer = activeTimer = setTimeout(() => { timedOut = true; void conversation.abort(context, { background: true }); }, 90000);
    try {
      await extension.tools[0].execute({ packages: fixture.packages.map(pack => ({ ...pack, scope: [], inputRefs: [], role: 'workerFast' })) }, {
        conversationId: conversation.id, callId: 'benchmark-delegate', registry: registry.snapshot(), snapshot: harness.snapshot.bind(harness), commit: (change: any) => conversation.commit(change, context),
      }, context);
      if (!setupOnly) { stage = 'worker-runtime'; harness.resume(); await conversation.waitForIdle(context); }
    } catch (error) {
      failed = true; failureStage = stage;
      const value = error as { code?: unknown; message?: unknown; name?: unknown };
      failureCode = typeof value.code === 'string' && /^[A-Za-z0-9_]+$/.test(value.code) ? value.code : typeof value.message === 'string' ? value.message.match(/worker_[a-z_]+(?::[A-Za-z0-9_]+)?/)?.[0] ?? 'unclassified' : 'unclassified';
      errorName = ['Error', 'TypeError', 'RangeError'].includes(String(value.name)) ? String(value.name) : 'OtherError';
    }
    const results = Object.values((await harness.snapshot(WorkerResults, conversation.id, context))?.tasks ?? {}) as any[];
    const quality = fixture.packages.map(pack => { const result = results.find(value => value.packageId === pack.id); return { packageId: pack.id, passed: result?.state === 'completed' && evaluateWorkerReport(result.text, (fixture.expected as any)[pack.id]), state: result?.state ?? 'missing', syntheticOutput: result?.text ?? '', usage: result?.usage }; });
    const finishedAt = Date.now(), passed = !failed && !timedOut && quality.every(value => value.passed) && calls.length === fixture.packages.length && wireEvents.length===calls.length && wireEvents.every(e=>calls.some(c=>c.sessionId===e.sessionId)) && registryBefore===registryDigest();
    rows.push({ candidate: candidate.key, fixtureId: fixture.id, round, trialStartedAt, acceptedAt, finishedAt, setupMs: acceptedAt - trialStartedAt, workerWallMs: finishedAt - acceptedAt, wallMs: finishedAt - trialStartedAt, passed, ...(setupOnly ? { setupPassed: !failed && calls.length === 0 } : {}), failed, failureStage, failureCode, errorName, timedOut, observedModelConcurrency: maxConcurrency(calls.map(call => ({ start: call.startedAt, end: call.finishedAt })), finishedAt), expectedModelCalls: fixture.packages.length, modelCalls: calls.length, calls, wireEvents, registryUnchanged:registryBefore===registryDigest(), reservations, quality, inputDigest: hash(fixture.packages), qualityDigest: hash(fixture.expected) });
    activeTrial=null;clearTimeout(timer);activeTimer=null; unsubscribe.detach(); await harness.close(context);activeHarness=null;
    save(); process.stdout.write(JSON.stringify({ completed: rows.length, fixture: fixture.id, candidate: candidate.key, passed, ...(setupOnly ? { setupPassed: !failed && calls.length === 0 } : {}), wallMs: finishedAt - trialStartedAt, modelCalls: calls.length }) + '\n');
  }
}
} catch(error) {
  fatalFailure={code:'runner_interrupted',name:error instanceof Error?error.name:'OtherError',observedAt:new Date().toISOString(),unknownInFlightModelOutcome:true,automaticReplay:false};
  if(activeTrial)rows.push({...activeTrial,modelCalls:activeTrial.calls?.length??0,wallMs:Date.now()-activeTrial.trialStartedAt});
  // Persist the failed/unknown attempt before any cleanup or post-hash read can fail.
  try {save();} catch {persistenceFailure={stage:'fatal-ledger',code:'output_write_failed'};}
} finally {
  if(activeTimer)clearTimeout(activeTimer);
  try {if(activeHarness)await activeHarness.close(context);} catch {cleanupFailures.push({stage:'harness-close',code:'cleanup_failed',inFlightOutcome:'unknown'});}
  try {postInputs=frozenInputs(runtimeRoot,modelsFile);postSnapshot=postInputs.workspace;} catch {postHashFailure={code:'post_freeze_unresolved',unchanged:null};}
  try {await cleanupSessionResources();} catch {cleanupFailures.push({stage:'provider-session-close',code:'cleanup_failed',inFlightOutcome:'unknown'});}
  // Best effort independent final persistence; a missing post-hash never counts as unchanged.
  try {save();} catch {persistenceFailure={stage:'final-ledger',code:'output_write_failed'};process.stderr.write(JSON.stringify({fatalFailure,cleanupFailures,postHashFailure,persistenceFailure,automaticReplay:false})+'\n');}
}

process.stdout.write(JSON.stringify(summary(), null, 2) + '\n');

// Direct Harness callers own provider session resources; close idle Codex sockets after all results are saved.
if(fatalFailure||cleanupFailures.length||postHashFailure||persistenceFailure)throw Error('Runner interrupted or verification unresolved; inspect retained failure evidence and do not replay automatically.');
if(!postSnapshot||!postInputs||preSnapshot.digest!==postSnapshot.digest||digest(protocol.freeze)!==digest(postInputs))throw Error('Frozen runtime, config, fixtures or runner changed during experiment');
