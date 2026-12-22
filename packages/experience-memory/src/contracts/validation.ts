// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { Scope, Ref } from './types.js';

export class MemoryError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'MemoryError'; }
}
export const MAX_FRAME = 1024 * 1024;
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}';
  if (typeof value === 'number' && !Number.isFinite(value)) throw new MemoryError('invalid_number');
  const result = JSON.stringify(value); if (result === undefined) throw new MemoryError('invalid_json'); return result;
}
export const hash = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
export const scopeKey = (scope: Scope): string => hash(scope);
export const refKey = (ref: Ref): string => canonical(ref);
type Schema = { type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean | Schema; items?: Schema; min?: number; max?: number; optional?: boolean; nullable?: boolean; pattern?: string };
const str: Schema = { type: 'string', min: 1, max: 512 };
const text: Schema = { type: 'string', min: 1, max: 262144 };
const number: Schema = { type: 'number', min: 0, max: Number.MAX_SAFE_INTEGER };
const integer: Schema = { ...number, type: 'integer' };
const positive: Schema = { ...integer, min: 1 };
const bool: Schema = { type: 'boolean' };
const enumeration = (...values: unknown[]): Schema => ({ enum: values });
const array = (items: Schema, max = 128, min = 0): Schema => ({ type: 'array', items, min, max });
const object = (properties: Record<string, Schema>): Schema => ({ type: 'object', properties, required: Object.keys(properties).filter(k => !properties[k]!.optional), additionalProperties: false });
const optional = (schema: Schema): Schema => ({ ...schema, optional: true });
const ref = object({ id: str, revision: positive, hash: { type: 'string', pattern: '^[a-f0-9]{64}$' } });
const scope = object({ tenantId: str, projectId: str, audience: enumeration('project', 'personal'), subjectId: optional(str) });
const environment: Schema = { type: 'object', additionalProperties: str };
const evidence = object({ kind: enumeration('execution', 'saved', 'visual', 'accepted', 'preference'), status: enumeration('pass', 'fail', 'unknown'), subject: optional(str), artifact: optional(ref) });
const fact = object({ id: str, text, sourceRefs: array(ref, 128, 1) });
const model = object({ provider: str, id: str });
const candidate = object({ kind: enumeration('preference', 'case', 'procedure', 'improvement'), identity: str, abstract: { ...str, max: 2000 }, overview: { ...text, max: 16000 }, body: text, facts: array(fact, 128, 1), sourceRefs: array(ref, 128, 1), environment, limitations: array(text, 32), outcome: enumeration('success', 'failure', 'unknown'), visualRequired: bool, generalized: bool, codeRef: optional(ref) });
const usage = object({ input: integer, output: integer, cacheRead: integer, cacheWrite: integer, cost: { ...number, nullable: true } });
const { body: _bodySchema, ...memoryContent } = candidate.properties!;
const memory = object({ ...memoryContent, id: str, scope, revision: positive, bodyRef: ref, contentHash: str,
  state: enumeration('candidate', 'published', 'stale', 'archived', 'rejected', 'revoked', 'superseded'), pinned: bool, createdAt: number, updatedAt: number,
  evidence: array(object({ source: ref, lineage: str, observation: evidence }), 1000), policyRevision: positive, extractorVersion: str, decision: str, conflictsWith: optional(array(object({ id: str, revision: positive }))) });
