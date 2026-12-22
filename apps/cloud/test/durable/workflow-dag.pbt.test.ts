// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { actor, eventually } from '../support/round2.js';
import { workflowFixture, numberPort } from '../support/workflow-fixture.js';
import { readPortValues } from '../../src/design-workflows/run-status.js';
import { targetIdentity } from '../../src/working-set.js';
import { id, now } from '../../src/store.js';

for (const fault of ['ports', 'binding', 'external', 'artifact']) test('D1: generated DAGs reject ' + fault, async t => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async length => {
    const f = await workflowFixture(t, { mutating: fault === 'external', respond: () => ({ area: 2 }) });
    const module = await f.module('Property', [numberPort('height', 'input'), numberPort('area', 'output')]);
    const frozen = await f.freeze('Property DAG', { documentRoles: [f.role()], nodes: Array.from({ length }, (_, i) => ({ instanceId: 'n' + i, kind: 'module', title: 'Node ' + i, moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [numberPort('height', 'input'), numberPort('area', 'output')], documentRoleId: 'model' })),
      relations: Array.from({ length: length - 1 }, (_, i) => ({ relationId: 'e' + i, kind: 'data_binding', source: { nodeId: 'n' + i, portId: 'area' }, target: { nodeId: 'n' + (i + 1), portId: 'height' } })),
      publicPorts: [{ portId: 'h', title: 'Height', direction: 'input', schema: numberPort('height', 'input').schema, target: { nodeId: 'n0', portId: 'height' } }, { portId: 'out', title: 'Output', direction: 'output', schema: numberPort('area', 'output').schema, target: { nodeId: 'n' + (length - 1), portId: 'area' } }] });
    const inputs = [{ portId: 'h', schema: numberPort('height', 'input').schema, value: 1 }];
    if (fault === 'ports') { await assert.rejects(f.runtime.submit(actor, frozen.input, { inputs: [{ ...inputs[0]!, value: 'invalid' }] })); assert.equal(f.submissions.length, 0); return; }
    if (fault === 'binding') {
      const current = f.service.getWorkingSet(actor, f.conversation.conversationId);
      f.service.updateWorkingSet(actor, f.conversation.conversationId, { expectedRevision: current.revision, routingMode: current.routingMode, entries: current.entries.map(entry => ({ ...entry, label: entry.label + ' changed' })) });
      await assert.rejects(f.runtime.submit(actor, frozen.input, { inputs })); assert.equal(f.submissions.length, 0); return;
    }
    f.hold(); const accepted = await f.runtime.submit(actor, frozen.input, { inputs });
    await eventually(() => f.submissions.length === 1, 'first property dispatch');
    if (fault === 'external' && length > 1) f.service.store.put('design_content_observation', id(), { projectId: f.project.projectId, identity: targetIdentity(f.target), sequence: 2, externalEdit: true, observedAt: now() });
    const unrelated = fault === 'artifact' ? await f.upload('unrelated.json', '{"outputs":{"area":2}}', 'json', 'application/json') : undefined;
    f.finish(f.submissions[0]!, result => { if (unrelated) result.report!.dataArtifactRef = unrelated; });
    if (fault === 'artifact') {
      await eventually(() => f.errors.some((error: any) => error.error?.code === 'result_artifact_forbidden'), 'unrelated artifact refused');
      assert.equal(f.submissions.length, 1); assert.equal(readPortValues(f.runtime, actor, accepted.runId).nodes.length, 0);
      await f.runtime.stop(actor, accepted.runId);
      f.finish(f.submissions[0]!, result => { result.snapshot.revision = 5; });
    }
    if (length === 1 && fault === 'external') f.release();
    await f.settled(accepted.runId);
    assert.equal(f.submissions.length, 1);
    assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, fault === 'artifact' ? 'cancelled' : fault === 'external' && length === 1 ? 'succeeded' : 'failed');
    const values = readPortValues(f.runtime, actor, accepted.runId);
    assert.ok(values.nodes.length <= 1);
  }), { numRuns: 3 });
});
