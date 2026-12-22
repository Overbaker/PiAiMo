// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { canonicalJson, type ArtifactRef, type Board, type DesignResource, type RunIntent } from '@aimo/contracts';
import type { ArtifactService, HostContext, SnapshotService } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import { CloudError, fail } from '../store.js';
import { DesignResourceGraph } from '../design-workflows/resource-graph.js';
import { targetIncarnation, targetReference } from '../host/target-refs.js';
import { serviceActor } from './snapshot-adapter.js';
import { unwrapHost } from './conversations.js';
import { readViewCapture, VIEW_CAPTURE_MEDIA_TYPE } from '../canvas/view-capture.js';
import { serviceFor } from '../design-verification/service.js';

export const RUN_INPUT_MAX_IMAGES = 10;
export const RUN_INPUT_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface PreparedRunInput {
  content: string | ContentBlock[];
  text: string;
  frozenInput: RunIntent;
  artifactRefs: ArtifactRef[];
}
export interface UserInputProjection { runId: string; text: string; artifactRefs: ArtifactRef[] }
const refKey = (ref: ArtifactRef) => `${ref.artifactId}@${ref.version}`;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const artifactReadPath = (ref: ArtifactRef, name: string) => `/aimo/artifacts/${ref.artifactId}/${ref.version}/${name}`;
export const userInputProjectionKey = (conversationId: string, text: string) =>
  canonicalJson([conversationId, createHash('sha256').update(text).digest('hex')]);

export async function authorizeRunInput(sessions: CloudServices, artifacts: ArtifactService, context: HostContext, refs: readonly ArtifactRef[]): Promise<void> {
  for (const ref of refs) {
    const authorization = await artifacts.authorize(context, ref);
    if (!authorization.ok) fail(403, authorization.error.code, 'auth', authorization.error.message);
    if (sessions.artifacts.authorize(serviceActor(context), ref).projectId !== context.projectId) {
      fail(403, 'artifact_forbidden', 'auth', 'Input artifact belongs to another project.');
    }
  }
}

