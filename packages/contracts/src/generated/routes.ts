// GENERATED from OpenSpec protocol/*.json. Do not edit. Run npm run generate -w @aimo/contracts.
export const routeRegistry = [
  {
    "operationId": "listCanvasTaskAreas",
    "method": "GET",
    "path": "/api/v1/projects/{id}/task-areas",
    "requestSchema": null,
    "responseSchema": "CanvasTaskAreaList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createCanvasTaskArea",
    "method": "POST",
    "path": "/api/v1/projects/{id}/task-areas",
    "requestSchema": "CanvasTaskAreaCreate",
    "responseSchema": "CanvasTaskArea",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "executeCanvasDocumentAction",
    "method": "POST",
    "path": "/api/v1/projects/{id}/document-actions",
    "requestSchema": "CanvasDocumentAction",
    "responseSchema": "CanvasDocumentActionReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getCanvasTaskArea",
    "method": "GET",
    "path": "/api/v1/task-areas/{id}",
    "requestSchema": null,
    "responseSchema": "CanvasTaskArea",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateCanvasTaskArea",
    "method": "PATCH",
    "path": "/api/v1/task-areas/{id}",
    "requestSchema": "CanvasTaskAreaUpdate",
    "responseSchema": "CanvasTaskArea",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "submitCanvasVisualAction",
    "method": "POST",
    "path": "/api/v1/task-areas/{id}/actions",
    "requestSchema": "CanvasVisualAction",
    "responseSchema": "CanvasVisualActionReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "resolveDesignResourceLink",
    "method": "POST",
    "path": "/api/v1/design-resource-links/resolve",
    "requestSchema": "DesignResourceLink",
    "responseSchema": "DesignResolvedResourceLink",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "copyDesignWorkflow",
    "method": "POST",
    "path": "/api/v1/design-workflows/{id}/copy",
    "requestSchema": "DesignWorkflowCopy",
    "responseSchema": "DesignWorkflowView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignWorkflows",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-workflows",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createDesignWorkflow",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-workflows",
    "requestSchema": "DesignWorkflowCreate",
    "responseSchema": "DesignWorkflowView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflow",
    "method": "GET",
    "path": "/api/v1/design-workflows/{id}",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateDesignWorkflow",
    "method": "PATCH",
    "path": "/api/v1/design-workflows/{id}",
    "requestSchema": "DesignWorkflowDraftUpdate",
    "responseSchema": "DesignWorkflowDraft",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "publishDesignWorkflow",
    "method": "POST",
    "path": "/api/v1/design-workflows/{id}/versions",
    "requestSchema": "DesignWorkflowPublish",
    "responseSchema": "DesignWorkflowVersion",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowVersion",
    "method": "GET",
    "path": "/api/v1/design-workflows/{id}/versions/{version}",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowVersion",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "freezeDesignWorkflowVersion",
    "method": "POST",
    "path": "/api/v1/design-workflows/{id}/versions/{version}/snapshots",
    "requestSchema": "DesignWorkflowVersionFreeze",
    "responseSchema": "DesignWorkflowSnapshot",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "validateDesignWorkflow",
    "method": "GET",
    "path": "/api/v1/design-workflows/{id}/validate",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowValidation",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "submitDesignWorkflowRun",
    "method": "POST",
    "path": "/api/v1/design-workflow-runs",
    "requestSchema": "DesignWorkflowRunSubmit",
    "responseSchema": "DesignWorkflowRun",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "rerunDesignWorkflow",
    "method": "POST",
    "path": "/api/v1/design-workflow-runs/rerun",
    "requestSchema": "DesignWorkflowPartialRerunSubmit",
    "responseSchema": "DesignWorkflowRun",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRun",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRun",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "freezeDesignWorkflowBindings",
    "method": "POST",
    "path": "/api/v1/design-workflow-snapshots/{id}/bindings",
    "requestSchema": "DesignBindingFreeze",
    "responseSchema": "DesignBindingSnapshot",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "freezeDesignWorkflow",
    "method": "POST",
    "path": "/api/v1/design-workflows/{id}/snapshots",
    "requestSchema": "DesignWorkflowFreeze",
    "responseSchema": "DesignWorkflowSnapshot",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowEvents",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-workflow-events",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowEvents",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignModules",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-modules",
    "requestSchema": null,
    "responseSchema": "DesignModuleList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createDesignModule",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-modules",
    "requestSchema": "DesignModuleCreate",
    "responseSchema": "DesignModuleView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignModule",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}",
    "requestSchema": null,
    "responseSchema": "DesignModuleView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateDesignModule",
    "method": "PATCH",
    "path": "/api/v1/design-modules/{id}",
    "requestSchema": "DesignModuleUpdate",
    "responseSchema": "DesignModuleView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignModuleVersion",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}",
    "requestSchema": null,
    "responseSchema": "DesignModuleVersion",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignModuleAvailability",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}/availability",
    "requestSchema": null,
    "responseSchema": "DesignModuleAvailability",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignResourceGraph",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-resources",
    "requestSchema": null,
    "responseSchema": "DesignResourceGraph",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createDesignResource",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-resources",
    "requestSchema": "DesignResourceCreate",
    "responseSchema": "DesignResource",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "mutateDesignResource",
    "method": "PATCH",
    "path": "/api/v1/design-resources/{id}",
    "requestSchema": "DesignResourceMutation",
    "responseSchema": "DesignResource",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "copyDesignResource",
    "method": "POST",
    "path": "/api/v1/design-resources/{id}/copies",
    "requestSchema": "DesignResourceCopy",
    "responseSchema": "DesignResource",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignDocumentVersions",
    "method": "GET",
    "path": "/api/v1/design-resources/{id}/versions",
    "requestSchema": null,
    "responseSchema": "DesignDocumentVersionPage",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateDesignGraphRelation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-relations",
    "requestSchema": "DesignGraphRelationUpdate",
    "responseSchema": "DesignGraphRelation",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listKnowledge",
    "method": "GET",
    "path": "/api/v1/projects/{id}/knowledge",
    "requestSchema": null,
    "responseSchema": "KnowledgeList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "enqueueKnowledge",
    "method": "POST",
    "path": "/api/v1/projects/{id}/knowledge",
    "requestSchema": "KnowledgeEnqueueRequest",
    "responseSchema": "KnowledgeJob",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "searchKnowledge",
    "method": "POST",
    "path": "/api/v1/projects/{id}/knowledge/search",
    "requestSchema": "KnowledgeSearchRequest",
    "responseSchema": "KnowledgeSearchResult",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getKnowledgeJob",
    "method": "GET",
    "path": "/api/v1/knowledge-jobs/{id}",
    "requestSchema": null,
    "responseSchema": "KnowledgeJob",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "removeKnowledge",
    "method": "DELETE",
    "path": "/api/v1/projects/{id}/knowledge/{sourceId}",
    "requestSchema": null,
    "responseSchema": null,
    "successStatus": 204,
    "auth": "session"
  },
  {
    "operationId": "getWorkerModels",
    "method": "GET",
    "path": "/api/v1/worker-models",
    "requestSchema": null,
    "responseSchema": "WorkerModelCatalog",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "controlWorker",
    "method": "POST",
    "path": "/api/v1/runs/{id}/workers/control",
    "requestSchema": "WorkerControlRequest",
    "responseSchema": "WorkerTaskList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "authProviders",
    "method": "GET",
    "path": "/api/v1/auth/providers",
    "requestSchema": null,
    "responseSchema": "AuthProviders",
    "successStatus": 200,
    "auth": "none"
  },
  {
    "operationId": "googleLoginStart",
    "method": "POST",
    "path": "/api/v1/auth/google/start",
    "requestSchema": "GoogleLoginStart",
    "responseSchema": "AuthorizationRedirect",
    "successStatus": 200,
    "auth": "none"
  },
  {
    "operationId": "googleLoginCallback",
    "method": "GET",
    "path": "/api/v1/auth/google/callback",
    "requestSchema": null,
    "responseSchema": null,
    "successStatus": 302,
    "auth": "none"
  },
  {
    "operationId": "connectorLoginStart",
    "method": "POST",
    "path": "/connector/v1/login",
    "requestSchema": "ConnectorLoginStart",
    "responseSchema": "ConnectorLoginTicket",
    "successStatus": 201,
    "auth": "none"
  },
  {
    "operationId": "deviceAuthorization",
    "method": "GET",
    "path": "/api/v1/device-authorizations/{id}",
    "requestSchema": null,
    "responseSchema": "DeviceAuthorizationView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "deviceAuthorizationDecision",
    "method": "POST",
    "path": "/api/v1/device-authorizations/{id}/decision",
    "requestSchema": "DeviceAuthorizationDecision",
    "responseSchema": "AuthorizationRedirect",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "connectorLoginExchange",
    "method": "POST",
    "path": "/connector/v1/login/token",
    "requestSchema": "ConnectorLoginExchange",
    "responseSchema": "ConnectorCredentials",
    "successStatus": 200,
    "auth": "none"
  },
  {
    "operationId": "login",
    "method": "POST",
    "path": "/api/v1/auth/session",
    "requestSchema": "LoginRequest",
    "responseSchema": "AuthSession",
    "successStatus": 200,
    "auth": "none"
  },
  {
    "operationId": "getSession",
    "method": "GET",
    "path": "/api/v1/auth/session",
    "requestSchema": null,
    "responseSchema": "AuthSession",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "logout",
    "method": "DELETE",
    "path": "/api/v1/auth/session",
    "requestSchema": null,
    "responseSchema": null,
    "successStatus": 204,
    "auth": "session"
  },
  {
    "operationId": "createProject",
    "method": "POST",
    "path": "/api/v1/projects",
    "requestSchema": "CreateProjectRequest",
    "responseSchema": "Project",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "listProjects",
    "method": "GET",
    "path": "/api/v1/projects",
    "requestSchema": null,
    "responseSchema": "ProjectList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getProject",
    "method": "GET",
    "path": "/api/v1/projects/{id}",
    "requestSchema": null,
    "responseSchema": "Project",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listConversations",
    "method": "GET",
    "path": "/api/v1/projects/{id}/conversations",
    "requestSchema": null,
    "responseSchema": "ConversationList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createConversation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/conversations",
    "requestSchema": "CreateConversationRequest",
    "responseSchema": "Conversation",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "createBoard",
    "method": "POST",
    "path": "/api/v1/projects/{id}/boards",
    "requestSchema": "CreateBoardRequest",
    "responseSchema": "Board",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "getBoard",
    "method": "GET",
    "path": "/api/v1/boards/{id}",
    "requestSchema": null,
    "responseSchema": "Board",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "patchBoard",
    "method": "PATCH",
    "path": "/api/v1/boards/{id}",
    "requestSchema": "BoardPatch",
    "responseSchema": "Board",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getConversation",
    "method": "GET",
    "path": "/api/v1/conversations/{id}",
    "requestSchema": null,
    "responseSchema": "Conversation",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "submitRun",
    "method": "POST",
    "path": "/api/v1/conversations/{id}/runs",
    "requestSchema": "RunIntent",
    "responseSchema": "RunReceipt",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "getRun",
    "method": "GET",
    "path": "/api/v1/runs/{id}",
    "requestSchema": null,
    "responseSchema": "Run",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "cancelRun",
    "method": "POST",
    "path": "/api/v1/runs/{id}/cancel",
    "requestSchema": "CancelRequest",
    "responseSchema": "Run",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "answerInput",
    "method": "POST",
    "path": "/api/v1/runs/{id}/inputs",
    "requestSchema": "InputResponseRequest",
    "responseSchema": "RunReceipt",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "decideTaskAction",
    "method": "POST",
    "path": "/api/v1/runs/{id}/task-actions/{actionId}",
    "requestSchema": "TaskActionDecision",
    "responseSchema": "RunReceipt",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "executeNoticeAction",
    "method": "POST",
    "path": "/api/v1/runs/{id}/notices/{executionId}/actions",
    "requestSchema": "ExecutionNoticeActionRequest",
    "responseSchema": "ExecutionNotice",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "reconcileRun",
    "method": "POST",
    "path": "/api/v1/runs/{id}/reconcile",
    "requestSchema": "ReconcileRunRequest",
    "responseSchema": "Run",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "resumeRun",
    "method": "POST",
    "path": "/api/v1/runs/{id}/resume",
    "requestSchema": "ResumeRequest",
    "responseSchema": "RunReceipt",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "resolveTargetRecovery",
    "method": "POST",
    "path": "/api/v1/runs/{id}/target-recovery",
    "requestSchema": "TargetRecoveryRequest",
    "responseSchema": "Run",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "closeTracking",
    "method": "POST",
    "path": "/api/v1/runs/{id}/close-tracking",
    "requestSchema": "CloseTrackingRequest",
    "responseSchema": "RunReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "closeTransfer",
    "method": "POST",
    "path": "/api/v1/runs/{id}/close-transfer",
    "requestSchema": "CloseTransferRequest",
    "responseSchema": "RunReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "conversationEvents",
    "method": "GET",
    "path": "/api/v1/conversations/{id}/events",
    "requestSchema": null,
    "responseSchema": "ProductEvent",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDevices",
    "method": "GET",
    "path": "/api/v1/devices",
    "requestSchema": null,
    "responseSchema": "DeviceList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listTargets",
    "method": "GET",
    "path": "/api/v1/devices/{id}/targets",
    "requestSchema": null,
    "responseSchema": "TargetList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getCapabilities",
    "method": "GET",
    "path": "/api/v1/devices/{id}/capabilities",
    "requestSchema": null,
    "responseSchema": "WebCapabilityCatalog",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createUpload",
    "method": "POST",
    "path": "/api/v1/projects/{id}/uploads",
    "requestSchema": "UploadRequest",
    "responseSchema": "UploadTicket",
    "successStatus": 201,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "putUpload",
    "method": "PUT",
    "path": "/api/v1/uploads/{id}/content",
    "requestSchema": "binary",
    "responseSchema": "UploadContentReceipt",
    "successStatus": 200,
    "auth": "uploadTicket"
  },
  {
    "operationId": "completeUpload",
    "method": "POST",
    "path": "/api/v1/uploads/{id}/complete",
    "requestSchema": "UploadCompleteRequest",
    "responseSchema": "UploadCompleteResponse",
    "successStatus": 200,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "listArtifacts",
    "method": "GET",
    "path": "/api/v1/projects/{id}/artifacts",
    "requestSchema": null,
    "responseSchema": "ArtifactList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getArtifact",
    "method": "GET",
    "path": "/api/v1/artifacts/{id}",
    "requestSchema": null,
    "responseSchema": "Artifact",
    "successStatus": 200,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "createDownloadTicket",
    "method": "POST",
    "path": "/api/v1/artifacts/{id}/download-ticket",
    "requestSchema": "DownloadTicketRequest",
    "responseSchema": "DownloadTicket",
    "successStatus": 200,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "downloadContent",
    "method": "GET",
    "path": "/api/v1/artifact-content/{ticket}",
    "requestSchema": null,
    "responseSchema": "binary",
    "successStatus": 200,
    "auth": "downloadTicket"
  },
  {
    "operationId": "pairConnector",
    "method": "POST",
    "path": "/connector/v1/pair",
    "requestSchema": "ConnectorPairRequest",
    "responseSchema": "ConnectorCredentials",
    "successStatus": 201,
    "auth": "pairingCode"
  },
  {
    "operationId": "getExecutionResult",
    "method": "GET",
    "path": "/api/v1/executions/{id}",
    "requestSchema": null,
    "responseSchema": "ExecutionResult",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createPairing",
    "method": "POST",
    "path": "/api/v1/device-pairings",
    "requestSchema": "PairingRequest",
    "responseSchema": "PairingTicket",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "revokeDevice",
    "method": "DELETE",
    "path": "/api/v1/devices/{deviceId}",
    "requestSchema": null,
    "responseSchema": null,
    "successStatus": 204,
    "auth": "session"
  },
  {
    "operationId": "getWorkingSet",
    "method": "GET",
    "path": "/api/v1/conversations/{id}/working-set",
    "requestSchema": null,
    "responseSchema": "ConversationWorkingSet",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateWorkingSet",
    "method": "PUT",
    "path": "/api/v1/conversations/{id}/working-set",
    "requestSchema": "WorkingSetUpdate",
    "responseSchema": "ConversationWorkingSet",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "proposeWorkingSet",
    "method": "POST",
    "path": "/api/v1/conversations/{id}/working-set/proposals",
    "requestSchema": "WorkingSetProposalRequest",
    "responseSchema": "WorkingSetProposal",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "decideWorkingSet",
    "method": "POST",
    "path": "/api/v1/conversations/{id}/working-set/decisions",
    "requestSchema": "WorkingSetDecision",
    "responseSchema": "ConversationWorkingSet",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "experienceCommand",
    "method": "POST",
    "path": "/api/v1/projects/{id}/experience",
    "requestSchema": "ExperienceCommand",
    "responseSchema": "ExperienceResponse",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "reauthorizeDevice",
    "method": "POST",
    "path": "/api/v1/devices/{deviceId}/reauthorize",
    "requestSchema": null,
    "responseSchema": "Device",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getRunContinuationFacts",
    "method": "GET",
    "path": "/api/v1/runs/{id}/continuation-facts",
    "requestSchema": null,
    "responseSchema": "ContinuationFactPage",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getRunDiagnostics",
    "method": "GET",
    "path": "/api/v1/runs/{id}/diagnostics",
    "requestSchema": null,
    "responseSchema": "RunDiagnostics",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "publishDesignNativeModuleReturn",
    "method": "POST",
    "path": "/api/v1/design-modules/{id}/native-returns",
    "requestSchema": "DesignNativeModuleReturn",
    "responseSchema": "DesignNativeModuleReturnReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignNativeModuleOrigin",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}/native-origin",
    "requestSchema": null,
    "responseSchema": "DesignNativeModuleOrigin",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createDesignNativeModule",
    "method": "POST",
    "path": "/api/v1/projects/{id}/native-modules",
    "requestSchema": "DesignNativeModuleCreate",
    "responseSchema": "DesignModuleView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "removeDesignGraphRelation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-relations/remove",
    "requestSchema": "DesignGraphRelationRemove",
    "responseSchema": "DesignResourceGraph",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "suggestDesignRelationPurpose",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-relations/suggestions",
    "requestSchema": "DesignRelationPurposeSuggestionRequest",
    "responseSchema": "DesignRelationPurposeSuggestion",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignAnalysisDataset",
    "method": "POST",
    "path": "/api/v1/projects/{id}/analysis/datasets",
    "requestSchema": "DesignAnalysisDatasetCreate",
    "responseSchema": "DesignAnalysisDatasetView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignAnalysisDataset",
    "method": "GET",
    "path": "/api/v1/projects/{id}/analysis/datasets/{datasetId}",
    "requestSchema": null,
    "responseSchema": "DesignAnalysisDatasetView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateDesignAnalysisConditions",
    "method": "PATCH",
    "path": "/api/v1/projects/{id}/analysis/datasets/{datasetId}/conditions",
    "requestSchema": "DesignAnalysisConditionsUpdate",
    "responseSchema": "DesignAnalysisDatasetView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignAnalysisMetric",
    "method": "POST",
    "path": "/api/v1/projects/{id}/analysis/metrics",
    "requestSchema": "DesignAnalysisMetricCreate",
    "responseSchema": "DesignAnalysisMetricView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignAnalysisMetric",
    "method": "GET",
    "path": "/api/v1/projects/{id}/analysis/metrics/{metricId}",
    "requestSchema": null,
    "responseSchema": "DesignAnalysisMetricView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "compareDesignAnalysisMetrics",
    "method": "POST",
    "path": "/api/v1/projects/{id}/analysis/metrics/compare",
    "requestSchema": "DesignAnalysisCompare",
    "responseSchema": "DesignAnalysisComparison",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignAnalysisRender",
    "method": "POST",
    "path": "/api/v1/projects/{id}/analysis/renders",
    "requestSchema": "DesignAnalysisRenderCreate",
    "responseSchema": "DesignAnalysisRenderView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignAnalysisRender",
    "method": "GET",
    "path": "/api/v1/projects/{id}/analysis/renders/{renderId}",
    "requestSchema": null,
    "responseSchema": "DesignAnalysisRenderView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateDesignAnalysisRender",
    "method": "PATCH",
    "path": "/api/v1/projects/{id}/analysis/renders/{renderId}",
    "requestSchema": "DesignAnalysisRenderUpdate",
    "responseSchema": "DesignAnalysisRenderView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "previewDesignWorkflowRerun",
    "method": "POST",
    "path": "/api/v1/design-workflow-runs/rerun/preview",
    "requestSchema": "DesignWorkflowPartialRerunSubmit",
    "responseSchema": "DesignWorkflowRunProjection",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRunProjection",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}/projection",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRunProjection",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "buildDesignCodePackage",
    "method": "POST",
    "path": "/api/v1/design-modules/{id}/versions/{version}/build",
    "requestSchema": "DesignCodePackageBuildRequest",
    "responseSchema": "DesignCodePackageBuildReport",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignCodePackageBuild",
    "method": "GET",
    "path": "/api/v1/design-code-package-builds/{id}",
    "requestSchema": null,
    "responseSchema": "DesignCodePackageBuildReport",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "rebindDesignWorkflowRun",
    "method": "POST",
    "path": "/api/v1/design-workflow-runs/{id}/rebind",
    "requestSchema": "DesignWorkflowRunRebind",
    "responseSchema": "DesignWorkflowRun",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRunRecovery",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}/recovery",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRunRecovery",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRunAvailability",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}/availability",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRunAvailability",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRunControls",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}/controls",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRunControls",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignWorkflowRunPortValues",
    "method": "GET",
    "path": "/api/v1/design-workflow-runs/{id}/port-values",
    "requestSchema": null,
    "responseSchema": "DesignWorkflowRunPortValues",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "recordDesignContentObservation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/content-observations",
    "requestSchema": "DesignContentObservationRecord",
    "responseSchema": "DesignContentObservationReceipt",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "checkDesignContentBaseline",
    "method": "POST",
    "path": "/api/v1/projects/{id}/content-baseline/check",
    "requestSchema": "DesignContentBaselineCheck",
    "responseSchema": "DesignContentBaselineStatus",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignGhInterface",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}/gh-interface",
    "requestSchema": null,
    "responseSchema": "DesignGhInterface",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignNativeOpenPlan",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}/native-open-plan",
    "requestSchema": null,
    "responseSchema": "DesignNativeOpenPlan",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignNativeModuleBinding",
    "method": "GET",
    "path": "/api/v1/design-modules/{id}/versions/{version}/native-binding",
    "requestSchema": null,
    "responseSchema": "DesignNativeModuleBinding",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "rebindDesignNativeModule",
    "method": "POST",
    "path": "/api/v1/design-modules/{id}/versions/{version}/native-binding",
    "requestSchema": "DesignNativeModuleRebind",
    "responseSchema": "DesignNativeModuleOrigin",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getProjectOpenSpec",
    "method": "GET",
    "path": "/api/v1/projects/{id}/openspec",
    "requestSchema": null,
    "responseSchema": "ProjectOpenSpecOverview",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getProjectOpenSpecItem",
    "method": "GET",
    "path": "/api/v1/projects/{id}/openspec/{kind}/{name}",
    "requestSchema": null,
    "responseSchema": "ProjectOpenSpecItem",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listProjectFiles",
    "method": "GET",
    "path": "/api/v1/projects/{id}/files",
    "requestSchema": null,
    "responseSchema": "ProjectFileList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getProjectFileContent",
    "method": "GET",
    "path": "/api/v1/projects/{id}/files/content",
    "requestSchema": null,
    "responseSchema": "binary",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignGhAnchors",
    "method": "GET",
    "path": "/api/v1/projects/{id}/gh-anchors",
    "requestSchema": null,
    "responseSchema": "GhAnchorList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "recordDesignGhAnchor",
    "method": "POST",
    "path": "/api/v1/projects/{id}/gh-anchors",
    "requestSchema": "GhAnchorWrite",
    "responseSchema": "GhAnchorRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "rebindDesignGhAnchor",
    "method": "POST",
    "path": "/api/v1/projects/{id}/gh-anchors/rebind",
    "requestSchema": "GhAnchorWrite",
    "responseSchema": "GhAnchorRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignRepresentations",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-representations",
    "requestSchema": null,
    "responseSchema": "DesignRepresentationList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignRepresentation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-representations",
    "requestSchema": "DesignRepresentationSave",
    "responseSchema": "DesignRepresentationRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignRepresentation",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-representations/{representationId}/versions/{version}",
    "requestSchema": null,
    "responseSchema": "DesignRepresentationRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listDesignRepresentationAnnotations",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-representations/{representationId}/versions/{version}/annotations",
    "requestSchema": null,
    "responseSchema": "DesignRepresentationAnnotationList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignRepresentationAnnotation",
    "method": "POST",
    "path": "/api/v1/projects/{id}/design-representations/{representationId}/versions/{version}/annotations",
    "requestSchema": "DesignRepresentationAnnotationSave",
    "responseSchema": "DesignRepresentationAnnotationRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignRepresentationAnnotation",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-representations/{representationId}/versions/{version}/annotations/{annotationId}",
    "requestSchema": null,
    "responseSchema": "DesignRepresentationAnnotationRecord",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listCanvasModelGenerations",
    "method": "GET",
    "path": "/api/v1/projects/{id}/model-generations",
    "requestSchema": null,
    "responseSchema": "CanvasModelGenerationList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "startCanvasModelGeneration",
    "method": "POST",
    "path": "/api/v1/projects/{id}/model-generations",
    "requestSchema": "CanvasModelGenerationRequest",
    "responseSchema": "CanvasModelGenerationJob",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "adviseCanvasModelGeneration",
    "method": "POST",
    "path": "/api/v1/projects/{id}/model-generations/advice",
    "requestSchema": "CanvasModelGenerationAdviceRequest",
    "responseSchema": "CanvasModelGenerationAdvice",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "dismissCanvasModelGeneration",
    "method": "POST",
    "path": "/api/v1/projects/{id}/model-generations/{jobId}/dismiss",
    "requestSchema": null,
    "responseSchema": "CanvasModelGenerationJob",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listExperienceLibraries",
    "method": "GET",
    "path": "/api/v1/experience/libraries",
    "requestSchema": null,
    "responseSchema": "ExperienceLibraryList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateExperienceLibrary",
    "method": "PATCH",
    "path": "/api/v1/experience/libraries/{id}",
    "requestSchema": "ExperienceLibraryUpdate",
    "responseSchema": "ExperienceLibrary",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listExperienceEntries",
    "method": "GET",
    "path": "/api/v1/experience/libraries/{id}/entries",
    "requestSchema": null,
    "responseSchema": "ExperienceEntryList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "writeExperienceEntry",
    "method": "POST",
    "path": "/api/v1/experience/entries",
    "requestSchema": "ExperienceEntryWrite",
    "responseSchema": "ExperienceEntryDetail",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getExperienceEntry",
    "method": "GET",
    "path": "/api/v1/experience/entries/{id}",
    "requestSchema": null,
    "responseSchema": "ExperienceEntryDetail",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "changeExperienceEntry",
    "method": "POST",
    "path": "/api/v1/experience/entries/{id}/lifecycle",
    "requestSchema": "ExperienceEntryLifecycle",
    "responseSchema": "ExperienceEntryDetail",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateProjectSettings",
    "method": "PATCH",
    "path": "/api/v1/projects/{id}/settings",
    "requestSchema": "ProjectSettingsUpdate",
    "responseSchema": "Project",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getUploadIntent",
    "method": "GET",
    "path": "/api/v1/projects/{id}/upload-intents/{intentId}",
    "requestSchema": null,
    "responseSchema": "UploadIntentStatus",
    "successStatus": 200,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "getLocalTransferEndpoint",
    "method": "GET",
    "path": "/api/v1/projects/{id}/local-transfers/endpoint",
    "requestSchema": null,
    "responseSchema": "LocalTransferDescriptor",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createLocalTransfer",
    "method": "POST",
    "path": "/api/v1/projects/{id}/local-transfers",
    "requestSchema": "LocalTransferRequest",
    "responseSchema": "LocalTransferTicket",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "getLocalTransfer",
    "method": "GET",
    "path": "/api/v1/local-transfers/{id}",
    "requestSchema": null,
    "responseSchema": "LocalTransferStatus",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "verifyLocalTransferProof",
    "method": "POST",
    "path": "/api/v1/local-transfers/{id}/proof",
    "requestSchema": "LocalTransferProof",
    "responseSchema": "LocalTransferStatus",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "registerLocalTransfer",
    "method": "POST",
    "path": "/connector/v1/local-transfers/{id}/register",
    "requestSchema": "LocalTransferRegister",
    "responseSchema": "LocalTransferStatus",
    "successStatus": 200,
    "auth": "sessionOrDevice"
  },
  {
    "operationId": "prepareDeviceInputs",
    "method": "POST",
    "path": "/api/v1/projects/{id}/device-inputs/prepare",
    "requestSchema": "DeviceInputPrepare",
    "responseSchema": "DeviceInputLease",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateProjectExtensionProfile",
    "method": "PUT",
    "path": "/api/v1/projects/{projectId}/extension-profile",
    "requestSchema": "ExtensionProfileUpdate",
    "responseSchema": "ExtensionProfile",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "updateConversationExtensions",
    "method": "PUT",
    "path": "/api/v1/conversations/{conversationId}/extensions",
    "requestSchema": "ExtensionProfileUpdate",
    "responseSchema": "ConversationExtensions",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "refreshConversationSnapshot",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/snapshot/refresh",
    "requestSchema": "SnapshotRefreshRequest",
    "responseSchema": "SnapshotRefreshResult",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "cancelExecution",
    "method": "POST",
    "path": "/api/v1/executions/{executionId}/cancel",
    "requestSchema": "CancelRequest",
    "responseSchema": "ExecutionCancellation",
    "successStatus": 202,
    "auth": "session"
  },
  {
    "operationId": "handoffConversation",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/handoff",
    "requestSchema": "DurableBranchRequest",
    "responseSchema": "Conversation",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "forkDurableConversation",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/fork",
    "requestSchema": "DurableBranchRequest",
    "responseSchema": "Conversation",
    "successStatus": 201,
    "auth": "session"
  },
  {
    "operationId": "resetDurableConversation",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/reset",
    "requestSchema": "DurableResetRequest",
    "responseSchema": null,
    "successStatus": 204,
    "auth": "session"
  },
  {
    "operationId": "abortDurableConversation",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/abort",
    "requestSchema": "DurableAbortRequest",
    "responseSchema": null,
    "successStatus": 204,
    "auth": "session"
  },
  {
    "operationId": "getConversationArtifact",
    "method": "GET",
    "path": "/api/v1/conversations/{conversationId}/artifacts/{artifactId}",
    "requestSchema": null,
    "responseSchema": "Artifact",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "cutoverProjectRuntime",
    "method": "POST",
    "path": "/api/v1/projects/{projectId}/runtime-cutover",
    "requestSchema": "RuntimeCutoverRequest",
    "responseSchema": "BarrierPlan",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "rollbackProjectRuntime",
    "method": "POST",
    "path": "/api/v1/projects/{projectId}/runtime-rollback",
    "requestSchema": "RuntimeRollbackRequest",
    "responseSchema": "Project",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getAdvisoryReviews",
    "method": "GET",
    "path": "/api/v1/conversations/{conversationId}/advisory-reviews",
    "requestSchema": null,
    "responseSchema": "AdvisoryReviews",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "waiveAdvisoryReviews",
    "method": "POST",
    "path": "/api/v1/conversations/{conversationId}/advisory-reviews/waive",
    "requestSchema": "AdvisoryReviewWaiver",
    "responseSchema": "AdvisoryReviews",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getConversationWorkerTasks",
    "method": "GET",
    "path": "/api/v1/conversations/{id}/worker-tasks",
    "requestSchema": null,
    "responseSchema": "DurableWorkerTaskView",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "publishAnchor",
    "method": "POST",
    "path": "/api/v1/projects/{id}/anchors",
    "requestSchema": "AnchorPublishRequest",
    "responseSchema": "ArtifactRef",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "suggestAnchorScope",
    "method": "POST",
    "path": "/api/v1/projects/{id}/anchors/scope-suggestion",
    "requestSchema": "AnchorScopeSuggestionRequest",
    "responseSchema": "AnchorScopeSuggestion",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignVerification",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-verification",
    "requestSchema": null,
    "responseSchema": "DesignVerificationProjection",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignStoryboard",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-storyboard",
    "requestSchema": null,
    "responseSchema": "DesignStoryboardProjection",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "saveDesignStoryboard",
    "method": "PUT",
    "path": "/api/v1/projects/{id}/design-storyboard",
    "requestSchema": "DesignStoryboardSave",
    "responseSchema": "DesignStoryboardProjection",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getDesignEvidence",
    "method": "GET",
    "path": "/api/v1/projects/{id}/design-verification/evidence",
    "requestSchema": null,
    "responseSchema": "DesignVerificationEvidence",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getAgentWorkspaces",
    "method": "GET",
    "path": "/api/v1/projects/{id}/agent-workspaces",
    "requestSchema": null,
    "responseSchema": "LocalAgentInventory",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listScopedMcpServers",
    "method": "GET",
    "path": "/api/v1/projects/{id}/mcp-servers",
    "requestSchema": null,
    "responseSchema": "ScopedMcpServerList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "localAgentAction",
    "method": "POST",
    "path": "/api/v1/runs/{id}/local-agent",
    "requestSchema": "LocalAgentAction",
    "responseSchema": "LocalAgentJob",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listLocalAgentJobs",
    "method": "GET",
    "path": "/api/v1/runs/{id}/local-agent",
    "requestSchema": null,
    "responseSchema": "LocalAgentJobList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "callScopedMcp",
    "method": "POST",
    "path": "/api/v1/runs/{id}/mcp-call",
    "requestSchema": "ScopedMcpCall",
    "responseSchema": "ScopedMcpResult",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getAccountUsage",
    "method": "GET",
    "path": "/api/v1/account/usage",
    "requestSchema": null,
    "responseSchema": "AccountUsage",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "listProjectFolders",
    "method": "GET",
    "path": "/api/v1/projects/{id}/folders",
    "requestSchema": null,
    "responseSchema": "ProjectFolderList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "setProjectDefaultFolder",
    "method": "PATCH",
    "path": "/api/v1/projects/{id}/folders/default",
    "requestSchema": "ProjectFolderDefaultUpdate",
    "responseSchema": "ProjectFolderList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "revokeProjectFolder",
    "method": "POST",
    "path": "/api/v1/projects/{id}/folders/{workspaceId}/revoke",
    "requestSchema": "ProjectFolderRevoke",
    "responseSchema": "ProjectFolderList",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "createProjectFolderAuthorization",
    "method": "POST",
    "path": "/api/v1/projects/{id}/folder-authorizations",
    "requestSchema": "ProjectFolderAuthorizationCreate",
    "responseSchema": "FolderAuthorizationRequest",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "getProjectFolderAuthorization",
    "method": "GET",
    "path": "/api/v1/projects/{id}/folder-authorizations/{authorizationId}",
    "requestSchema": null,
    "responseSchema": "FolderAuthorizationRequest",
    "successStatus": 200,
    "auth": "session"
  },
  {
    "operationId": "cancelProjectFolderAuthorization",
    "method": "POST",
    "path": "/api/v1/projects/{id}/folder-authorizations/{authorizationId}/cancel",
    "requestSchema": null,
    "responseSchema": "FolderAuthorizationRequest",
    "successStatus": 200,
    "auth": "session"
  }
] as const;
export type RouteOperation = typeof routeRegistry[number]["operationId"];
