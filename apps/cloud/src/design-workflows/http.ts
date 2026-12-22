// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationModelPort } from '../conversation-model-port.js';
import type { Actor } from '../auth.js';
import type { GhAnchorWrite, DesignRepresentationSave, DesignRepresentationAnnotationSave, DesignRelationPurposeSuggestionRequest, DesignResourceCreate, DesignResourceLink, DesignResourceCopy, DesignResourceMutation, DesignWorkflowCopy, DesignBindingFreeze, CanvasTaskAreaCreate, CanvasTaskAreaUpdate, CanvasVisualAction, CanvasDocumentAction, DesignNativeModuleReturn, DesignNativeModuleCreate, DesignNativeModuleRebind } from '@aimo/contracts';
import type { AiMoSessionService } from '../sessions.js';
import { fail } from '../store.js';
import type { ModuleManifest, WorkflowDraftUpdate } from './model.js';
import { NativeModuleReturns } from './native-module-returns.js';
import { NativeModuleOpens } from './native-open.js';
import { DesignModules } from './modules.js';
import { DesignResourceGraph, type DesignHostObservations } from './resource-graph.js';
import { DesignWorkflows } from './service.js';
import { DesignResourceLinks } from './links.js';
import { CanvasTaskAreas } from '../canvas/task-areas.js';
import { CanvasDocumentActions } from '../canvas/document-actions.js';
import { WorkflowBindings } from './bindings.js';
import { WorkflowRuns } from './runs.js';
import { WorkflowRuntimeHttp } from './runtime-http.js';
import { DesignAnalysis } from './analysis.js';
import { DesignRepresentations } from './representations.js';
import { CodePackageBuildHttp } from './code-package-build-http.js';
import { GhAnchors } from './gh-anchors.js';
import type { CSharpBuildProfile } from './code-package-build.js';

const operations = new Set([
  'listDesignWorkflows', 'createDesignWorkflow', 'getDesignWorkflow', 'updateDesignWorkflow', 'publishDesignWorkflow',
  'getDesignWorkflowVersion', 'validateDesignWorkflow', 'freezeDesignWorkflow', 'freezeDesignWorkflowVersion', 'getDesignWorkflowEvents',
  'createDesignNativeModule', 'getDesignNativeModuleOrigin', 'publishDesignNativeModuleReturn',
  'getDesignGhInterface', 'getDesignNativeOpenPlan', 'getDesignNativeModuleBinding', 'rebindDesignNativeModule', 'listDesignModules', 'createDesignModule', 'getDesignModule', 'updateDesignModule', 'getDesignModuleVersion', 'getDesignModuleAvailability',
  'listDesignDocumentVersions', 'getDesignResourceGraph', 'createDesignResource', 'mutateDesignResource', 'copyDesignResource', 'updateDesignGraphRelation', 'removeDesignGraphRelation', 'suggestDesignRelationPurpose',
  'resolveDesignResourceLink', 'copyDesignWorkflow',
  'freezeDesignWorkflowBindings',
  'submitDesignWorkflowRun', 'rerunDesignWorkflow', 'getDesignWorkflowRun',
  'getDesignWorkflowRunProjection', 'previewDesignWorkflowRerun',
  'rebindDesignWorkflowRun', 'getDesignWorkflowRunRecovery', 'getDesignWorkflowRunAvailability', 'getDesignWorkflowRunPortValues', 'getDesignWorkflowRunControls',
  'recordDesignContentObservation', 'checkDesignContentBaseline',
  'saveDesignAnalysisDataset', 'getDesignAnalysisDataset', 'updateDesignAnalysisConditions',
  'saveDesignAnalysisMetric', 'getDesignAnalysisMetric', 'compareDesignAnalysisMetrics',
  'saveDesignAnalysisRender', 'getDesignAnalysisRender', 'updateDesignAnalysisRender',
  'buildDesignCodePackage', 'getDesignCodePackageBuild',
  'saveDesignRepresentation', 'getDesignRepresentation', 'saveDesignRepresentationAnnotation', 'getDesignRepresentationAnnotation', 'listDesignRepresentations', 'listDesignRepresentationAnnotations',
  'listCanvasTaskAreas', 'createCanvasTaskArea', 'getCanvasTaskArea', 'updateCanvasTaskArea', 'submitCanvasVisualAction', 'executeCanvasDocumentAction',
  'listDesignGhAnchors', 'recordDesignGhAnchor', 'rebindDesignGhAnchor',
]);
export function isDesignWorkflowOperation(operation: string): boolean { return operations.has(operation); }

