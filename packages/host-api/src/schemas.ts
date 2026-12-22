// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, type Static } from 'typebox';

const strict = { additionalProperties: false } as const;
const id = Type.String({ minLength: 1 });
const revision = Type.Integer({ minimum: 0 });
const count = Type.Integer({ minimum: 0 });
const hash = Type.String({ pattern: '^sha256:[a-f0-9]{64}$' });

export const ArtifactRefSchema = Type.Object({ artifactId: id, version: Type.Integer({ minimum: 1 }) }, strict);
export const ManagedOutputSchema = Type.Object({ name: id }, strict);
export const ScopeRoleSchema = Type.Union([Type.Literal('reference'), Type.Literal('editable'), Type.Literal('output')]);
export const ScopeEntrySchema = Type.Object({ targetRef: id, role: ScopeRoleSchema }, strict);
export const ScopeChangeSchema = Type.Object({
  targetRef: id, role: ScopeRoleSchema, op: Type.Union([Type.Literal('add'), Type.Literal('remove')]),
}, strict);
export const OperationStepSchema = Type.Object({
  kind: Type.Literal('operation'), name: id, version: id, parameters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
}, strict);
const optionalBasis = { expectedGeneration: Type.Optional(revision), afterReceipt: Type.Optional(id) };
const operationFields = { ...OperationStepSchema.properties, managedOutput: Type.Optional(ManagedOutputSchema) };
// The model-facing schema keeps the generation basis structurally optional so L0 can answer
// `generation_basis_missing`; the Write* schemas encode the rule L0 enforces after catalog lookup.
export const OperationCallSchema = Type.Object({
  ...operationFields, ...optionalBasis,
}, strict);
export const WriteOperationCallSchema = Type.Union([
  Type.Object({ ...operationFields, expectedGeneration: revision }, strict),
  Type.Object({ ...operationFields, afterReceipt: id }, strict),
]);
const codeFields = {
  codeArtifactRef: Type.Optional(ArtifactRefSchema),
  supportFiles: Type.Optional(Type.Array(Type.Object({ path: id, source: id, artifactRef: Type.Optional(ArtifactRefSchema) }, strict), { maxItems: 128 })),
  kind: Type.Literal('code'), lane: id, description: id,
};
export const CodeCallSchema = Type.Union([
  Type.Object({ ...codeFields, source: id, ...optionalBasis }, strict),
  Type.Object({ ...codeFields, path: id, ...optionalBasis }, strict),
]);
export const WriteCodeCallSchema = Type.Union([
  Type.Object({ ...codeFields, source: id, expectedGeneration: revision }, strict),
  Type.Object({ ...codeFields, source: id, afterReceipt: id }, strict),
  Type.Object({ ...codeFields, path: id, expectedGeneration: revision }, strict),
  Type.Object({ ...codeFields, path: id, afterReceipt: id }, strict),
]);
export const SequenceCallSchema = Type.Object({
  kind: Type.Literal('sequence'), steps: Type.Array(OperationStepSchema, { minItems: 1 }), ...optionalBasis,
}, strict);
const sequenceFields = { kind: Type.Literal('sequence'), steps: Type.Array(OperationStepSchema, { minItems: 1 }) };
export const WriteSequenceCallSchema = Type.Union([
  Type.Object({ ...sequenceFields, expectedGeneration: revision }, strict),
  Type.Object({ ...sequenceFields, afterReceipt: id }, strict),
]);
export const WriteExecuteInputSchema = Type.Object({
  targetRef: id, call: Type.Union([WriteOperationCallSchema, WriteCodeCallSchema, WriteSequenceCallSchema]),
}, strict);
export const AimoExecuteInputSchema = Type.Object({
  inputBindings: Type.Optional(Type.Array(Type.Object({ artifactRef: ArtifactRefSchema, slot: Type.Union([Type.Object({ kind: Type.Literal('parameter'), pointer: id, stepIndex: Type.Optional(revision) }, strict), Type.Object({ kind: Type.Literal('code'), stepIndex: Type.Optional(revision) }, strict)]) }, strict), { maxItems: 128 })),
  targetRef: id, call: Type.Union([OperationCallSchema, CodeCallSchema, SequenceCallSchema]),
}, strict);
export const AimoExecuteResultSchema = Type.Object({
  executionId: id, status: Type.Union([Type.Literal('admitted'), Type.Literal('existing')]), targetRef: id, identityKey: id,
}, strict);

