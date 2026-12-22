// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { ConversationWorkingSet, WorkingSetEntry, WorkingSetUpdate, WorkingSetProposalRequest, WorkingSetProposal, WorkingSetDecision, TargetAddress, OperationOrCode, CapabilityCatalog, TargetList } from '@aimo/contracts';
import { Store, fail, id, now } from './store.js';
import { findExecutionOperation } from './execution-tools.js';
import type { DiscoveryResult } from '@aimo/contracts';

/** Display names and generations do not grant access to a different document. */
export function targetIdentity(target: TargetAddress): string {
  if (target.kind === 'router_local') return canonicalJson([target.deviceId, 'router_local']);
  const m = target.kind === 'host_handle' ? target.metadata : target;
  return canonicalJson([target.deviceId, m.hostInstanceId, m.targetKind, m.scope, 'documentId' in m ? m.documentId : null, 'componentId' in m ? m.componentId : null]);
}

export function targetWithin(parent: TargetAddress, target: TargetAddress): boolean {
  if (targetIdentity(parent) === targetIdentity(target)) return true;
  if (parent.kind === 'router_local' || target.kind === 'router_local' || parent.deviceId !== target.deviceId) return false;
  const p = parent.kind === 'host_handle' ? parent.metadata : parent;
  const t = target.kind === 'host_handle' ? target.metadata : target;
  return p.scope === 'GhDocument' && t.scope === 'GhComponent' && p.hostInstanceId === t.hostInstanceId && p.targetKind === t.targetKind && p.documentId === t.documentId;
}

