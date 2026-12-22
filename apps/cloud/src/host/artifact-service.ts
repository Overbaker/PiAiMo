// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { bytesHash } from '../store.js';
import type { Artifacts } from '../artifacts.js';
import type { Actor } from '../auth.js';
import type { Store } from '../store.js';
import type { ArtifactService, ArtifactReadInput, ArtifactReadResult, ArtifactRef, HostContext, HostResult } from '@aimo/host-api';
import { artifactReadPath } from '@aimo/host-api';
import type { HostAuthority } from './authorization.js';
import { conversationKey, refusal, success } from './conversation-gate.js';
import { captureCommitFence, commitAfterAwait } from './commit-after-await.js';

export class HostArtifactService implements ArtifactService {
  constructor(private readonly artifacts: Pick<Artifacts, 'authorize' | 'path' | 'create' | 'receive' | 'complete'>,
    private readonly authority: HostAuthority,
    private readonly actor: (context: HostContext) => Actor,
    private readonly records: Pick<Store, 'get' | 'put'>,
    private readonly executionRun: (context: HostContext, executionId: string) => string | undefined,
  ) {}

  async authorize(context: HostContext, artifactRef: ArtifactRef): Promise<HostResult<void>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    try {
      const artifact = this.artifacts.authorize(this.actor(context), artifactRef);
      if (artifact.projectId !== context.projectId) throw new Error('Foreign project artifact.');
      return success(undefined);
    } catch { return { ok: false, error: { code: 'artifact_unauthorized', message: 'Artifact access is not granted.' } }; }
  }

  async read(context: HostContext, input: ArtifactReadInput): Promise<HostResult<ArtifactReadResult>> {
    const fence = captureCommitFence(context, this.authority);
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const match = /^\/aimo\/artifacts\/([^/\\]+)\/(\d+)(?:\/([^/\\]+))?\/?$/.exec(input.path);
    if (match?.[3] !== undefined && input.path.endsWith('/')) return refusal('schema_invalid', 'An artifact filename cannot have a trailing slash.');
    if (!match || !Number.isSafeInteger(Number(match[2])) || Number(match[2]) < 1) return refusal('schema_invalid', 'Expected /aimo/artifacts/<artifactId>/<version>.');
    const artifactRef = { artifactId: match[1]!, version: Number(match[2]) };
    const authorized = await this.authorize(context, artifactRef);
    if (!authorized.ok) return authorized;
    const artifact = this.artifacts.authorize(this.actor(context), artifactRef);
    if (match[3] !== undefined && (match[3] !== artifact.name || ['.', '..'].includes(match[3]))) {
      return refusal('schema_invalid', `Artifact filename does not match its immutable metadata. Read ${artifactReadPath(artifactRef, artifact.name)} instead.`);
    }
    if (artifact.availability !== 'available') return { ok: false, error: { code: 'output_incomplete', message: 'Artifact bytes are unavailable.' } };
    const image = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(artifact.mediaType);
    if (!image && !artifact.mediaType.startsWith('text/') && !['application/json', 'application/xml'].includes(artifact.mediaType) && !/^application\/[a-z0-9.+-]+\+json$/.test(artifact.mediaType)) {
      return refusal('schema_invalid', `Unsupported artifact media type: ${artifact.mediaType}. Read supports text and PNG, JPEG, GIF or WebP images.`);
    }
    const bytes = readFileSync(this.artifacts.path(artifactRef));
    if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 1)
      || input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1)) return refusal('schema_invalid', 'Offset and limit must be positive integers.');
    if (image && input.reader === 'parent') {
      const marked = commitAfterAwait(fence, () => this.records.put('host_artifact_parent_read',
        `${conversationKey(context)}:${artifactRef.artifactId}:${artifactRef.version}`, { callId: input.callId, executionId: artifact.sourceExecutionId }));
      if (!marked.ok) return marked;
    }
    return success({ artifactRef, content: image ? [{ type: 'image', mimeType: artifact.mediaType, data: bytes.toString('base64') }]
      : [{ type: 'text', text: bytes.toString('utf8').split('\n').slice((input.offset ?? 1) - 1,
        input.limit === undefined ? undefined : (input.offset ?? 1) - 1 + input.limit).join('\n') }] });
  }

  async store(context: HostContext, input: { name: string; mimeType: string; bytes: Uint8Array; executionId?: string }): Promise<HostResult<ArtifactRef>> {
    const fence = captureCommitFence(context, this.authority);
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const runId = input.executionId === undefined ? undefined : this.executionRun(context, input.executionId);
    if (input.executionId !== undefined && !runId) return refusal('unauthorized', 'The source execution is not in this conversation.');
    const actor = this.actor(context);
    const hash = bytesHash(input.bytes);
    const created = commitAfterAwait(fence, () => this.artifacts.create(actor, context.projectId, { name: input.name, mediaType: input.mimeType, size: input.bytes.byteLength,
      kind: input.mimeType.startsWith('image/') ? 'image' : 'file', purpose: input.executionId ? 'execution_output' : 'reference',
      parentRefs: [], ...(runId ? { sourceRunId: runId, sourceExecutionId: input.executionId } : {}) }));
    if (!created.ok) return created;
    const ticket = created.value;
    await this.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([Buffer.from(input.bytes)]) as IncomingMessage);
    const current = this.authority.authorize(context);
    if (!current.ok) return current;
    return commitAfterAwait(fence, () => this.artifacts.complete(actor, ticket.uploadId, { contentHash: hash, size: input.bytes.byteLength }).artifactRef);
  }
}
