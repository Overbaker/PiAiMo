// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { RouterPort } from '../../src/router.js';
import { AIMO_GH_COMPONENT_TYPE_ID } from '../../src/gh-component-discovery.js';
import { success } from '../helpers.js';

export const inventorySchema = { type: 'object', additionalProperties: false, properties: { Filter: { type: 'string' }, Page: { type: 'object', properties: { Offset: { type: 'integer' }, Limit: { type: 'integer' } }, required: ['Offset', 'Limit'], additionalProperties: false } }, required: ['Filter', 'Page'] };
const descriptor = (Name: string, schema: object) => ({ Name, Version: '1.0.0', Scope: 'GhDocument', ParameterSchema: JSON.stringify(schema), ResultSchema: '{"type":"object"}' });

/** Matches the GH operation DTOs and Composer's code-only Scaffold behavior. */
export class GhInventoryRouter implements RouterPort {
  readonly hostId = randomUUID();
  readonly rhinoId = randomUUID();
  readonly documents = [randomUUID(), randomUUID()];
  readonly components = new Map<string, Array<{ InstanceId: string; ComponentGuid: string; Name: string; NickName: string }>>();
  readonly requests: Record<string, any>[] = [];
  exposeInventory = true;
  fault?: 'foreign-document' | 'bad-id' | 'duplicate' | 'bad-count' | 'bad-type' | 'failed' | 'throw' | 'wrong-run';
  constructor() { for (const document of this.documents) this.components.set(document, [this.component('Controller A'), this.component('Controller B')]); }
  component(name: string, type = AIMO_GH_COMPONENT_TYPE_ID) { return { InstanceId: randomUUID(), ComponentGuid: type, Name: name, NickName: name }; }
  async status() { return { State: 'Listening' }; }
  async listInstances() {
    return [
      { HostInstanceId: this.hostId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: this.rhinoId, DisplayName: 'Rhino' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] },
      { HostInstanceId: this.hostId, Kind: 'Grasshopper', State: 'Ready', Documents: this.documents.map(DocumentId => ({ DocumentId, DisplayName: 'GH', SolverState: 'Idle' })), Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready' }] },
    ];
  }
  async describeCapabilities() { return { Operations: [] }; }
  async execute(request: Record<string, any>): Promise<Record<string, any>> {
    this.requests.push(request);
    const documentId = request.target?.documentId;
    const report: Record<string, any> = { ...success(String(request.runId)), TargetInfo: { RhinoDocumentId: request.target?.rhinoDocumentId, DocumentId: documentId, InstanceId: request.target?.instanceId ?? '00000000-0000-0000-0000-000000000000', TargetGeneration: 1 } };
    if (request.operationName === 'describe_capabilities') return { ...report, Payload: { Operations: [
      ...(this.exposeInventory ? [descriptor('gh_list_components', inventorySchema)] : []),
      descriptor('gh_add_component', { type: 'object', properties: { ComponentGuid: { type: 'string' }, Name: { type: 'string' }, PivotX: { type: 'number' }, PivotY: { type: 'number' }, NickName: { type: 'string' } }, required: ['ComponentGuid', 'Name', 'PivotX', 'PivotY', 'NickName'], additionalProperties: false }),
      descriptor('gh_get_document_info', { type: 'object', properties: {}, additionalProperties: false }),
    ] } };
    if (request.operationName === 'gh_list_components') {
      if (this.fault === 'throw') throw new Error('Fixture inventory unavailable');
      const all = this.components.get(documentId) ?? []; const page = request.parameters.Page;
      const components = structuredClone(all.slice(page.Offset, page.Offset + page.Limit));
      if (this.fault === 'bad-id' && components[0]) components[0].InstanceId = 'invalid';
      if (this.fault === 'bad-type' && components[0]) components[0].ComponentGuid = 'invalid';
      if (this.fault === 'duplicate' && components[1]) components[1].InstanceId = components[0]!.InstanceId;
      return { ...report, RunId: this.fault === 'wrong-run' ? randomUUID() : report.RunId, Success: this.fault !== 'failed', Payload: { DocumentId: this.fault === 'foreign-document' ? randomUUID() : documentId, Components: components, TotalCount: this.fault === 'bad-count' ? -1 : all.length, Truncated: page.Offset + page.Limit < all.length } };
    }
    if (request.operationName === 'gh_add_component') {
      const component = this.component(request.parameters.NickName || request.parameters.Name, request.parameters.ComponentGuid); this.components.get(documentId)!.push(component);
      return { ...report, Payload: { InstanceId: component.InstanceId, ComponentGuid: component.ComponentGuid } };
    }
    if (request.kind === 'GhCode') report.TargetHandle = 'aimo:gh/' + request.target?.instanceId;
    return report;
  }
  async compose(request: Record<string, any>): Promise<Record<string, any>> {
    this.requests.push(request);
    if (request.action === 'ComponentScaffold') return { Ok: true, Code: '// generated code', OutputPath: '', Report: null, Target: null, WireApplyReport: null };
    const report = { ...success(String(request.runId)), TargetInfo: { RhinoDocumentId: request.target.rhinoDocumentId, DocumentId: request.target.documentId, InstanceId: request.target.instanceId, TargetGeneration: 1 }, TargetHandle: 'aimo:gh/' + request.target.instanceId };
    return { Ok: true, Code: '// applied code', OutputPath: '', Report: report, Target: report.TargetInfo, WireApplyReport: null };
  }
  async sequence() { throw new Error('No sequences expected by this fixture'); }
  async getRun() { return {}; }
  async cancelRun() { return 'CancelAccepted'; }
}