export class WorkingSets {
  constructor(private readonly store: Store, private readonly conversationId: string, private readonly validate: (entry: WorkingSetEntry) => void, private readonly legacy?: TargetAddress) {}
  read(): ConversationWorkingSet {
    const existing = this.store.get<ConversationWorkingSet>('working_set', this.conversationId);
    if (existing) return existing;
    const value: ConversationWorkingSet = { conversationId: this.conversationId, revision: 0, routingMode: 'auto', entries: this.legacy ? [{ entryId: id(), target: this.legacy, role: 'edit', label: 'Previously selected target', provenance: 'implicit' }] : [], updatedAt: now() };
    this.store.transaction(() => { this.store.put('working_set', this.conversationId, value); this.store.put('working_set_history', this.conversationId + ':0', value); }); return value;
  }
  /** A branch starts from a copy of its source's scope at revision 0; afterwards the two evolve independently. */
  seed(source: ConversationWorkingSet): ConversationWorkingSet {
    if (this.store.get('working_set', this.conversationId)) fail(409, 'working_set_stale', 'conflict', 'The branch already has a working set.');
    const value = assertContract<ConversationWorkingSet>('ConversationWorkingSet', { ...structuredClone(source), conversationId: this.conversationId, revision: 0, updatedAt: now() });
    this.store.transaction(() => { this.store.put('working_set', this.conversationId, value); this.store.put('working_set_history', this.conversationId + ':0', value); });
    return value;
  }
  private validateChange(change: WorkingSetUpdate): void {
    assertContract('WorkingSetUpdate', change);
    const identities = new Set<string>(); const ids = new Set<string>();
    for (const entry of change.entries) {
      if (ids.has(entry.entryId)) fail(400, 'working_set_duplicate', 'validation', 'Working-set entry IDs must be unique.');
      ids.add(entry.entryId);
      const identity = entry.target ? targetIdentity(entry.target) : canonicalJson(entry.artifactRef);
      if (identities.has(identity)) fail(400, 'working_set_duplicate', 'validation', 'A resource can have only one effective working-set role.');
      identities.add(identity);
      // Retaining an unchanged offline entry is not a new authorization.
      if (!this.read().entries.some(existing => canonicalJson(existing) === canonicalJson(entry))) this.validate(entry);
    }
  }
  update(change: WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): ConversationWorkingSet {
    return this.store.transaction(() => {
      const current = this.read();
      if (current.revision !== change.expectedRevision) fail(409, 'working_set_stale', 'conflict', 'Working set changed; inspect its current revision.');
      this.validateChange(change);
      const resourceKey = (entry: WorkingSetEntry) => entry.target ? 'target:' + targetIdentity(entry.target) : 'artifact:' + canonicalJson(entry.artifactRef);
      const previousByResource = new Map(current.entries.map(entry => [resourceKey(entry), entry]));
      const deliveryMode = change.deliveryMode ?? current.deliveryMode ?? 'auto';
      const deliveryChanged = deliveryMode !== (current.deliveryMode ?? 'auto');
      const next: ConversationWorkingSet = { conversationId: this.conversationId, revision: current.revision + 1, routingMode: change.routingMode, deliveryMode, entries: change.entries.map(entry => {
        const previous = previousByResource.get(resourceKey(entry));
        const { entryId: _requestedId, provenance: _requested, ...content } = entry;
        const { entryId: _previousId, provenance: _previous, ...before } = previous ?? {};
        const unchanged = previous && canonicalJson(content) === canonicalJson(before);
        // E7: every acceptance path uses resource content, never row IDs or caller-supplied provenance.
        const provenance = !previous ? insertion
          : !unchanged || deliveryChanged && (entry.role === 'edit' || entry.role === 'output') ? 'explicit'
          : previous.provenance ?? 'explicit';
        return { ...structuredClone(entry), provenance };
      }), updatedAt: now() };
      this.store.admit(); this.store.put('working_set', this.conversationId, next);
      this.store.put('working_set_history', this.conversationId + ':' + next.revision, next);
      return next;
    });
  }
  propose(change: WorkingSetProposalRequest, principalId: string, source: 'user' | 'model'): WorkingSetProposal {
    assertContract('WorkingSetProposalRequest', change);
    const { reason: _reason, ...update } = change;
    if (this.read().revision !== change.expectedRevision) fail(409, 'working_set_stale', 'conflict', 'Working set changed before this proposal.');
    this.validateChange(update);
    const proposal: WorkingSetProposal = { proposalId: id(), conversationId: this.conversationId, requestedBy: principalId, source, change: structuredClone(change), status: 'pending', createdAt: now() };
    this.store.admit(); this.store.put('working_set_proposal', proposal.proposalId, proposal); return proposal;
  }
  decide(decision: WorkingSetDecision, principalId: string): ConversationWorkingSet {
    assertContract('WorkingSetDecision', decision);
    return this.store.transaction(() => {
      const proposal = this.store.require<WorkingSetProposal>('working_set_proposal', decision.proposalId);
      if (proposal.conversationId !== this.conversationId || proposal.requestedBy !== principalId) fail(403, 'working_set_forbidden', 'auth', 'Proposal does not belong to this user and conversation.');
      const current = this.read();
      if (proposal.status !== 'pending' || proposal.change.expectedRevision !== decision.expectedRevision || current.revision !== decision.expectedRevision) fail(409, 'working_set_stale', 'conflict', 'Proposal or working-set revision is no longer current.');
      const { reason: _reason, ...update } = proposal.change;
      const result = decision.accept ? this.update(update) : current;
      proposal.status = decision.accept ? 'accepted' : 'rejected'; this.store.put('working_set_proposal', proposal.proposalId, proposal);
      return result;
    });
  }
}

export function requireWorkingTarget(set: ConversationWorkingSet, target: TargetAddress, call?: OperationOrCode, catalog?: CapabilityCatalog): void {
  const entry = set.entries.find(e => e.target && targetIdentity(e.target) === targetIdentity(target)) ?? set.entries.find(e => e.target && targetWithin(e.target, target));
  if (!entry || entry.role === 'reference') fail(409, 'working_set_target_required', 'conflict', 'Confirm this target and its role in the conversation working set before execution.');
  if (!call || entry.role === 'edit' || entry.role === 'output') return;
  // The same target-aware identity execute resolves (`findExecutionOperation`): router operations match a
  // router_local target whatever target kind they declare, and an identity the catalog lists more than once (for
  // example both read_only and mutating) is refused here exactly as execute would refuse it.
  const steps = call.kind === 'sequence' ? call.steps : [call];
  let readOnly: boolean;
  try { readOnly = !!catalog && steps.every(step => step.kind === 'operation' && findExecutionOperation(catalog, target, step.name, step.version)?.mutability === 'read_only'); }
  catch { fail(409, 'operation_identity_ambiguous', 'capability', 'Current discovery contains conflicting operation identities.'); }
  if (!readOnly) fail(409, 'working_set_read_only', 'conflict', 'This entry permits observed read-only operations only; code and unknown effects require edit permission.');
}