const executionIds = Type.Array(id, { minItems: 1, maxItems: 16 });
export const AimoExecutionInputSchema = Type.Union([
  Type.Object({ action: Type.Literal('status'), executionIds }, strict),
  Type.Object({
    action: Type.Literal('wait'), executionIds,
    mode: Type.Optional(Type.Union([Type.Literal('any'), Type.Literal('all')], { default: 'all' })),
  }, strict),
  Type.Object({ action: Type.Literal('reconcile'), executionIds }, strict),
  Type.Object({ action: Type.Literal('cancel'), executionIds }, strict),
]);
export const ExecutionOutcomeSchema = Type.Union([
  Type.Literal('succeeded'), Type.Literal('failed'), Type.Literal('cancelled'), Type.Literal('timed_out'), Type.Literal('unknown'),
]);
export const ExecutionStageSchema = Type.Union([
  Type.Literal('admitted'), Type.Literal('dispatched'), Type.Literal('running'), Type.Literal('returning'), ExecutionOutcomeSchema,
]);
export const ExecutionProgressSchema = Type.Object({
  stage: ExecutionStageSchema, outcome: Type.Optional(ExecutionOutcomeSchema),
  elapsedMs: Type.Number({ minimum: 0 }), lastObservedAt: Type.String(),
  uiThread: Type.Union([Type.Literal('busy'), Type.Literal('idle'), Type.Literal('unknown')]),
}, strict);
export const CreatedTargetSchema = Type.Object({
  targetRef: id, incarnation: id, generation: revision,
  deviceId: id, host: id, documentId: id, displayName: Type.String(), profileKey: id,
}, strict);
export const ExecutionReceiptSchema = Type.Object({
  receiptId: id, outcome: ExecutionOutcomeSchema, generation: Type.Optional(revision),
  createdTargets: Type.Optional(Type.Array(CreatedTargetSchema)),
  artifacts: Type.Array(Type.Object({ ...ArtifactRefSchema.properties, readPath: Type.Optional(id) }, strict)),
  report: Type.Record(Type.String(), Type.Unknown()),
}, strict);
export const ExecutionCancelSchema = Type.Object({
  cancelState: Type.Union([Type.Literal('requested'), Type.Literal('already_settled')]),
}, strict);
export const ExecutionStatusResultSchema = Type.Record(id, ExecutionProgressSchema);
export const ExecutionReconcileResultSchema = Type.Record(id, ExecutionReceiptSchema);
export const ExecutionWaitResultSchema = Type.Object({
  receipts: ExecutionReconcileResultSchema, pendingExecutionIds: Type.Array(id, { maxItems: 16 }),
  statuses: Type.Optional(ExecutionStatusResultSchema),
}, strict);
export const ExecutionCancelResultSchema = Type.Record(id, ExecutionCancelSchema);
export const AimoExecutionResultSchema = Type.Union([
  ExecutionStatusResultSchema, ExecutionWaitResultSchema, ExecutionReconcileResultSchema, ExecutionCancelResultSchema,
]);
export const AimoReloadHostInputSchema = Type.Object({ reason: Type.String() }, strict);
export const AimoReloadHostResultSchema = Type.Object({
  snapshotId: id, contentHash: hash,
  changes: Type.Object({ added: Type.Array(id), removed: Type.Array(id), replaced: Type.Array(id) }, strict),
}, strict);
export const AimoScopeInputSchema = Type.Union([
  Type.Object({ action: Type.Literal('read') }, strict),
  Type.Object({ action: Type.Literal('propose'), expectedRevision: revision, changes: Type.Array(ScopeChangeSchema) }, strict),
]);
export const AimoScopeResultSchema = Type.Object({
  revision, entries: Type.Array(ScopeEntrySchema),
  proposalId: Type.Optional(id), expectedScopeRevision: Type.Optional(revision),
  decision: Type.Optional(Type.Union([Type.Literal('accepted'), Type.Literal('pending_user'), Type.Literal('rejected')])),
  decisionSource: Type.Optional(Type.Union([
    Type.Object({ source: Type.Union([Type.Literal('person'), Type.Literal('yolo')]) }, strict),
    Type.Object({ source: Type.Literal('auto_review'), model: id,
      confidence: Type.Number({ minimum: 0, maximum: 1 }), latencyMs: Type.Number({ minimum: 0 }) }, strict),
  ])),
}, strict);
const questionFields = {
  id, prompt: id, options: Type.Optional(Type.Array(Type.String())), default: Type.Optional(Type.String()),
  designReview: Type.Optional(Type.Object({ criterionId: id }, strict)),
};
export const QuestionSchema = Type.Union([
  Type.Object({ ...questionFields, kind: Type.Literal('authorization') }, strict),
  Type.Object({ ...questionFields, kind: Type.Literal('scope'), proposalId: Type.Optional(id), expectedScopeRevision: Type.Optional(revision) }, strict),
  Type.Object({ ...questionFields, kind: Type.Literal('target') }, strict),
  Type.Object({ ...questionFields, kind: Type.Literal('preference') }, strict),
  Type.Object({ ...questionFields, kind: Type.Literal('information') }, strict),
]);
export const QuestionAnswerSchema = Type.Object({ id, answer: Type.String() }, strict);
export const AimoAskInputSchema = Type.Object({ questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: 4 }) }, strict);
export const AimoAskResultSchema = Type.Union([
  Type.Object({ answers: Type.Array(QuestionAnswerSchema, { minItems: 1, maxItems: 4 }) }, strict),
  Type.Object({
    requestId: id, status: Type.Literal('assumed'), assumptions: Type.Array(QuestionAnswerSchema, { minItems: 1, maxItems: 4 }),
  }, strict),
]);
export const GhDefinitionEvidenceSchema = Type.Object({ objectCount: count, wireCount: count, sha256: hash }, strict);
export const RhinoModelEvidenceSchema = Type.Object({
  documentId: id, objectCount: count, layers: Type.Array(Type.String()), sha256: Type.Optional(hash),
}, strict);
export const FileEvidenceSchema = Type.Object({ sha256: hash, size: count }, strict);
// Visual evidence is an authorized parent read recorded by L0, not a model-supplied claim.
export const VisualEvidenceSchema = Type.Object({}, strict);
export const DeliverableSchema = Type.Union([
  Type.Object({ kind: Type.Literal('gh_definition'), artifactRef: ArtifactRefSchema, evidence: GhDefinitionEvidenceSchema }, strict),
  Type.Object({ kind: Type.Literal('rhino_model'), artifactRef: ArtifactRefSchema, evidence: RhinoModelEvidenceSchema }, strict),
  Type.Object({ kind: Type.Literal('file'), artifactRef: ArtifactRefSchema, evidence: FileEvidenceSchema }, strict),
  Type.Object({ kind: Type.Literal('image'), artifactRef: ArtifactRefSchema, evidence: Type.Optional(VisualEvidenceSchema) }, strict),
  Type.Object({ kind: Type.Literal('view'), artifactRef: ArtifactRefSchema, evidence: Type.Optional(VisualEvidenceSchema) }, strict),
  // Native models stay on the device: the saved document is proven by its save receipt and current discovery, not uploaded.
  Type.Object({ kind: Type.Literal('rhino_document'), targetRef: id }, strict),
  Type.Object({ kind: Type.Literal('gh_document'), targetRef: id }, strict),
]);
export const LocalDocumentDeliverySchema = Type.Object({
  targetRef: id, deviceId: id, documentId: id, path: id, receiptId: id,
  /** The newest parent-read capture of this document that no later write outdated; the canvas shows it as the result card. */
  previewRef: Type.Optional(ArtifactRefSchema),
}, strict);
export const AimoCompleteInputSchema = Type.Object({ summary: Type.String(), deliverables: Type.Array(DeliverableSchema) }, strict);
export const AimoCompleteResultSchema = Type.Object({
  deliveryId: id, status: Type.Literal('delivered'), localDocuments: Type.Optional(Type.Array(LocalDocumentDeliverySchema)),
}, strict);
export const AimoCheckpointInputSchema = Type.Object({ batchId: id, summary: Type.String({ minLength: 1, maxLength: 16384 }), deliverables: Type.Array(DeliverableSchema, { minItems: 1, maxItems: 64 }) }, strict);
export const AimoCheckpointResultSchema = Type.Object({ deliveryId: id, status: Type.Literal('partial'), localDocuments: Type.Optional(Type.Array(LocalDocumentDeliverySchema)) }, strict);

