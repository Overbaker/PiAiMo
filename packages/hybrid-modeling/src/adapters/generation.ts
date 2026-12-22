// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { HybridError, requireThat, type Json, type ModelingModule, type ModuleContext, type ModuleOutput, type CoordinateFrame, type AssetRef } from '../core/contracts.js';
import { object, nonempty, validateAsset } from '../core/validation.js';
import { validateFrame } from '../core/coordinates.js';

/** Implementations bind a single provider origin and credentials outside model-visible config.
 * request must NOT retry POST; importModel must enforce scoped asset access and download limits. */
export interface GenerationTransport {
  request(method: 'POST' | 'GET', path: string, body: Json | undefined, signal: AbortSignal): Promise<Json>;
  importModel(url: string, frame: CoordinateFrame, source: string, signal: AbortSignal): Promise<AssetRef>;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
}
export type GenerationProvider = 'tripo' | 'meshy';
export interface GenerationReceipt { provider: GenerationProvider; taskId: string; model: string; }
export interface GenerationOptions { model: string; maxPolls: number; pollIntervalMs: number; }
function options(config: Json): GenerationOptions {
  const c = object(config);
  requireThat(nonempty(c.model) && c.model !== 'latest', 'generation_model_must_be_pinned');
  requireThat(Number.isInteger(c.maxPolls) && Number(c.maxPolls) >= 1 && Number(c.maxPolls) <= 120, 'invalid_poll_budget');
  requireThat(Number.isInteger(c.pollIntervalMs) && Number(c.pollIntervalMs) >= 0 && Number(c.pollIntervalMs) <= 30000, 'invalid_poll_interval');
  requireThat(Object.keys(c).every(k => ['model','maxPolls','pollIntervalMs'].includes(k)), 'config_unsupported');
  return c as unknown as GenerationOptions;
}
function taskData(provider: GenerationProvider, response: Json): Record<string, Json> {
  const r = object(response);
  if (provider === 'tripo') { requireThat(r.code === 0, 'generation_provider_error'); return object(r.data); }
  return r;
}
function basePath(provider: GenerationProvider): string {
  return provider === 'tripo' ? '/v3/generation/text-to-model' : '/openapi/v2/text-to-3d';
}
/** Query/download only: recovery never creates another paid generation. Caller verifies receipt ownership. */
export async function collectGenerationResult(transport: GenerationTransport, receipt: GenerationReceipt,
  frame: CoordinateFrame, config: GenerationOptions, context: ModuleContext): Promise<ModuleOutput> {
  requireThat(['tripo','meshy'].includes(receipt.provider) && nonempty(receipt.taskId) && nonempty(receipt.model), 'invalid_generation_receipt');
  options(config as unknown as Json); validateFrame(frame);
  requireThat(config.model === receipt.model, 'generation_profile_mismatch');
  for (let poll=0; poll<config.maxPolls; poll++) {
    context.signal.throwIfAborted();
    const path = receipt.provider === 'tripo' ? '/v3/tasks/' + encodeURIComponent(receipt.taskId) : basePath(receipt.provider) + '/' + encodeURIComponent(receipt.taskId);
    const row = taskData(receipt.provider, await transport.request('GET',path,undefined,context.signal));
    requireThat((receipt.provider === 'tripo' ? row.task_id : row.id) === receipt.taskId, 'generation_task_mismatch');
    const status = row.status;
    if (status === 'success' || status === 'SUCCEEDED') {
      const url = receipt.provider === 'tripo' ? object(row.output).model_url : object(row.model_urls).glb;
      requireThat(typeof url === 'string' && url.startsWith('https://'), 'generation_output_missing');
      const ref = await transport.importModel(url, frame, `${receipt.provider}:${receipt.taskId}`, context.signal);
      context.signal.throwIfAborted(); validateAsset(ref);
      requireThat(ref.representation === 'mesh' && ref.mediaType === 'model/gltf-binary', 'generation_output_not_neutral_mesh');
      return {schema:'generated-mesh/v1',assets:[ref],payload:{provider:receipt.provider,taskId:receipt.taskId,requestedModel:receipt.model,modelIdentity:'provider_not_verified',scale:'caller_assumption'},diagnostics:['geometry_not_parametric','scale_requires_verification']};
    }
    if (['failed','cancelled','FAILED','CANCELED','CANCELLED'].includes(String(status))) throw new HybridError('generation_terminal_failure');
    requireThat(['queued','running','PENDING','IN_PROGRESS'].includes(String(status)), 'generation_status_unknown');
    if (poll+1<config.maxPolls) await transport.wait(config.pollIntervalMs,context.signal);
  }
  throw new HybridError('generation_pending');
}
/** Documented text-to-mesh wire adapters; live provider acceptance remains separately required. */
export function createGenerationAdapter(provider: GenerationProvider, transport: GenerationTransport): ModelingModule {
  requireThat(provider==='tripo'||provider==='meshy','generation_provider_unsupported');
  return {
    manifest:{id:`${provider}-text-generation`,version:'1',protocol:'hybrid-module/v1',implementation:`${provider}-wire/2026-09-09`,
      capability:'shape.generate',inputSchema:'text-generation/v1',outputSchema:'generated-mesh/v1',representations:['mesh'],
      units:['m','cm','mm'],topologies:['independent-parts'],derivatives:['none'],resources:{kind:'remote',maxConcurrent:1}},
    validateConfig:config=>{options(config);},
    validateInput:payload=>{
      const p=object(payload);requireThat(typeof p.prompt==='string' && p.prompt.trim().length>0 && p.prompt.length<=800,'generation_prompt_invalid');
      requireThat(Object.keys(p).every(k=>['prompt','frame'].includes(k)),'generation_input_unsupported');
      validateFrame(p.frame as unknown as CoordinateFrame);
    },
    validateOutput:output=>requireThat(output.assets.length===1 && output.assets[0].representation==='mesh','generation_output_invalid'),
    execute:async(input,config,context)=>{
      const c=options(config),p=object(input.payload);context.signal.throwIfAborted();
      requireThat(input.assets.length===0,'text_generation_does_not_consume_image_assets');
      requireThat((p.frame as unknown as CoordinateFrame).unit===input.unit,'generation_frame_unit_mismatch');
      const payload:Json=provider==='tripo'?{prompt:p.prompt,model:c.model,texture:false,pbr:false}:{mode:'preview',prompt:p.prompt,ai_model:c.model};
      const response=taskData(provider,await transport.request('POST',basePath(provider),payload,context.signal));
      const taskId=provider==='tripo'?response.task_id:response.result;requireThat(nonempty(taskId),'generation_receipt_missing');
      const receipt:GenerationReceipt={provider,taskId,model:c.model};
      await context.checkpoint(receipt as unknown as Json);
      return collectGenerationResult(transport,receipt,p.frame as unknown as CoordinateFrame,c,context);
    },
    // Query/download only, bound to the job's own receipt and frozen profile; never a new paid submission.
    recover:async(input,config,receipt,context)=>{
      const r=object(receipt);requireThat(r.provider===provider,'generation_receipt_provider_mismatch');
      return collectGenerationResult(transport,receipt as unknown as GenerationReceipt,object(input.payload).frame as unknown as CoordinateFrame,options(config),context);
    },
  };
}