// These domain operations solve the graph; existing components may Bake while solving.
const solvingOperations = ['gh_prepare_preview', 'gh_add_component', 'gh_update_component', 'gh_delete_component', 'gh_connect_components', 'gh_disconnect_components', 'gh_build_graph', 'gh_mutate_graph', 'gh_clear_graph', 'gh_clear_canvas', 'gh_set_parameter_value', 'gh_run_solution', 'gh_expire_solution'];
/** Whether a Grasshopper call can write (Bake into) its bound Rhino document: code, ComponentApply and graph-solving operations. */
export function ghCallWritesRhino(call: OperationOrCode): boolean {
  const steps = call.kind === 'sequence' ? call.steps : [call];
  return steps.some(step => step.kind === 'code' || step.kind === 'compose' && step.action === 'ComponentApply' || step.kind === 'operation' && (solvingOperations.includes(step.name) || step.name === 'gh_associate_rhino_document' && step.parameters.Persist === true));
}
/**
 * The Rhino document a Grasshopper call bound by `bindRhinoOutput` can write, by the same rule that demanded an
 * editable output for it. `undefined` for non-GH targets, calls that cannot bake, or an unbound/read-only output.
 */
export function ghRhinoWriteTarget(set: ConversationWorkingSet, bound: TargetAddress, call: OperationOrCode): TargetAddress | undefined {
  const meta = bound.kind === 'host_handle' ? bound.metadata : bound.kind === 'host_selector' ? bound : null;
  if (!meta || meta.targetKind !== 'Grasshopper' || !meta.rhinoDocumentId || !ghCallWritesRhino(call)) return undefined;
  return set.entries.find(entry => {
    if (!entry.target || entry.target.deviceId !== bound.deviceId || !['edit', 'output'].includes(entry.role)) return false;
    const m = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : null;
    return m?.targetKind === 'Rhino' && m.scope === 'RhinoDocument' && m.hostInstanceId === meta.hostInstanceId && 'documentId' in m && m.documentId === meta.rhinoDocumentId;
  })?.target;
}

const hostMeta = (target: TargetAddress | undefined) => target?.kind === 'host_handle' ? target.metadata : target?.kind === 'host_selector' ? target : null;
/**
 * Completes a proposed scope with the Rhino output its Grasshopper edits need (D10), before it is authorized, shown or
 * auto-accepted. A GH `edit` entry without `outputTarget` whose document has exactly one observed relationship on the
 * same device and host instance, to a Ready Rhino document, gets that document as `outputTarget`; the Rhino document is
 * added as `output`, promoted from `read`/`reference` to `output`, or left as it is when already `edit`/`output`.
 * Explicit outputs and zero or several relationships are left unchanged. Pure and idempotent: `observed` are the
 * current target lists of online devices; `bindRhinoOutput` stays the execution-time guard.
 */
export function completeRhinoOutput<T extends { entries: WorkingSetEntry[] }>(change: T, observed: readonly TargetList[], newId: () => string = id): T {
  const entries = structuredClone(change.entries);
  for (const entry of [...entries]) {
    const meta = hostMeta(entry.target);
    if (entry.role !== 'edit' || entry.outputTarget || !meta || meta.targetKind !== 'Grasshopper' || !('documentId' in meta) || !meta.documentId) continue;
    const list = observed.find(value => value.deviceId === entry.target!.deviceId);
    const rhinoIds = [...new Set((list?.relationships ?? []).filter(r => r.hostInstanceId === meta.hostInstanceId && r.ghDocumentId === meta.documentId).map(r => r.rhinoDocumentId))];
    if (rhinoIds.length !== 1) continue;
    const documents = list!.targets.filter(value => {
      const m = hostMeta(value.target);
      return value.availability === 'Ready' && value.target.deviceId === entry.target!.deviceId && m?.targetKind === 'Rhino' && m.scope === 'RhinoDocument' && m.hostInstanceId === meta.hostInstanceId && 'documentId' in m && m.documentId === rhinoIds[0];
    });
    if (new Set(documents.map(value => targetIdentity(value.target))).size !== 1) continue;
    const document = documents[0]!;
    const existing = entries.find(value => value.target && targetIdentity(value.target) === targetIdentity(document.target));
    if (existing) {
      if (existing.role === 'read' || existing.role === 'reference') existing.role = 'output';
      entry.outputTarget = structuredClone(existing.target!);
    } else {
      entries.push({ entryId: newId(), target: structuredClone(document.target), role: 'output', label: (document.displayName || 'Rhino 输出').slice(0, 256), provenance: 'user' });
      entry.outputTarget = structuredClone(document.target);
    }
  }
  return { ...change, entries };
}