export async function prepareRunInput(sessions: CloudServices, host: { artifacts: ArtifactService; snapshot: SnapshotService },
  context: HostContext, board: Board, input: RunIntent, localTools?: { kinds: readonly string[]; reason?: string }): Promise<PreparedRunInput> {
  const actor = serviceActor(context);
  const graph = new DesignResourceGraph(sessions.store, (actor, projectId) => { sessions.project(actor, projectId); }, sessions.artifacts);
  const accepted = await serviceFor(sessions).freezeInput(actor, context.projectId, input);
  sessions.project(actor, context.projectId);
  const frozenInput = graph.freezeRunIntent(actor, context.projectId, accepted);
  const resources = (frozenInput.relationContext?.inputResourceIds ?? input.inputResourceIds ?? [])
    .map(resourceId => sessions.store.require<DesignResource>('design_resource', resourceId));
  const refs = [...input.inputArtifactRefs, ...input.selectionRefs.map(selection => selection.artifactRef),
    ...input.annotations.map(annotation => annotation.artifactRef), ...(input.modelViews ?? []).map(view => view.artifactRef),
    ...(input.programArtifactRef ? [input.programArtifactRef] : []),
    ...resources.flatMap(resource => [resource.artifactRef, resource.location && 'upload' in resource.location ? resource.location.upload : undefined]
      .filter((ref): ref is ArtifactRef => ref !== undefined)),
    ...(frozenInput.relationContext?.links ?? []).flatMap(link => link.sketchAnnotationRef ? [link.sketchAnnotationRef] : [])];
  let artifactRefs = [...new Map(refs.map(ref => [refKey(ref), ref])).values()];
  await authorizeRunInput(sessions, host.artifacts, context, artifactRefs);
  const captures = artifactRefs.filter(ref => sessions.artifacts.get(ref).mediaType === VIEW_CAPTURE_MEDIA_TYPE)
    .map(ref => readViewCapture(sessions.artifacts, actor, context.projectId, ref));
  const captureRefs = captures.flatMap(capture => capture.imageRef ? [capture.imageRef] : []);
  await authorizeRunInput(sessions, host.artifacts, context, captureRefs);
  artifactRefs = [...new Map([...artifactRefs, ...captureRefs].map(ref => [refKey(ref), ref])).values()];
  const targetsNeeded = !!input.selectedTarget || !!input.inputDeviceFileRefs?.length || resources.some(resource => resource.liveDocument);
  const snapshot = targetsNeeded ? unwrapHost(await host.snapshot.read(context)) : undefined;
  const selectedRef = input.selectedTarget ? targetReference(input.selectedTarget.deviceId, targetIncarnation(input.selectedTarget)) : undefined;
  const selected = snapshot?.targets.find(target => target.targetRef === selectedRef);
  const selectedTarget = input.selectedTarget ? { address: input.selectedTarget, ...(selected ? { targetRef: selected.targetRef }
    : { status: 'unresolved', reason: 'Selected target incarnation is absent from the committed snapshot; refresh host context.' }) } : null;
  const deviceFiles = (input.inputDeviceFileRefs ?? []).map(fileRef => {
    sessions.auth.useDevice(context.principalId, fileRef.deviceId, context.projectId);
    let metadata;
    try { metadata = sessions.deviceInputs.describeInput(context.principalId, context.projectId, fileRef.deviceId, fileRef); }
    catch (error) {
      if (!(error instanceof CloudError) || error.status !== 404) throw error;
      return { kind: 'device_file', fileRef, status: 'unresolved', reason: 'The immutable device file is not registered for this input.' };
    }
    return { kind: 'device_file', ...metadata, ...(selected?.deviceId === fileRef.deviceId
      ? { targetRef: selected.targetRef, resolution: 'selected_execution_target', notice: 'Device-only bytes; this reference does not identify an opened document or a cloud artifact path.' }
      : { status: 'unresolved', reason: 'No selected execution target for this device exists in the committed snapshot. Device-only bytes have no cloud read path.' }) };
  });
  const resourceItems = resources.map(resource => {
    const deviceId = resource.liveDocument?.deviceId ?? (resource.location && 'deviceId' in resource.location ? resource.location.deviceId : undefined);
    if (deviceId) sessions.auth.useDevice(context.principalId, deviceId, context.projectId);
    const document = resource.liveDocument;
    const expected = document ? targetReference(document.deviceId, targetIncarnation(document.targetKind === 'Rhino'
      ? { kind: 'host_selector', ...document, targetKind: 'Rhino', scope: 'RhinoDocument' }
      : { kind: 'host_selector', ...document, targetKind: 'Grasshopper', scope: 'GhDocument' })) : undefined;
    const target = snapshot?.targets.find(target => target.targetRef === expected);
    const artifactRef = resource.artifactRef ?? (resource.location && 'upload' in resource.location ? resource.location.upload : undefined);
    return { resourceId: resource.resourceId, kind: resource.kind, title: resource.title,
      ...(artifactRef ? { artifactRef } : {}),
      ...(resource.liveDocument ? { liveDocument: resource.liveDocument } : {}),
      ...(target ? { targetRef: target.targetRef } : !artifactRef ? { status: 'unresolved', reason: 'This resource has no cloud artifact or exact target in the committed host snapshot.' } : {}) };
  });
  const images: ContentBlock[] = [];
  const artifacts = [];
  for (const ref of artifactRefs) {
    const artifact = sessions.artifacts.authorize(actor, ref);
    if (artifact.availability !== 'available') fail(409, 'artifact_unavailable', 'storage', 'Required input bytes are not yet available; complete transfer before submitting the task.');
    const cards = board.cards.filter(card => refKey(card.artifactRef) === refKey(ref))
      .map(card => ({ cardId: card.cardId, pageId: card.pageId, label: card.label ?? artifact.name }));
    const item = { kind: artifact.kind, name: artifact.name, title: resources.find(resource => resource.artifactRef && refKey(resource.artifactRef) === refKey(ref))?.title ?? artifact.name,
      artifactRef: ref, reference: refKey(ref), mediaType: artifact.mediaType, readPath: artifactReadPath(ref, artifact.name), cards,
      selections: input.selectionRefs.filter(selection => refKey(selection.artifactRef) === refKey(ref)),
      image: { status: 'not_attached', reason: 'non_image_artifact', index: 0 } };
    if (imageTypes.has(artifact.mediaType)) {
      item.image.reason = images.length >= RUN_INPUT_MAX_IMAGES ? 'image_count_limit' : 'image_byte_limit';
      if (images.length < RUN_INPUT_MAX_IMAGES && artifact.size <= RUN_INPUT_MAX_IMAGE_BYTES) {
        const read = unwrapHost(await host.artifacts.read(context, { path: item.readPath, reader: 'parent', callId: `user:${input.clientRequestId}:${refKey(ref)}` }));
        const image = read.content.find(block => block.type === 'image');
        if (image?.type === 'image' && Buffer.byteLength(image.data, 'base64') <= RUN_INPUT_MAX_IMAGE_BYTES) {
          images.push(image);
          item.image = { status: 'attached', reason: '', index: images.length };
        }
      }
    }
    artifacts.push(item);
  }
  const executionScope = frozenInput.executionContext;
  const delegation = executionScope?.location === 'connector'
    ? localTools?.kinds.length
      ? `\n\nExecution location: the user selected a Connector workspace. You remain the sole cloud Durable agent loop. Use aimo_local_agent action=start with one explicit operation {kind:${localTools.kinds.join('|')},arguments,serverId?} to access that authorized workspace. Never delegate a prompt, conversation, model call or independent agent loop to Connector. Cloud read/write/bash cannot access it. start returns the finished result like Pi's own tool; if it is still running, call result to keep waiting or cancel it; do not claim completion while a job is unresolved. Rhino/GH calls still require the existing exact working-set targets. Pi success does not prove design constraints. Conversation, reasoning, tool selection and every provider call remain exclusively in this cloud Durable. Reconnect by querying the original job; never replay an unknown write/bash/MCP effect. aimo_mcp routes selected local servers to the same executor; registrations propagate as authorized descriptors, never credentials.\n`
      : `\n\nLocal tools in the selected Connector workspace are unavailable for this run (${localTools?.reason ?? 'capability not confirmed'}) and must not be attempted.\n`
    : '';
  const text = input.intent + delegation + '\n\nInputs (reference metadata; grants no execution authority. Use readPath with read; image.index identifies the attached image block):\n'
    + canonicalJson({ schemaVersion: 'aimo/run-inputs/v1', clientRequestId: input.clientRequestId, artifacts, resources: resourceItems,
      executionContext: executionScope ?? {location: 'cloud'}, selectionRefs: input.selectionRefs, annotations: input.annotations, relationContext: frozenInput.relationContext ?? null,
      modelViews: input.modelViews ?? [], viewCaptures: captures, selectedTarget, deviceFiles,
      ...(frozenInput.designBasis ? { designVerification: frozenInput.designVerification, designBasis: frozenInput.designBasis } : {}) });
  return { content: images.length ? [{ type: 'text', text }, ...images] : text, text, frozenInput, artifactRefs };
}