const attempt = object({ token: str, epoch: positive, startedAt: number, expiresAt: number, model, reserved: number, usage: optional(usage), observedModel: optional(model), outcome: optional(str), charged: optional(number), calls: optional(array(object({ id: str, usage: optional(usage), observedModel: optional(model) }), 64)) });
const eventSchema = object({ version: enumeration(1), eventId: str, scope, streamId: str, sequence: positive, sourceRevision: positive, occurredAt: number, kind: enumeration('checkpoint', 'completed', 'verified', 'feedback'), sourceRefs: array(ref, 128, 1), payloadHash: { type: 'string', pattern: '^[a-f0-9]{64}$' } });
const sourceSchema = object({ ref, text, lineage: str, environment, evidence: array(evidence), complete: optional(bool), requiredEvidence: optional(array(enumeration('execution', 'saved', 'visual', 'accepted', 'preference'), 5)) });
const memoryVersion = object({ id: str, revision: positive });
const consolidation = object({ action: enumeration('keep', 'archive', 'merge', 'patch'), target: memoryVersion, sources: optional(array(memoryVersion, 31, 1)), abstract: optional({ ...str, max: 2000 }), overview: optional({ ...text, max: 16000 }), body: optional(text), facts: optional(array(fact, 128, 1)) });
export const schemas = {
  scope, ref, candidate, model, usage, memory, environment,
  snapshot: object({ events: array(eventSchema, 128), sources: array(sourceSchema, 128), completeness: enumeration('complete', 'partial'), digest: text, extractorVersion: str, segments: optional(array(object({ ref, start: integer, end: positive, total: positive, hash: str }))) }),
  job: object({ id: str, scope, streamId: str, eventIds: array(str, 128), state: enumeration('queued', 'running', 'blocked', 'interrupted', 'proposed', 'no_change', 'failed', 'cancelled'), availableAt: number, createdAt: number, attempts: array(attempt, 10), failure: optional(str), memoryIds: optional(array(str, 128)), backfillId: optional(str), kind: optional(enumeration('consolidate')), targets: optional(array(memoryVersion, 32)), dryRun: optional(bool) }),
  backfill: object({ key: str, streamId: str, from: positive, through: positive, maxCost: { ...number, min: 0.000000001 } }),
  backfillPage: object({ key: str, expectedCursor: integer, through: positive, events: array(eventSchema, 128) }),
  event: eventSchema,
  source: sourceSchema,
  consolidation,
  review: object({ candidates: array(candidate, 32), operations: optional(array(consolidation, 32)), observedModel: optional(model), usage }),
  policy: object({ revision: positive, enabled: bool, autoPublish: bool, resumeInterrupted: bool, model, inputTokens: positive, outputTokens: positive, timeoutMs: { ...positive, max: 600000 }, maxAttempts: { ...positive, max: 10 }, dailyCost: number, attemptCostLimit: number, debounceMs: { ...integer, max: 86400000 }, staleDays: positive, archiveDays: positive, maintenanceMs: positive, batchTokens: optional({ ...positive, min: 512 }), maxBatches: optional({ ...positive, max: 64 }), consolidate: optional(bool), curatorModel: optional(model), curatorMaxMemories: optional({ ...positive, max: 32 }), curatorMaxOperations: optional({ ...positive, max: 32 }) }),
  modules: object({ revision: positive, mode: enumeration('off', 'shadow', 'active'), source: str, review: str, index: str, artifact: str, policy: str, capacity: str, backup: optional(str) }),
  feedback: object({ id: str, retrievalId: str, memoryId: str, revision: positive, consumer: str, stage: enumeration('retrieved', 'read', 'used'), outcome: enumeration('success', 'failure', 'corrected', 'unknown'), evidenceRefs: array(ref) })
} satisfies Record<string, Schema>;
function validate(schema: Schema, value: unknown, depth = 0): void {
  if (depth > 32) throw new MemoryError('invalid_payload');
  if (value === null && schema.nullable) return;
  if (schema.enum) { if (!schema.enum.includes(value)) throw new MemoryError('invalid_payload'); return; }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MemoryError('invalid_payload');
    const v = value as Record<string, unknown>;
    if (Object.keys(v).length > 128) throw new MemoryError('invalid_payload');
    for (const key of schema.required ?? []) if (!(key in v)) throw new MemoryError('invalid_payload');
    for (const [key, item] of Object.entries(v)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new MemoryError('invalid_payload');
      const child = schema.properties?.[key] ?? (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined);
      if (!child) throw new MemoryError('invalid_payload');
      validate(child, item, depth + 1);
    }
    if (schema === scope && ((v.audience === 'personal') !== (v.subjectId !== undefined))) throw new MemoryError('invalid_scope');
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.min ?? 0) || value.length > (schema.max ?? 128)) throw new MemoryError('invalid_payload');
    for (const v of value) validate(schema.items!, v, depth + 1);
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.min ?? 0) || value.length > (schema.max ?? 512) || schema.pattern && !new RegExp(schema.pattern).test(value)) throw new MemoryError('invalid_payload');
  } else if (schema.type === 'boolean') { if (typeof value !== 'boolean') throw new MemoryError('invalid_payload'); }
  else if (typeof value !== 'number' || !Number.isFinite(value) || value < (schema.min ?? 0) || value > (schema.max ?? Number.MAX_SAFE_INTEGER) || schema.type === 'integer' && !Number.isSafeInteger(value)) throw new MemoryError('invalid_payload');
}
export function parse<T>(name: keyof typeof schemas, value: unknown): T {
  if (Buffer.byteLength(canonical(value)) > MAX_FRAME) throw new MemoryError('payload_too_large');
  validate(schemas[name], value);
  if (name === 'scope') {
    const scope = value as Scope;
    if ((scope.audience === 'personal') !== (scope.subjectId !== undefined)) throw new MemoryError('invalid_scope');
  }
  if (name === 'event') parse('scope', (value as { scope: unknown }).scope);
  if (name === 'policy') {
    const p = value as { staleDays: number; archiveDays: number; dailyCost: number; attemptCostLimit: number };
    if (p.archiveDays < p.staleDays || p.attemptCostLimit > p.dailyCost) throw new MemoryError('invalid_policy');
  }
  return structuredClone(value) as T;
}
/** Standard JSON Schema for inference adapters; the same descriptors drive runtime validation. */
export function jsonSchema(name: keyof typeof schemas): Record<string, unknown> {
  const convert = (s: Schema): Record<string, unknown> => {
    if (s.enum) return { enum: s.enum };
    const out: Record<string, unknown> = { type: s.nullable ? [s.type, 'null'] : s.type };
    if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, value]) => [k, convert(value)]));
    if (s.required) out.required = s.required;
    if (s.items) out.items = convert(s.items);
    if (s.additionalProperties !== undefined) out.additionalProperties = typeof s.additionalProperties === 'object' ? convert(s.additionalProperties) : s.additionalProperties;
    if (s.pattern) out.pattern = s.pattern;
    if (s.min !== undefined) out[s.type === 'string' ? 'minLength' : s.type === 'array' ? 'minItems' : 'minimum'] = s.min;
    if (s.max !== undefined) out[s.type === 'string' ? 'maxLength' : s.type === 'array' ? 'maxItems' : 'maximum'] = s.max;
    return out;
  };
  return convert(schemas[name]);
}