export function bindRhinoOutput(set: ConversationWorkingSet, target: TargetAddress, call: OperationOrCode, discovery: DiscoveryResult): TargetAddress {
  const bound = structuredClone(target);
  const meta = bound.kind === 'host_handle' ? bound.metadata : bound.kind === 'host_selector' ? bound : null;
  if (!meta || meta.targetKind !== 'Grasshopper') return bound;
  delete meta.rhinoDocumentId;
  if (call.kind === 'compose' && call.action === 'ComponentScaffold') return bound;
  const entry = set.entries.find(e => e.target && targetIdentity(e.target) === targetIdentity(target)) ?? set.entries.find(e => e.target && targetWithin(e.target, target));
  const relation = discovery.targets.relationships?.find(r => r.hostInstanceId === meta.hostInstanceId && 'documentId' in meta && r.ghDocumentId === meta.documentId);
  const candidates = set.entries.filter(e => {
    if (!e.target || e.target.deviceId !== target.deviceId) return false;
    const m = e.target.kind === 'host_handle' ? e.target.metadata : e.target.kind === 'host_selector' ? e.target : null;
    return m?.targetKind === 'Rhino' && m.scope === 'RhinoDocument' && m.hostInstanceId === meta.hostInstanceId;
  });
  const explicit = entry?.outputTarget;
  const output = explicit ? candidates.find(e => targetIdentity(e.target!) === targetIdentity(explicit))
    : relation ? candidates.find(e => { const t = e.target!; return t.kind === 'host_handle' ? 'documentId' in t.metadata && t.metadata.documentId === relation.rhinoDocumentId : t.kind === 'host_selector' && 'documentId' in t && t.documentId === relation.rhinoDocumentId; })
      : candidates.filter(e => e.role === 'output').length === 1 ? candidates.find(e => e.role === 'output') : undefined;
  const steps = call.kind === 'sequence' ? call.steps : [call];
  const writesRhino = ghCallWritesRhino(call);
  if (explicit && (!output || output.role === 'reference')) fail(409, 'rhino_output_required', 'conflict', 'The explicit Rhino output must also be included in the working set.');
  if (writesRhino && (!output || !['edit', 'output'].includes(output.role))) fail(409, 'rhino_output_required', 'conflict', 'Confirm an editable Rhino output document for GH code; document association alone does not grant Bake permission.');
  if ((!output || output.role === 'reference') && steps.some(step => step.kind === 'operation' && ['gh_capture_preview', 'gh_associate_rhino_document'].includes(step.name))) fail(409, 'rhino_origin_required', 'conflict', 'Confirm the associated Rhino document before preview or association operations.');
  if (!output && steps.some(step => step.kind === 'operation' && step.name === 'gh_create_document')) {
    let origins = discovery.targets.targets.filter(entry => {
      const m = entry.target.kind === 'host_handle' ? entry.target.metadata : entry.target.kind === 'host_selector' ? entry.target : null;
      return entry.availability === 'Ready' && m?.targetKind === 'Rhino' && m.scope === 'RhinoDocument' && m.hostInstanceId === meta.hostInstanceId;
    });
    if (candidates.length === 1) origins = origins.filter(entry => targetIdentity(entry.target) === targetIdentity(candidates[0]!.target!));
    if (origins.length !== 1) fail(409, 'rhino_origin_required', 'conflict', 'Choose the originating Rhino document before creating GH.');
    const origin = origins[0]!.target; const m = origin.kind === 'host_handle' ? origin.metadata : origin.kind === 'host_selector' ? origin : null;
    if (m && 'documentId' in m) meta.rhinoDocumentId = m.documentId;
  }
  if (output?.target && output.role !== 'reference') {
    const m = output.target.kind === 'host_handle' ? output.target.metadata : output.target.kind === 'host_selector' ? output.target : null;
    if (m && 'documentId' in m) meta.rhinoDocumentId = m.documentId;
  }
  if (target.kind === 'host_handle' && meta.rhinoDocumentId && (target.metadata.targetKind !== 'Grasshopper' || target.metadata.rhinoDocumentId !== meta.rhinoDocumentId)) fail(409, 'target_reference_stale', 'conflict', 'Use a current observed selector when changing Rhino output; an existing handle keeps its original binding.');
  return bound;
}
