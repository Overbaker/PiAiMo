// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {requestFingerprinter} from '../src/request-fingerprint.js';
import {recordDiagnostic,requestCoverage,type RunMetrics} from '../src/workflow-metrics.js';

test('image-size provider inputs retain hashes after the first request without domain string limits',()=>{
  const fingerprint=requestFingerprinter();
  const image='data:image/png;base64,'+'a'.repeat(1_000_000);
  const body={model:'fixture',tools:[],input:[{role:'user',content:[{type:'input_image',image_url:image}]}]};
  const first=fingerprint(body),next=fingerprint({...body,input:[...body.input,{role:'assistant',content:'next'}]});
  assert.equal(next.commonPrefixItems,1);assert.equal(next.headerChanged,false);
  assert.ok(first.inputBytes>1_000_000);assert.ok(JSON.stringify(next).length<500);
  assert.doesNotMatch(JSON.stringify(first),/data:image/);
});

test('request coverage reports legacy 1 of 63 as unknown and records bounded losses',()=>{
  const fingerprint=requestFingerprinter()({input:[]});
  const legacy:RunMetrics={modelTurns:63,invalidToolCalls:0,requests:[fingerprint]};
  assert.deepEqual(requestCoverage(legacy),{expected:63,observed:1,retained:1,dropped:0,unsupported:0,failed:0,status:'partial',headerStability:'unknown',prefixStability:'unknown'});
  const full:RunMetrics={modelTurns:0,invalidToolCalls:0};
  for(let i=0;i<2;i++){full.modelTurns++;recordDiagnostic(full,{kind:'request_start',requestId:String(i),startedAt:new Date().toISOString()});recordDiagnostic(full,{...fingerprint,requestId:String(i)});}
  assert.equal(requestCoverage(full).status,'complete');assert.equal(requestCoverage(full).headerStability,'unchanged');assert.equal(requestCoverage(full).prefixStability,'stable');
  recordDiagnostic(full,{kind:'request_missing',requestId:'2',reason:'unsupported'});
  assert.equal(requestCoverage(full).headerStability,'unknown');
  for(let i=0;i<70;i++)recordDiagnostic(full,fingerprint);
  assert.equal(full.requestCoverage!.dropped,8);
});

test('route spans retain tool correlation, timing layers, coverage loss and parameter program identity',()=>{
  const metrics:RunMetrics={modelTurns:0,invalidToolCalls:0};
  for(let i=0;i<514;i++)recordDiagnostic(metrics,{kind:'route',id:String(i),parentId:'call',requestId:'request',phase:'discovery',trigger:'aimo_execute',startedAt:new Date().toISOString(),durationMs:10,reuse:'catalog'});
  assert.equal(metrics.trace?.events.length,512);assert.equal(metrics.trace?.dropped,2);
  recordDiagnostic(metrics,{kind:'tool',toolCallId:'call',requestId:'request',name:'aimo_create_program',durationMs:1,isError:false,source:'cloud'});
  assert.equal(metrics.tools?.aimo_create_program.calls,1);assert.equal(metrics.tools?.unregistered,undefined);
  assert.equal(metrics.timings,undefined,'nested trace intervals must not become a fabricated wall-clock sum');
});

test('resuming an old run cannot erase its missing historical request fingerprints',()=>{
  const fingerprint=requestFingerprinter()({input:[]});
  const metrics:RunMetrics={modelTurns:64,invalidToolCalls:0,requests:[fingerprint]};
  recordDiagnostic(metrics,{kind:'request_start',requestId:'resume',startedAt:new Date().toISOString()});
  recordDiagnostic(metrics,{...fingerprint,requestId:'resume'});
  assert.equal(requestCoverage(metrics).expected,64);
  assert.equal(requestCoverage(metrics).observed,2);
  assert.equal(requestCoverage(metrics).headerStability,'unknown');
});