/** Common session/Origin/CSRF checks and strict request parsing precede this adapter. */
export class DesignWorkflowHttp {
  readonly workflows: DesignWorkflows;
  readonly modules: DesignModules;
  readonly nativeReturns: NativeModuleReturns;
  readonly nativeOpens: NativeModuleOpens;
  readonly graph: DesignResourceGraph;
  readonly links: DesignResourceLinks;
  readonly areas: CanvasTaskAreas;
  readonly documentActions: CanvasDocumentActions;
  readonly bindings: WorkflowBindings;
  readonly runs: WorkflowRuns;
  readonly runtime: WorkflowRuntimeHttp;
  readonly analysis: DesignAnalysis;
  readonly representations: DesignRepresentations;
  readonly codePackageBuilds: CodePackageBuildHttp;
  readonly anchors: GhAnchors;
  constructor(service: AiMoSessionService, codePackageBuildProfile?: CSharpBuildProfile, model?: ConversationModelPort, tasks?: import('@aimo/durable-host').WorkflowRuntimePort) {
    const authorize = (actor: Actor, projectId: string): void => { service.project(actor, projectId); };
    this.modules = new DesignModules(service.store, authorize, service.artifacts);
    this.codePackageBuilds = new CodePackageBuildHttp(this.modules, service.artifacts, codePackageBuildProfile);
    this.nativeReturns = new NativeModuleReturns(service.store, this.modules, service.artifacts);
    this.nativeOpens = new NativeModuleOpens(service.store, this.modules, service.artifacts, this.nativeReturns);
    this.workflows = new DesignWorkflows(service.store, authorize, this.modules);
    const hosts: DesignHostObservations = {
      deviceOnline: (actor, projectId, deviceId) => {
        if (actor.kind !== 'user') fail(403, 'resource_user_required', 'auth', 'A user project session is required.');
        return service.auth.useDevice(actor.principalId, deviceId, projectId).connectionState === 'online';
      },
      document: (actor, projectId, identity) => {
        const online = hosts.deviceOnline(actor, projectId, identity.deviceId);
        const scope = identity.targetKind === 'Rhino' ? 'RhinoDocument' : 'GhDocument';
        const entry = online ? service.devices.observed(identity.deviceId).targets.targets.find(({ target, availability }) => availability === 'Ready' && target.kind === 'host_selector'
          && target.deviceId === identity.deviceId && target.hostInstanceId === identity.hostInstanceId && target.targetKind === identity.targetKind
          && target.scope === scope && 'documentId' in target && target.documentId === identity.documentId) : undefined;
        const generation = entry?.target.kind === 'host_selector' ? entry.target.targetGeneration : undefined;
        // A saved document's path as its own host reported it (design-workflow 8.4 path source option 1).
        return { observed: !!entry, ...(generation !== undefined ? { generation } : {}), ...(entry?.filePath ? { filePath: entry.filePath } : {}) };
      },
    };
    // The link_purpose gate uses the same injected decision port as budget/routing; absent, it always falls back.
    this.graph = new DesignResourceGraph(service.store, authorize, service.artifacts, hosts, service.options.decisions);
    this.links = new DesignResourceLinks(service.store, authorize, this.workflows, this.modules);
    this.runs = new WorkflowRuns(service, model, tasks);
    this.areas = new CanvasTaskAreas(service, this.runs, model);
    this.documentActions = new CanvasDocumentActions(service, this.nativeOpens);
    this.bindings = new WorkflowBindings(service);
    this.runtime = new WorkflowRuntimeHttp(this.runs);
    this.analysis = new DesignAnalysis(service.store, authorize, service.artifacts);
    this.representations = new DesignRepresentations(service.store, authorize, service.artifacts);
    this.anchors = new GhAnchors(service.store, authorize, service.artifacts);
  }
  handle(operation: string, actor: Actor, params: Record<string, string>, body: Record<string, unknown>, query: URLSearchParams): unknown {
    const id = params.id!;
    const number = (value: string, minimum: number): number => {
      if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum) fail(400, 'workflow_version_invalid', 'validation', 'Invalid exact version or revision.');
      return Number(value);
    };
    switch (operation) {
      // Submit, rerun and preview carry canonical runtime inputs, split for the domain service.
      case 'submitDesignWorkflowRun': return this.runtime.submit(actor, body);
      case 'rerunDesignWorkflow': return this.runtime.rerun(actor, body);
      case 'getDesignWorkflowRun': return this.runs.read(actor, id);
      case 'getDesignWorkflowRunProjection': return this.runs.readProjection(actor, id);
      case 'previewDesignWorkflowRerun': return this.runtime.previewRerun(actor, body);
      case 'rebindDesignWorkflowRun': return this.runtime.rebind(actor, id, body);
      case 'getDesignWorkflowRunRecovery': return this.runtime.recovery(actor, id);
      case 'getDesignWorkflowRunAvailability': return this.runtime.availability(actor, id);
      case 'getDesignWorkflowRunPortValues': return this.runtime.portValues(actor, id);
      case 'getDesignWorkflowRunControls': return this.runtime.controls(actor, id);
      case 'recordDesignContentObservation': return this.runtime.observeContent(actor, id, body);
      case 'checkDesignContentBaseline': return this.runtime.checkApply(actor, id, body);
      case 'saveDesignRepresentation': return this.representations.save(actor, id, body as unknown as DesignRepresentationSave);
      case 'getDesignRepresentation': return this.representations.read(actor, id, params.representationId!, number(params.version!, 1));
      case 'saveDesignRepresentationAnnotation': return this.representations.annotate(actor, id, params.representationId!, number(params.version!, 1), body as unknown as DesignRepresentationAnnotationSave);
      case 'listDesignRepresentations': {
        for (const name of ['sourceArtifactId', 'sourceVersion']) if (query.getAll(name).length > 1) fail(400, 'representation_query_invalid', 'validation', 'Representation filters must be unambiguous.');
        const artifactId = query.get('sourceArtifactId'), version = query.get('sourceVersion');
        if (version !== null && artifactId === null) fail(400, 'representation_query_invalid', 'validation', 'A source version filter needs its artifact.');
        return this.representations.list(actor, id, artifactId === null ? undefined : { artifactId, ...(version !== null ? { version: number(version, 1) } : {}) });
      }
      case 'listDesignRepresentationAnnotations': return this.representations.listAnnotations(actor, id, params.representationId!, number(params.version!, 1));
      case 'getDesignRepresentationAnnotation': return this.representations.readAnnotation(actor, id, params.representationId!, number(params.version!, 1), params.annotationId!);
      case 'buildDesignCodePackage': return this.codePackageBuilds.build(actor, { moduleId: id, version: number(params.version!, 1) }, body);
      case 'getDesignCodePackageBuild': return this.codePackageBuilds.read(actor, id);
      case 'saveDesignAnalysisDataset': return this.analysis.saveDataset(actor, id, body as unknown as Parameters<DesignAnalysis['saveDataset']>[2]);
      case 'getDesignAnalysisDataset': return this.analysis.readDataset(actor, id, params.datasetId!);
      case 'updateDesignAnalysisConditions': return this.analysis.updateConditions(actor, id, params.datasetId!, body as unknown as Parameters<DesignAnalysis['updateConditions']>[3]);
      case 'saveDesignAnalysisMetric': return this.analysis.saveMetric(actor, id, body as unknown as Parameters<DesignAnalysis['saveMetric']>[2]);
      case 'getDesignAnalysisMetric': return this.analysis.readMetric(actor, id, params.metricId!);
      case 'compareDesignAnalysisMetrics': return this.analysis.compareMetrics(actor, id, body as unknown as Parameters<DesignAnalysis['compareMetrics']>[2]);
      case 'saveDesignAnalysisRender': return this.analysis.saveRender(actor, id, body as unknown as Parameters<DesignAnalysis['saveRender']>[2]);
      case 'getDesignAnalysisRender': return this.analysis.readRender(actor, id, params.renderId!);
      case 'updateDesignAnalysisRender': return this.analysis.updateRender(actor, id, params.renderId!, body as unknown as Parameters<DesignAnalysis['updateRender']>[3]);
      case 'freezeDesignWorkflowBindings': {
        const request = body as unknown as DesignBindingFreeze;
        return this.bindings.freeze(actor, id, request.conversationId, request.expectedWorkingSetRevision, request.selections, request.clientRequestId);
      }
      case 'listCanvasTaskAreas': return { areas: this.areas.list(actor, id) };
      case 'createCanvasTaskArea': return this.areas.create(actor, id, body as unknown as CanvasTaskAreaCreate);
      case 'getCanvasTaskArea': return this.areas.read(actor, id);
      case 'updateCanvasTaskArea': return this.areas.update(actor, id, body as unknown as CanvasTaskAreaUpdate);
      case 'submitCanvasVisualAction': return this.areas.submitRouted(actor, id, body as unknown as CanvasVisualAction);
      case 'executeCanvasDocumentAction': return this.documentActions.execute(actor, id, body as unknown as CanvasDocumentAction);
      case 'listDesignGhAnchors': return { anchors: this.anchors.list(actor, id) };
      case 'recordDesignGhAnchor': return this.anchors.record(actor, id, body as unknown as GhAnchorWrite);
      case 'rebindDesignGhAnchor': return this.anchors.rebind(actor, id, body as unknown as GhAnchorWrite);
      case 'listDesignWorkflows': return { workflows: this.workflows.list(actor, id) };
      case 'createDesignWorkflow': return this.workflows.create(actor, id, body.title as string, body.clientRequestId as string | undefined);
      case 'getDesignWorkflow': return this.workflows.read(actor, id);
      case 'updateDesignWorkflow': return this.workflows.update(actor, id, body as unknown as WorkflowDraftUpdate);
      case 'publishDesignWorkflow': return this.workflows.publish(actor, id, body.expectedRevision as number);
      case 'getDesignWorkflowVersion': return this.workflows.version(actor, { workflowId: id, version: number(params.version!, 1) });
      case 'validateDesignWorkflow': return this.workflows.validate(actor, id);
      // Freezing prepares a snapshot; it never claims a native task was dispatched.
      case 'freezeDesignWorkflow': return this.workflows.freeze(actor, id, body.expectedRevision as number, body.clientRequestId as string);
      // A published version freezes into the same snapshot shape; version-pinned cards run exactly that version.
      case 'freezeDesignWorkflowVersion': return this.workflows.freezeVersion(actor, { workflowId: id, version: number(params.version!, 1) }, body.clientRequestId as string);
      case 'getDesignWorkflowEvents': {
        if (query.getAll('after').length > 1) fail(400, 'workflow_event_cursor_invalid', 'validation', 'Event cursor must be unambiguous.');
        const after = number(query.get('after') ?? '0', 0), events = this.workflows.events(actor, id, after);
        return { events, cursor: events.at(-1)?.sequence ?? after };
      }
      case 'listDesignModules': return { modules: this.modules.list(actor, id) };
      case 'createDesignModule': return this.modules.create(actor, id, body.manifest as ModuleManifest);
      case 'createDesignNativeModule': return this.nativeReturns.create(actor, id, body as unknown as DesignNativeModuleCreate);
      case 'getDesignNativeModuleOrigin': return this.nativeReturns.origin(actor, id, number(params.version!, 1));
      case 'publishDesignNativeModuleReturn': return this.nativeReturns.publish(actor, id, body as unknown as DesignNativeModuleReturn);
      // Archived facts only; without a device context plugin status stays `unobserved`, as in availability.
      case 'getDesignGhInterface': return this.modules.ghInterface(actor, { moduleId: id, version: number(params.version!, 1) });
      // The plan carries focus=unavailable; there is no separate focus route.
      case 'getDesignNativeOpenPlan': return this.nativeOpens.plan(actor, { moduleId: id, version: number(params.version!, 1) });
      case 'getDesignNativeModuleBinding': return this.nativeOpens.bindingView(actor, { moduleId: id, version: number(params.version!, 1) });
      case 'rebindDesignNativeModule': return this.nativeOpens.rebind(actor, { moduleId: id, version: number(params.version!, 1) }, body as unknown as DesignNativeModuleRebind);
      case 'getDesignModule': return this.modules.latest(actor, id);
      case 'updateDesignModule': return this.modules.update(actor, id, body.expectedRevision as number, body.manifest as ModuleManifest);
      case 'getDesignModuleVersion': return this.modules.read(actor, { moduleId: id, version: number(params.version!, 1) });
      case 'getDesignModuleAvailability': return this.modules.availability(actor, { moduleId: id, version: number(params.version!, 1) });
      case 'listDesignDocumentVersions': {
        if (query.getAll('cursor').length > 1) fail(400, 'document_cursor_invalid', 'validation', 'A version cursor must be unambiguous.');
        return this.graph.listDocumentVersions(actor, id, query.get('cursor') ?? undefined);
      }
      case 'getDesignResourceGraph': return this.graph.list(actor, id);
      case 'createDesignResource': {
        const request = body as unknown as DesignResourceCreate;
        return this.graph.create(actor, id, request.kind, request.title, request.resourceId, request.artifactRef, {
          ...(request.location ? { location: request.location } : {}), ...(request.observedVersion ? { observedVersion: request.observedVersion } : {}),
          ...(request.liveDocument ? { liveDocument: request.liveDocument } : {}), ...(request.fromDocument ? { fromDocument: request.fromDocument } : {}), ...(request.runId ? { runId: request.runId } : {}),
        });
      }
      case 'mutateDesignResource': return this.graph.mutate(actor, id, body as unknown as DesignResourceMutation);
      case 'copyDesignResource': return this.graph.copy(actor, id, body as unknown as DesignResourceCopy);
      case 'removeDesignGraphRelation': this.graph.remove(actor, id, body.relationId as string, body.expectedRevision as number); return this.graph.list(actor, id);
      case 'updateDesignGraphRelation': return this.graph.relate(actor, id, body as unknown as Parameters<DesignResourceGraph['relate']>[2]);
      case 'suggestDesignRelationPurpose': return this.graph.suggestPurpose(actor, id, body as unknown as DesignRelationPurposeSuggestionRequest);
      case 'resolveDesignResourceLink': return this.links.resolve(actor, body as unknown as DesignResourceLink);
      case 'copyDesignWorkflow': return this.workflows.copy(actor, id, body as unknown as DesignWorkflowCopy);
      default: return fail(404, 'not_found', 'validation', 'Unknown design workflow operation.');
    }
  }
}
