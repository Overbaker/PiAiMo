// GENERATED from OpenSpec protocol/*.json. Do not edit. Run npm run generate -w @aimo/contracts.

/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Uuid".
 */
export type Uuid = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UtcTimestamp".
 */
export type UtcTimestamp = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceAuthorizationDecision".
 */
export type DeviceAuthorizationDecision = ({
decision: "approve"
} | {
decision: "deny"
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProtocolId".
 */
export type ProtocolId = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ContentHash".
 */
export type ContentHash = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Revision".
 */
export type Revision = number
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "JsonValue".
 */
export type JsonValue = (null | boolean | number | string | JsonValue[] | {
[k: string]: JsonValue
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ErrorDetails".
 */
export type ErrorDetails = ErrorDetails1
/**
 * ready: current and usable; partial: still being produced or unresolved; missing: absent, failed or unauthorized; stale: replaced after it was declared or consumed.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskEvidenceReadiness".
 */
export type TaskEvidenceReadiness = ("ready" | "partial" | "missing" | "stale")
/**
 * ready: current and usable; partial: still being produced or unresolved; missing: absent, failed or unauthorized; stale: replaced after it was declared or consumed.
 */
export type TaskEvidenceReadiness1 = ("ready" | "partial" | "missing" | "stale")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetAddress".
 */
export type TargetAddress = ({
kind: "router_local"
deviceId: ProtocolId
} | HostSelector | {
kind: "host_handle"
deviceId: ProtocolId
opaqueHandle: string
metadata: TargetSelectorMetadata
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "HostSelector".
 */
export type HostSelector = ({
kind: "host_selector"
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: "Rhino"
scope: "Host"
targetGeneration?: Revision
displayName?: string
} | {
kind: "host_selector"
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: "Rhino"
scope: "RhinoDocument"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
} | {
kind: "host_selector"
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "Host"
targetGeneration?: Revision
displayName?: string
rhinoDocumentId?: Uuid
} | {
kind: "host_selector"
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "GhDocument"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
rhinoDocumentId?: Uuid
} | {
kind: "host_selector"
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "GhComponent"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
componentId: Uuid
rhinoDocumentId?: Uuid
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetSelectorMetadata".
 */
export type TargetSelectorMetadata = ({
hostInstanceId: Uuid
targetKind: "Rhino"
scope: "Host"
targetGeneration?: Revision
displayName?: string
} | {
hostInstanceId: Uuid
targetKind: "Rhino"
scope: "RhinoDocument"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
} | {
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "Host"
targetGeneration?: Revision
displayName?: string
rhinoDocumentId?: Uuid
} | {
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "GhDocument"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
rhinoDocumentId?: Uuid
} | {
hostInstanceId: Uuid
targetKind: "Grasshopper"
scope: "GhComponent"
targetGeneration?: Revision
displayName?: string
documentId: Uuid
componentId: Uuid
rhinoDocumentId?: Uuid
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "VisualReview".
 */
export type VisualReview = VisualReview1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Run".
 */
export type Run = Run1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunPhase".
 */
export type RunPhase = ("accepted" | "running" | "waiting_input" | "cancelling" | "interrupted" | "recovery_required" | "terminal")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunOutcome".
 */
export type RunOutcome = ("succeeded" | "failed" | "cancelled" | "abandoned" | "blocked")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunIntent".
 */
export type RunIntent = RunIntent1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CoordinateSpace".
 */
export type CoordinateSpace = ({
kind: "normalized"
width: 1
height: 1
} | {
kind: "page"
width: number
height: number
unit: ("pixel" | "point")
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Annotation".
 */
export type Annotation = ({
annotationId: ProtocolId
artifactRef: ArtifactRef
pageId: ProtocolId
coordinateSpace: CoordinateSpace
color: string
kind: "text"
position: Point2D
text: string
/**
 * @minItems 0
 * @maxItems 50
 */
objectRefs?: AnnotationObjectRef[]
} | {
annotationId: ProtocolId
artifactRef: ArtifactRef
pageId: ProtocolId
coordinateSpace: CoordinateSpace
color: string
kind: "stroke"
/**
 * @minItems 2
 * @maxItems 4096
 */
points: [Point2D, Point2D, ...(Point2D)[]]
width: number
/**
 * The user's note for a region mark.
 */
text?: string
/**
 * @minItems 0
 * @maxItems 50
 */
objectRefs?: AnnotationObjectRef[]
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionPreference".
 */
export type ExecutionPreference = ("auto" | "operation" | "csharp" | "python")
/**
 * @minItems 3
 * @maxItems 3
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasCameraVector".
 */
export type CanvasCameraVector = [number, number, number, ...(number)[]]
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerModelChoice".
 */
export type WorkerModelChoice = (WorkerModelRef | string)
/**
 * Purpose of a user intent link. Intent links never trigger execution or grant access.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignIntentPurpose".
 */
export type DesignIntentPurpose = ("reference" | "constraint" | "input_data" | "iterated_from" | "compare" | "unspecified")
/**
 * Server-derived content version token (artifact version, file hash, document generation or task output digest). Title changes never change it.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceContentVersion".
 */
export type DesignResourceContentVersion = string
/**
 * Whether a run waits for a person's confirmation (ask) or accepts valid working-set changes, paid generations within the run limit and design assumptions itself (yolo). Missing means ask. It never changes execution routing, execution validation or the handling of uncertain execution effects.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ApprovalMode".
 */
export type ApprovalMode = ("ask" | "yolo")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCriterionMethod".
 */
export type DesignCriterionMethod = ({
kind: "numeric"
metric: string
unit: string
comparator: ("<=" | "<" | ">=" | ">" | "==")
threshold: number
tolerance: number
aggregation: ("each" | "sum" | "mean" | "ratio")
} | {
kind: ("object" | "wire")
metric?: string
acceptanceMethod: string
/**
 * @minItems 1
 * @maxItems 128
 */
connections?: [{
from: {
anchorId: string
portName: string
}
to: {
anchorId: string
portName: string
}
}, ...({
from: {
anchorId: string
portName: string
}
to: {
anchorId: string
portName: string
}
})[]]
} | {
kind: "review"
acceptanceMethod: string
obligationId: string
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AgentExecutionContext".
 */
export type AgentExecutionContext = AgentExecutionContext1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionSnapshot".
 */
export type ExecutionSnapshot = ExecutionSnapshot1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputQuestion".
 */
export type InputQuestion = ({
questionId: ProtocolId
kind: "text"
prompt: string
required: boolean
} | {
questionId: ProtocolId
kind: "choice"
prompt: string
required: boolean
/**
 * @minItems 1
 * @maxItems 32
 */
options: [{
optionId: ProtocolId
label: string
}, ...({
optionId: ProtocolId
label: string
})[]]
defaultOptionId?: ProtocolId1
assumedOptionId?: ProtocolId2
designReview?: DesignHumanReviewBinding
} | {
questionId: ProtocolId
kind: "target"
prompt: string
required: boolean
/**
 * @minItems 1
 * @maxItems 128
 */
targets: [TargetAddress, ...(TargetAddress)[]]
})
/**
 * The option the asker assumes when the question does not block; must be one of options.
 */
export type ProtocolId1 = string
/**
 * Set by the service on a non-blocking question: the option the run continues with until an answer arrives.
 */
export type ProtocolId2 = string
/**
 * File-system metadata of a saved document path reported by its own host (stat only; contents are never read or hashed). Either size and mtime, or the reason they are unavailable.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceFileInfo".
 */
export type DeviceFileInfo = ({
size: number
mtime: UtcTimestamp
} | {
unavailable: ("not_found" | "access_denied" | "error")
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkingSetEntry".
 */
export type WorkingSetEntry = (WorkingSetEntry1 & WorkingSetEntry2)
export type WorkingSetEntry1 = ({
[k: string]: unknown
} | {
role?: "reference"
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopeDecisionSource".
 */
export type ScopeDecisionSource = ({
source: ("person" | "yolo")
} | {
source: "auto_review"
model: string
confidence: number
latencyMs: number
})
/**
 * The earlier run this run continues, persisted at admission. Absent for a run that starts a new chain.
 */
export type ProtocolId3 = string
/**
 * First run of this run's continuation chain (its own runId when it starts one). Absent on runs admitted before explicit ancestry.
 */
export type ProtocolId4 = string
/**
 * Server-classified ancestry of a run submitted from a task card.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunLineage".
 */
export type RunLineage = RunLineage1
/**
 * Immutable runtime selected at creation. Absent on pre-integration legacy records.
 */
export type ConversationRuntime = ("legacy-0.85" | "durable-1")
/**
 * @minItems 1
 * @maxItems 64
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExtensionNames".
 */
export type ExtensionNames = [string, ...(string)[]]
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBaselineResolution".
 */
export type DesignBaselineResolution = ("publish_native_as_new_version" | "rebase_cloud_revision" | "save_cloud_revision_as_copy")
/**
 * Connector stage where an execution failed; optional for older connectors.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorFailureStage".
 */
export type ConnectorFailureStage = ("admission" | "discovery" | "target_validation" | "input_download" | "code_decode" | "request_build" | "dispatch" | "result_delivery" | "recovery")
/**
 * Stable class of the underlying connector failure; the specific refusal stays in ApiError.code.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorFailureCause".
 */
export type ConnectorFailureCause = ("connector_refusal" | "router_refusal" | "contract_violation" | "invalid_encoding" | "malformed_data" | "network" | "timeout" | "aborted" | "filesystem" | "unexpected")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationRuntime".
 */
export type ConversationRuntime1 = ("legacy-0.85" | "durable-1")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "BoardOperation".
 */
export type BoardOperation = ({
kind: "upsert_card"
card: BoardCard
} | {
kind: "remove_card"
cardId: ProtocolId
} | {
kind: "upsert_annotation"
annotation: Annotation
} | {
kind: "remove_annotation"
annotationId: ProtocolId
} | {
kind: "rename"
name: string
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetRecoveryRequest".
 */
export type TargetRecoveryRequest = TargetRecoveryRequest1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunReceipt".
 */
export type RunReceipt = RunReceipt1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputAnswer".
 */
export type InputAnswer = ({
questionId: ProtocolId
kind: "text"
text: string
/**
 * Where the person answered from, e.g. the card title shown as the dock context label.
 */
contextLabel?: string
mark?: InputAnswerMark
} | {
questionId: ProtocolId
kind: "choice"
optionId: ProtocolId
} | {
questionId: ProtocolId
kind: "target"
target: TargetAddress
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Artifact".
 */
export type Artifact = Artifact1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadRequest".
 */
export type UploadRequest = UploadRequest1
/**
 * When the oldest execution still occupying unknown capacity passed its deadline, if known.
 */
export type UtcTimestamp1 = string
/**
 * Absolute path of a saved file on a paired device, as reported by that device; no control characters. DiscoveredTarget.filePath carries it for a saved Rhino/Grasshopper document (absent when unsaved or from older hosts) and is a discovery fact, never part of the target identity. DesignResourceCreate.fromDocument (kind file only, exclusive with location) makes the server take this path from current authenticated discovery.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceFilePath".
 */
export type DeviceFilePath = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ComposeCall".
 */
export type ComposeCall = ComposeCall1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "OperationOrCode".
 */
export type OperationOrCode = (OperationCall | CodeCall | SequenceCall | ComposeCall)
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionSubmit".
 */
export type ExecutionSubmit = ExecutionSubmit1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ReportSummary".
 */
export type ReportSummary = ReportSummary1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionResult".
 */
export type ExecutionResult = ExecutionResult1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionSnapshotEnvelope".
 */
export type ExecutionSnapshotEnvelope = ExecutionSnapshotEnvelope1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceEnvelope".
 */
export type DeviceEnvelope = (DiscoveryRequestEnvelope | DiscoveryResultEnvelope | ExecutionSubmitEnvelope | ExecutionReceivedEnvelope | ExecutionQueryEnvelope | ExecutionSnapshotEnvelope | ExecutionResultEnvelope | ExecutionCancelEnvelope | ExecutionCancelAckEnvelope | ResultStoredEnvelope | HeartbeatEnvelope | ErrorEnvelope | LocalTransferInstallEnvelope | LocalTransferAuthorizeEnvelope | LocalTransferRevokeEnvelope | LocalTransferReadyEnvelope | LocalFilesPinEnvelope | LocalFilesPinnedEnvelope | LocalFilesReleaseEnvelope | CapturePushEnvelope | CaptureUploadRequiredEnvelope | CaptureStoredEnvelope | CaptureDeferredEnvelope | CaptureResumeEnvelope | LocalAgentCommandEnvelope | LocalAgentReplyEnvelope | LocalAgentEventEnvelope | FolderAuthorizationCommandEnvelope | FolderAuthorizationReplyEnvelope)
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalToolOperation".
 */
export type LocalToolOperation = LocalToolOperation1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalToolKind".
 */
export type LocalToolKind = ("read" | "grep" | "find" | "ls" | "write" | "edit" | "bash" | "powershell" | "mcp_list" | "mcp_call")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "FolderAuthorizationCommand".
 */
export type FolderAuthorizationCommand = ({
requestId: string
principalId: string
projectId: string
action: "request"
authorization: FolderAuthorizationRequest
pathHint?: string
} | {
requestId: string
principalId: string
projectId: string
action: "status"
authorizationId: string
} | {
requestId: string
principalId: string
projectId: string
action: "cancel"
authorizationId: string
} | {
requestId: string
principalId: string
projectId: string
action: "commit"
authorizationId: string
} | {
requestId: string
principalId: string
projectId: string
action: "revoke"
workspaceId: string
grantRevision: number
} | {
requestId: string
principalId: string
projectId: string
action: "inventory"
})
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProductEvent".
 */
export type ProductEvent = (RunAcceptedEvent | RunStateChangedEvent | MessageDeltaEvent | MessageCompletedEvent | InputRequestedEvent | ExecutionUpdatedEvent | ExecutionNoticeEvent | ArtifactAvailableEvent | RunFinishedEvent | ExecutionProgressEvent | ExecutionCancelRequestedEvent | SnapshotRefreshedEvent | ConversationRuntimeEvent | CanvasCaptureReceivedEvent | CanvasIfcSuggestionsChangedEvent)
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ParameterProgram".
 */
export type ParameterProgram = ParameterProgram1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationKind".
 */
export type DesignRelationKind = ("contains" | "references" | "data_binding" | "depends_on" | "derived_from" | "navigates_to")
/**
 * A file resource location: a saved file path on a paired device, or a cloud upload.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignFileLocation".
 */
export type DesignFileLocation = ({
deviceId: ProtocolId
path: string
} | {
upload: ArtifactRef
})
/**
 * decision_gate is an unconfirmed suggestion; user is a confirmed link. Only confirmed links enter relation context.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignIntentProvenance".
 */
export type DesignIntentProvenance = ("decision_gate" | "user")
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceCreate".
 */
export type DesignResourceCreate = {
kind: ("artifact" | "live_document" | "workflow" | "module" | "task" | "analysis" | "external" | "file")
title: string
resourceId?: string
artifactRef?: ArtifactRef
location?: DesignFileLocation
observedVersion?: DesignFileVersion
liveDocument?: DesignLiveDocumentIdentity
runId?: ProtocolId
fromDocument?: DesignLiveDocumentIdentity
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignGraphRelationUpdate".
 */
export type DesignGraphRelationUpdate = {
relationId?: string
expectedRevision?: number
kind: ("contains" | "references" | "navigates_to")
sourceResourceId: string
targetResourceId: string
purpose?: DesignIntentPurpose
note?: string
sketchAnnotationRef?: ArtifactRef
provenance?: DesignIntentProvenance
sourceVersion?: DesignResourceContentVersion
targetVersion?: DesignResourceContentVersion
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasDocumentAction".
 */
export type CanvasDocumentAction = {
clientRequestId: ProtocolId
action: ("new" | "open" | "save_as" | "close" | "snapshot" | "open_exact" | "view_capture" | "view_restore" | "tag_objects")
target: TargetAddress
artifactRef?: ArtifactRef
/**
 * Open only: a project file resource located by a device path on the target device. Mutually exclusive with artifactRef.
 */
resourceId?: string
name?: string
moduleRef?: DesignModuleVersionRef
/**
 * view_capture only: label up to 50 selected objects on the image. Omitted = true.
 */
labelSelection?: boolean
/**
 * @minItems 0
 * @maxItems 1000
 */
objectIds?: Uuid[]
selectionOnly?: boolean
/**
 * @minItems 1
 * @maxItems 200
 */
tags?: [ObjectTagPatch, ...(ObjectTagPatch)[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "IfcTagKey".
 */
export type IfcTagKey = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasDocumentActionReceipt".
 */
export type CanvasDocumentActionReceipt = {
actionId: ProtocolId
executionId: ProtocolId
action: ("new" | "open" | "save_as" | "close" | "snapshot" | "open_exact" | "view_capture" | "view_restore" | "tag_objects")
operation: {
name: string
version: string
}
sourceTarget: TargetAddress
target?: TargetAddress
observation: TargetList
/**
 * @maxItems 128
 */
artifactRefs: ArtifactRef[]
/**
 * Open from a device-path file resource: the bytes the host was given, as hashed at dispatch. changed means they differ from the resource's previous observed version, which is replaced (its intent links become stale).
 */
fileRead?: {
resourceId: ProtocolId
read: DesignFileVersion
prior?: DesignFileVersion
changed: boolean
}
message: string
viewCaptureRef?: ArtifactRef1
/**
 * view_restore: how much of the captured selection still existed.
 */
restore?: {
selected: number
/**
 * @maxItems 1000
 */
missing: Uuid[]
}
/**
 * Additive interface message code. Unknown codes retain the original text.
 */
messageCode?: string
/**
 * view_restore_completed interpolation facts, usable even when the detailed restore object is absent.
 */
restoreCounts?: {
selected: number
missing: number
}
written?: number
/**
 * @minItems 0
 * @maxItems 200
 */
missing?: Uuid[]
/**
 * @minItems 0
 * @maxItems 200
 */
previous?: {
objectId: Uuid
/**
 * Prior values for touched keys; null means the key was absent and must be deleted on undo.
 */
values: {
[k: string]: string | null
}
}[]
}
/**
 * suggested: the gate ran now and its purpose is stored with provenance decision_gate. suggestion_exists: an earlier suggestion for this link is returned unchanged. confirmed_exists: the user already confirmed this link; nothing was changed and no suggestion applies.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationPurposeSuggestion".
 */
export type DesignRelationPurposeSuggestion = {
relation: DesignGraphRelation
status: ("suggested" | "suggestion_exists" | "confirmed_exists")
suggestion?: DesignRelationPurposeGateResult
}
/**
 * Outcome of the link_purpose gate. purpose is unspecified whenever fallback is true.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationPurposeGateResult".
 */
export type DesignRelationPurposeGateResult = {
gate: "link_purpose"
purpose: DesignIntentPurpose
confidence?: number
fallback: boolean
reason?: ("gate_unavailable" | "gate_failed" | "timeout" | "invalid_option" | "low_confidence" | "port_fallback")
suggestedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCodePackageBuildReport".
 */
export type DesignCodePackageBuildReport = {
buildId: string
moduleRef: DesignModuleVersionRef
moduleContentHash: ContentHash
projectId: string
status: ("compiled" | "failed")
executionVerified: false
entry: string
/**
 * @minItems 1
 * @maxItems 256
 */
sources: [{
path: string
artifactRef: ArtifactRef
contentHash: ContentHash
}, ...({
path: string
artifactRef: ArtifactRef
contentHash: ContentHash
})[]]
profileId: string
profileHash: ContentHash
environment: DesignModuleEnvironment
compiler: {
version: string
runtimeVersion: string
contentHash: ContentHash
dotnetHash: ContentHash
targetFramework: string
}
/**
 * @minItems 1
 * @maxItems 512
 */
references: [{
name: string
version: string
contentHash: ContentHash
}, ...({
name: string
version: string
contentHash: ContentHash
})[]]
referenceSetHash: ContentHash
diagnostics: string
exitCode: (number | null)
failure?: ("compiler_diagnostics" | "compiler_process_failed")
assembly?: {
contentHash: ContentHash
size: number
}
createdAt: UtcTimestamp
}
/**
 * Why a recorded node result cannot stand in for a new computation.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCacheInvalidation".
 */
export type DesignCacheInvalidation = ("adaptive_not_reusable" | "host_effect" | "environment_changed" | "module_changed" | "input_changed" | "baseline_changed" | "outputs_unverified")
/**
 * Archived GH interface/plugin/Data Tree facts of one exact definition; never a solve or install check. Plugin status unobserved means no fresh host observation, not missing.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignGhInterfaceReport".
 */
export type DesignGhInterfaceReport = {
verified: boolean
reason?: string
format?: ("gh" | "ghx")
contentHash?: ContentHash
objectCount?: number
/**
 * @maxItems 20000
 */
parameters: {
id: string
name: string
nickname: string
minimum: number
maximum: number
value: number
}[]
portCount: {
input: number
output: number
}
/**
 * @maxItems 200000
 */
trees: {
ownerId: string
/**
 * @maxItems 100000
 */
branches: {
/**
 * @minItems 1
 * @maxItems 64
 */
path: [number, ...(number)[]]
itemCount: number
}[]
}[]
/**
 * @maxItems 4096
 */
plugins: {
id: string
name: string
version: string
status: ("observed" | "missing" | "version_unrecorded" | "unobserved")
}[]
objectTypesWithoutLibrary: number
dependenciesComplete: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectOpenSpecKind".
 */
export type ProjectOpenSpecKind = ("change" | "spec")
/**
 * Kebab-case OpenSpec change or spec identifier.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectOpenSpecName".
 */
export type ProjectOpenSpecName = string
/**
 * POSIX path relative to the project folder (/project in the sandbox); the empty string is the folder itself. No NUL; the normalised path must stay inside the folder, and symbolic links are resolved inside the sandbox and refused when they leave it (400 project_path_invalid).
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFilePath".
 */
export type ProjectFilePath = string
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadIntentStatus".
 */
export type UploadIntentStatus = UploadIntentStatus1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferStatus".
 */
export type LocalTransferStatus = LocalTransferStatus1
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentAction".
 */
export type LocalAgentAction = LocalAgentAction1

/**
 * Canonical AiMo v1 DTO registry. Validate an individual message against its $defs entry. Requests are strict; consumers may explicitly project compatible optional response extensions before validation.
 */
export interface ProtocolRegistry {
AuthProviders?: AuthProviders
GoogleLoginStart?: GoogleLoginStart
AuthorizationRedirect?: AuthorizationRedirect
ConnectorLoginStart?: ConnectorLoginStart
ConnectorLoginTicket?: ConnectorLoginTicket
DeviceAuthorizationView?: DeviceAuthorizationView
DeviceAuthorizationDecision?: DeviceAuthorizationDecision
ConnectorLoginExchange?: ConnectorLoginExchange
ProtocolId?: ProtocolId
Uuid?: Uuid
UtcTimestamp?: UtcTimestamp
ContentHash?: ContentHash
Revision?: Revision
JsonValue?: JsonValue
JsonObject?: JsonObject
ApiError?: ApiError
ErrorDetails?: ErrorDetails
Principal?: Principal
AuthSession?: AuthSession
LoginRequest?: LoginRequest
Project?: Project
CreateProjectRequest?: CreateProjectRequest
ProjectList?: ProjectList
ArtifactRef?: ArtifactRef
Point2D?: Point2D
Rect2D?: Rect2D
CoordinateSpace?: CoordinateSpace
SelectionRef?: SelectionRef
Annotation?: Annotation
BoardCard?: BoardCard
Board?: Board
CreateBoardRequest?: CreateBoardRequest
BoardOperation?: BoardOperation
BoardPatch?: BoardPatch
TargetSelectorMetadata?: TargetSelectorMetadata
HostSelector?: HostSelector
TargetAddress?: TargetAddress
TargetCandidate?: TargetCandidate
TargetRecovery?: TargetRecovery
TargetRecoveryRequest?: TargetRecoveryRequest
WorkerModelRef?: WorkerModelRef
KnowledgeEnqueueRequest?: KnowledgeEnqueueRequest
KnowledgeSearchRequest?: KnowledgeSearchRequest
KnowledgeJob?: KnowledgeJob
KnowledgeSource?: KnowledgeSource
KnowledgeList?: KnowledgeList
KnowledgeSearchResult?: KnowledgeSearchResult
KnowledgeToolRequest?: KnowledgeToolRequest
WorkerModelChoice?: WorkerModelChoice
WorkerRunConfig?: WorkerRunConfig
WorkerModelCatalog?: WorkerModelCatalog
WorkerTaskInput?: WorkerTaskInput
WorkerDelegateRequest?: WorkerDelegateRequest
WorkerResultRequest?: WorkerResultRequest
WorkerControlRequest?: WorkerControlRequest
WorkerUsage?: WorkerUsage
WorkerTaskSummary?: WorkerTaskSummary
WorkerTaskList?: WorkerTaskList
ExecutionPreference?: ExecutionPreference
ApprovalMode?: ApprovalMode
RunIntent?: RunIntent
RunPhase?: RunPhase
RunOutcome?: RunOutcome
RunReceipt?: RunReceipt
Message?: Message
InputQuestion?: InputQuestion
InputRequest?: InputRequest
TaskAction?: TaskAction
TaskActionDecision?: TaskActionDecision
ExecutionNoticeAction?: ExecutionNoticeAction
ExecutionNoticeActionResult?: ExecutionNoticeActionResult
ExecutionNotice?: ExecutionNotice
ExecutionNoticeActionRequest?: ExecutionNoticeActionRequest
ReconcileRunRequest?: ReconcileRunRequest
InputAnswer?: InputAnswer
InputResponseRequest?: InputResponseRequest
CancelRequest?: CancelRequest
ResumeRequest?: ResumeRequest
CloseTrackingRequest?: CloseTrackingRequest
CloseTransferRequest?: CloseTransferRequest
CancelSummary?: CancelSummary
RunContextEconomy?: RunContextEconomy
Run?: Run
ConversationSummary?: ConversationSummary
ConversationList?: ConversationList
Conversation?: Conversation
CreateConversationRequest?: CreateConversationRequest
Artifact?: Artifact
ArtifactList?: ArtifactList
UploadRequest?: UploadRequest
UploadTicket?: UploadTicket
UploadContentReceipt?: UploadContentReceipt
UploadCompleteRequest?: UploadCompleteRequest
UploadCompleteResponse?: UploadCompleteResponse
DownloadTicketRequest?: DownloadTicketRequest
DownloadTicket?: DownloadTicket
Device?: Device
DeviceList?: DeviceList
TargetObservation?: TargetObservation
DiscoveredTarget?: DiscoveredTarget
DeviceFilePath?: DeviceFilePath
DeviceFileInfo?: DeviceFileInfo
DesignDocumentStatus?: DesignDocumentStatus
DesignDocumentVersion?: DesignDocumentVersion
DesignDocumentVersionPage?: DesignDocumentVersionPage
TargetList?: TargetList
OperationCapability?: OperationCapability
CapabilityCatalog?: CapabilityCatalog
HostRuntimeObservation?: HostRuntimeObservation
PairingRequest?: PairingRequest
PairingTicket?: PairingTicket
ConnectorPairRequest?: ConnectorPairRequest
ConnectorCredentials?: ConnectorCredentials
OperationCall?: OperationCall
CodeCall?: CodeCall
SequenceCall?: SequenceCall
ComposeCall?: ComposeCall
OperationOrCode?: OperationOrCode
InputBinding?: InputBinding
ExecutionSubmit?: ExecutionSubmit
ExecutionIdentity?: ExecutionIdentity
ExecutionReceived?: ExecutionReceived
EffectSummary?: EffectSummary
CompilationSummary?: CompilationSummary
ReportSummary?: ReportSummary
ExecutionSnapshot?: ExecutionSnapshot
TransferClosure?: TransferClosure
ExecutionResult?: ExecutionResult
ExecutionCancelAck?: ExecutionCancelAck
ResultStored?: ResultStored
DiscoveryRequest?: DiscoveryRequest
DiscoveryResult?: DiscoveryResult
Heartbeat?: Heartbeat
ConnectorError?: ConnectorError
ConnectorCapabilities?: ConnectorCapabilities
ConnectorHello?: ConnectorHello
ConnectorWelcome?: ConnectorWelcome
DiscoveryRequestEnvelope?: DiscoveryRequestEnvelope
DiscoveryResultEnvelope?: DiscoveryResultEnvelope
ExecutionSubmitEnvelope?: ExecutionSubmitEnvelope
ExecutionReceivedEnvelope?: ExecutionReceivedEnvelope
ExecutionQueryEnvelope?: ExecutionQueryEnvelope
ExecutionSnapshotEnvelope?: ExecutionSnapshotEnvelope
ExecutionResultEnvelope?: ExecutionResultEnvelope
ExecutionCancelEnvelope?: ExecutionCancelEnvelope
ExecutionCancelAckEnvelope?: ExecutionCancelAckEnvelope
ResultStoredEnvelope?: ResultStoredEnvelope
HeartbeatEnvelope?: HeartbeatEnvelope
ErrorEnvelope?: ErrorEnvelope
DeviceEnvelope?: DeviceEnvelope
RunAcceptedEvent?: RunAcceptedEvent
RunStateChangedEvent?: RunStateChangedEvent
MessageDeltaEvent?: MessageDeltaEvent
MessageCompletedEvent?: MessageCompletedEvent
InputRequestedEvent?: InputRequestedEvent
ExecutionUpdatedEvent?: ExecutionUpdatedEvent
ExecutionNoticeEvent?: ExecutionNoticeEvent
ArtifactAvailableEvent?: ArtifactAvailableEvent
RunFinishedEvent?: RunFinishedEvent
ProductEvent?: ProductEvent
ResyncRequired?: ResyncRequired
SkillBundleRef?: SkillBundleRef
SkillManifest?: SkillManifest
SkillBundle?: SkillBundle
SessionRunContext?: SessionRunContext
ComposerPortSpec?: ComposerPortSpec
ComposerWireSpec?: ComposerWireSpec
ComposerComponentSpec?: ComposerComponentSpec
ParameterDefinition?: ParameterDefinition
ParameterProgram?: ParameterProgram
TaskNodeDocument?: TaskNodeDocument
ModelMetricsDocument?: ModelMetricsDocument
CreateParameterProgramRequest?: CreateParameterProgramRequest
TaskPlan?: TaskPlan
TaskStep?: TaskStep
WorkingSetEntry?: WorkingSetEntry
ConversationWorkingSet?: ConversationWorkingSet
WorkingSetUpdate?: WorkingSetUpdate
WorkingSetProposalRequest?: WorkingSetProposalRequest
WorkingSetProposal?: WorkingSetProposal
WorkingSetDecision?: WorkingSetDecision
DocumentRelationship?: DocumentRelationship
WorkflowRecovery?: WorkflowRecovery
WorkflowBlocker?: WorkflowBlocker
ContinuationFact?: ContinuationFact
ContinuationFactPage?: ContinuationFactPage
VisualReview?: VisualReview
VisualObligation?: VisualObligation
VisualReviewRequest?: VisualReviewRequest
RunDiagnostics?: RunDiagnostics
TaskEvidenceCursor?: TaskEvidenceCursor
TaskInvestigationRequest?: TaskInvestigationRequest
TaskInvestigationSnapshot?: TaskInvestigationSnapshot
TaskInlineResult?: TaskInlineResult
TaskEffectEvidence?: TaskEffectEvidence
TaskPlanEvidence?: TaskPlanEvidence
TaskTraceContext?: TaskTraceContext
DesignPortSchema?: DesignPortSchema
DesignWorkflowPort?: DesignWorkflowPort
DesignBindingFreeze?: DesignBindingFreeze
DesignBindingSnapshot?: DesignBindingSnapshot
DesignDocumentRole?: DesignDocumentRole
DesignLiveBinding?: DesignLiveBinding
DesignWorkflowVersionRef?: DesignWorkflowVersionRef
DesignModuleVersionRef?: DesignModuleVersionRef
DesignResourceVersionRef?: DesignResourceVersionRef
DesignWorkflowNode?: DesignWorkflowNode
DesignWorkflowEndpoint?: DesignWorkflowEndpoint
DesignRelationKind?: DesignRelationKind
DesignWorkflowRelation?: DesignWorkflowRelation
DesignWorkflowPublicPort?: DesignWorkflowPublicPort
DesignWorkflowDefinition?: DesignWorkflowDefinition
DesignWorkflowDraft?: DesignWorkflowDraft
DesignWorkflowDraftUpdate?: DesignWorkflowDraftUpdate
DesignWorkflowRecord?: DesignWorkflowRecord
DesignWorkflowVersion?: DesignWorkflowVersion
DesignWorkflowSnapshot?: DesignWorkflowSnapshot
DesignWorkflowValidation?: DesignWorkflowValidation
DesignWorkflowView?: DesignWorkflowView
DesignWorkflowList?: DesignWorkflowList
DesignWorkflowCreate?: DesignWorkflowCreate
DesignWorkflowPublish?: DesignWorkflowPublish
DesignWorkflowFreeze?: DesignWorkflowFreeze
DesignWorkflowEvent?: DesignWorkflowEvent
DesignWorkflowEvents?: DesignWorkflowEvents
DesignResource?: DesignResource
DesignGraphRelation?: DesignGraphRelation
DesignResourceCreate?: DesignResourceCreate
DesignResourceMutation?: DesignResourceMutation
DesignResourceCopy?: DesignResourceCopy
DesignGraphRelationUpdate?: DesignGraphRelationUpdate
DesignResourceGraph?: DesignResourceGraph
DesignModuleEnvironment?: DesignModuleEnvironment
DesignModuleManifest?: DesignModuleManifest
DesignModuleVersion?: DesignModuleVersion
DesignModuleRecord?: DesignModuleRecord
DesignModuleCreate?: DesignModuleCreate
DesignModuleUpdate?: DesignModuleUpdate
DesignModuleView?: DesignModuleView
DesignModuleList?: DesignModuleList
DesignModuleAvailability?: DesignModuleAvailability
DesignWorkflowRunSubmit?: DesignWorkflowRunSubmit
DesignWorkflowPartialRerunSubmit?: DesignWorkflowPartialRerunSubmit
DesignWorkflowRun?: DesignWorkflowRun
DesignResourceLink?: DesignResourceLink
DesignResolvedResourceLink?: DesignResolvedResourceLink
DesignWorkflowCopy?: DesignWorkflowCopy
CanvasResourceRef?: CanvasResourceRef
CanvasPlacement?: CanvasPlacement
CanvasModelView?: CanvasModelView
CanvasViewport?: CanvasViewport
CanvasWorkflowLayout?: CanvasWorkflowLayout
CanvasWorkflowGroup?: CanvasWorkflowGroup
CanvasAreaDraft?: CanvasAreaDraft
CanvasTaskArea?: CanvasTaskArea
CanvasTaskAreaCreate?: CanvasTaskAreaCreate
CanvasTaskAreaUpdate?: CanvasTaskAreaUpdate
CanvasTaskAreaList?: CanvasTaskAreaList
CanvasVisualAction?: CanvasVisualAction
CanvasVisualActionReceipt?: CanvasVisualActionReceipt
CanvasDocumentAction?: CanvasDocumentAction
CanvasDocumentActionReceipt?: CanvasDocumentActionReceipt
DesignNativeModuleReturn?: DesignNativeModuleReturn
DesignNativeModuleReturnReceipt?: DesignNativeModuleReturnReceipt
DesignNativeModuleOrigin?: DesignNativeModuleOrigin
DesignNativeModuleCreate?: DesignNativeModuleCreate
DesignGraphRelationRemove?: DesignGraphRelationRemove
DesignRelationPurposeSuggestionRequest?: DesignRelationPurposeSuggestionRequest
DesignRelationPurposeSuggestion?: DesignRelationPurposeSuggestion
DesignAnalysisFrame?: DesignAnalysisFrame
DesignAnalysisTransform?: DesignAnalysisTransform
DesignAnalysisSource?: DesignAnalysisSource
DesignAnalysisProducer?: DesignAnalysisProducer
DesignAnalysisConditions?: DesignAnalysisConditions
DesignAnalysisField?: DesignAnalysisField
DesignAnalysisDatasetCreate?: DesignAnalysisDatasetCreate
DesignAnalysisDataset?: DesignAnalysisDataset
DesignAnalysisDatasetView?: DesignAnalysisDatasetView
DesignAnalysisConditionsUpdate?: DesignAnalysisConditionsUpdate
DesignAnalysisMetricCreate?: DesignAnalysisMetricCreate
DesignAnalysisMetric?: DesignAnalysisMetric
DesignAnalysisMetricView?: DesignAnalysisMetricView
DesignAnalysisCompare?: DesignAnalysisCompare
DesignAnalysisComparison?: DesignAnalysisComparison
DesignAnalysisRenderStyle?: DesignAnalysisRenderStyle
DesignAnalysisRenderCreate?: DesignAnalysisRenderCreate
DesignAnalysisRender?: DesignAnalysisRender
DesignAnalysisRenderView?: DesignAnalysisRenderView
DesignAnalysisRenderUpdate?: DesignAnalysisRenderUpdate
DesignWorkflowArtifactEvidence?: DesignWorkflowArtifactEvidence
DesignWorkflowNodeProjection?: DesignWorkflowNodeProjection
DesignWorkflowRunProjection?: DesignWorkflowRunProjection
DesignCodePackageBuildRequest?: DesignCodePackageBuildRequest
DesignCodePackageBuildReport?: DesignCodePackageBuildReport
DesignIntentPurpose?: DesignIntentPurpose
DesignIntentProvenance?: DesignIntentProvenance
DesignResourceContentVersion?: DesignResourceContentVersion
DesignFileVersion?: DesignFileVersion
DesignFileLocation?: DesignFileLocation
DesignLiveDocumentIdentity?: DesignLiveDocumentIdentity
DesignRelationContextEndpoint?: DesignRelationContextEndpoint
DesignRelationContextLink?: DesignRelationContextLink
DesignRelationContext?: DesignRelationContext
DesignCacheInvalidation?: DesignCacheInvalidation
DesignWorkflowRunInput?: DesignWorkflowRunInput
DesignPortValue?: DesignPortValue
DesignWorkflowRunRebind?: DesignWorkflowRunRebind
DesignWorkflowRunRecovery?: DesignWorkflowRunRecovery
DesignAvailabilityState?: DesignAvailabilityState
DesignWorkflowRunAvailability?: DesignWorkflowRunAvailability
DesignWorkflowRunControls?: DesignWorkflowRunControls
DesignWorkflowRunPortValues?: DesignWorkflowRunPortValues
DesignContentObservationRecord?: DesignContentObservationRecord
DesignContentObservation?: DesignContentObservation
DesignContentObservationReceipt?: DesignContentObservationReceipt
DesignBaselineResolution?: DesignBaselineResolution
DesignContentBaselineCheck?: DesignContentBaselineCheck
DesignContentBaselineStatus?: DesignContentBaselineStatus
WorkerRoutingOutcome?: WorkerRoutingOutcome
WorkerConflictSummary?: WorkerConflictSummary
WorkerReroute?: WorkerReroute
WorkerRunAcceptance?: WorkerRunAcceptance
DesignGhInterfaceReport?: DesignGhInterfaceReport
DesignGhInterface?: DesignGhInterface
DesignNativeOpenPlan?: DesignNativeOpenPlan
DesignNativeModuleBinding?: DesignNativeModuleBinding
DesignNativeModuleRebind?: DesignNativeModuleRebind
ProjectOpenSpecOverview?: ProjectOpenSpecOverview
ProjectOpenSpecKind?: ProjectOpenSpecKind
ProjectOpenSpecName?: ProjectOpenSpecName
ProjectOpenSpecItem?: ProjectOpenSpecItem
ProjectFilePath?: ProjectFilePath
ProjectFileEntry?: ProjectFileEntry
ProjectFileList?: ProjectFileList
DesignWorkflowVersionFreeze?: DesignWorkflowVersionFreeze
InputAnswerMark?: InputAnswerMark
GhAnchorRecord?: GhAnchorRecord
GhAnchorList?: GhAnchorList
GhAnchorWrite?: GhAnchorWrite
DeviceFileRead?: DeviceFileRead
DesignRepresentationSave?: DesignRepresentationSave
DesignRepresentationRecord?: DesignRepresentationRecord
DesignRepresentationAnnotationSave?: DesignRepresentationAnnotationSave
DesignRepresentationAnnotationRecord?: DesignRepresentationAnnotationRecord
DesignRepresentationList?: DesignRepresentationList
DesignRepresentationAnnotationList?: DesignRepresentationAnnotationList
CanvasModelGenerationOptions?: CanvasModelGenerationOptions
CanvasModelGenerationRequest?: CanvasModelGenerationRequest
CanvasModelGenerationJob?: CanvasModelGenerationJob
CanvasModelGenerationList?: CanvasModelGenerationList
CanvasTaskInput?: CanvasTaskInput
RunLineage?: RunLineage
RunTranscriptBoundary?: RunTranscriptBoundary
ConversationForkOrigin?: ConversationForkOrigin
InheritedHistoryContext?: InheritedHistoryContext
CanvasModelGenerationDecision?: CanvasModelGenerationDecision
CanvasModelGenerationAdviceRequest?: CanvasModelGenerationAdviceRequest
CanvasModelGenerationDimensions?: CanvasModelGenerationDimensions
CanvasModelGenerationSizeHint?: CanvasModelGenerationSizeHint
CanvasModelGenerationAdvice?: CanvasModelGenerationAdvice
CompletionNextAction?: CompletionNextAction
CompletionBlocker?: CompletionBlocker
RunBlocker?: RunBlocker
ApprovalResolution?: ApprovalResolution
ProjectSettings?: ProjectSettings
ProjectSettingsUpdate?: ProjectSettingsUpdate
CompletionUnmet?: CompletionUnmet
CompletionReport?: CompletionReport
CompletionRequest?: CompletionRequest
ViewCaptureRecord?: ViewCaptureRecord
UploadIntentStatus?: UploadIntentStatus
LocalTransferDescriptor?: LocalTransferDescriptor
DeviceFileRef?: DeviceFileRef
DeviceFileBinding?: DeviceFileBinding
LocalTransferGrant?: LocalTransferGrant
LocalTransferRequest?: LocalTransferRequest
LocalTransferTicket?: LocalTransferTicket
LocalTransferProof?: LocalTransferProof
LocalTransferReady?: LocalTransferReady
LocalTransferRegister?: LocalTransferRegister
LocalTransferStatus?: LocalTransferStatus
LocalTransferInstallEnvelope?: LocalTransferInstallEnvelope
LocalTransferAuthorizeEnvelope?: LocalTransferAuthorizeEnvelope
LocalTransferRevokeEnvelope?: LocalTransferRevokeEnvelope
LocalTransferReadyEnvelope?: LocalTransferReadyEnvelope
DeviceInputPrepare?: DeviceInputPrepare
DeviceInputLease?: DeviceInputLease
LocalFilesPin?: LocalFilesPin
LocalFilesLeaseIdentity?: LocalFilesLeaseIdentity
CanvasDeviceFile?: CanvasDeviceFile
LocalFilesPinEnvelope?: LocalFilesPinEnvelope
LocalFilesPinnedEnvelope?: LocalFilesPinnedEnvelope
LocalFilesReleaseEnvelope?: LocalFilesReleaseEnvelope
ConversationRuntime?: ConversationRuntime1
ExtensionNames?: ExtensionNames
ExtensionProfileUpdate?: ExtensionProfileUpdate
ExtensionProfile?: ExtensionProfile
ConversationExtensions?: ConversationExtensions
ExecutionProgress?: ExecutionProgress
ExecutionCancellation?: ExecutionCancellation
SnapshotRefreshRequest?: SnapshotRefreshRequest
SnapshotChanges?: SnapshotChanges
SnapshotRefreshResult?: SnapshotRefreshResult
ConversationRuntimeState?: ConversationRuntimeState
ExecutionProgressEvent?: ExecutionProgressEvent
ExecutionCancelRequestedEvent?: ExecutionCancelRequestedEvent
SnapshotRefreshedEvent?: SnapshotRefreshedEvent
ConversationRuntimeEvent?: ConversationRuntimeEvent
DurableBranchRequest?: DurableBranchRequest
DurableResetRequest?: DurableResetRequest
DurableAbortRequest?: DurableAbortRequest
RuntimeCutoverRequest?: RuntimeCutoverRequest
RuntimeRollbackRequest?: RuntimeRollbackRequest
BarrierPlan?: BarrierPlan
AdvisoryReviewWaiver?: AdvisoryReviewWaiver
AdvisoryReviews?: AdvisoryReviews
CapabilityProfileSemantics?: CapabilityProfileSemantics
CapabilityProfileEvidence?: CapabilityProfileEvidence
WebCapabilityCatalog?: WebCapabilityCatalog
DurableWorkerTaskView?: DurableWorkerTaskView
AnchorScopeSuggestionRequest?: AnchorScopeSuggestionRequest
AnchorScopeSuggestion?: AnchorScopeSuggestion
IfcTagKey?: IfcTagKey
IfcTags?: IfcTags
CapturePush?: CapturePush
CaptureUploadRequired?: CaptureUploadRequired
CaptureStored?: CaptureStored
CaptureDeferred?: CaptureDeferred
CaptureResume?: CaptureResume
CapturePushEnvelope?: CapturePushEnvelope
CaptureUploadRequiredEnvelope?: CaptureUploadRequiredEnvelope
CaptureStoredEnvelope?: CaptureStoredEnvelope
CaptureDeferredEnvelope?: CaptureDeferredEnvelope
CaptureResumeEnvelope?: CaptureResumeEnvelope
CanvasCaptureReceived?: CanvasCaptureReceived
CanvasIfcSuggestionsChanged?: CanvasIfcSuggestionsChanged
CanvasCaptureReceivedEvent?: CanvasCaptureReceivedEvent
CanvasIfcSuggestionsChangedEvent?: CanvasIfcSuggestionsChangedEvent
AnnotationObjectRef?: AnnotationObjectRef
ObjectTagPatch?: ObjectTagPatch
IfcSuggestionV1?: IfcSuggestionV1
CapturePasteRequest?: CapturePasteRequest
CapturePasteResponse?: CapturePasteResponse
DesignBasisScope?: DesignBasisScope
DesignCriterionTarget?: DesignCriterionTarget
DesignCriterionMethod?: DesignCriterionMethod
DesignSourceLocation?: DesignSourceLocation
DesignCriterion?: DesignCriterion
DesignVerificationIssue?: DesignVerificationIssue
DesignEvaluation?: DesignEvaluation
DesignVerdictCounts?: DesignVerdictCounts
DesignAnchorObservation?: DesignAnchorObservation
DesignBasisSnapshot?: DesignBasisSnapshot
DesignVerificationProjection?: DesignVerificationProjection
DesignStoryboardRef?: DesignStoryboardRef
DesignStoryboardIssue?: DesignStoryboardIssue
DesignStoryboardHistorical?: DesignStoryboardHistorical
DesignStoryboardCurrent?: DesignStoryboardCurrent
DesignStoryboardReference?: DesignStoryboardReference
DesignStoryboardChapter?: DesignStoryboardChapter
DesignStoryboardProjection?: DesignStoryboardProjection
DesignVerificationEvidence?: DesignVerificationEvidence
DesignBasisRequirement?: DesignBasisRequirement
DesignHumanReviewBinding?: DesignHumanReviewBinding
DesignHumanReviewReceipt?: DesignHumanReviewReceipt
DesignVerificationRequest?: DesignVerificationRequest
AgentExecutionContext?: AgentExecutionContext
LocalAgentWorkspace?: LocalAgentWorkspace
LocalAgentRuntime?: LocalAgentRuntime
ScopedMcpTool?: ScopedMcpTool
ScopedMcpServer?: ScopedMcpServer
ScopedMcpServerList?: ScopedMcpServerList
LocalAgentInventory?: LocalAgentInventory
LocalAgentScope?: LocalAgentScope
LocalAgentStart?: LocalAgentStart
LocalAgentOutput?: LocalAgentOutput
LocalAgentJob?: LocalAgentJob
LocalAgentJobList?: LocalAgentJobList
LocalAgentAction?: LocalAgentAction
LocalAgentCommand?: LocalAgentCommand
LocalAgentReply?: LocalAgentReply
LocalAgentEvent?: LocalAgentEvent
ScopedMcpCall?: ScopedMcpCall
ScopedMcpResult?: ScopedMcpResult
LocalAgentCommandEnvelope?: LocalAgentCommandEnvelope
LocalAgentReplyEnvelope?: LocalAgentReplyEnvelope
LocalAgentEventEnvelope?: LocalAgentEventEnvelope
DesignStoryboardSave?: DesignStoryboardSave
LocalToolKind?: LocalToolKind
LocalToolOperation?: LocalToolOperation
AccountUsage?: AccountUsage
ProjectFolderGrant?: ProjectFolderGrant
ProjectFolderBinding?: ProjectFolderBinding
FolderAuthorizationRequest?: FolderAuthorizationRequest
ProjectFolderDevice?: ProjectFolderDevice
ProjectFolderList?: ProjectFolderList
ProjectFolderAuthorizationCreate?: ProjectFolderAuthorizationCreate
ProjectFolderDefaultUpdate?: ProjectFolderDefaultUpdate
ProjectFolderRevoke?: ProjectFolderRevoke
FolderAuthorizationCommand?: FolderAuthorizationCommand
FolderAuthorizationReply?: FolderAuthorizationReply
FolderAuthorizationCommandEnvelope?: FolderAuthorizationCommandEnvelope
FolderAuthorizationReplyEnvelope?: FolderAuthorizationReplyEnvelope
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AuthProviders".
 */
export interface AuthProviders {
google: boolean
password: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "GoogleLoginStart".
 */
export interface GoogleLoginStart {
returnTo: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AuthorizationRedirect".
 */
export interface AuthorizationRedirect {
authorizationUrl: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorLoginStart".
 */
export interface ConnectorLoginStart {
deviceIdentity: Uuid
connectorInstanceId: Uuid
connectorVersion: string
displayName: string
redirectUri: string
state: string
codeChallenge: string
codeChallengeMethod: "S256"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorLoginTicket".
 */
export interface ConnectorLoginTicket {
requestId: Uuid
authorizationUrl: string
expiresAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceAuthorizationView".
 */
export interface DeviceAuthorizationView {
requestId: Uuid
displayName: string
connectorVersion: string
expiresAt: UtcTimestamp
status: ("pending" | "approved" | "denied" | "consumed")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorLoginExchange".
 */
export interface ConnectorLoginExchange {
requestId: Uuid
code: string
codeVerifier: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "JsonObject".
 */
export interface JsonObject {
[k: string]: JsonValue
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ApiError".
 */
export interface ApiError {
code: string
category: ("validation" | "auth" | "version" | "capability" | "conflict" | "busy" | "transport" | "execution" | "storage")
message: string
retryPolicy: ("never" | "retry_same_request" | "reconcile_first")
traceId: ProtocolId
details?: ErrorDetails
}
export interface ErrorDetails1 {
sourceCode?: string
sourceLayer?: ("cloud" | "connector" | "router" | "host" | "storage")
currentRevision?: Revision
activeRunId?: ProtocolId
executionId?: ProtocolId
field?: string
snapshot?: Conversation
/**
 * @minItems 0
 * @maxItems 16
 */
supportedVersions?: string[]
expectedContentHash?: ContentHash
observedContentHash?: ContentHash
/**
 * @maxItems 8
 */
resolutionOptions?: DesignBaselineResolution[]
stage?: ConnectorFailureStage
cause?: ConnectorFailureCause
/**
 * Whether the requested execution crossed the Router dispatch boundary; discovery reads are not dispatch.
 */
dispatched?: boolean
/**
 * Built only from allowlisted facts (stage, cause, error class names, errno and refusal codes, HTTP status); never message text. The full record stays local under traceId.
 */
summary?: string
/**
 * Expanded workflow instance path the refusal is about (design workflows).
 *
 * @maxItems 16
 */
instancePath?: string[]
/**
 * Every instance path involved, e.g. the steps of an execution cycle.
 *
 * @maxItems 64
 */
instancePaths?: string[][]
/**
 * Port of instancePath (or public port of scopePath) the refusal is about.
 */
portId?: string
/**
 * Document role the refusal is about; its scope is scopePath.
 */
roleId?: string
/**
 * Workflow scope (subworkflow instance path; empty for the root) owning roleId or a public port.
 *
 * @maxItems 16
 */
scopePath?: string[]
/**
 * Activity evidence from reconciliation, separate from the recorded execution outcome.
 */
originalActivity?: ("running" | "not_running" | "unknown")
targetSource?: ("explicit" | "inherited")
/**
 * The original observed host process is gone or replaced.
 */
reason?: "host_process_replaced"
/**
 * Why a requested or remembered target is not currently observed.
 */
targetReason?: ("device_offline" | "target_not_ready" | "rhino_output_not_ready")
/**
 * Whether this execution no longer occupies device capacity; does not imply success or non-execution.
 */
capacityReleased?: boolean
/**
 * Capacity-only reconciliation preserves the unknown execution outcome.
 */
recordedOutcome?: "unknown"
/**
 * @maxItems 8
 */
currentTargets?: TargetCandidate[]
currentTargetsTruncated?: boolean
discoveryComplete?: boolean
observedAt?: UtcTimestamp
/**
 * @maxItems 3
 */
actions?: ("refresh_devices" | "select_target" | "send_without_target")[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Conversation".
 */
export interface Conversation {
conversationId: ProtocolId
projectId: ProtocolId
title: string
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
/**
 * @minItems 0
 * @maxItems 10000
 */
messages: Message[]
currentRun: (Run | null)
selectedTarget?: TargetAddress
eventCursor: number
workingSet?: ConversationWorkingSet
forkedFrom?: ConversationForkOrigin
runtime?: ConversationRuntime
/**
 * Read-only when true. Absent on pre-integration legacy records.
 */
frozen?: boolean
extensions?: ExtensionNames
extensionsRevision?: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Message".
 */
export interface Message {
messageId: ProtocolId
runId?: ProtocolId
role: ("user" | "assistant" | "tool")
text: string
/**
 * @minItems 0
 * @maxItems 128
 */
artifactRefs: ArtifactRef[]
createdAt: UtcTimestamp
tool?: MessageTool
taskPlan?: TaskPlan
stepId?: ProtocolId
incomplete?: boolean
visualObligation?: VisualObligation
workPackageId?: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ArtifactRef".
 */
export interface ArtifactRef {
artifactId: ProtocolId
version: number
}
export interface MessageTool {
toolCallId: string
name: string
status: ("running" | "succeeded" | "failed" | "cancelled")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskPlan".
 */
export interface TaskPlan {
schemaVersion: "aimo/task-plan/v1"
planId: ProtocolId
runId: ProtocolId
revision: Revision
goal: string
planningBasis?: string
/**
 * @maxItems 64
 */
steps: TaskStep[]
updatedAt: UtcTimestamp
changeReason?: string
notice?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskStep".
 */
export interface TaskStep {
stepId: ProtocolId
title: string
activity: string
description?: string
kind?: ("group" | "execution")
parentStepId?: ProtocolId
/**
 * @maxItems 4
 */
checks?: string[]
/**
 * @maxItems 4
 */
deliveries?: string[]
verificationNote?: string
reviewSummary?: string
proposedStatus: ("pending" | "in_progress" | "completed" | "deleted")
status: ("pending" | "running" | "verifying" | "completed" | "blocked" | "waiting_input" | "cancelled" | "unknown" | "skipped")
/**
 * @maxItems 64
 */
dependencies: ProtocolId[]
reason?: string
supersedesStepId?: ProtocolId
/**
 * @maxItems 128
 */
artifactRefs: ArtifactRef[]
/**
 * @maxItems 128
 */
messageIds: ProtocolId[]
/**
 * @maxItems 256
 */
toolCallIds: string[]
workPackageId?: ProtocolId
/**
 * Method the step follows (a skill/resource name, or a workflow module version). Declared by the plan; never proof of quality.
 */
method?: string
/**
 * Declared input evidence with its mechanically derived readiness.
 *
 * @maxItems 16
 */
inputEvidence?: TaskStepEvidence[]
readiness?: TaskEvidenceReadiness1
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskStepEvidence".
 */
export interface TaskStepEvidence {
kind: ("artifact" | "execution" | "step")
artifactRef?: ArtifactRef
executionId?: ProtocolId
stepId?: ProtocolId
note?: string
readiness: TaskEvidenceReadiness
readinessNote?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "VisualObligation".
 */
export interface VisualObligation {
obligationId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
originRunId?: ProtocolId
stepId?: ProtocolId
target: TargetAddress
title: string
/**
 * @maxItems 16
 */
criteria: string[]
/**
 * @maxItems 16
 */
referenceRefs: ArtifactRef[]
state: ("pending" | "revise" | "passed" | "blocked" | "waived")
/**
 * Observed correction cycles. Not a budget: nothing stops on this number. Bounded by the same 16 as `reviews` so the two cannot disagree.
 */
corrections: number
/**
 * @maxItems 128
 */
modelExecutionIds: ProtocolId[]
/**
 * @maxItems 16
 */
reviews: VisualReview[]
updatedAt: UtcTimestamp
scopeChangeReason?: string
}
export interface VisualReview1 {
reviewId: ProtocolId
runId: ProtocolId
previewRef?: ArtifactRef
captureExecutionId?: ProtocolId
readCallId?: string
observedAt: UtcTimestamp
observation: string
/**
 * @maxItems 16
 */
differences: string[]
decision: ("pass" | "revise" | "blocked")
visible: boolean
framed: boolean
/**
 * Set when this preview is byte-identical to an earlier review of the same obligation: the preceding change produced no observable effect.
 */
unchangedFrom?: string
/**
 * Set on a blocked review recorded without a preview because the current catalog observed no capture operation for the target. Such a review is a visual evidence acquisition blocker.
 */
acquisition?: "no_capture_operation"
nextAction?: string
/**
 * @maxItems 128
 */
modelExecutionIds: ProtocolId[]
}
export interface Run1 {
runId: ProtocolId
conversationId: ProtocolId
phase: RunPhase
outcome: (RunOutcome | null)
acceptedAt: UtcTimestamp
revision: Revision
eventCursor: number
frozenInput: RunIntent
/**
 * @maxItems 512
 */
workerTasks?: WorkerTaskSummary[]
/**
 * @minItems 0
 * @maxItems 128
 */
frozenInputRefs: ArtifactRef[]
/**
 * @minItems 0
 * @maxItems 1024
 */
executionSummaries: ExecutionSnapshot[]
/**
 * @minItems 0
 * @maxItems 1024
 */
artifactRefs: ArtifactRef[]
cancelSummary: CancelSummary
inputRequest?: InputRequest
error?: ApiError
selectedTarget?: TargetAddress
targetRecovery?: TargetRecovery
skillBundleHash?: ContentHash
/**
 * @maxItems 128
 */
deliverableRefs?: ArtifactRef[]
/**
 * @maxItems 16
 */
models?: {
provider: string
model: string
}[]
recovery?: WorkflowRecovery
taskPlan?: TaskPlan
/**
 * @maxItems 16
 */
taskActions?: TaskAction[]
/**
 * @maxItems 64
 */
executionNotices?: ExecutionNotice[]
/**
 * @maxItems 128
 */
workflowBlockers?: WorkflowBlocker[]
contextEconomy?: RunContextEconomy
cooperationEconomy?: RunCooperationEconomy
workerAcceptance?: WorkerRunAcceptance
continuationOfRunId?: ProtocolId3
chainId?: ProtocolId4
/**
 * True when part of the chain was inferred from runs admitted before explicit ancestry; those runs are not rewritten.
 */
ancestryInferred?: boolean
/**
 * First unresolved execution facts of earlier runs, frozen when this continuation started (bounded view; page the rest through getRunContinuationFacts). Informational; never blocks.
 *
 * @maxItems 64
 */
continuationFacts?: ContinuationFact[]
/**
 * Total unresolved facts frozen for this continuation; continuationFacts holds the first of them.
 */
continuationFactCount?: number
lineage?: RunLineage
transcriptBoundary?: RunTranscriptBoundary
experienceRecall?: ExperienceRecallEvidence
/**
 * @minItems 1
 * @maxItems 8
 */
blockers?: [RunBlocker, ...(RunBlocker)[]]
approvalResolution?: ApprovalResolution
/**
 * Specific last completion refusal, separate from the terminal completion_unverified error.
 */
completionRefusalCode?: string
/**
 * @minItems 0
 * @maxItems 128
 */
frozenDeviceFileRefs?: DeviceFileRef[]
deliveryPolicy?: {
profile: ("short" | "long")
admittedAt: string
deadlineAt: string
objectiveMs: (600000 | 1800000)
}
}
export interface RunIntent1 {
clientRequestId: ProtocolId
intent: string
boardId: ProtocolId
expectedBoardRevision: Revision
/**
 * @minItems 0
 * @maxItems 128
 */
inputArtifactRefs: ArtifactRef[]
/**
 * @minItems 0
 * @maxItems 128
 */
selectionRefs: SelectionRef[]
/**
 * @minItems 0
 * @maxItems 512
 */
annotations: Annotation[]
selectedTarget?: TargetAddress
preference?: ExecutionPreference
previousRunId?: ProtocolId
/**
 * @maxItems 32
 */
modelViews?: CanvasModelView[]
programArtifactRef?: ArtifactRef
workerConfig?: WorkerRunConfig
/**
 * @minItems 0
 * @maxItems 128
 */
inputResourceIds?: string[]
relationContext?: DesignRelationContext
approvalMode?: ApprovalMode
/**
 * @minItems 0
 * @maxItems 128
 */
inputDeviceFileRefs?: DeviceFileRef[]
deviceInputLeaseId?: ProtocolId
designVerification?: DesignVerificationRequest
designBasis?: DesignBasisSnapshot
executionContext?: AgentExecutionContext
deliveryProfile?: ("short" | "long")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SelectionRef".
 */
export interface SelectionRef {
artifactRef: ArtifactRef
pageId: ProtocolId
coordinateSpace: CoordinateSpace
region: Rect2D
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Rect2D".
 */
export interface Rect2D {
x: number
y: number
width: number
height: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Point2D".
 */
export interface Point2D {
x: number
y: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AnnotationObjectRef".
 */
export interface AnnotationObjectRef {
id: string
name?: string
layer?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelView".
 */
export interface CanvasModelView {
artifactRef: ArtifactRef
camera: {
position: CanvasCameraVector
target: CanvasCameraVector
up: CanvasCameraVector
fov: number
aspect?: number
near: number
far: number
}
meaning: "visual_reference"
region?: {
x: number
y: number
width: number
height: number
}
note?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerRunConfig".
 */
export interface WorkerRunConfig {
fastModel?: WorkerModelChoice
lockedModel?: WorkerModelChoice
/**
 * @maxItems 32
 */
allowedModels?: WorkerModelRef[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerModelRef".
 */
export interface WorkerModelRef {
provider: string
id: string
}
/**
 * Server-computed, frozen with the run: confirmed intent links incident to the input set or its one-hop neighbours, sorted by (source, target, relation), first 50.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationContext".
 */
export interface DesignRelationContext {
schemaVersion: "aimo/relation-context/v1"
/**
 * @maxItems 256
 */
inputResourceIds: string[]
/**
 * @maxItems 50
 */
links: DesignRelationContextLink[]
totalLinks: number
truncated: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationContextLink".
 */
export interface DesignRelationContextLink {
relationId: string
purpose: DesignIntentPurpose
note?: string
sketchAnnotationRef?: ArtifactRef
sourceVersion?: DesignResourceContentVersion
targetVersion?: DesignResourceContentVersion
stale: boolean
source: DesignRelationContextEndpoint
target: DesignRelationContextEndpoint
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationContextEndpoint".
 */
export interface DesignRelationContextEndpoint {
resourceId: string
kind: ("artifact" | "live_document" | "workflow" | "module" | "task" | "analysis" | "external" | "file")
title: string
version?: DesignResourceContentVersion
inInputSet: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceFileRef".
 */
export interface DeviceFileRef {
deviceId: ProtocolId
fileId: ProtocolId
version: number
contentHash: ContentHash
size: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignVerificationRequest".
 */
export interface DesignVerificationRequest {
mode: ("study" | "delivery")
directionId?: string
/**
 * @minItems 1
 */
criterionIds?: [string, ...(string)[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBasisSnapshot".
 */
export interface DesignBasisSnapshot {
scope: DesignBasisScope
criteria: DesignCriterion[]
coverage: ("complete" | "undefined" | "known-none" | "unavailable")
sourceRefs: {
path: string
digest: string
}[]
requirements?: DesignBasisRequirement[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBasisScope".
 */
export interface DesignBasisScope {
projectId: string
directionId?: string
sourceDigest: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCriterion".
 */
export interface DesignCriterion {
criterionId: string
requirementId: string
importance: ("required" | "advisory")
/**
 * @minItems 1
 */
targets: [DesignCriterionTarget, ...(DesignCriterionTarget)[]]
method: DesignCriterionMethod
definitionDigest: string
source: DesignSourceLocation
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCriterionTarget".
 */
export interface DesignCriterionTarget {
projectId: string
resourceId: string
version: string
anchorId?: string
bindingRevision?: string
liveDocument?: DesignLiveDocumentIdentity
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignLiveDocumentIdentity".
 */
export interface DesignLiveDocumentIdentity {
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: ("Rhino" | "Grasshopper")
documentId: Uuid
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignSourceLocation".
 */
export interface DesignSourceLocation {
path: string
line: number
title?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBasisRequirement".
 */
export interface DesignBasisRequirement {
requirementId: string
title: string
text: string
source: DesignSourceLocation
coverage: ("defined" | "undefined" | "known-none")
criterionIds: string[]
}
export interface AgentExecutionContext1 {
location: ("cloud" | "connector")
deviceId?: string
workspaceId?: string
grantRevision?: number
/**
 * @maxItems 128
 */
mcpServerIds?: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerTaskSummary".
 */
export interface WorkerTaskSummary {
taskId: ProtocolId
batchId: ProtocolId
purpose: string
requestedModel: WorkerModelChoice
resolvedModel: WorkerModelRef
observedModel?: WorkerModelRef
thinkingLevel?: ("off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max")
modelVerification: ("unverified" | "matched" | "mismatch")
state: ("queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out" | "interrupted")
dependency: ("required" | "advisory")
acceptance: ("pending" | "accepted" | "rejected" | "superseded")
revision: Revision
queuedAt: number
startedAt?: number
modelRequestStartedAt?: number
finishedAt?: number
usage: WorkerUsage
failureCode?: string
result?: {
text: string
/**
 * @maxItems 128
 */
artifactRefs?: ArtifactRef[]
structured?: unknown
validation?: CandidateValidation
/**
 * Retained output from a stopped or incomplete worker; never implies successful completion.
 */
partial?: boolean
}
/**
 * Bounded tail of the worker's streamed reasoning, text and tool arguments for display only; never delivered to the parent model.
 */
live?: {
thinking: string
output: string
activity: string
updatedAt: number
}
workPackageId?: ProtocolId
stepId?: ProtocolId
tier?: ("fast" | "strong")
routedBy?: ("operator_lock" | "user_single" | "gate" | "gate_fallback" | "parent" | "inherited" | "merge")
routing?: WorkerRoutingOutcome
/**
 * Package cached input share for observation only; null when no input was reported.
 */
cacheHitRatio?: (number | null)
/**
 * @maxItems 128
 */
conflicts?: WorkerConflictSummary[]
/**
 * @maxItems 64
 */
reroutes?: WorkerReroute[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerUsage".
 */
export interface WorkerUsage {
input: number
output: number
cacheRead: number
cacheWrite: number
cost: (number | null)
}
/**
 * Whether a worker candidate was compile-checked against the host's reference set. `not_run` is an honest refusal with a reason, never a verdict: a check that could not run leaves the candidate exactly as unverified as before the check existed.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CandidateValidation".
 */
export interface CandidateValidation {
validation: ("compiled" | "errors" | "not_run")
/**
 * @maxItems 64
 */
diagnostics: {
line: number
column: number
code: string
message: string
severity: ("error" | "warning")
}[]
reason?: string
references: {
[k: string]: string
}
/**
 * Host version the reference set was aligned with, or `unknown` when no target was selected. A mismatch is reported as not_run with both versions, never compiled.
 */
hostVersion: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerRoutingOutcome".
 */
export interface WorkerRoutingOutcome {
option: ("fast" | "strong")
fallback: boolean
reason?: ("gate_unavailable" | "gate_failed" | "timeout" | "invalid_option" | "low_confidence" | "port_fallback")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerConflictSummary".
 */
export interface WorkerConflictSummary {
targetRef: string
/**
 * @maxItems 32
 */
codes: string[]
stepId?: ProtocolId
reportedAt: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerReroute".
 */
export interface WorkerReroute {
at: string
from: WorkerModelRef
to: WorkerModelRef
reason: string
}
export interface ExecutionSnapshot1 {
executionId: ProtocolId
routerRunId?: Uuid
revision: Revision
dispatchState: ("pending" | "dispatch_intent" | "observed_running" | "terminal" | "suppressed")
cancelState: ("none" | "requested" | "acknowledged")
outcome: ("unknown" | "succeeded" | "failed" | "cancelled" | "timed_out" | "input_required")
resultCompleteness: ("pending" | "complete" | "incomplete")
targetObservation: TargetObservation
error?: ApiError
reportRef?: ArtifactRef
/**
 * @minItems 0
 * @maxItems 1024
 */
artifactRefs: ArtifactRef[]
workingSetRevision?: Revision
transferClosed?: TransferClosure
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetObservation".
 */
export interface TargetObservation {
state: ("available" | "busy" | "unknown")
observedAt: (UtcTimestamp | null)
}
/**
 * Records that an execution's host outcome is known but its result transfer could not be completed. Never implies the host work was undone.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TransferClosure".
 */
export interface TransferClosure {
closedAt: UtcTimestamp
traceId?: ProtocolId
errorCode: string
/**
 * Failed transfer attempts this service recorded. 0 means none were recorded — the execution predates the counter — which is not the same as "it was never retried".
 */
attempts: number
/**
 * @minItems 0
 * @maxItems 1024
 */
missingOutputs: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CancelSummary".
 */
export interface CancelSummary {
requested: boolean
modelStopped: boolean
/**
 * @minItems 0
 * @maxItems 1024
 */
executions: {
executionId: ProtocolId
cancelState: ("none" | "requested" | "acknowledged")
terminalConfirmed: boolean
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputRequest".
 */
export interface InputRequest {
inputRequestId: ProtocolId
runId: ProtocolId
inputRevision: Revision
/**
 * @minItems 1
 * @maxItems 16
 */
questions: [InputQuestion, ...(InputQuestion)[]]
createdAt: UtcTimestamp
expiresAt?: UtcTimestamp
status: ("open" | "answered" | "expired" | "cancelled" | "frozen")
/**
 * false: the run keeps running with the stated assumptions and a later answer is delivered to its next model turn. Missing means the run waits.
 */
blocking?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignHumanReviewBinding".
 */
export interface DesignHumanReviewBinding {
criterionId: string
definitionDigest: string
/**
 * @minItems 1
 */
targets: [DesignCriterionTarget, ...(DesignCriterionTarget)[]]
artifactRefs?: ArtifactRef[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetRecovery".
 */
export interface TargetRecovery {
status: ("awaiting_confirmation" | "rebound" | "history_only")
revision: Revision
reason: ("device_offline" | "target_not_ready" | "rhino_output_not_ready")
previousTarget: TargetAddress
previous: {
deviceName?: string
hostKind: ("Rhino" | "Grasshopper")
documentName?: string
filePath?: string
labelSource: ("canvas_identity" | "design_resource" | "address")
resourceId?: ProtocolId
}
/**
 * @maxItems 8
 */
candidates: TargetCandidate[]
candidatesTruncated: boolean
discoveryComplete: boolean
observedAt?: UtcTimestamp
detectedAt: UtcTimestamp
explainedAt?: UtcTimestamp
resolvedTarget?: TargetAddress
resolvedAt?: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetCandidate".
 */
export interface TargetCandidate {
target: TargetAddress
deviceName?: string
hostKind: ("Rhino" | "Grasshopper")
documentName?: string
filePath?: string
/**
 * same_path: the same device path as the original tracked document (aimo-document-lineage); never a judgement that the file is unchanged.
 */
match?: ("same_path" | "other")
resourceId?: ProtocolId
fileInfo?: DeviceFileInfo
/**
 * The tracked document's latest metadata version, for the user to compare.
 */
lastRecorded?: {
mtime: UtcTimestamp
size: number
source: ("aimo" | "manual" | "external")
runId?: ProtocolId
}
/**
 * The previous working copy last reported unsaved changes.
 */
lastSessionModified?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkflowRecovery".
 */
export interface WorkflowRecovery {
state: ("waiting" | "resuming" | "stopped")
cause: ("transport" | "unfinished" | "repair" | "target")
attempt: number
transportAttempts: number
retryAt?: UtcTimestamp
message: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskAction".
 */
export interface TaskAction {
actionId: ProtocolId
runId: ProtocolId
revision: Revision
kind: ("input" | "working_set")
status: ("open" | "resolved" | "expired" | "cancelled" | "frozen")
title: string
reason: string
/**
 * @minItems 1
 * @maxItems 16
 */
questions: [InputQuestion, ...(InputQuestion)[]]
/**
 * @maxItems 128
 */
artifactRefs: ArtifactRef[]
/**
 * @maxItems 128
 */
targets: TargetAddress[]
workingSetProposal?: WorkingSetProposal
/**
 * false for a non-blocking design question: the task keeps running with the assumed answer.
 */
blocking?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkingSetProposal".
 */
export interface WorkingSetProposal {
proposalId: ProtocolId
conversationId: ProtocolId
requestedBy: ProtocolId
source: ("user" | "model")
change: WorkingSetProposalRequest
status: ("pending" | "accepted" | "rejected")
createdAt: UtcTimestamp
decisionSource?: ScopeDecisionSource
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkingSetProposalRequest".
 */
export interface WorkingSetProposalRequest {
expectedRevision: Revision
routingMode: ("auto" | "fixed")
/**
 * @maxItems 128
 */
entries: WorkingSetEntry[]
reason: string
deliveryMode?: ("auto" | "gh_parametric" | "rhino_geometry")
}
export interface WorkingSetEntry2 {
entryId: ProtocolId
target?: TargetAddress
artifactRef?: ArtifactRef
role: ("reference" | "read" | "edit" | "output")
label: string
/**
 * Delivery provenance: implicit for target-selection bindings, explicit for accepted scope edits. Missing and historical user/legacy/host values are treated as explicit.
 */
provenance?: ("implicit" | "explicit" | "user" | "legacy" | "host")
outputTarget?: TargetAddress
}
/**
 * Live, non-blocking notice of a failed, unknown or unexpectedly effective execution. Absent effects mean the changes could not be observed, never that nothing changed.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionNotice".
 */
export interface ExecutionNotice {
executionId: ProtocolId
runId: ProtocolId
target: TargetAddress
kind: ("failed" | "unknown" | "unexpected_effects")
headline: string
effects?: EffectSummary
/**
 * @maxItems 1
 */
actions: ExecutionNoticeAction[]
/**
 * @maxItems 16
 */
actionResults?: ExecutionNoticeActionResult[]
revision: Revision
createdAt: UtcTimestamp
/**
 * Additive interface message code. Unknown codes retain the original text.
 */
messageCode?: string
/**
 * Facts for localized headlines; the original headline remains authoritative for readers without a mapping.
 */
headlineFacts?: {
subject: ("script" | "operation")
timedOut: boolean
changeState: ("unchanged" | "unobserved" | "unconfirmed" | "uncounted" | "observed")
documentName?: string
createdCount?: number
deletedCount?: number
modifiedCount?: number
remedy?: ("rolled_back" | "undo" | "check")
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "EffectSummary".
 */
export interface EffectSummary {
createdCount: number
deletedCount: number
/**
 * @minItems 0
 * @maxItems 256
 */
createdIds: Uuid[]
/**
 * @minItems 0
 * @maxItems 256
 */
deletedIds: Uuid[]
createdIdsTruncated: boolean
deletedIdsTruncated: boolean
/**
 * Existing objects modified in place (replace or attribute change) during an observed code run. Absent: the host did not observe modifications (snapshot effects or an older host).
 */
modifiedCount?: number
/**
 * @minItems 0
 * @maxItems 256
 */
modifiedIds?: Uuid[]
modifiedIdsTruncated?: boolean
/**
 * The host rolled the execution's document changes back in one step.
 */
rolledBack?: boolean
/**
 * A closed undo record exists that undoes this execution in one step.
 */
undoRecordComplete?: boolean
/**
 * Change kinds observed for the whole execution window (for example objects.add, objects.delete, objects.replace, objects.attributes).
 *
 * @minItems 0
 * @maxItems 16
 */
observedKinds?: string[]
/**
 * Change kinds that were not observed or whose observation failed. When any object kind is listed, countsReliable is false.
 *
 * @minItems 0
 * @maxItems 16
 */
unobservedKinds?: string[]
/**
 * True when every object change kind was observed for the whole window, so the counts are net facts. False: the counts are unreliable — not facts, not lower bounds and never proof of zero (net accounting pairs events, e.g. an add seen with its rollback delete missed reports one created object while the true net is zero). Absent: not an observed report.
 */
countsReliable?: boolean
/**
 * document_window: the target document's changes during the execution window, not execution provenance; concurrent user or plugin edits can be included. Phrase as 'during the execution the document gained/lost/changed N objects', never 'the script created N'. Absent: snapshot effects attributed by the operation boundary.
 */
attribution?: "document_window"
}
/**
 * A concrete optional action that is executable now. Offering it never pauses the run; not using it has no consequence. Automated undo is not offered until a host can prove undo-record identity.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionNoticeAction".
 */
export interface ExecutionNoticeAction {
action: "view_changes"
label: string
}
/**
 * A user action taken from a notice. It runs as a normal recorded execution and is delivered to the model before its next request.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionNoticeActionResult".
 */
export interface ExecutionNoticeActionResult {
action: "view_changes"
clientRequestId: ProtocolId
state: ("running" | "succeeded" | "failed" | "unknown")
/**
 * Whether the agent received this result: delivered before its next request, or undelivered because the run had already finished.
 */
modelDelivery?: ("pending" | "delivered" | "undelivered")
message: string
actionExecutionId?: ProtocolId
requestedAt: UtcTimestamp
completedAt?: UtcTimestamp
/**
 * Additive interface message code. Unknown codes retain the original text.
 */
messageCode?: string
/**
 * Verbatim host or refusal code, including an empty code when the message contains its separator.
 */
errorCode?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkflowBlocker".
 */
export interface WorkflowBlocker {
blockerId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
stepId?: ProtocolId
target?: TargetAddress
code: string
state: ("requires_repair" | "requires_reconciliation" | "requires_user" | "resolved")
repairedByExecutionId?: ProtocolId
message: string
}
/**
 * Per-run model token accounting. Observation only: it never changes prompts, tool results or continuation decisions.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunContextEconomy".
 */
export interface RunContextEconomy {
modelTurns: number
inputTokens: number
cacheReadTokens: number
outputTokens: number
cacheReadRatio: number
lowCacheTurns: number
lowCacheWarning: boolean
}
/**
 * How the parent spent its turns: batching density, decision/generation split and delegation overhead. Derived from the request-correlated trace; observation only, and it carries no prompt or payload text.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunCooperationEconomy".
 */
export interface RunCooperationEconomy {
toolBearingRequests: number
singleCallRequests: number
singleCallShare: number
/**
 * @maxItems 128
 */
batchableChains: {
name: string
turns: number
}[]
longestBatchableChain: number
batchableChainTurns: number
/**
 * @maxItems 128
 */
sequentialChains: {
name: string
turns: number
}[]
decisionModelMs: number
generationModelMs: number
finalTextModelMs: number
delegationModelMs: number
delegationOutputTokens: number
pollingTurns: number
directGenerationsWithoutReason: number
partial: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerRunAcceptance".
 */
export interface WorkerRunAcceptance {
/**
 * An operator model lock replaced the models the user narrowed this run to.
 */
narrowingOverridden: boolean
/**
 * @maxItems 64
 */
models: WorkerModelRef[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ContinuationFact".
 */
export interface ContinuationFact {
executionId: ProtocolId
originRunId: ProtocolId
state: ("requires_repair" | "requires_reconciliation" | "requires_user")
outcome: ("unknown" | "succeeded" | "failed" | "cancelled" | "timed_out" | "input_required")
code: string
}
export interface RunLineage1 {
sourceRunId: ProtocolId
sourceConversationId: ProtocolId
mode: ("continue" | "fork")
boundaryEntryId: (ProtocolId | null)
}
/**
 * Pi transcript entries delimiting one run. Server-produced and read-only.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunTranscriptBoundary".
 */
export interface RunTranscriptBoundary {
startEntryId: ProtocolId
attempts: number
lastCompleteTurnEntryId?: ProtocolId
endEntryId?: ProtocolId
}
/**
 * Which library entries a run recalled into its context: identity, revision, library and the bytes each took of the fixed budget.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceRecallEvidence".
 */
export interface ExperienceRecallEvidence {
at: UtcTimestamp
budgetBytes: number
bytes: number
queryDigest: string
/**
 * @maxItems 8
 */
entries: {
entryId: ProtocolId
revision: number
libraryId: ProtocolId
evidenceLevel: ("verified" | "observed")
bytes: number
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunBlocker".
 */
export interface RunBlocker {
blockedBy: ("host" | "capability" | "quota" | "auth")
code: string
message: string
next: CompletionNextAction
retryAt?: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompletionNextAction".
 */
export interface CompletionNextAction {
tool?: string
hint: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ApprovalResolution".
 */
export interface ApprovalResolution {
source: ("intent" | "project" | "default")
projectSettingsRevision?: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationWorkingSet".
 */
export interface ConversationWorkingSet {
conversationId: ProtocolId
revision: Revision
routingMode: ("auto" | "fixed")
/**
 * @maxItems 128
 */
entries: WorkingSetEntry[]
updatedAt: UtcTimestamp
deliveryMode?: ("auto" | "gh_parametric" | "rhino_geometry")
decisionSource?: ScopeDecisionSource
}
/**
 * The source conversation, run and transcript entry a forked conversation was copied from.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationForkOrigin".
 */
export interface ConversationForkOrigin {
sourceConversationId: ProtocolId
sourceRunId: ProtocolId
boundaryEntryId: ProtocolId
createdAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Principal".
 */
export interface Principal {
principalId: ProtocolId
accountName: string
displayName: string
/**
 * @minItems 0
 * @maxItems 1024
 */
projectIds: ProtocolId[]
/**
 * @minItems 0
 * @maxItems 16
 */
permissions: ("project.read" | "project.write" | "device.manage")[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AuthSession".
 */
export interface AuthSession {
principal: Principal
expiresAt: UtcTimestamp
csrfToken: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LoginRequest".
 */
export interface LoginRequest {
accountName: string
credential: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Project".
 */
export interface Project {
projectId: ProtocolId
name: string
defaultBoardId: ProtocolId
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
previewArtifactRef?: ArtifactRef
settings?: ProjectSettings
extensionProfile?: ExtensionProfile
defaultRuntime?: ConversationRuntime1
/**
 * Whether the authenticated project member may administer runtime defaults.
 */
canManageRuntime?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectSettings".
 */
export interface ProjectSettings {
approvalMode: ApprovalMode
revision: Revision
/**
 * Explicit opt-in to OpenSpec skills for this project.
 */
formalSpecs?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExtensionProfile".
 */
export interface ExtensionProfile {
revision: Revision
extensions: ExtensionNames
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CreateProjectRequest".
 */
export interface CreateProjectRequest {
name: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectList".
 */
export interface ProjectList {
/**
 * @minItems 0
 * @maxItems 1024
 */
projects: Project[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "BoardCard".
 */
export interface BoardCard {
cardId: ProtocolId
artifactRef: ArtifactRef
pageId: ProtocolId
position: Point2D
width: number
height: number
rotation: number
label?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Board".
 */
export interface Board {
boardId: ProtocolId
projectId: ProtocolId
name: string
revision: Revision
/**
 * @minItems 0
 * @maxItems 2048
 */
cards: BoardCard[]
/**
 * @minItems 0
 * @maxItems 4096
 */
annotations: Annotation[]
updatedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CreateBoardRequest".
 */
export interface CreateBoardRequest {
name: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "BoardPatch".
 */
export interface BoardPatch {
expectedRevision: Revision
/**
 * @minItems 1
 * @maxItems 256
 */
operations: [BoardOperation, ...(BoardOperation)[]]
}
export interface TargetRecoveryRequest1 {
action: ("select" | "refresh" | "history_only")
expectedRevision: Revision
target?: TargetAddress
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeEnqueueRequest".
 */
export interface KnowledgeEnqueueRequest {
clientRequestId: ProtocolId
sourceRef: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeSearchRequest".
 */
export interface KnowledgeSearchRequest {
query: string
topK?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeJob".
 */
export interface KnowledgeJob {
jobId: ProtocolId
projectId: ProtocolId
sourceRef: ArtifactRef
generation: string
profile: string
state: ("queued" | "running" | "indexed" | "failed" | "cancelled")
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
chunks?: number
errorCode?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeSource".
 */
export interface KnowledgeSource {
sourceId: ProtocolId
projectId: ProtocolId
sourceRef: ArtifactRef
generation: string
profile: string
title: string
generated: boolean
deleted: boolean
indexedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeList".
 */
export interface KnowledgeList {
enabled: boolean
/**
 * @maxItems 512
 */
sources: KnowledgeSource[]
/**
 * @maxItems 512
 */
jobs: KnowledgeJob[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeSearchResult".
 */
export interface KnowledgeSearchResult {
status: ("found" | "empty")
/**
 * @maxItems 20
 */
results: KnowledgeHit[]
}
export interface KnowledgeHit {
sourceRef: ArtifactRef
sourceId: ProtocolId
generation: string
content: string
score: number
chunkId: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "KnowledgeToolRequest".
 */
export interface KnowledgeToolRequest {
action: ("search" | "read" | "enqueue" | "status")
query?: string
topK?: number
sourceRef?: ArtifactRef
sourceId?: ProtocolId
generation?: string
clauseId?: string
jobId?: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerModelCatalog".
 */
export interface WorkerModelCatalog {
enabled: boolean
/**
 * @maxItems 64
 */
models: WorkerModelRef[]
defaultModel?: WorkerModelChoice
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerTaskInput".
 */
export interface WorkerTaskInput {
instruction: string
purpose?: string
preset?: string
model?: WorkerModelChoice
thinkingLevel?: ("off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max")
/**
 * @maxItems 32
 */
inputRefs: ArtifactRef[]
/**
 * @maxItems 32
 */
skillHints?: string[]
/**
 * @maxItems 32
 */
toolHints?: string[]
stepId?: ProtocolId
planGeneration?: string
dependency?: ("required" | "advisory")
resultSchema?: {
[k: string]: unknown
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerDelegateRequest".
 */
export interface WorkerDelegateRequest {
/**
 * @minItems 1
 * @maxItems 8
 */
tasks: [WorkerTaskInput, ...(WorkerTaskInput)[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerResultRequest".
 */
export interface WorkerResultRequest {
/**
 * @maxItems 128
 */
taskIds?: ProtocolId[]
cursor?: number
wait?: ("any" | "all" | "none")
timeoutMs?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerControlRequest".
 */
export interface WorkerControlRequest {
action: ("cancel" | "steer" | "accept" | "reject" | "abandon")
/**
 * @minItems 1
 * @maxItems 128
 */
taskIds: [ProtocolId, ...(ProtocolId)[]]
message?: string
expectedRevision?: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkerTaskList".
 */
export interface WorkerTaskList {
/**
 * @maxItems 512
 */
tasks: WorkerTaskSummary[]
nextCursor: number
/**
 * @maxItems 512
 */
pending: ProtocolId[]
}
export interface RunReceipt1 {
runId: ProtocolId
conversationId: ProtocolId
phase: RunPhase
outcome: (RunOutcome | null)
acceptedAt: UtcTimestamp
revision: Revision
eventCursor: number
lineage?: RunLineage
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskActionDecision".
 */
export interface TaskActionDecision {
expectedRevision: Revision
clientRequestId: ProtocolId
/**
 * @minItems 1
 * @maxItems 16
 */
answers: [InputAnswer, ...(InputAnswer)[]]
}
/**
 * A sketch drawn over an image as part of an answer. The sketch is a project image; sourceArtifactRef is the image it was drawn over.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputAnswerMark".
 */
export interface InputAnswerMark {
artifactRef: ArtifactRef
sourceArtifactRef?: ArtifactRef
/**
 * Normalized bounds of the marks within the source image (0..1, origin top-left).
 */
region?: {
x: number
y: number
width: number
height: number
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionNoticeActionRequest".
 */
export interface ExecutionNoticeActionRequest {
action: "view_changes"
clientRequestId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ReconcileRunRequest".
 */
export interface ReconcileRunRequest {
clientRequestId: ProtocolId
expectedRunRevision: Revision
executionId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputResponseRequest".
 */
export interface InputResponseRequest {
inputRequestId: ProtocolId
inputRevision: Revision
/**
 * @minItems 1
 * @maxItems 16
 */
answers: [InputAnswer, ...(InputAnswer)[]]
clientRequestId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CancelRequest".
 */
export interface CancelRequest {
clientRequestId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ResumeRequest".
 */
export interface ResumeRequest {
resumeRequestId: ProtocolId
expectedRunRevision: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CloseTrackingRequest".
 */
export interface CloseTrackingRequest {
clientRequestId: ProtocolId
expectedRunRevision: Revision
acknowledgeUnresolved: true
reason: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CloseTransferRequest".
 */
export interface CloseTransferRequest {
clientRequestId: ProtocolId
expectedRunRevision: Revision
executionId: ProtocolId
acknowledgeMissingOutputs: true
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationSummary".
 */
export interface ConversationSummary {
conversationId: ProtocolId
projectId: ProtocolId
title: string
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
forkedFrom?: ConversationForkOrigin
runtime?: ConversationRuntime1
frozen?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationList".
 */
export interface ConversationList {
/**
 * @minItems 0
 * @maxItems 1024
 */
conversations: ConversationSummary[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CreateConversationRequest".
 */
export interface CreateConversationRequest {
title: string
selectedTarget?: TargetAddress
runtime?: ConversationRuntime1
}
export interface Artifact1 {
artifactId: ProtocolId
version: number
projectId: ProtocolId
name: string
origin: ("uploaded" | "generated")
mediaType: string
kind: ("image" | "pdf" | "drawing2d" | "model" | "code" | "json" | "file")
size: number
contentHash: ContentHash
availability: ("uploading" | "available" | "failed" | "missing")
/**
 * @minItems 0
 * @maxItems 256
 */
previewRefs: ArtifactRef[]
sourceRunId?: ProtocolId
sourceExecutionId?: ProtocolId
uploadedBy?: ProtocolId
/**
 * @minItems 0
 * @maxItems 128
 */
parentRefs: ArtifactRef[]
createdAt: UtcTimestamp
/**
 * Server-projected use, independent of file format. Missing generated classification is intermediate.
 */
presentation?: ("reference" | "intermediate" | "evidence" | "deliverable")
source?: "host_capture"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ArtifactList".
 */
export interface ArtifactList {
/**
 * @minItems 0
 * @maxItems 1024
 */
artifacts: Artifact[]
}
export interface UploadRequest1 {
name: string
mediaType: string
size: number
purpose: ("reference" | "execution_input" | "execution_output" | "preview" | "code")
kind: ("image" | "pdf" | "drawing2d" | "model" | "code" | "json" | "file")
sourceRunId?: ProtocolId
sourceExecutionId?: ProtocolId
/**
 * @minItems 0
 * @maxItems 128
 */
parentRefs: ArtifactRef[]
clientRequestId?: ProtocolId
expectedContentHash?: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadTicket".
 */
export interface UploadTicket {
uploadId: ProtocolId
maxBytes: number
expiresAt: UtcTimestamp
uploadUrl: string
uploadToken: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadContentReceipt".
 */
export interface UploadContentReceipt {
uploadId: ProtocolId
receivedBytes: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadCompleteRequest".
 */
export interface UploadCompleteRequest {
contentHash: ContentHash
size: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "UploadCompleteResponse".
 */
export interface UploadCompleteResponse {
artifactRef: ArtifactRef
artifact: Artifact
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DownloadTicketRequest".
 */
export interface DownloadTicketRequest {
version: number
purpose: ("preview" | "download" | "execution_input")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DownloadTicket".
 */
export interface DownloadTicket {
artifactRef: ArtifactRef
downloadUrl: string
expiresAt: UtcTimestamp
contentHash: ContentHash
size: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Device".
 */
export interface Device {
deviceId: ProtocolId
displayName: string
connectionState: ("online" | "offline" | "revoked" | "incompatible")
connectorVersion: string
observedAt: (UtcTimestamp | null)
connectionEpoch?: ProtocolId
ownerPrincipalId: (ProtocolId | null)
/**
 * Projected only while the device is online: its current Connector advertised supportsDevicePathInput, so it can open a saved device-path file resource.
 */
supportsDevicePathInput?: boolean
/**
 * Past-deadline unknown executions still occupying device capacity while their results are reconciled.
 */
unknownCapacity?: number
unknownSince?: UtcTimestamp1
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceList".
 */
export interface DeviceList {
/**
 * @minItems 0
 * @maxItems 1024
 */
devices: Device[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DiscoveredTarget".
 */
export interface DiscoveredTarget {
target: TargetAddress
observation: TargetObservation
availability: ("Ready" | "Unknown" | "NotAdvertised")
displayName: string
filePath?: DeviceFilePath
/**
 * Host-reported unsaved changes of this document; absent means the host does not say, never "no unsaved changes".
 */
modified?: boolean
fileInfo?: DeviceFileInfo
}
/**
 * Server projection for a device file resource: the one current state of its tracked document. Metadata changes never change the state; whether the file changed is left to the user.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignDocumentStatus".
 */
export interface DesignDocumentStatus {
state: ("offline" | "reattach_ready" | "closed" | "modified" | "synced" | "untracked" | "unknown")
/**
 * The previous working copy last reported unsaved changes before it disappeared.
 */
lastSessionModified?: boolean
lastLiveDocument?: DesignLiveDocumentIdentity1
}
/**
 * The previous working copy, present while the document has no current one, so a closed or reopened document still resolves to the tasks that targeted it.
 */
export interface DesignLiveDocumentIdentity1 {
deviceId: ProtocolId
hostInstanceId: Uuid
targetKind: ("Rhino" | "Grasshopper")
documentId: Uuid
}
/**
 * One metadata observation of a tracked document path. Never holds file contents or content hashes.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignDocumentVersion".
 */
export interface DesignDocumentVersion {
seq: number
observedAt: UtcTimestamp
size: number
mtime: UtcTimestamp
source: ("aimo" | "manual" | "external")
runId?: ProtocolId
executionId?: ProtocolId
/**
 * First record of a path that was already tracked before versions existed.
 */
first?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignDocumentVersionPage".
 */
export interface DesignDocumentVersionPage {
resourceId: ProtocolId
/**
 * @maxItems 50
 */
versions: DesignDocumentVersion[]
nextCursor?: string
/**
 * Older versions folded into a count beyond the retention limit.
 */
omitted?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TargetList".
 */
export interface TargetList {
deviceId: ProtocolId
observedAt: (UtcTimestamp | null)
completeness: ("complete" | "partial" | "unknown")
/**
 * @minItems 0
 * @maxItems 2048
 */
targets: DiscoveredTarget[]
/**
 * @maxItems 2048
 */
relationships?: DocumentRelationship[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DocumentRelationship".
 */
export interface DocumentRelationship {
hostInstanceId: Uuid
rhinoDocumentId: Uuid
ghDocumentId: Uuid
source: ("native" | "creation" | "runtime")
observedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "OperationCapability".
 */
export interface OperationCapability {
name: string
version: string
source: ("router" | "host")
targetKind: ("Rhino" | "Grasshopper" | "Any")
scope: ("Host" | "RhinoDocument" | "GhDocument" | "GhComponent")
parameterSchema: JsonObject
resultSchema?: JsonObject
/**
 * @minItems 0
 * @maxItems 64
 */
fileParameterPointers: string[]
description: string
mutability?: ("read_only" | "mutating" | "unknown")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapabilityCatalog".
 */
export interface CapabilityCatalog {
/**
 * @maxItems 64
 */
runtimeEnvironments?: HostRuntimeObservation[]
deviceId: ProtocolId
catalogHash: ContentHash
observedAt: (UtcTimestamp | null)
completeness: ("complete" | "partial" | "unknown")
routerStatus: ("Ready" | "Unknown" | "NotAdvertised")
hostStatus: ("Ready" | "Unknown" | "NotAdvertised")
/**
 * @minItems 0
 * @maxItems 4096
 */
operations: OperationCapability[]
/**
 * @minItems 0
 * @maxItems 3
 */
codeLanes: ("CSharpCode" | "GhCode" | "CSharpCodePackage")[]
supportsHostContinuation: false
executableProfile?: CapabilityProfileSemantics
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "HostRuntimeObservation".
 */
export interface HostRuntimeObservation {
hostInstanceId: Uuid
observedAt: UtcTimestamp
runtime: string
runtimeVersion: string
complete: boolean
/**
 * @maxItems 2048
 */
assemblies: {
name: string
version: string
moduleVersionId?: Uuid
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapabilityProfileSemantics".
 */
export interface CapabilityProfileSemantics {
schemaVersion: "aimo/capability-profile/v1"
targetKind: ("router" | "Rhino" | "Grasshopper")
host: {
product?: string
productVersion?: string
runtime?: string
runtimeVersion?: string
}
/**
 * @maxItems 2048
 */
plugins: {
name: string
version: string
moduleVersionId?: Uuid
}[]
/**
 * @maxItems 64
 */
lanes: {
name: string
catalogHash: string
}[]
connector: {
build: string
connectorPolicyVersion: string
/**
 * @maxItems 64
 */
transportCapabilities: string[]
}
router: {
protocol?: number
version?: string
/**
 * @maxItems 64
 */
features?: string[]
}
policies: {
fileBinding: {
id: string
ruleDigest: ContentHash
}
managedOutput: {
id: string
ruleDigest: ContentHash
}
documentSave: {
id: string
ruleDigest: ContentHash
}
}
normalizerVersion: 1
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "PairingRequest".
 */
export interface PairingRequest {
displayName: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "PairingTicket".
 */
export interface PairingTicket {
pairingId: ProtocolId
pairingCode: string
expiresAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorPairRequest".
 */
export interface ConnectorPairRequest {
pairingId: ProtocolId
pairingCode: string
deviceIdentity: string
connectorVersion: string
connectorInstanceId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorCredentials".
 */
export interface ConnectorCredentials {
deviceId: ProtocolId
deviceCredential: string
channelUrl: string
protocolVersion: "aimo/v1"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "OperationCall".
 */
export interface OperationCall {
kind: "operation"
name: string
version: string
parameters: JsonObject
expectedGeneration?: Revision
/**
 * Envelope option, not an operation parameter: whether an operation that consumes input objects (boolean_*, extrude_curve, loft, offset_curve, pipe, project_curve, split_curve, sweep1) keeps them. Omitted = keep (true). Operations that consume nothing ignore it.
 */
keepInputs?: boolean
description?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CodeCall".
 */
export interface CodeCall {
kind: "code"
lane: ("CSharpCode" | "GhCode")
codeArtifactRef: ArtifactRef
expectedGeneration?: Revision
description?: string
/**
 * CSharpCode single runs only: the non-entry source files of a multi-file C# code package, each compiled as its own syntax tree by a Router advertising CSharpCodePackage. Paths follow AiMo.Common CodePackageSourceFile.Validate (portable relative .cs, no empty/dot segments, unique case-insensitively, validated again by the Connector and Router).
 *
 * @minItems 1
 * @maxItems 255
 */
supportFiles?: [{
path: string
artifactRef: ArtifactRef
}, ...({
path: string
artifactRef: ArtifactRef
})[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SequenceCall".
 */
export interface SequenceCall {
kind: "sequence"
/**
 * @minItems 1
 * @maxItems 64
 */
steps: [(OperationCall | CodeCall), ...((OperationCall | CodeCall))[]]
onFailure: ("Abort" | "Continue")
}
export interface ComposeCall1 {
kind: "compose"
action: ("ComponentScaffold" | "ComponentApply")
spec: ComposerComponentSpec
langInCN?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ComposerComponentSpec".
 */
export interface ComposerComponentSpec {
displayLabel: string
summary: string
/**
 * @maxItems 128
 */
using?: string[]
/**
 * @maxItems 256
 */
inputs?: ComposerPortSpec[]
/**
 * @maxItems 256
 */
outputs?: ComposerPortSpec[]
/**
 * @maxItems 2048
 */
body?: string[]
/**
 * @maxItems 1024
 */
wires?: ComposerWireSpec[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ComposerPortSpec".
 */
export interface ComposerPortSpec {
name: string
type: string
access?: ("Item" | "List" | "Tree")
description?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ComposerWireSpec".
 */
export interface ComposerWireSpec {
sourceInstanceId: string
sourceOutput: string
targetInstanceId: string
targetInput: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputBinding".
 */
export interface InputBinding {
artifactRef: ArtifactRef
slot: ({
kind: "parameter"
pointer: string
stepIndex?: number
} | {
kind: "code"
stepIndex?: number
})
}
export interface ExecutionSubmit1 {
executionId: ProtocolId
runId: ProtocolId
conversationId: ProtocolId
agentId: ProtocolId
requestDigest: ContentHash
deadlineUtc: UtcTimestamp
target: TargetAddress
operationOrCode: OperationOrCode
/**
 * @minItems 0
 * @maxItems 128
 */
inputBindings: InputBinding[]
projectId: ProtocolId
managedOutput?: ManagedOutput
/**
 * Saved device paths bound into declared file parameters. The Connector accepts only paths its own host discovery reported as saved documents and only when it advertised supportsDevicePathInput.
 *
 * @maxItems 8
 */
deviceFileInputs?: {
slot: {
kind: "parameter"
pointer: string
stepIndex?: number
}
path: DeviceFilePath
}[]
/**
 * Verified files staged through a negotiated same-machine local transfer. This is distinct from cloud artifacts and observed host document paths.
 *
 * @maxItems 8
 */
deviceFileBindings?: DeviceFileBinding[]
}
export interface ManagedOutput {
name: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceFileBinding".
 */
export interface DeviceFileBinding {
slot: {
kind: "parameter"
pointer: string
stepIndex?: number
}
fileRef: DeviceFileRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionIdentity".
 */
export interface ExecutionIdentity {
executionId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionReceived".
 */
export interface ExecutionReceived {
executionId: ProtocolId
requestDigest: ContentHash
revision: Revision
receivedAt: UtcTimestamp
dispatchState: ("pending" | "dispatch_intent" | "observed_running" | "terminal" | "suppressed")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompilationSummary".
 */
export interface CompilationSummary {
phase: ("None" | "Parsing" | "Compiling" | "Succeeded" | "Failed")
succeeded: boolean
/**
 * @minItems 0
 * @maxItems 128
 */
diagnostics: string[]
}
export interface ReportSummary1 {
success: boolean
status: ("succeeded" | "failed" | "cancelled" | "timed_out" | "input_required")
code: string
summary: string
compilation: CompilationSummary
effects: (EffectSummary | null)
target: (TargetAddress | null)
/**
 * @minItems 0
 * @maxItems 128
 */
warnings: string[]
/**
 * Present when the result carries a captured preview image. The worst classification across the captures: invalid_blank (background only; never passes a visual review), unknown (not classified, for example an older host; the image must still be read) or valid (nonblank; says nothing about framing or design quality).
 */
captureValidity?: ("valid" | "invalid_blank" | "unknown")
/**
 * Version of the host blankness detector that produced captureValidity.
 */
captureDetectorVersion?: string
dataArtifactRef?: ArtifactRef
failedStepIndex?: number
/**
 * Device path of a native model output the Connector wrote and kept local; native models are never uploaded.
 */
localOutputPath?: string
}
export interface ExecutionResult1 {
/**
 * Hashes of the saved device files this execution read, only to a Cloud that advertised acceptsDeviceFileReads.
 *
 * @maxItems 8
 */
deviceFileReads?: DeviceFileRead[]
snapshot: ExecutionSnapshot
report: (ReportSummary | null)
sourceEvidence: ("not_dispatched" | "router_response" | "router_query" | "unresolved")
}
/**
 * Bytes of one saved device file that an execution actually read (design-workflow 8.6). The Connector hashes the exact file it binds into the declared file parameter before dispatch and reports it only when the file is unchanged after the host used it; the Cloud accepts it only for a device file input of the same execution.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceFileRead".
 */
export interface DeviceFileRead {
slot: {
kind: "parameter"
pointer: string
stepIndex?: number
}
path: DeviceFilePath
version: DesignFileVersion
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignFileVersion".
 */
export interface DesignFileVersion {
size: number
mtime: UtcTimestamp
sha256: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionCancelAck".
 */
export interface ExecutionCancelAck {
executionId: ProtocolId
cancelState: ("requested" | "acknowledged")
disposition: ("accepted" | "not_found" | "already_terminal" | "suppressed")
revision: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ResultStored".
 */
export interface ResultStored {
executionId: ProtocolId
revision: Revision
storedAt: UtcTimestamp
transferClosed?: TransferClosure
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DiscoveryRequest".
 */
export interface DiscoveryRequest {
includeTargets: boolean
includeCapabilities: boolean
target?: TargetAddress
observeCapabilityProfiles?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DiscoveryResult".
 */
export interface DiscoveryResult {
targets: TargetList
capabilities: CapabilityCatalog
/**
 * @maxItems 64
 */
capabilityProfiles?: CapabilityProfileEvidence[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapabilityProfileEvidence".
 */
export interface CapabilityProfileEvidence {
profile: CapabilityProfileSemantics
hostInstanceId?: Uuid
processId?: number
processStartUtc?: UtcTimestamp
connectionEpoch?: ProtocolId
requestId?: ProtocolId
observedAt: UtcTimestamp
complete: boolean
runtimeObservation?: HostRuntimeObservation
/**
 * @maxItems 64
 */
catalogLaneFingerprints?: {
name: string
catalogHash: string
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "Heartbeat".
 */
export interface Heartbeat {
observedAt: UtcTimestamp
unsettledExecutions: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorError".
 */
export interface ConnectorError {
error: ApiError
executionId?: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorCapabilities".
 */
export interface ConnectorCapabilities {
maxConcurrentExecutions: number
supportsArtifacts: boolean
supportsCancel: boolean
supportsHostContinuation: false
supportsRhinoTargetBinding?: boolean
supportsTransferClosure?: boolean
supportsDevicePathInput?: boolean
supportsLocalFileTransfer?: boolean
/**
 * Can resolve previously registered immutable device files, independently of whether the local transfer listener accepts new grants.
 */
supportsDeviceFileInput?: boolean
supportsHostCapture?: boolean
supportsLocalAgent?: boolean
supportsProjectFolderAuthorization?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorHello".
 */
export interface ConnectorHello {
schemaVersion: "aimo/handshake/v1"
kind: "hello"
deviceId: ProtocolId
connectorVersion: string
/**
 * @minItems 1
 * @maxItems 16
 */
supportedVersions: [string, ...(string)[]]
capabilities: ConnectorCapabilities
/**
 * @minItems 0
 * @maxItems 1024
 */
unsettledExecutions: ExecutionSnapshot[]
connectorInstanceId: ProtocolId
localTransfer?: LocalTransferDescriptor
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferDescriptor".
 */
export interface LocalTransferDescriptor {
deviceId: ProtocolId
connectorInstanceId: ProtocolId
endpointUrl: string
maxBytes: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConnectorWelcome".
 */
export interface ConnectorWelcome {
schemaVersion: "aimo/handshake/v1"
kind: "welcome"
deviceId: ProtocolId
protocolVersion: "aimo/v1"
connectionEpoch: ProtocolId
heartbeatIntervalMs: number
maxMessageBytes: number
serverTime: UtcTimestamp
/**
 * @maxItems 1024
 */
transferClosures?: ResultStored[]
/**
 * The Cloud accepts ExecutionResult.deviceFileReads; absent means connectors omit it.
 */
acceptsDeviceFileReads?: true
/**
 * This Cloud accepts DiscoveredTarget.modified and DiscoveredTarget.fileInfo (aimo-document-lineage). A Connector sends them only after this flag; older Clouds reject unknown discovery fields.
 */
acceptsDocumentLineage?: true
/**
 * Highest connector error-diagnostic version this Cloud accepts in ErrorDetails; absent means none, and connectors omit stage, cause, dispatched and summary.
 */
connectorDiagnostics?: number
/**
 * Absent means the connector queues captures without sending capture.push.
 */
acceptsHostCaptures?: true
acceptsLocalAgent?: true
acceptsProjectFolderAuthorization?: true
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DiscoveryRequestEnvelope".
 */
export interface DiscoveryRequestEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "discovery.request"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: DiscoveryRequest
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DiscoveryResultEnvelope".
 */
export interface DiscoveryResultEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "discovery.result"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: DiscoveryResult
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionSubmitEnvelope".
 */
export interface ExecutionSubmitEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.submit"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionSubmit
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionReceivedEnvelope".
 */
export interface ExecutionReceivedEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.received"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionReceived
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionQueryEnvelope".
 */
export interface ExecutionQueryEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.query"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionIdentity
}
export interface ExecutionSnapshotEnvelope1 {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.snapshot"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionSnapshot
/**
 * Query receipt only: observation of whether the original host dispatch is active; never changes its outcome.
 */
originalActivity?: ("running" | "not_running" | "unknown")
/**
 * Query-only evidence: the original observed host process is gone or replaced. Its execution result stays unknown.
 */
originalActivityReason?: "host_process_replaced"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionResultEnvelope".
 */
export interface ExecutionResultEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.result"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionResult
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionCancelEnvelope".
 */
export interface ExecutionCancelEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.cancel"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionIdentity
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionCancelAckEnvelope".
 */
export interface ExecutionCancelAckEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "execution.cancelAck"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ExecutionCancelAck
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ResultStoredEnvelope".
 */
export interface ResultStoredEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "result.stored"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ResultStored
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "HeartbeatEnvelope".
 */
export interface HeartbeatEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "heartbeat"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: Heartbeat
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ErrorEnvelope".
 */
export interface ErrorEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "error"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: ConnectorError
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferInstallEnvelope".
 */
export interface LocalTransferInstallEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.transfer.install"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalTransferGrant
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferGrant".
 */
export interface LocalTransferGrant {
transferId: ProtocolId
principalId: ProtocolId
projectId: ProtocolId
deviceId: ProtocolId
connectorInstanceId: ProtocolId
origin: string
name: string
mediaType: string
size: number
contentHash: ContentHash
expiresAt: UtcTimestamp
challengeKey: string
challengeNonce: string
uploadToken: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferAuthorizeEnvelope".
 */
export interface LocalTransferAuthorizeEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.transfer.authorize"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalTransferReady
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferReady".
 */
export interface LocalTransferReady {
transferId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferRevokeEnvelope".
 */
export interface LocalTransferRevokeEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.transfer.revoke"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalTransferReady
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferReadyEnvelope".
 */
export interface LocalTransferReadyEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.transfer.ready"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalTransferReady
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalFilesPinEnvelope".
 */
export interface LocalFilesPinEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.files.pin"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalFilesPin
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalFilesPin".
 */
export interface LocalFilesPin {
leaseId: ProtocolId
principalId: ProtocolId
projectId: ProtocolId
deviceId: ProtocolId
/**
 * @minItems 1
 * @maxItems 128
 */
fileRefs: [DeviceFileRef, ...(DeviceFileRef)[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalFilesPinnedEnvelope".
 */
export interface LocalFilesPinnedEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.files.pinned"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalFilesLeaseIdentity
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalFilesLeaseIdentity".
 */
export interface LocalFilesLeaseIdentity {
leaseId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalFilesReleaseEnvelope".
 */
export interface LocalFilesReleaseEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.files.release"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalFilesLeaseIdentity
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapturePushEnvelope".
 */
export interface CapturePushEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "capture.push"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: CapturePush
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapturePush".
 */
export interface CapturePush {
captureId: Uuid
record: ViewCaptureRecord
image?: {
sha256: ContentHash
size: number
pngBase64?: string
uploadId?: ProtocolId
}
}
/**
 * Versioned host viewport, camera and selection capture; imageRef is absent for selection-only captures.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ViewCaptureRecord".
 */
export interface ViewCaptureRecord {
schemaVersion: ("aimo/view-capture/v1" | "aimo/view-capture/v2")
document: DesignLiveDocumentIdentity
imageRef?: ArtifactRef
viewportId: Uuid
viewportName: string
displayMode: {
id?: Uuid
name: string
}
projection: ("Parallel" | "Perspective" | "TwoPointPerspective")
camera: {
location: {
x: number
y: number
z: number
}
target: {
x: number
y: number
z: number
}
up: {
x: number
y: number
z: number
}
lensLengthMillimeters?: number
}
size: {
width: number
height: number
}
selection: {
/**
 * @maxItems 1000
 */
objects: {
id: Uuid
type: string
layer: string
name: string
bbox?: {
min: {
x: number
y: number
z: number
}
max: {
x: number
y: number
z: number
}
}
screenBox?: {
x: number
y: number
w: number
h: number
}
tags?: IfcTags
}[]
total: number
truncated: boolean
subObjects?: number
grips?: number
}
labelled: number
capturedAt: UtcTimestamp
host?: {
product: string
productVersion: string
adapterVersion: string
}
units?: {
model: string
}
view?: {
kind: ("model" | "page")
namedView?: string
pageName?: string
}
captureId?: Uuid
trigger?: ("command" | "toolbar" | "alias" | "clipboard_hook" | "web" | "hotkey")
/**
 * The clipboard source could not be matched to a currently discovered, owned device; host actions are disabled.
 */
restoreUnavailable?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "IfcTags".
 */
export interface IfcTags {
[k: string]: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureUploadRequiredEnvelope".
 */
export interface CaptureUploadRequiredEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "capture.upload_required"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: CaptureUploadRequired
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureUploadRequired".
 */
export interface CaptureUploadRequired {
captureId: Uuid
uploadTicket: UploadTicket
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureStoredEnvelope".
 */
export interface CaptureStoredEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "capture.stored"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: CaptureStored
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureStored".
 */
export interface CaptureStored {
captureId: Uuid
imageRef?: ArtifactRef
recordRef: ArtifactRef
projectId: ProtocolId
areaId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureDeferredEnvelope".
 */
export interface CaptureDeferredEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "capture.deferred"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: CaptureDeferred
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureDeferred".
 */
export interface CaptureDeferred {
captureId: Uuid
reason: ("no_destination" | "device_unauthorized")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureResumeEnvelope".
 */
export interface CaptureResumeEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "capture.resume"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: CaptureResume
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CaptureResume".
 */
export interface CaptureResume {

}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentCommandEnvelope".
 */
export interface LocalAgentCommandEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.agent.command"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalAgentCommand
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentCommand".
 */
export interface LocalAgentCommand {
requestId: string
action: ("inventory" | "start" | "status" | "cancel" | "result")
projectId: string
job?: LocalAgentStart
jobId?: string
principalId?: string
workspaceId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentStart".
 */
export interface LocalAgentStart {
jobId: string
requestId: string
scope: LocalAgentScope
operation: LocalToolOperation
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentScope".
 */
export interface LocalAgentScope {
principalId: string
projectId: string
conversationId: string
parentRunId: string
deviceId: string
workspaceId: string
grantRevision: number
readOnly: boolean
workingSetRevision: number
/**
 * @maxItems 64
 */
targets: TargetAddress[]
/**
 * @maxItems 128
 */
mcpServerIds: string[]
designBasisDigest?: string
runtimeVersion: string
deadlineUtc: UtcTimestamp
durableTaskId: string
durableCallId: string
mcpServerRevisions?: {
[k: string]: number
}
}
export interface LocalToolOperation1 {
kind: LocalToolKind
arguments: JsonObject
serverId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentReplyEnvelope".
 */
export interface LocalAgentReplyEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.agent.reply"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalAgentReply
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentReply".
 */
export interface LocalAgentReply {
requestId: string
inventory?: LocalAgentInventory
job?: LocalAgentJob
error?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentInventory".
 */
export interface LocalAgentInventory {
deviceId: string
runtime: LocalAgentRuntime
/**
 * @maxItems 128
 */
workspaces: LocalAgentWorkspace[]
/**
 * @maxItems 128
 */
servers: ScopedMcpServer[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentRuntime".
 */
export interface LocalAgentRuntime {
available: boolean
piVersion?: string
imageDigest?: string
sandbox: ("docker" | "srt-windows")
protocolVersion: 2
reason?: string
mode: "tool-executor"
/**
 * @minItems 1
 */
operations?: [LocalToolKind, ...(LocalToolKind)[]]
srtVersion?: string
runtimeDigest?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentWorkspace".
 */
export interface LocalAgentWorkspace {
workspaceId: string
deviceId: string
label: string
revision: number
readOnly: boolean
enabled: boolean
availability: ("available" | "unavailable" | "revoked")
reason?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopedMcpServer".
 */
export interface ScopedMcpServer {
serverId: string
name: string
location: ("cloud" | "connector")
deviceId?: string
enabled: boolean
revision: number
status: ("configured" | "connected" | "unavailable" | "needs_auth" | "disabled")
reason?: string
/**
 * @maxItems 1000
 */
tools?: ScopedMcpTool[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopedMcpTool".
 */
export interface ScopedMcpTool {
name: string
description?: string
inputSchema: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentJob".
 */
export interface LocalAgentJob {
jobId: string
parentRunId: string
deviceId: string
workspaceId: string
revision: number
phase: ("accepted" | "running" | "waiting_input" | "cancelling" | "terminal")
outcome: ("succeeded" | "failed" | "cancelled" | "interrupted" | "unknown" | null)
eventSequence: number
scopeDigest: string
runtimeVersion: string
summary?: string
error?: string
/**
 * @maxItems 128
 */
outputs: LocalAgentOutput[]
result?: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentOutput".
 */
export interface LocalAgentOutput {
relativePath: string
sha256: ContentHash
size: number
artifactRef?: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentEventEnvelope".
 */
export interface LocalAgentEventEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "local.agent.event"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: LocalAgentEvent
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentEvent".
 */
export interface LocalAgentEvent {
jobId: string
sequence: number
type: ("state" | "progress" | "result")
job: LocalAgentJob
text?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "FolderAuthorizationCommandEnvelope".
 */
export interface FolderAuthorizationCommandEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "folder.authorization.command"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: FolderAuthorizationCommand
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "FolderAuthorizationRequest".
 */
export interface FolderAuthorizationRequest {
authorizationId: string
principalId: string
projectId: string
projectName: string
deviceId: string
readOnly: boolean
connectionEpoch: string
expiresAt: UtcTimestamp
createdAt: UtcTimestamp
status: ("requested" | "awaiting_local_confirmation" | "confirmed_pending_binding" | "authorized" | "cancelled" | "expired" | "rejected" | "unavailable")
workspace?: ProjectFolderGrant
reason?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderGrant".
 */
export interface ProjectFolderGrant {
workspaceId: string
deviceId: string
principalId: string
projectId: string
grantRevision: number
readOnly: boolean
label: string
enabled: boolean
availability: ("available" | "revoked" | "unavailable")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "FolderAuthorizationReplyEnvelope".
 */
export interface FolderAuthorizationReplyEnvelope {
schemaVersion: "aimo/v1"
commandId: ProtocolId
connectionEpoch: ProtocolId
kind: "folder.authorization.reply"
sentAt: UtcTimestamp
expiresAt?: UtcTimestamp
payload: FolderAuthorizationReply
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "FolderAuthorizationReply".
 */
export interface FolderAuthorizationReply {
requestId: string
authorization?: FolderAuthorizationRequest
/**
 * @maxItems 128
 */
workspaces?: ProjectFolderGrant[]
error?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunAcceptedEvent".
 */
export interface RunAcceptedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "run.accepted"
occurredAt: UtcTimestamp
payload: RunReceipt
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunStateChangedEvent".
 */
export interface RunStateChangedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "run.stateChanged"
occurredAt: UtcTimestamp
payload: RunReceipt
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "MessageDeltaEvent".
 */
export interface MessageDeltaEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "message.delta"
occurredAt: UtcTimestamp
payload: {
messageId: ProtocolId
delta: string
offset: number
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "MessageCompletedEvent".
 */
export interface MessageCompletedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
executionId?: ProtocolId
sequence: number
type: "message.completed"
occurredAt: UtcTimestamp
payload: Message
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InputRequestedEvent".
 */
export interface InputRequestedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "input.requested"
occurredAt: UtcTimestamp
payload: InputRequest
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionUpdatedEvent".
 */
export interface ExecutionUpdatedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId: ProtocolId
sequence: number
type: "execution.updated"
occurredAt: UtcTimestamp
payload: ExecutionSnapshot
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionNoticeEvent".
 */
export interface ExecutionNoticeEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId: ProtocolId
sequence: number
type: "execution.notice"
occurredAt: UtcTimestamp
payload: ExecutionNotice
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ArtifactAvailableEvent".
 */
export interface ArtifactAvailableEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "artifact.available"
occurredAt: UtcTimestamp
payload: ArtifactAvailableRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ArtifactAvailableRef".
 */
export interface ArtifactAvailableRef {
artifactId: ProtocolId
version: number
readPath?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunFinishedEvent".
 */
export interface RunFinishedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId: ProtocolId
executionId?: ProtocolId
sequence: number
type: "run.finished"
occurredAt: UtcTimestamp
payload: (RunReceipt & {
phase?: "terminal"
})
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionProgressEvent".
 */
export interface ExecutionProgressEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
executionId: ProtocolId
sequence: number
type: "execution.progress"
occurredAt: UtcTimestamp
payload: ExecutionProgress
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionProgress".
 */
export interface ExecutionProgress {
executionId: ProtocolId
stage: ("admitted" | "dispatched" | "running" | "returning" | "succeeded" | "failed" | "cancelled" | "timed_out" | "unknown")
outcome?: ("succeeded" | "failed" | "cancelled" | "timed_out" | "unknown")
elapsedMs: number
lastObservedAt: UtcTimestamp
uiThread: ("busy" | "idle" | "unknown")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionCancelRequestedEvent".
 */
export interface ExecutionCancelRequestedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
executionId: ProtocolId
sequence: number
type: "execution.cancel_requested"
occurredAt: UtcTimestamp
payload: (ExecutionCancellation & {
cancelState: "requested"
})
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExecutionCancellation".
 */
export interface ExecutionCancellation {
executionId: ProtocolId
cancelState: ("requested" | "already_settled")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SnapshotRefreshedEvent".
 */
export interface SnapshotRefreshedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
sequence: number
type: "snapshot.refreshed"
occurredAt: UtcTimestamp
payload: SnapshotRefreshResult
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SnapshotRefreshResult".
 */
export interface SnapshotRefreshResult {
snapshotId: ProtocolId
contentHash: ContentHash
changes: SnapshotChanges
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SnapshotChanges".
 */
export interface SnapshotChanges {
/**
 * @maxItems 10000
 */
added: ProtocolId[]
/**
 * @maxItems 10000
 */
removed: ProtocolId[]
/**
 * @maxItems 10000
 */
replaced: ProtocolId[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationRuntimeEvent".
 */
export interface ConversationRuntimeEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
sequence: number
type: "conversation.runtime"
occurredAt: UtcTimestamp
payload: ConversationRuntimeState
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationRuntimeState".
 */
export interface ConversationRuntimeState {
conversationId: ProtocolId
runtime: ConversationRuntime1
frozen: boolean
extensions?: ExtensionNames
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasCaptureReceivedEvent".
 */
export interface CanvasCaptureReceivedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
sequence: number
type: "canvas.capture_received"
occurredAt: UtcTimestamp
payload: CanvasCaptureReceived
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasCaptureReceived".
 */
export interface CanvasCaptureReceived {
projectId: ProtocolId
areaId: ProtocolId
imageRef?: ArtifactRef
recordRef: ArtifactRef
deviceId: ProtocolId
captureId: Uuid
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasIfcSuggestionsChangedEvent".
 */
export interface CanvasIfcSuggestionsChangedEvent {
schemaVersion: "aimo/events/v1"
eventId: ProtocolId
conversationId: ProtocolId
runId?: ProtocolId
sequence: number
type: "canvas.ifc_suggestions_changed"
occurredAt: UtcTimestamp
payload: CanvasIfcSuggestionsChanged
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasIfcSuggestionsChanged".
 */
export interface CanvasIfcSuggestionsChanged {
projectId: ProtocolId
areaId: ProtocolId
/**
 * @minItems 0
 * @maxItems 200
 */
suggestionRefs: ArtifactRef[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ResyncRequired".
 */
export interface ResyncRequired {
error: ApiError
snapshot: Conversation
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SkillBundleRef".
 */
export interface SkillBundleRef {
bundleId: ProtocolId
version: string
contentHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SkillManifest".
 */
export interface SkillManifest {
name: string
description: string
relativePath: string
/**
 * @minItems 0
 * @maxItems 64
 */
relatedTo: string[]
/**
 * @minItems 0
 * @maxItems 3
 */
runtimeNeeds: ("cloud" | "connector" | "host")[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SkillBundle".
 */
export interface SkillBundle {
bundleId: ProtocolId
version: string
contentHash: ContentHash
source: string
trustRef: ProtocolId
/**
 * @minItems 1
 * @maxItems 256
 */
skills: [SkillManifest, ...(SkillManifest)[]]
/**
 * @maxItems 256
 */
resources?: {
skillName: string
name: string
description: string
relativePath: string
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SessionRunContext".
 */
export interface SessionRunContext {
conversationId: ProtocolId
runId: ProtocolId
agentId: ProtocolId
frozenInput: RunIntent
selectedTarget?: TargetAddress
targetRecovery?: TargetRecovery
skillBundleRef: SkillBundleRef
/**
 * @minItems 0
 * @maxItems 128
 */
authorizedArtifactRefs: ArtifactRef[]
inheritedHistory?: InheritedHistoryContext
/**
 * @minItems 0
 * @maxItems 128
 */
authorizedDeviceFileRefs?: DeviceFileRef[]
/**
 * @maxItems 128
 */
deviceInputMetadata?: CanvasDeviceFile[]
}
/**
 * Model guidance for a forked conversation: history is reference material and grants no execution authority.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "InheritedHistoryContext".
 */
export interface InheritedHistoryContext {
forkedFrom: ConversationForkOrigin
guidance: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasDeviceFile".
 */
export interface CanvasDeviceFile {
fileRef: DeviceFileRef
name: string
mediaType: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ParameterDefinition".
 */
export interface ParameterDefinition {
name: string
label: string
type: ("number" | "integer" | "boolean" | "string" | "enum")
default: (number | string | boolean)
unit?: string
minimum?: number
maximum?: number
step?: number
/**
 * @maxItems 64
 */
options?: string[]
pointer?: string
}
export interface ParameterProgram1 {
schemaVersion: "aimo/parameter-program/v1"
title: string
execution: (ProgramCode | ProgramOperation)
/**
 * @maxItems 64
 */
parameters: ParameterDefinition[]
values: JsonObject
/**
 * @maxItems 64
 */
inputBindings: InputBinding[]
/**
 * @maxItems 8
 */
deviceFileBindings?: DeviceFileBinding[]
}
export interface ProgramCode {
kind: "code"
lane: ("CSharpCode" | "GhCode")
templateRef: ArtifactRef
}
export interface ProgramOperation {
kind: "operation"
name: string
version: string
baseParameters: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskNodeDocument".
 */
export interface TaskNodeDocument {
schemaVersion: "aimo/task-node/v1"
runId: ProtocolId
title: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ModelMetricsDocument".
 */
export interface ModelMetricsDocument {
schemaVersion: "aimo/model-metrics/v1"
modelRef: ArtifactRef
/**
 * @maxItems 64
 */
metrics: ModelMetric[]
}
export interface ModelMetric {
key: string
label: string
value: number
unit: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CreateParameterProgramRequest".
 */
export interface CreateParameterProgramRequest {
title: string
template: string
lane: ("CSharpCode" | "GhCode")
/**
 * @maxItems 64
 */
parameters: ParameterDefinition[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkingSetUpdate".
 */
export interface WorkingSetUpdate {
expectedRevision: Revision
routingMode: ("auto" | "fixed")
/**
 * @maxItems 128
 */
entries: WorkingSetEntry[]
deliveryMode?: ("auto" | "gh_parametric" | "rhino_geometry")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WorkingSetDecision".
 */
export interface WorkingSetDecision {
proposalId: ProtocolId
expectedRevision: Revision
accept: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ContinuationFactPage".
 */
export interface ContinuationFactPage {
runId: ProtocolId
total: number
offset: number
/**
 * @maxItems 256
 */
facts: ContinuationFact[]
nextOffset?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "VisualReviewRequest".
 */
export interface VisualReviewRequest {
action: ("declare" | "review" | "list")
obligationId?: ProtocolId
targetRef?: ProtocolId
title?: string
/**
 * @maxItems 16
 */
criteria?: string[]
/**
 * @maxItems 16
 */
referenceRefs?: ArtifactRef[]
previewRef?: ArtifactRef
observation?: string
/**
 * @maxItems 16
 */
differences?: string[]
decision?: ("pass" | "revise" | "blocked")
visible?: boolean
framed?: boolean
nextAction?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RunDiagnostics".
 */
export interface RunDiagnostics {
runId: ProtocolId
metrics: JsonObject
requestCoverage: JsonObject
workers: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskEvidenceCursor".
 */
export interface TaskEvidenceCursor {
schemaVersion: "aimo/task-cursor/v1"
snapshotId: ProtocolId
snapshotHash: ContentHash
queryHash: ContentHash
nextOffset: number
expiresAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskInvestigationRequest".
 */
export interface TaskInvestigationRequest {
schemaVersion: "aimo/task-investigation/v1"
targetRef: ProtocolId
/**
 * @minItems 1
 * @maxItems 8
 */
sections: [{
key: ProtocolId
section: ("document" | "layers" | "objects" | "faces" | "profiles" | "materials" | "blocks" | "display")
selectors?: {
/**
 * @minItems 0
 * @maxItems 64
 */
objectIds?: ProtocolId[]
/**
 * @minItems 0
 * @maxItems 64
 */
layers?: string[]
}
}, ...({
key: ProtocolId
section: ("document" | "layers" | "objects" | "faces" | "profiles" | "materials" | "blocks" | "display")
selectors?: {
/**
 * @minItems 0
 * @maxItems 64
 */
objectIds?: ProtocolId[]
/**
 * @minItems 0
 * @maxItems 64
 */
layers?: string[]
}
})[]]
maxBytes?: number
maxObjects?: number
cursor?: TaskEvidenceCursor
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskInvestigationSnapshot".
 */
export interface TaskInvestigationSnapshot {
schemaVersion: "aimo/task-snapshot/v1"
snapshotId: ProtocolId
projectId: ProtocolId
targetRef: ProtocolId
target: HostSelector
epoch: (ProtocolId | null)
contentVersion: (string | null)
freshness: ("current" | "historical" | "stale")
startedAt: UtcTimestamp
observedAt: UtcTimestamp
queryHash: ContentHash
units: (string | null)
tolerance: (number | null)
/**
 * @minItems 1
 * @maxItems 8
 */
sections: [{
key: ProtocolId
section: ("document" | "layers" | "objects" | "faces" | "profiles" | "materials" | "blocks" | "display")
selectors: {
/**
 * @minItems 0
 * @maxItems 64
 */
objectIds?: ProtocolId[]
/**
 * @minItems 0
 * @maxItems 64
 */
layers?: string[]
}
summary: string
coverage: {
status: ("complete" | "partial" | "unsupported" | "unknown")
matched: (number | null)
returned: number
omitted: (number | null)
completeWithinQuery: boolean
/**
 * @minItems 0
 * @maxItems 32
 */
missing: string[]
}
/**
 * @minItems 0
 * @maxItems 64
 */
rows: {
objectId: ProtocolId
sourceRef: ArtifactRef
pointer: string
facts: {
[k: string]: string | number | boolean | null | number[]
}
}[]
}, ...({
key: ProtocolId
section: ("document" | "layers" | "objects" | "faces" | "profiles" | "materials" | "blocks" | "display")
selectors: {
/**
 * @minItems 0
 * @maxItems 64
 */
objectIds?: ProtocolId[]
/**
 * @minItems 0
 * @maxItems 64
 */
layers?: string[]
}
summary: string
coverage: {
status: ("complete" | "partial" | "unsupported" | "unknown")
matched: (number | null)
returned: number
omitted: (number | null)
completeWithinQuery: boolean
/**
 * @minItems 0
 * @maxItems 32
 */
missing: string[]
}
/**
 * @minItems 0
 * @maxItems 64
 */
rows: {
objectId: ProtocolId
sourceRef: ArtifactRef
pointer: string
facts: {
[k: string]: string | number | boolean | null | number[]
}
}[]
})[]]
/**
 * @minItems 0
 * @maxItems 32
 */
evidenceRefs: ArtifactRef[]
/**
 * @minItems 0
 * @maxItems 16
 */
warnings: string[]
continuation: (TaskEvidenceCursor | null)
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskInlineResult".
 */
export interface TaskInlineResult {
schemaVersion: "aimo/task-result/v1"
executionId: ProtocolId
status: ("complete" | "partial" | "metadata_only" | "source_output_lost")
summary: string
/**
 * @minItems 0
 * @maxItems 32
 */
prints: string[]
/**
 * @minItems 0
 * @maxItems 16
 */
warnings: string[]
/**
 * @minItems 0
 * @maxItems 32
 */
evidenceRefs: ArtifactRef[]
/**
 * @minItems 0
 * @maxItems 4
 */
imageRefs: ArtifactRef[]
omittedBytes: (number | null)
continuation: (TaskEvidenceCursor | null)
nativeFile?: {
artifactRef: ArtifactRef
name: string
mediaType: string
size: number
contentHash: ContentHash
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskEffectEvidence".
 */
export interface TaskEffectEvidence {
schemaVersion: "aimo/task-effects/v1"
kind: ("query" | "view_preparation" | "geometry" | "appearance" | "file_only" | "unknown")
basis: ("observed_operation" | "unresolved")
operationName?: string
operationVersion?: string
catalogHash?: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskPlanEvidence".
 */
export interface TaskPlanEvidence {
schemaVersion: "aimo/task-evidence/v1"
stepId: ProtocolId
methodRef?: {
name: string
version: string
}
/**
 * @minItems 0
 * @maxItems 16
 */
inputEvidenceRefs: ArtifactRef[]
readiness: ("missing" | "partial" | "ready" | "stale")
/**
 * @minItems 0
 * @maxItems 16
 */
missing: string[]
/**
 * @minItems 0
 * @maxItems 16
 */
expectedOutputs: string[]
/**
 * @minItems 0
 * @maxItems 16
 */
checks: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "TaskTraceContext".
 */
export interface TaskTraceContext {
stepId?: ProtocolId
methodRef?: {
name: string
version: string
}
snapshotId?: ProtocolId
/**
 * @minItems 0
 * @maxItems 8
 */
evidenceRefs?: ArtifactRef[]
executionId?: ProtocolId
effort?: string
reason?: ("artifact_plumbing" | "schema_repair" | "fresh_evidence" | "user_ambiguity" | "model_revision" | "infrastructure_recovery" | "unknown")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignPortSchema".
 */
export interface DesignPortSchema {
dataType: string
representation?: string
unit?: string
coordinateSystem?: string
collection: ("single" | "list" | "tree")
treeDepth?: number
schemaVersion: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowPort".
 */
export interface DesignWorkflowPort {
portId: string
direction: ("input" | "output")
schema: DesignPortSchema
required?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBindingFreeze".
 */
export interface DesignBindingFreeze {
conversationId: ProtocolId
expectedWorkingSetRevision: Revision
clientRequestId: string
/**
 * @maxItems 128
 */
selections: {
/**
 * @maxItems 16
 */
instancePath: string[]
roleId: string
entryId: ProtocolId
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignBindingSnapshot".
 */
export interface DesignBindingSnapshot {
bindingId: string
snapshotId: string
projectId: ProtocolId
conversationId: ProtocolId
principalId: ProtocolId
workingSetRevision: Revision
/**
 * @maxItems 128
 */
bindings: DesignLiveBinding[]
createdAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignLiveBinding".
 */
export interface DesignLiveBinding {
/**
 * @maxItems 16
 */
instancePath: string[]
roleId: string
entryId: ProtocolId
target: TargetAddress
workingSetRevision: Revision
connectionEpoch: ProtocolId
observedAt: UtcTimestamp
catalogHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignDocumentRole".
 */
export interface DesignDocumentRole {
roleId: string
title: string
targetKind: ("Rhino" | "Grasshopper" | "Revit")
scope: ("Host" | "RhinoDocument" | "GhDocument" | "GhComponent" | "RevitDocument")
use: ("read" | "edit" | "output")
/**
 * @maxItems 128
 */
requiredOperations: {
name: string
version: string
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowVersionRef".
 */
export interface DesignWorkflowVersionRef {
workflowId: string
version: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleVersionRef".
 */
export interface DesignModuleVersionRef {
moduleId: string
version: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceVersionRef".
 */
export interface DesignResourceVersionRef {
resourceId: string
version?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowNode".
 */
export interface DesignWorkflowNode {
instanceId: string
kind: ("module" | "subworkflow" | "resource" | "action" | "adapter")
title: string
moduleRef?: DesignModuleVersionRef
workflowRef?: DesignWorkflowVersionRef
resourceRef?: DesignResourceVersionRef
/**
 * @maxItems 128
 */
ports: DesignWorkflowPort[]
parameters?: JsonObject
documentRoleId?: string
/**
 * Presented primitive. kind resource is a file resource; module, subworkflow, action and adapter are operation subtypes.
 */
primitive?: ("file_resource" | "operation")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowEndpoint".
 */
export interface DesignWorkflowEndpoint {
nodeId: string
portId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRelation".
 */
export interface DesignWorkflowRelation {
relationId: string
kind: DesignRelationKind
source: DesignWorkflowEndpoint
target: DesignWorkflowEndpoint
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowPublicPort".
 */
export interface DesignWorkflowPublicPort {
portId: string
title: string
direction: ("input" | "output")
target: {
nodeId: string
portId: string
}
schema: DesignPortSchema
required?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowDefinition".
 */
export interface DesignWorkflowDefinition {
workflowId: string
projectId: string
title: string
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNode[]
/**
 * @maxItems 8000
 */
relations: DesignWorkflowRelation[]
/**
 * @maxItems 128
 */
publicPorts: DesignWorkflowPublicPort[]
/**
 * @maxItems 128
 */
documentRoles?: DesignDocumentRole[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowDraft".
 */
export interface DesignWorkflowDraft {
workflowId: string
projectId: string
revision: number
title: string
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNode[]
/**
 * @maxItems 8000
 */
relations: DesignWorkflowRelation[]
/**
 * @maxItems 128
 */
publicPorts: DesignWorkflowPublicPort[]
updatedAt: UtcTimestamp
/**
 * @maxItems 128
 */
documentRoles?: DesignDocumentRole[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowDraftUpdate".
 */
export interface DesignWorkflowDraftUpdate {
expectedRevision: number
title: string
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNode[]
/**
 * @maxItems 8000
 */
relations: DesignWorkflowRelation[]
/**
 * @maxItems 128
 */
publicPorts: DesignWorkflowPublicPort[]
/**
 * @maxItems 128
 */
documentRoles?: DesignDocumentRole[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRecord".
 */
export interface DesignWorkflowRecord {
workflowId: string
projectId: string
title: string
draftRevision: number
/**
 * @maxItems 10000
 */
publishedVersions: number[]
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowVersion".
 */
export interface DesignWorkflowVersion {
workflowId: string
projectId: string
version: number
sourceRevision: number
contentHash: ContentHash
title: string
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNode[]
/**
 * @maxItems 8000
 */
relations: DesignWorkflowRelation[]
/**
 * @maxItems 128
 */
publicPorts: DesignWorkflowPublicPort[]
publishedAt: UtcTimestamp
/**
 * @maxItems 128
 */
documentRoles?: DesignDocumentRole[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowSnapshot".
 */
export interface DesignWorkflowSnapshot {
snapshotId: string
workflowId: string
projectId: string
sourceRevision: number
contentHash: ContentHash
title: string
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNode[]
/**
 * @maxItems 8000
 */
relations: DesignWorkflowRelation[]
/**
 * @maxItems 128
 */
publicPorts: DesignWorkflowPublicPort[]
frozenAt: UtcTimestamp
/**
 * @maxItems 128
 */
documentRoles?: DesignDocumentRole[]
/**
 * Present when the snapshot was frozen from this published version instead of the draft.
 */
sourceVersion?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowValidation".
 */
export interface DesignWorkflowValidation {
expandedNodeCount: number
/**
 * @maxItems 2000
 */
instancePaths: string[]
/**
 * @maxItems 32000
 */
executableRelations: {
sourcePath: string
targetPath: string
kind: ("data_binding" | "depends_on")
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowView".
 */
export interface DesignWorkflowView {
workflow: DesignWorkflowRecord
draft: DesignWorkflowDraft
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowList".
 */
export interface DesignWorkflowList {
/**
 * @maxItems 10000
 */
workflows: DesignWorkflowRecord[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowCreate".
 */
export interface DesignWorkflowCreate {
title: string
clientRequestId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowPublish".
 */
export interface DesignWorkflowPublish {
expectedRevision: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowFreeze".
 */
export interface DesignWorkflowFreeze {
expectedRevision: number
clientRequestId: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowEvent".
 */
export interface DesignWorkflowEvent {
eventId: string
projectId: string
sequence: number
type: ("workflow_created" | "workflow_updated" | "workflow_published" | "workflow_frozen")
workflowId: string
occurredAt: UtcTimestamp
payload: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowEvents".
 */
export interface DesignWorkflowEvents {
/**
 * @maxItems 10000
 */
events: DesignWorkflowEvent[]
cursor: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResource".
 */
export interface DesignResource {
resourceId: string
projectId: string
kind: ("artifact" | "live_document" | "workflow" | "module" | "task" | "analysis" | "external" | "file")
title: string
revision: number
artifactRef?: ArtifactRef
sourceResourceId?: string
trashedAt?: UtcTimestamp
restoredAt?: UtcTimestamp
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
location?: DesignFileLocation
observedVersion?: DesignFileVersion
observedEvidence?: ("declared" | "upload" | "execution")
observedAt?: UtcTimestamp
liveDocument?: DesignLiveDocumentIdentity
documentGeneration?: Revision
runId?: ProtocolId
contentVersion?: DesignResourceContentVersion
/**
 * Server projection; a device file or live document is unavailable while its device is offline.
 */
availability?: ("available" | "unavailable")
/**
 * Server projection for kind 'file': the file source availability reason codes (for example source_device_offline, source_unverified, source_read_deferred).
 *
 * @maxItems 16
 */
availabilityReasons?: string[]
documentStatus?: DesignDocumentStatus
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignGraphRelation".
 */
export interface DesignGraphRelation {
relationId: string
projectId: string
kind: DesignRelationKind
sourceResourceId: string
targetResourceId: string
owner: ("user" | "workflow" | "ledger")
ownerRef?: string
revision: number
evidenceRef?: string
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
purpose?: DesignIntentPurpose
note?: string
sketchAnnotationRef?: ArtifactRef
provenance?: DesignIntentProvenance
sourceVersion?: DesignResourceContentVersion
targetVersion?: DesignResourceContentVersion
/**
 * Server projection: an endpoint content version differs from the bound version.
 */
stale?: boolean
/**
 * @maxItems 2000
 */
affectedResourceIds?: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceMutation".
 */
export interface DesignResourceMutation {
clientRequestId: ProtocolId
expectedRevision: Revision
action: ("rename" | "trash" | "restore")
title?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceCopy".
 */
export interface DesignResourceCopy {
clientRequestId: ProtocolId
expectedRevision: Revision
title: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceGraph".
 */
export interface DesignResourceGraph {
/**
 * @maxItems 10000
 */
resources: DesignResource[]
/**
 * @maxItems 20000
 */
relations: DesignGraphRelation[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleEnvironment".
 */
export interface DesignModuleEnvironment {
runtime: string
runtimeVersion: string
/**
 * @maxItems 128
 */
plugins: {
name: string
version: string
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleManifest".
 */
export interface DesignModuleManifest {
kind: ("code_package" | "gh_definition" | "parameter_program" | "analysis_adapter")
title: string
/**
 * @maxItems 256
 */
files: {
path: string
artifactRef: ArtifactRef
}[]
entry: string
/**
 * @maxItems 128
 */
ports: DesignWorkflowPort[]
environment: DesignModuleEnvironment
effects: ("read_only" | "writes_host" | "unknown")
programRef?: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleVersion".
 */
export interface DesignModuleVersion {
moduleId: string
projectId: string
version: number
contentHash: ContentHash
manifest: DesignModuleManifest
createdAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleRecord".
 */
export interface DesignModuleRecord {
moduleId: string
projectId: string
title: string
revision: number
/**
 * @maxItems 10000
 */
versions: number[]
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleCreate".
 */
export interface DesignModuleCreate {
manifest: DesignModuleManifest
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleUpdate".
 */
export interface DesignModuleUpdate {
expectedRevision: number
manifest: DesignModuleManifest
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleView".
 */
export interface DesignModuleView {
module: DesignModuleRecord
version: DesignModuleVersion
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleList".
 */
export interface DesignModuleList {
/**
 * @maxItems 10000
 */
modules: DesignModuleRecord[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignModuleAvailability".
 */
export interface DesignModuleAvailability {
archived: boolean
viewable: boolean
runnable: boolean
/**
 * @maxItems 256
 */
reasons: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunSubmit".
 */
export interface DesignWorkflowRunSubmit {
snapshotId: ProtocolId
bindingId: ProtocolId
boardId: ProtocolId
clientRequestId: ProtocolId
expectedBoardRevision: Revision
/**
 * @maxItems 128
 */
inputs?: DesignWorkflowRunInput[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunInput".
 */
export interface DesignWorkflowRunInput {
portId: ProtocolId
schema: DesignPortSchema
value: JsonValue
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowPartialRerunSubmit".
 */
export interface DesignWorkflowPartialRerunSubmit {
sourceWorkflowRunId: ProtocolId
snapshotId: ProtocolId
bindingId: ProtocolId
boardId: ProtocolId
clientRequestId: ProtocolId
expectedBoardRevision: Revision
/**
 * @maxItems 64
 */
fromInstancePaths?: [ProtocolId, ...(ProtocolId)[]][]
/**
 * @maxItems 128
 */
inputs?: DesignWorkflowRunInput[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRun".
 */
export interface DesignWorkflowRun {
workflowRunId: string
projectId: string
runId: string
snapshot: DesignWorkflowSnapshot
/**
 * @maxItems 1024
 */
inputRefs: ArtifactRef[]
/**
 * @maxItems 128
 */
bindings: {
roleId: string
target: TargetAddress
workingSetRevision: Revision
/**
 * @maxItems 16
 */
instancePath?: string[]
entryId?: ProtocolId
connectionEpoch?: ProtocolId
observedAt?: UtcTimestamp
catalogHash?: ContentHash
}[]
/**
 * @maxItems 2000
 */
nodeExecutions: {
/**
 * @maxItems 16
 */
instancePath: string[]
planStepId: string
/**
 * @maxItems 1000
 */
executionIds: string[]
}[]
createdAt: UtcTimestamp
bindingSnapshotId?: ProtocolId
/**
 * Root public input values frozen at admission; absent when the run had none.
 *
 * @maxItems 128
 */
inputs?: DesignWorkflowRunInput[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResourceLink".
 */
export interface DesignResourceLink {
projectId: string
boardId?: string
resourceId?: string
resourceKind?: ("workflow" | "module" | "artifact" | "resource")
version?: number
/**
 * @maxItems 16
 */
instancePath?: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignResolvedResourceLink".
 */
export interface DesignResolvedResourceLink {
projectId: string
boardId?: string
resourceId: string
kind: ("workflow" | "module" | "artifact" | "resource" | "board")
version?: number
draftRevision?: Revision
title: string
/**
 * @maxItems 16
 */
instancePath: string[]
/**
 * @maxItems 16
 */
ancestors: {
instanceId: string
title: string
workflowRef: DesignWorkflowVersionRef
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowCopy".
 */
export interface DesignWorkflowCopy {
targetProjectId: string
title: string
sourceVersion: number
/**
 * @maxItems 2000
 */
moduleMappings: {
from: DesignModuleVersionRef
to: DesignModuleVersionRef
}[]
/**
 * @maxItems 2000
 */
resourceMappings: {
from: DesignResourceVersionRef
to: DesignResourceVersionRef
}[]
/**
 * @maxItems 2000
 */
workflowMappings: {
from: DesignWorkflowVersionRef
to: DesignWorkflowVersionRef
}[]
}
/**
 * A canvas card's resource. kind 'group' is an area-local group box: resourceId names the group within the area (no project lookup), label is its name, children point at it with parentPlacementId; it carries no version, target or pageId and is never a run input.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasResourceRef".
 */
export interface CanvasResourceRef {
kind: ("artifact" | "workflow" | "module" | "resource" | "task" | "document" | "group")
resourceId: string
version?: number
pageId?: string
target?: TargetAddress
label?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasPlacement".
 */
export interface CanvasPlacement {
placementId: string
resourceRef: CanvasResourceRef
parentPlacementId?: string
position: {
x: number
y: number
}
width: number
height: number
collapsed: boolean
locked: boolean
rotation?: (0 | 90 | 180 | 270)
modelView?: CanvasModelView
/**
 * Present when the user sized the card by hand; absent cards fit their content.
 */
sizing?: "manual"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasViewport".
 */
export interface CanvasViewport {
x: number
y: number
zoom: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasWorkflowLayout".
 */
export interface CanvasWorkflowLayout {
workflowId: string
version?: number
/**
 * @minItems 1
 * @maxItems 17
 */
instancePath: [string, ...(string)[]]
/**
 * @maxItems 2000
 */
nodes: {
instanceId: string
position: Point2D
}[]
viewport?: CanvasViewport
/**
 * @maxItems 256
 */
groups?: CanvasWorkflowGroup[]
}
/**
 * A named group box in one workflow view. instanceIds are node instances of that view (the layout's own nodes); membership is presentation only and never grants execution scope.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasWorkflowGroup".
 */
export interface CanvasWorkflowGroup {
groupId: string
title: string
/**
 * @minItems 1
 * @maxItems 2000
 */
instanceIds: [string, ...(string)[]]
position?: Point2D
size?: {
width: number
height: number
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasAreaDraft".
 */
export interface CanvasAreaDraft {
/**
 * @maxItems 32
 */
modelViews?: CanvasModelView[]
intent: string
/**
 * @maxItems 128
 */
references: BoardCard[]
preference?: ExecutionPreference
taskInput?: CanvasTaskInput
approvalMode?: ApprovalMode
/**
 * @maxItems 128
 */
deviceFiles?: CanvasDeviceFile[]
selectedTarget?: TargetAddress
executionContext?: AgentExecutionContext
deliveryProfile?: ("short" | "long")
}
/**
 * One exact task used as the ancestor of the next canvas submission. The service derives its conversation.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasTaskInput".
 */
export interface CanvasTaskInput {
runId: ProtocolId
placementId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasTaskArea".
 */
export interface CanvasTaskArea {
areaId: string
projectId: string
boardId: string
revision: number
boardRevision: number
title: string
/**
 * @maxItems 128
 */
workflowRefs: DesignWorkflowVersionRef[]
/**
 * @maxItems 128
 */
discussionRefs: string[]
/**
 * @maxItems 1000
 */
runRefs: string[]
/**
 * @maxItems 128
 */
adoptedRefs: ArtifactRef[]
/**
 * @maxItems 2000
 */
placements: CanvasPlacement[]
viewport: CanvasViewport
/**
 * @maxItems 256
 */
workflowLayouts?: CanvasWorkflowLayout[]
draft: CanvasAreaDraft
collapsed: boolean
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasTaskAreaCreate".
 */
export interface CanvasTaskAreaCreate {
boardId: string
title: string
expectedBoardRevision: number
clientRequestId: string
defaultArea?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasTaskAreaUpdate".
 */
export interface CanvasTaskAreaUpdate {
expectedRevision: number
expectedBoardRevision: number
title: string
/**
 * @maxItems 128
 */
workflowRefs: DesignWorkflowVersionRef[]
/**
 * @maxItems 128
 */
discussionRefs: string[]
/**
 * @maxItems 1000
 */
runRefs: string[]
/**
 * @maxItems 128
 */
adoptedRefs: ArtifactRef[]
/**
 * @maxItems 2000
 */
placements: CanvasPlacement[]
viewport: CanvasViewport
/**
 * @maxItems 256
 */
workflowLayouts?: CanvasWorkflowLayout[]
draft: CanvasAreaDraft
collapsed: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasTaskAreaList".
 */
export interface CanvasTaskAreaList {
/**
 * @maxItems 500
 */
areas: CanvasTaskArea[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasVisualAction".
 */
export interface CanvasVisualAction {
clientRequestId: string
expectedAreaRevision: number
expectedWorkingSetRevision: number
conversationId: string
intent: RunIntent
scope?: WorkingSetUpdate
command?: {
kind: "canvas-arrangement"
/**
 * @maxItems 150
 */
selectedPlacementIds: string[]
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasVisualActionReceipt".
 */
export interface CanvasVisualActionReceipt {
area: CanvasTaskArea
receipt: RunReceipt
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ObjectTagPatch".
 */
export interface ObjectTagPatch {
objectId: Uuid
set: IfcTags
/**
 * @minItems 0
 * @maxItems 256
 */
delete?: IfcTagKey[]
}
/**
 * view_capture: the stored ViewCaptureRecord artifact.
 */
export interface ArtifactRef1 {
artifactId: ProtocolId
version: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleReturn".
 */
export interface DesignNativeModuleReturn {
clientRequestId: ProtocolId
expectedRevision: Revision
sourceVersion: number
executionId: ProtocolId
snapshotRef: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleReturnReceipt".
 */
export interface DesignNativeModuleReturnReceipt {
module: DesignModuleRecord
version: DesignModuleVersion
previousVersion: DesignModuleVersionRef
executionId: ProtocolId
snapshotRef: ArtifactRef
sourceTarget: TargetAddress
verification: "source_only"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleOrigin".
 */
export interface DesignNativeModuleOrigin {
moduleRef: DesignModuleVersionRef
moduleRevision: Revision
currentVersion: number
snapshotRef: ArtifactRef
sourceTarget: TargetAddress
generation: Revision
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleCreate".
 */
export interface DesignNativeModuleCreate {
clientRequestId: ProtocolId
title: string
executionId: ProtocolId
snapshotRef: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignGraphRelationRemove".
 */
export interface DesignGraphRelationRemove {
relationId: string
expectedRevision: Revision
}
/**
 * Asks the link_purpose decision gate to suggest a purpose for an intent link the user just drew. Without relationId, or with an unused relationId, the server creates the suggested link; with the id of an existing unconfirmed suggestion it suggests a purpose for that link.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRelationPurposeSuggestionRequest".
 */
export interface DesignRelationPurposeSuggestionRequest {
relationId?: string
sourceResourceId: string
targetResourceId: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisFrame".
 */
export interface DesignAnalysisFrame {
system: ("world_3d" | "model_3d" | "cut_plane_2d" | "view_2d" | "sheet_2d" | "page_normalized_2d" | "custom")
unit: ("mm" | "cm" | "m" | "in" | "ft")
dimension: (2 | 3)
name?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisTransform".
 */
export interface DesignAnalysisTransform {
fromFrame: DesignAnalysisFrame
toFrame: DesignAnalysisFrame
/**
 * @minItems 16
 * @maxItems 16
 */
matrix: [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, ...(number)[]]
unitScale?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisSource".
 */
export interface DesignAnalysisSource {
sourceModelRef: ArtifactRef
sourcePath?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisProducer".
 */
export interface DesignAnalysisProducer {
name: string
version: string
method: string
methodVersion: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisConditions".
 */
export interface DesignAnalysisConditions {
scenario: string
parameters: JsonObject
inclusionRules: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisField".
 */
export interface DesignAnalysisField {
fieldId: string
quantity: string
unit: string
/**
 * @minItems 1
 * @maxItems 10000
 */
values: [(number | null), ...((number | null))[]]
/**
 * @minItems 1
 * @maxItems 10000
 */
quality: [("valid" | "missing" | "suspect"), ...(("valid" | "missing" | "suspect"))[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisDatasetCreate".
 */
export interface DesignAnalysisDatasetCreate {
clientRequestId: string
title: string
evidenceKind: ("calculated" | "illustrative" | "image_only")
/**
 * @minItems 1
 * @maxItems 128
 */
sourceRefs: [DesignAnalysisSource, ...(DesignAnalysisSource)[]]
producer: DesignAnalysisProducer
conditions: DesignAnalysisConditions
/**
 * @minItems 0
 * @maxItems 128
 */
fields: DesignAnalysisField[]
coordinateFrame: DesignAnalysisFrame
transform?: DesignAnalysisTransform
spatialMapping: {
kind: ("none" | "sample_ids" | "object_ids")
/**
 * @minItems 0
 * @maxItems 10000
 */
ids: string[]
}
imageRef?: ArtifactRef
parentDatasetId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisDataset".
 */
export interface DesignAnalysisDataset {
clientRequestId: string
title: string
evidenceKind: ("calculated" | "illustrative" | "image_only")
/**
 * @minItems 1
 * @maxItems 128
 */
sourceRefs: [DesignAnalysisSource, ...(DesignAnalysisSource)[]]
producer: DesignAnalysisProducer
conditions: DesignAnalysisConditions
/**
 * @minItems 0
 * @maxItems 128
 */
fields: DesignAnalysisField[]
coordinateFrame: DesignAnalysisFrame
transform?: DesignAnalysisTransform
spatialMapping: {
kind: ("none" | "sample_ids" | "object_ids")
/**
 * @minItems 0
 * @maxItems 10000
 */
ids: string[]
}
imageRef?: ArtifactRef
parentDatasetId?: string
datasetId: string
projectId: string
contentHash: string
createdAt: string
verification: "reported"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisDatasetView".
 */
export interface DesignAnalysisDatasetView {
dataset: DesignAnalysisDataset
conditionRevision: number
currentConditions: DesignAnalysisConditions
stale: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisConditionsUpdate".
 */
export interface DesignAnalysisConditionsUpdate {
expectedRevision: number
conditions: DesignAnalysisConditions
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisMetricCreate".
 */
export interface DesignAnalysisMetricCreate {
clientRequestId: string
datasetId: string
fieldId: string
statistic: ("sum" | "mean" | "min" | "max" | "count")
inclusionRules: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisMetric".
 */
export interface DesignAnalysisMetric {
clientRequestId: string
datasetId: string
fieldId: string
statistic: ("sum" | "mean" | "min" | "max" | "count")
inclusionRules: string
metricId: string
projectId: string
value: number
unit: string
quantity: string
sampleCount: number
missingCount: number
conditionsHash: string
producer: DesignAnalysisProducer
createdAt: string
verification: "reported"
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisMetricView".
 */
export interface DesignAnalysisMetricView {
metric: DesignAnalysisMetric
stale: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisCompare".
 */
export interface DesignAnalysisCompare {
leftMetricId: string
rightMetricId: string
normalization?: {
targetUnit: string
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisComparison".
 */
export interface DesignAnalysisComparison {
comparable: boolean
verified: false
/**
 * @minItems 0
 * @maxItems 10000
 */
reasons: string[]
left: DesignAnalysisMetricView
right: DesignAnalysisMetricView
normalized?: {
unit: string
left: number
right: number
conversion: ("identity" | "length_si" | "area_si" | "volume_si")
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisRenderStyle".
 */
export interface DesignAnalysisRenderStyle {
legend: {
palette: string
min: number
max: number
}
camera?: JsonObject
cut?: JsonObject
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisRenderCreate".
 */
export interface DesignAnalysisRenderCreate {
clientRequestId: string
datasetId: string
fieldId?: string
style: DesignAnalysisRenderStyle
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisRender".
 */
export interface DesignAnalysisRender {
clientRequestId: string
datasetId: string
fieldId?: string
style: DesignAnalysisRenderStyle
renderId: string
projectId: string
revision: number
evidenceKind: ("calculated" | "illustrative" | "image_only")
createdAt: string
updatedAt: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisRenderView".
 */
export interface DesignAnalysisRenderView {
render: DesignAnalysisRender
stale: boolean
requiresCalculation: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnalysisRenderUpdate".
 */
export interface DesignAnalysisRenderUpdate {
expectedRevision: number
style: DesignAnalysisRenderStyle
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowArtifactEvidence".
 */
export interface DesignWorkflowArtifactEvidence {
artifactRef: ArtifactRef
contentHash: string
sourceRunId: string
sourceExecutionId: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowNodeProjection".
 */
export interface DesignWorkflowNodeProjection {
/**
 * @maxItems 2000
 */
instancePath: string[]
affected: boolean
stale: boolean
/**
 * @maxItems 2000
 */
reasons: ("selected" | "definition_changed" | "upstream_changed" | "accepted_rerun" | "environment_changed" | "input_changed" | "baseline_changed" | "module_changed" | "outputs_unverified" | "adaptive_not_reusable" | "host_effect")[]
evidenceState: ("verified_history" | "unverified" | "reconciliation_required" | "unavailable")
/**
 * @maxItems 2000
 */
sourceExecutionIds: string[]
/**
 * @maxItems 2000
 */
artifacts: DesignWorkflowArtifactEvidence[]
reuse: ("not_applicable" | "history_only" | "blocked")
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunProjection".
 */
export interface DesignWorkflowRunProjection {
workflowRunId: string
snapshotId: string
comparedSnapshotId?: string
sourceWorkflowRunId?: string
mode: ("accepted" | "preview")
/**
 * @maxItems 2000
 */
affectedInstancePaths: string[][]
/**
 * @maxItems 2000
 */
nodes: DesignWorkflowNodeProjection[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignCodePackageBuildRequest".
 */
export interface DesignCodePackageBuildRequest {

}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignPortValue".
 */
export interface DesignPortValue {
portId: ProtocolId
schema: DesignPortSchema
value: JsonValue
valueHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunRebind".
 */
export interface DesignWorkflowRunRebind {
bindingId: ProtocolId
clientRequestId: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunRecovery".
 */
export interface DesignWorkflowRunRecovery {
workflowRunId: string
runPhase: RunPhase
runRevision: Revision
binding: {
state: ("current" | "rebind_required")
code?: string
bindingId: string
rebindings: number
}
/**
 * @maxItems 2000
 */
nodes: {
/**
 * @maxItems 2000
 */
instancePath: string[]
planning: ("deterministic" | "adaptive")
state: ("succeeded" | "pending" | "reconciliation_required" | "failed")
/**
 * @maxItems 2000
 */
executionIds: string[]
outputsRecorded: boolean
}[]
/**
 * @maxItems 2000
 */
unresolvedExecutionIds: string[]
/**
 * @maxItems 4
 */
nextActions: ("reconcile" | "rebind" | "resume" | "rerun")[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAvailabilityState".
 */
export interface DesignAvailabilityState {
archived: boolean
viewable: boolean
runnable: boolean
/**
 * @maxItems 2000
 */
reasons: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunAvailability".
 */
export interface DesignWorkflowRunAvailability {
workflowRunId: string
archived: boolean
viewable: boolean
runnable: boolean
/**
 * @maxItems 2000
 */
reasons: string[]
/**
 * @maxItems 2000
 */
nodes: {
/**
 * @maxItems 2000
 */
instancePath: string[]
archived: boolean
viewable: boolean
runnable: boolean
/**
 * @maxItems 2000
 */
reasons: string[]
}[]
}
/**
 * Read model of the controls governing an accepted workflow run. Every field is read from an existing authority (run, plan, ledger, worker usage, canvas adoption); reading it never schedules, cancels, pauses or adopts.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunControls".
 */
export interface DesignWorkflowRunControls {
workflowRunId: string
runPhase: RunPhase
runOutcome: (RunOutcome | null)
scheduling: {
order: ("sequential" | "durable_dag")
workPackageId: string
activeInstancePath: (string[] | null)
delegation: ("none" | "workers")
/**
 * @maxItems 2000
 */
workerExecutionIds: string[]
/**
 * @maxItems 2000
 */
writers: {
target: TargetAddress
/**
 * @maxItems 2000
 */
instancePaths: string[][]
/**
 * @maxItems 2000
 */
otherActiveRuns: {
workflowRunId: string
/**
 * @maxItems 2000
 */
instancePaths: string[][]
}[]
}[]
}
cancel: {
state: ("none" | "requested" | "reconciliation_required" | "confirmed")
requested: boolean
modelStopped: boolean
/**
 * @maxItems 1024
 */
executions: {
executionId: string
instancePath: (string[] | null)
cancelState: ("none" | "requested" | "acknowledged")
terminalConfirmed: boolean
}[]
}
workerUsage: ({
rawUsed: number
inputEquivalent: number
cost: (number | null)
priceIncomplete: boolean
cacheHitRatio: (number | null)
observedAt: number
} | null)
/**
 * @maxItems 2000
 */
nodes: {
/**
 * @maxItems 2000
 */
instancePath: string[]
effects: ("read_only" | "writes_host")
stepStatus: (string | null)
/**
 * @maxItems 2000
 */
executionIds: string[]
}[]
/**
 * @maxItems 2000
 */
adoption: {
areaId: string
artifactRef: ArtifactRef
instancePath: (string[] | null)
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowRunPortValues".
 */
export interface DesignWorkflowRunPortValues {
workflowRunId: string
/**
 * @maxItems 2000
 */
nodes: {
/**
 * @maxItems 2000
 */
instancePath: string[]
executionId: string
cacheKey: ContentHash
contentBaseline: (ContentHash | null)
/**
 * @maxItems 128
 */
outputs: DesignPortValue[]
}[]
/**
 * @maxItems 128
 */
publicOutputs: ({
portId: ProtocolId
/**
 * @maxItems 2000
 */
instancePath: string[]
valueHash: ContentHash
} | {
portId: ProtocolId
/**
 * @maxItems 2000
 */
instancePath: string[]
missing: true
})[]
/**
 * @maxItems 2000
 */
invalidations: {
/**
 * @maxItems 2000
 */
instancePath: string[]
reason: DesignCacheInvalidation
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignContentObservationRecord".
 */
export interface DesignContentObservationRecord {
executionId: ProtocolId
snapshotRef: ArtifactRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignContentObservation".
 */
export interface DesignContentObservation {
observationId: string
projectId: ProtocolId
identity: string
target: TargetAddress
generation: Revision
contentHash: ContentHash
byteLength: number
snapshotRef: ArtifactRef
executionId: string
sequence: number
observedAt: UtcTimestamp
previousContentHash?: ContentHash
changed: boolean
/**
 * Content changed while no ledgered write happened since the previous observation.
 */
externalEdit: boolean
/**
 * @maxItems 10000
 */
knownWrites: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignContentObservationReceipt".
 */
export interface DesignContentObservationReceipt {
observation: DesignContentObservation
/**
 * @maxItems 2000
 */
affectedRuns: {
workflowRunId: string
/**
 * @maxItems 2000
 */
instancePaths: string[][]
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignContentBaselineCheck".
 */
export interface DesignContentBaselineCheck {
target: TargetAddress
expectedContentHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignContentBaselineStatus".
 */
export interface DesignContentBaselineStatus {
status: "current"
observation: DesignContentObservation
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignGhInterface".
 */
export interface DesignGhInterface {
moduleRef: DesignModuleVersionRef
entry: string
report: DesignGhInterfaceReport
availability: DesignModuleAvailability
}
/**
 * Exact, hash-pinned controlled open of one GH module version for the existing execution path. Not a dispatch; native UI focus is reported unavailable.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeOpenPlan".
 */
export interface DesignNativeOpenPlan {
moduleRef: DesignModuleVersionRef
entry: {
path: string
artifactRef: ArtifactRef
contentHash: ContentHash
byteLength: number
format: ("gh" | "ghx")
}
call: OperationCall
/**
 * @minItems 1
 * @maxItems 1
 */
inputBindings: [InputBinding, ...(InputBinding)[]]
target: {
targetKind: "Grasshopper"
scope: "Host"
}
effects: {
mutability: "mutating"
/**
 * @maxItems 16
 */
declared: string[]
/**
 * @maxItems 16
 */
excluded: string[]
}
focus: {
capability: "focus_native_ui"
available: false
reason: "gh_canvas_focus_schedules_solution"
}
}
/**
 * Verified live binding of a GH module version to the document opened from its exact bytes; re-proven on every read.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleBinding".
 */
export interface DesignNativeModuleBinding {
moduleRef: DesignModuleVersionRef
projectId: ProtocolId
clientRequestId: ProtocolId
openExecutionId: ProtocolId
snapshotExecutionId: ProtocolId
snapshotRef: ArtifactRef
sourceTarget: TargetAddress
generation: Revision
documentId: Uuid
contentFingerprint: ContentHash
boundAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignNativeModuleRebind".
 */
export interface DesignNativeModuleRebind {
clientRequestId: ProtocolId
openExecutionId: ProtocolId
snapshotExecutionId: ProtocolId
snapshotRef: ArtifactRef
}
/**
 * Read-only view of the project's OpenSpec ledger, produced inside the project sandbox (cwd /project) by `openspec list --json` (changes) and `openspec list --specs --json` (specs). Entry shapes are owned by OpenSpec and passed through unchanged. initialized is false, and both lists are empty, when the project folder has no OpenSpec root yet.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectOpenSpecOverview".
 */
export interface ProjectOpenSpecOverview {
initialized: boolean
/**
 * @minItems 0
 * @maxItems 1024
 */
changes: JsonObject[]
/**
 * @minItems 0
 * @maxItems 1024
 */
specs: JsonObject[]
}
/**
 * One change or spec as produced inside the project sandbox by `openspec show <name> --type <kind> --json`; item is owned by OpenSpec and passed through unchanged.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectOpenSpecItem".
 */
export interface ProjectOpenSpecItem {
kind: ProjectOpenSpecKind
name: ProjectOpenSpecName
item: JsonObject
}
/**
 * One directory entry, as seen with lstat inside the project sandbox: a symbolic link is reported as symlink and not followed. size is in bytes.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFileEntry".
 */
export interface ProjectFileEntry {
name: string
path: ProjectFilePath
type: ("file" | "directory" | "symlink" | "other")
size: number
modifiedAt: UtcTimestamp
}
/**
 * Directory listing of a path inside the project folder, sorted directories first, then by name. truncated is true when the directory has more than 5000 entries and only the first 5000 are returned.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFileList".
 */
export interface ProjectFileList {
path: ProjectFilePath
/**
 * @minItems 0
 * @maxItems 5000
 */
entries: ProjectFileEntry[]
truncated: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignWorkflowVersionFreeze".
 */
export interface DesignWorkflowVersionFreeze {
clientRequestId: string
}
/**
 * One Grasshopper semantic anchor record in the project resource graph (host-integration 1.2). Never written into the user's GH file.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "GhAnchorRecord".
 */
export interface GhAnchorRecord {
anchorId: string
projectId: string
/**
 * Canonical live_document resource identity of the anchored GH document.
 */
resourceId: string
liveDocument: DesignLiveDocumentIdentity
name: string
instanceGuid: Uuid
componentGuid: Uuid
/**
 * Trimmed, Unicode NFC, case-folded.
 */
nickname: string
wireSignature: string
revision: number
documentGeneration: number
sourceExecutionId: ProtocolId
updatedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "GhAnchorList".
 */
export interface GhAnchorList {
/**
 * @maxItems 1000
 */
anchors: GhAnchorRecord[]
}
/**
 * Apply one completed, host-confirmed gh_anchor_set (create or replace) or gh_anchor_rebind execution to its anchor record with a revision compare-and-swap. expectedRevision 0 creates; an existing record requires its exact revision.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "GhAnchorWrite".
 */
export interface GhAnchorWrite {
executionId: ProtocolId
expectedRevision: Revision
}
/**
 * Save one model-derived plan/section/elevation/sheet representation (design-workflow 5.3). The representation body is validated by the domain: exact source model version, units, coordinate transform, view/level/cut, page mapping and element-mapping declaration. Identical content replays the latest version; changed content becomes the next immutable version.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationSave".
 */
export interface DesignRepresentationSave {
clientRequestId: ProtocolId
representation: JsonObject
}
/**
 * One immutable representation version with the current availability of its exact sources and whether native components may be addressed (never implied by a preview).
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationRecord".
 */
export interface DesignRepresentationRecord {
representationId: ProtocolId
projectId: ProtocolId
version: number
contentHash: ContentHash
representation: JsonObject
/**
 * @minItems 1
 * @maxItems 2
 */
sources: [{
artifactRef: ArtifactRef
availability: ("available" | "unavailable")
}, ...({
artifactRef: ArtifactRef
availability: ("available" | "unavailable")
})[]]
componentEdit: {
visualReferenceOnly: boolean
canDirectEditComponents: boolean
}
createdAt: UtcTimestamp
}
/**
 * An annotation on one exact representation version: its target view id/version, source model version and position in the view plane frame. It must restore against that version's view.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationAnnotationSave".
 */
export interface DesignRepresentationAnnotationSave {
clientRequestId: ProtocolId
annotation: JsonObject
}
/**
 * A stored annotation and its view context restored from the stored representation version (camera, level/cut, region and, with an explicit transform, the world position; otherwise unresolved).
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationAnnotationRecord".
 */
export interface DesignRepresentationAnnotationRecord {
annotationId: ProtocolId
projectId: ProtocolId
representationId: ProtocolId
representationVersion: number
annotation: JsonObject
restored: JsonObject
createdAt: UtcTimestamp
}
/**
 * The latest version of each representation in the project, optionally only those naming one exact source artifact version (model or sheet). Each entry is the same record as getDesignRepresentation.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationList".
 */
export interface DesignRepresentationList {
/**
 * @maxItems 200
 */
representations: DesignRepresentationRecord[]
}
/**
 * Annotations stored on one exact representation version, each restored from that stored version.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignRepresentationAnnotationList".
 */
export interface DesignRepresentationAnnotationList {
/**
 * @maxItems 500
 */
annotations: DesignRepresentationAnnotationRecord[]
}
/**
 * Provider options frozen into the job identity (canvas 11.8). faceLimit is one of the face tiers chosen by the generation_options gate or overridden by the person before paying; autoSize asks the provider for real-world metres; texture is always false; seed is set only by 换种子重新生成 (a new paid job). The service fills the defaults it sent (faceLimit 150000, autoSize true, texture false) so the job lists the effective option set.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationOptions".
 */
export interface CanvasModelGenerationOptions {
faceLimit?: number
autoSize?: boolean
texture?: boolean
seed?: number
}
/**
 * Direct 3D generation from a canvas card (task 11.8). sourceRef/page/options identify the one paid job; imageRef is the raster actually sent when the source is not a PNG/JPEG/WebP image (e.g. a rendered PDF page).
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationRequest".
 */
export interface CanvasModelGenerationRequest {
sourceRef: ArtifactRef
page?: number
imageRef?: ArtifactRef
options: CanvasModelGenerationOptions
origin?: CanvasModelGenerationOrigin
}
/**
 * The source card placement a generation was started from. The service places the result beside it when the job finishes; without it (or when it is gone) the service uses another placement of the same source card.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationOrigin".
 */
export interface CanvasModelGenerationOrigin {
areaId: ProtocolId
placementId: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationJob".
 */
export interface CanvasModelGenerationJob {
jobId: ProtocolId
provider: "tripo"
state: ("queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | "unknown")
sourceRef: ArtifactRef
page?: number
imageRef?: ArtifactRef
options: CanvasModelGenerationOptions
decision?: CanvasModelGenerationDecision
resultRef?: ArtifactRef2
meshRef?: ArtifactRef3
dimensions?: CanvasModelGenerationDimensions
creditsConsumed?: number
/**
 * Credits one paid call of this mode costs per the pinned Tripo record (image-to-model without texture: 20).
 */
estimatedCredits?: number
errorCode?: string
/**
 * An unknown/timed-out job that can be reconciled by query only; retrying never pays twice.
 */
reconcilable: boolean
origin?: CanvasModelGenerationOrigin
placement?: CanvasModelGenerationPlacement
/**
 * The person removed this job's placeholder (a failed or unplaced job); it stays in history.
 */
dismissed?: boolean
createdAt: UtcTimestamp
}
/**
 * Outcome of the generation_options decision gate for one card version and page: the fast-tier model saw the source image and the task context and chose a subject and face tier. fallback true means the gate did not answer (timeout, unavailable, invalid or low-confidence answer) and reason names why; the service then uses faceTier 150000.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationDecision".
 */
export interface CanvasModelGenerationDecision {
gate: "generation_options"
subject: ("massing" | "component" | "fine_detail" | "other")
faceTier: (40000 | 150000 | 300000)
sizeHint?: CanvasModelGenerationSizeHint
fallback: boolean
reason: string
model?: string
confidence?: number
latencyMs?: number
at: UtcTimestamp
}
/**
 * Approximate real-world bounding dimensions in metres judged from the source image by the generation_options gate, with the model's confidence. An estimate for comparison with the imported result, never a measurement.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationSizeHint".
 */
export interface CanvasModelGenerationSizeHint {
width: number
depth: number
height: number
confidence: number
}
/**
 * The generated GLB (immutable managed artifact).
 */
export interface ArtifactRef2 {
artifactId: ProtocolId
version: number
}
/**
 * Neutral mesh derived from the GLB for the hybrid-modeling pipeline.
 */
export interface ArtifactRef3 {
artifactId: ProtocolId
version: number
}
/**
 * Bounding box of the imported result mesh (metres, Z-up: width along x, depth along y, height along z). With autoSize the provider scaled the model to its estimate of real-world size, so these are an estimate to check, not a measurement.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationDimensions".
 */
export interface CanvasModelGenerationDimensions {
width: number
depth: number
height: number
unit: "m"
estimated: boolean
}
/**
 * Service-side placement of a finished generation (canvas 11.8): the result card placed once beside its source card and the confirmed iterated_from intent link (result -> source) saved once under relationId model-generation-<jobId>.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationPlacement".
 */
export interface CanvasModelGenerationPlacement {
state: ("placed" | "failed")
areaId?: ProtocolId
placementId?: string
resultResourceId?: string
sourceResourceId?: string
relationId?: string
errorCode?: string
at: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationList".
 */
export interface CanvasModelGenerationList {
/**
 * Hybrid modeling is enabled and a Tripo credential is configured.
 */
available: boolean
/**
 * @maxItems 256
 */
jobs: CanvasModelGenerationJob[]
}
/**
 * Asks the generation_options gate what to send for a card version and page before anything is paid. imageRef is the rendered raster when the source is not a PNG/JPEG/WebP image; origin names the task area whose intent gives the gate its task context. Idempotent per card version, page and input digest: the stored decision is returned without another model call.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationAdviceRequest".
 */
export interface CanvasModelGenerationAdviceRequest {
sourceRef: ArtifactRef
page?: number
imageRef?: ArtifactRef
origin?: CanvasModelGenerationOrigin
}
/**
 * What the service proposes to send: the gate decision, the options it implies (faceLimit = faceTier, autoSize true, texture false), the credits one paid call costs and the face tiers the person may choose instead.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CanvasModelGenerationAdvice".
 */
export interface CanvasModelGenerationAdvice {
decision: CanvasModelGenerationDecision
options: CanvasModelGenerationOptions
estimatedCredits: number
/**
 * @minItems 3
 * @maxItems 3
 */
faceTiers: [(40000 | 150000 | 300000), (40000 | 150000 | 300000), (40000 | 150000 | 300000), ...((40000 | 150000 | 300000))[]]
existingJobId?: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompletionBlocker".
 */
export interface CompletionBlocker {
blockedBy: ("host" | "capability" | "quota" | "auth")
code: string
message: string
next: CompletionNextAction
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectSettingsUpdate".
 */
export interface ProjectSettingsUpdate {
approvalMode: ApprovalMode
expectedRevision: Revision
formalSpecs?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompletionUnmet".
 */
export interface CompletionUnmet {
id: ProtocolId
kind: ("plan" | "visual" | "delivery" | "quality" | "worker" | "execution")
code: string
stepId?: ProtocolId
executionId?: ProtocolId
obligationId?: ProtocolId
message: string
next: CompletionNextAction
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompletionReport".
 */
export interface CompletionReport {
status: ("verified" | "blocked" | "unmet")
checkedRevision: number
/**
 * @maxItems 64
 */
unmet: CompletionUnmet[]
nextCursor?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CompletionRequest".
 */
export interface CompletionRequest {
summary: string
/**
 * @maxItems 128
 */
artifactRefs: ArtifactRef[]
disposition?: ("complete" | "blocked")
/**
 * @minItems 1
 * @maxItems 8
 */
blockers?: [CompletionBlocker, ...(CompletionBlocker)[]]
cursor?: string
}
export interface UploadIntentStatus1 {
state: ("pending" | "received" | "completed")
ticket: UploadTicket
received?: UploadReceivedContent
completed?: UploadCompleteResponse
}
export interface UploadReceivedContent {
size: number
contentHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferRequest".
 */
export interface LocalTransferRequest {
clientRequestId: ProtocolId
deviceId: ProtocolId
name: string
mediaType: string
size: number
contentHash: ContentHash
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferTicket".
 */
export interface LocalTransferTicket {
transferId: ProtocolId
descriptor: LocalTransferDescriptor
challengeNonce: string
uploadToken: string
expiresAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferProof".
 */
export interface LocalTransferProof {
transferId: ProtocolId
connectorInstanceId: ProtocolId
proof: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalTransferRegister".
 */
export interface LocalTransferRegister {
fileRef: DeviceFileRef
}
export interface LocalTransferStatus1 {
transferId: ProtocolId
state: ("pending" | "authorized" | "completed")
ticket: LocalTransferTicket
fileRef?: DeviceFileRef
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceInputPrepare".
 */
export interface DeviceInputPrepare {
clientRequestId: ProtocolId
deviceId: ProtocolId
/**
 * @minItems 1
 * @maxItems 128
 */
fileRefs: [DeviceFileRef, ...(DeviceFileRef)[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DeviceInputLease".
 */
export interface DeviceInputLease {
leaseId: ProtocolId
projectId: ProtocolId
deviceId: ProtocolId
/**
 * @minItems 1
 * @maxItems 128
 */
fileRefs: [DeviceFileRef, ...(DeviceFileRef)[]]
expiresAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExtensionProfileUpdate".
 */
export interface ExtensionProfileUpdate {
expectedRevision: Revision
extensions: ExtensionNames
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ConversationExtensions".
 */
export interface ConversationExtensions {
conversationId: ProtocolId
revision: Revision
extensions: ExtensionNames
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "SnapshotRefreshRequest".
 */
export interface SnapshotRefreshRequest {
reason: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DurableBranchRequest".
 */
export interface DurableBranchRequest {
title: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DurableResetRequest".
 */
export interface DurableResetRequest {
handoff?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DurableAbortRequest".
 */
export interface DurableAbortRequest {

}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RuntimeCutoverRequest".
 */
export interface RuntimeCutoverRequest {
dryRun?: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "RuntimeRollbackRequest".
 */
export interface RuntimeRollbackRequest {

}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "BarrierPlan".
 */
export interface BarrierPlan {
projectId: ProtocolId
barrierId: ProtocolId
conversationIds: ProtocolId[]
runIds: ProtocolId[]
abortedRunIds: ProtocolId[]
closedConversationIds: ProtocolId[]
status: ("draining" | "complete")
startedAt: UtcTimestamp
dryRun: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AdvisoryReviewWaiver".
 */
export interface AdvisoryReviewWaiver {
/**
 * @minItems 1
 * @maxItems 64
 */
waive: [{
obligationId: string
reason: string
}, ...({
obligationId: string
reason: string
})[]]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AdvisoryReviews".
 */
export interface AdvisoryReviews {
planRevision: number
/**
 * @maxItems 512
 */
obligations: {
obligationId: string
required: boolean
state: ("pass" | "fail" | "unknown" | "pending" | "waived")
reason: (string | null)
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "WebCapabilityCatalog".
 */
export interface WebCapabilityCatalog {
/**
 * @maxItems 64
 */
runtimeEnvironments?: HostRuntimeObservation[]
deviceId: ProtocolId
catalogHash: ContentHash
observedAt: (UtcTimestamp | null)
completeness: ("complete" | "partial" | "unknown")
routerStatus: ("Ready" | "Unknown" | "NotAdvertised")
hostStatus: ("Ready" | "Unknown" | "NotAdvertised")
/**
 * @minItems 0
 * @maxItems 4096
 */
operations: OperationCapability[]
/**
 * @minItems 0
 * @maxItems 3
 */
codeLanes: ("CSharpCode" | "GhCode" | "CSharpCodePackage")[]
supportsHostContinuation: false
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DurableWorkerTaskView".
 */
export interface DurableWorkerTaskView {
tasks: {
id: number
kind: ("aimo.worker" | "aimo.worker_supervisor")
runId?: string
purpose?: string
owner?: number
abortRequested: boolean
state: {
status: ("pending" | "running" | "waiting" | "completing")
phase?: string
}
}[]
results: {
[k: string]: {
runId?: string
supervisorId?: number
purpose?: string
state?: string
reason?: string
}
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AnchorScopeSuggestionRequest".
 */
export interface AnchorScopeSuggestionRequest {
kind: "intent"
target: ({
type: "artifact.region"
artifactRef: ArtifactRef
pageId: string
box: {
x: number
y: number
w: number
h: number
}
annotationId?: string
} | {
type: "artifact.text"
artifactRef: ArtifactRef
excerpt: string
start?: number
end?: number
} | {
type: "artifact.whole"
artifactRef: ArtifactRef
})
text: string
areaId?: ProtocolId
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AnchorScopeSuggestion".
 */
export interface AnchorScopeSuggestion {
scope: ("persistent" | "turn")
reason: string
confidence?: number
fallback: boolean
reasonCode?: ("gate_unavailable" | "gate_failed" | "timeout" | "invalid_option" | "low_confidence" | "port_fallback")
suggestedAt: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "IfcSuggestionV1".
 */
export interface IfcSuggestionV1 {
schemaVersion: "aimo/ifc-suggestion/v1"
document: DesignLiveDocumentIdentity
/**
 * @minItems 0
 * @maxItems 200
 */
objects: {
objectId: Uuid
fingerprint: ContentHash
ifcClass: ("IfcWall" | "IfcColumn" | "IfcBeam" | "IfcSlab" | "IfcDoor" | "IfcWindow" | "IfcStair" | "IfcStairFlight" | "IfcRoof" | "IfcRailing" | "IfcCurtainWall" | "IfcSpace" | "IfcFurniture" | "IfcBuildingElementProxy" | "IfcFooting" | "IfcPile" | "IfcRamp" | "IfcRampFlight" | "IfcMember" | "IfcPlate" | "IfcCovering" | "IfcChimney" | "IfcShadingDevice" | "IfcBuildingElementPart" | "IfcDiscreteAccessory" | "IfcFastener" | "IfcMechanicalFastener" | "IfcReinforcingBar" | "IfcReinforcingMesh" | "IfcTendon" | "IfcTendonAnchor" | "IfcTransportElement" | "IfcElectricAppliance" | "IfcGeographicElement" | "IfcDistributionChamberElement" | "IfcAirTerminal" | "IfcAirTerminalBox" | "IfcBoiler" | "IfcChiller" | "IfcCoil" | "IfcCompressor" | "IfcCondenser" | "IfcCooledBeam" | "IfcCoolingTower" | "IfcDamper" | "IfcDuctFitting" | "IfcDuctSegment" | "IfcDuctSilencer" | "IfcFan" | "IfcFilter" | "IfcHeatExchanger" | "IfcHumidifier" | "IfcPipeFitting" | "IfcPipeSegment" | "IfcPump" | "IfcSanitaryTerminal" | "IfcTank" | "IfcValve" | "IfcWasteTerminal")
predefinedType?: string
name: string
function: string
/**
 * @minItems 0
 * @maxItems 6
 */
psets: {
pset: string
property: string
value: string
unit?: string
}[]
confidence: number
/**
 * @minItems 0
 * @maxItems 3
 */
evidence: string[]
by: ("luna" | "sol")
}[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapturePasteRequest".
 */
export interface CapturePasteRequest {
record: ViewCaptureRecord
imagePngBase64: string
position?: {
x: number
y: number
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "CapturePasteResponse".
 */
export interface CapturePasteResponse {
captureId: Uuid
imageRef?: ArtifactRef
recordRef: ArtifactRef
projectId: ProtocolId
areaId: ProtocolId
deviceId: ProtocolId
restoreUnavailable: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignVerificationIssue".
 */
export interface DesignVerificationIssue {
code: string
message: string
path?: string
line?: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignEvaluation".
 */
export interface DesignEvaluation {
criterionId: string
definitionDigest: string
dependencyFingerprint: string
verdict: ("satisfied" | "violated" | "unknown" | "stale")
reasonCode: string
evidenceRefs: string[]
evaluatedAt: string
observedAt?: string
freshUntil?: string
nextAction: string
observed?: number
expected?: number
unit?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignVerdictCounts".
 */
export interface DesignVerdictCounts {
satisfied: number
violated: number
unknown: number
stale: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignAnchorObservation".
 */
export interface DesignAnchorObservation {
target: DesignCriterionTarget
resolution: ("found" | "candidates" | "rebind_proposed" | "anchor_not_found" | "unknown")
freshness: ("current" | "stale" | "unavailable")
observedAt?: string
generation?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignVerificationProjection".
 */
export interface DesignVerificationProjection {
scope: DesignBasisScope
criteria: DesignCriterion[]
evaluations: DesignEvaluation[]
coverage: ("complete" | "undefined" | "known-none" | "unavailable")
counts: {
required: DesignVerdictCounts
advisory: DesignVerdictCounts
}
readiness: ("ready" | "unresolved")
issues: DesignVerificationIssue[]
generatedAt: string
anchors?: DesignAnchorObservation[]
requirements?: DesignBasisRequirement[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardRef".
 */
export interface DesignStoryboardRef {
kind: ("requirement" | "direction" | "decision" | "artifact" | "criterion")
projectId: string
id: string
version: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardIssue".
 */
export interface DesignStoryboardIssue {
code: string
message: string
chapterId?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardHistorical".
 */
export interface DesignStoryboardHistorical {
ref: DesignStoryboardRef
title: string
text?: string
confirmedDecision?: boolean
rationale?: string
evidenceRefs?: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardCurrent".
 */
export interface DesignStoryboardCurrent {
criterionId: string
definitionDigest: string
verdict: ("satisfied" | "violated" | "unknown" | "stale")
reasonCode: string
evidenceRefs: string[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardReference".
 */
export interface DesignStoryboardReference {
ref: DesignStoryboardRef
historical?: DesignStoryboardHistorical
current?: DesignStoryboardCurrent
changed?: boolean
issue?: DesignStoryboardIssue
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardChapter".
 */
export interface DesignStoryboardChapter {
chapterId: string
caption: string
status: ("draft" | "confirmed")
refs: DesignStoryboardRef[]
references: DesignStoryboardReference[]
issues: DesignStoryboardIssue[]
decisionRationale?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardProjection".
 */
export interface DesignStoryboardProjection {
projectId: string
sourceDigest: (string | null)
chapters: DesignStoryboardChapter[]
issues: DesignStoryboardIssue[]
available: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignVerificationEvidence".
 */
export interface DesignVerificationEvidence {
reference: string
kind: ("execution" | "visual_review" | "human_review")
executionId?: string
review?: VisualReview
artifactRefs: ArtifactRef[]
humanReview?: DesignHumanReviewReceipt
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignHumanReviewReceipt".
 */
export interface DesignHumanReviewReceipt {
runId: string
inputRequestId: string
questionId: string
principalId: string
acceptedAt: string
decision: ("pass" | "revise")
prompt: string
binding: DesignHumanReviewBinding
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopedMcpServerList".
 */
export interface ScopedMcpServerList {
/**
 * @maxItems 128
 */
servers: ScopedMcpServer[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "LocalAgentJobList".
 */
export interface LocalAgentJobList {
/**
 * @maxItems 1000
 */
jobs: LocalAgentJob[]
}
export interface LocalAgentAction1 {
requestId: string
action: ("start" | "status" | "cancel" | "result")
jobId?: string
operation?: LocalToolOperation
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopedMcpCall".
 */
export interface ScopedMcpCall {
serverId: string
toolName: string
arguments: JsonObject
requestId: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ScopedMcpResult".
 */
export interface ScopedMcpResult {
status: ("succeeded" | "failed" | "unknown")
result?: JsonObject
error?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "DesignStoryboardSave".
 */
export interface DesignStoryboardSave {
expectedSourceDigest: string
/**
 * @maxItems 200
 */
draft: {
chapterId: string
caption: string
status: ("draft" | "confirmed")
}[]
}
/**
 * Recorded assistant and worker model usage for the authenticated principal. Costs are catalog estimates, not billed charges; excludes auxiliary model calls and legacy conversations.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AccountUsage".
 */
export interface AccountUsage {
calls: number
inputTokens: number
outputTokens: number
cacheReadTokens: number
cacheWriteTokens: number
totalTokens: number
missingCostCalls: number
estimatedCostUsd: number
asOf: UtcTimestamp
periodStart: (UtcTimestamp | null)
periodEnd: (UtcTimestamp | null)
scope: "durable-assistant-and-workers"
currency: "USD"
costBasis: "recorded-catalog-estimate"
/**
 * @minItems 2
 * @maxItems 2
 */
excluded: [("auxiliary-model-calls" | "legacy-conversations"), ("auxiliary-model-calls" | "legacy-conversations"), ...(("auxiliary-model-calls" | "legacy-conversations"))[]]
models: AccountModelUsage[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AccountModelUsage".
 */
export interface AccountModelUsage {
calls: number
inputTokens: number
outputTokens: number
cacheReadTokens: number
cacheWriteTokens: number
totalTokens: number
missingCostCalls: number
estimatedCostUsd: number
provider: string
model: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderBinding".
 */
export interface ProjectFolderBinding {
workspaceId: string
deviceId: string
principalId: string
projectId: string
grantRevision: number
readOnly: boolean
label: string
enabled: boolean
availability: ("available" | "revoked" | "unavailable")
authorizationId: string
state: ("authorized" | "revoking" | "revoked")
reason?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderDevice".
 */
export interface ProjectFolderDevice {
deviceId: string
displayName: string
connectionState: ("online" | "offline" | "revoked" | "incompatible")
supportsProjectFolderAuthorization: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderList".
 */
export interface ProjectFolderList {
principalId: string
projectId: string
revision: number
defaultWorkspaceId?: string
/**
 * @maxItems 128
 */
folders: ProjectFolderBinding[]
/**
 * @maxItems 128
 */
devices: ProjectFolderDevice[]
/**
 * @maxItems 128
 */
requests: FolderAuthorizationRequest[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderAuthorizationCreate".
 */
export interface ProjectFolderAuthorizationCreate {
requestId: string
deviceId: string
readOnly: boolean
pathHint?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderDefaultUpdate".
 */
export interface ProjectFolderDefaultUpdate {
workspaceId: (string | null)
expectedRevision: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ProjectFolderRevoke".
 */
export interface ProjectFolderRevoke {
expectedRevision: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceCommand".
 */
export interface ExperienceCommand {
method: string
args: {
[k: string]: unknown
}
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceResponse".
 */
export interface ExperienceResponse {
result: unknown
}
/**
 * One experience library: a project library (libraryId = projectId) or the account-level shared library (libraryId = shared).
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceLibrary".
 */
export interface ExperienceLibrary {
libraryId: ProtocolId
kind: ("project" | "shared")
projectId?: ProtocolId
name: string
enabled: boolean
entryCount: number
updatedAt?: UtcTimestamp
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceLibraryList".
 */
export interface ExperienceLibraryList {
/**
 * @maxItems 1000
 */
libraries: ExperienceLibrary[]
autoCapture: boolean
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceLibraryUpdate".
 */
export interface ExperienceLibraryUpdate {
enabled: boolean
}
/**
 * A library entry as listed: its identity, revision, kind, evidence level (observed entries are unverified) and lifecycle state.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntrySummary".
 */
export interface ExperienceEntrySummary {
entryId: ProtocolId
libraryId: ProtocolId
revision: number
kind: ("asked" | "worked" | "failed" | "parameter" | "method" | "host_fact" | "manual")
title: string
summary: string
evidenceLevel: ("verified" | "observed")
state: ("candidate" | "published" | "stale" | "archived" | "rejected" | "revoked" | "superseded")
createdAt: UtcTimestamp
updatedAt: UtcTimestamp
originProjectId?: ProtocolId
recalledCount: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryList".
 */
export interface ExperienceEntryList {
libraryId: ProtocolId
/**
 * @maxItems 200
 */
entries: ExperienceEntrySummary[]
total: number
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntrySource".
 */
export interface ExperienceEntrySource {
runId: ProtocolId
projectId: ProtocolId
capturedAt: UtcTimestamp
trigger: ("run_completed" | "manual")
/**
 * @maxItems 32
 */
artifactRefs: ArtifactRef[]
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryVersion".
 */
export interface ExperienceEntryVersion {
revision: number
state: ("candidate" | "published" | "stale" | "archived" | "rejected" | "revoked" | "superseded")
at: UtcTimestamp
actor: string
reason: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryRecall".
 */
export interface ExperienceEntryRecall {
runId: ProtocolId
projectId: ProtocolId
at: UtcTimestamp
}
/**
 * Entry detail: summary, detail text, facts, the runs and artifacts it came from, its revision history and the runs that recalled it.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryDetail".
 */
export interface ExperienceEntryDetail {
entry: ExperienceEntrySummary
detail?: string
/**
 * @maxItems 12
 */
facts: string[]
/**
 * @maxItems 32
 */
sources: ExperienceEntrySource[]
/**
 * @maxItems 64
 */
versions: ExperienceEntryVersion[]
/**
 * @maxItems 100
 */
recalledIn: ExperienceEntryRecall[]
supersededBy?: ProtocolId
/**
 * @maxItems 32
 */
supersedes?: ProtocolId[]
}
/**
 * The only manual capture: one entry built from a finished run and an optional note, without a model call.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryWrite".
 */
export interface ExperienceEntryWrite {
projectId: ProtocolId
runId: ProtocolId
note?: string
}
/**
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "ExperienceEntryLifecycle".
 */
export interface ExperienceEntryLifecycle {
libraryId: ProtocolId
action: ("archive" | "restore")
expectedRevision: number
}
/**
 * Publishes a human-authored anchor revision (confirmation or definition change). The server stamps the signed-in principal as the author and validates the content as aimo/anchor-entity/v1.
 *
 * This interface was referenced by `ProtocolRegistry`'s JSON-Schema
 * via the `definition` "AnchorPublishRequest".
 */
export interface AnchorPublishRequest {
parentAnchorRef?: (ArtifactRef | null)
content: string
}