const errorCodes = [
  'device_offline', 'schema_invalid', 'generation_basis_missing', 'target_unknown', 'target_stale',
  'catalog_reload_required', 'operation_unknown', 'scope_forbidden', 'identity_conflict', 'unauthorized',
  'execution_unknown', 'refresh_failed', 'scope_stale', 'execution_unresolved', 'output_incomplete',
  'artifact_unauthorized', 'evidence_missing', 'visual_review_missing', 'script', 'aborted', 'sandbox', 'limit',
] as const;
export const HostErrorCodeSchema = Type.Union(errorCodes.map(code => Type.Literal(code)));
export type HostErrorCode = typeof errorCodes[number];

export type ArtifactRef = Static<typeof ArtifactRefSchema>;
export type ManagedOutput = Static<typeof ManagedOutputSchema>;
export type ScopeRole = Static<typeof ScopeRoleSchema>;
export type ScopeEntry = Static<typeof ScopeEntrySchema>;
export type ScopeChange = Static<typeof ScopeChangeSchema>;
export type ExecuteInput = Static<typeof AimoExecuteInputSchema>;
export type ExecuteResult = Static<typeof AimoExecuteResultSchema>;
export type ExecutionInput = Static<typeof AimoExecutionInputSchema>;
export type ExecutionResult = Static<typeof AimoExecutionResultSchema>;
export type ExecutionProgress = Static<typeof ExecutionProgressSchema>;
export type ExecutionReceipt = Static<typeof ExecutionReceiptSchema>;
export type ExecutionOutcome = Static<typeof ExecutionOutcomeSchema>;
export type CreatedTarget = Static<typeof CreatedTargetSchema>;
export type ExecutionStatusResult = Static<typeof ExecutionStatusResultSchema>;
export type ExecutionWaitResult = Static<typeof ExecutionWaitResultSchema>;
export type ExecutionReconcileResult = Static<typeof ExecutionReconcileResultSchema>;
export type ExecutionCancelResult = Static<typeof ExecutionCancelResultSchema>;
export type ReloadHostInput = Static<typeof AimoReloadHostInputSchema>;
export type ReloadHostResult = Static<typeof AimoReloadHostResultSchema>;
export type ScopeInput = Static<typeof AimoScopeInputSchema>;
export type ScopeResult = Static<typeof AimoScopeResultSchema>;
export type AskInput = Static<typeof AimoAskInputSchema>;
export type AskResult = Static<typeof AimoAskResultSchema>;
export type Question = Static<typeof QuestionSchema>;
export type QuestionAnswer = Static<typeof QuestionAnswerSchema>;
export type CompleteInput = Static<typeof AimoCompleteInputSchema>;
export type CompleteResult = Static<typeof AimoCompleteResultSchema>;
export type Deliverable = Static<typeof DeliverableSchema>;
export type LocalDocumentDelivery = Static<typeof LocalDocumentDeliverySchema>;

export type CheckpointInput = Static<typeof AimoCheckpointInputSchema>;
export type CheckpointResult = Static<typeof AimoCheckpointResultSchema>;
