/** Domain aliases generated from the single canonical OpenSpec protocol source. */
export type {
  DesignRelationKind as WorkflowRelationKind,
  DesignPortSchema as PortSchema,
  DesignWorkflowPort as WorkflowPort,
  DesignWorkflowVersionRef as WorkflowVersionRef,
  DesignModuleVersionRef as ModuleVersionRef,
  DesignResourceVersionRef as ResourceVersionRef,
  DesignWorkflowNode as WorkflowNode,
  DesignWorkflowEndpoint as WorkflowEndpoint,
  DesignWorkflowRelation as WorkflowRelation,
  DesignWorkflowPublicPort as WorkflowPublicPort,
  DesignWorkflowDefinition as WorkflowDefinition,
  DesignWorkflowDraft as WorkflowDraft,
  DesignWorkflowDraftUpdate as WorkflowDraftUpdate,
  DesignWorkflowRecord as WorkflowRecord,
  DesignWorkflowVersion as WorkflowVersion,
  DesignWorkflowSnapshot as WorkflowSnapshot,
  DesignWorkflowValidation as WorkflowValidation,
  DesignWorkflowEvent as WorkflowDomainEvent,
  DesignResource as ProjectResource,
  DesignGraphRelation as ProjectGraphRelation,
  DesignModuleManifest as ModuleManifest,
  DesignModuleVersion as ModuleVersion,
  DesignModuleRecord as ModuleRecord,
  DesignModuleAvailability as ModuleAvailability,
  DesignWorkflowRun as WorkflowRun,
} from '@aimo/contracts';
export type PortDirection = 'input' | 'output';

/** Internal sidecar; the public liveDocument remains a strict target identity. */
export interface DocumentWorkingCopy {
  target: import('@aimo/contracts').DesignLiveDocumentIdentity;
  attachedAt: string;
  lastObservedAt: string;
  lastModified?: boolean;
  lastModifiedObservedAt?: string;
}
export interface DocumentLineageRecord {
  resourceId: string;
  liveDocument?: DocumentWorkingCopy;
  previousLiveDocument?: DocumentWorkingCopy;
  derivedFrom?: string;
  initialSource?: 'manual' | 'external';
  legacyFirst?: boolean;
}
