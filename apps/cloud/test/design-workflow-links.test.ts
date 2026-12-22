// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Auth, type Actor } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { Store, CloudError } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import { DesignResourceLinks, readDesignResourceLink } from '../src/design-workflows/links.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-workflow-links-')), store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project', 'destination'], google: { subject: 'test' } }]);
  const authorize = (actor: Actor, project: string) => auth.authorize(actor, project);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, authorize, artifacts), workflows = new DesignWorkflows(store, authorize, modules), links = new DesignResourceLinks(store, authorize, workflows, modules);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { auth, store, artifacts, modules, workflows, links };
}

test('deep workflow links stay on pinned child versions after rearranging the draft and reject revoked access', t => {
  const { workflows, links, auth } = setup(t);
  const child = workflows.create(actor, 'project', 'Inner');
  workflows.update(actor, child.workflow.workflowId, { expectedRevision: 0, title: 'Inner', nodes: [{ instanceId: 'panel', kind: 'action', title: 'Panel v1', ports: [] }], relations: [], publicPorts: [] });
  workflows.publish(actor, child.workflow.workflowId, 1);
  const parent = workflows.create(actor, 'project', 'Parent');
  workflows.update(actor, parent.workflow.workflowId, { expectedRevision: 0, title: 'Parent', nodes: [{ instanceId: 'facade', kind: 'subworkflow', title: 'Facade', workflowRef: { workflowId: child.workflow.workflowId, version: 1 }, ports: [] }], relations: [], publicPorts: [] });
  workflows.publish(actor, parent.workflow.workflowId, 1);
  const link = readDesignResourceLink(`#project=project&resource=${parent.workflow.workflowId}&kind=workflow&version=1&path=facade/panel`);
  const before = links.resolve(actor, link);
  assert.equal(before.title, 'Panel v1'); assert.equal(before.version, 1); assert.equal(before.ancestors[0]!.workflowRef.version, 1);
  workflows.update(actor, parent.workflow.workflowId, { expectedRevision: 1, title: 'New parent', nodes: [], relations: [], publicPorts: [] });
  assert.deepEqual(links.resolve(actor, link), before);
  assert.throws(() => links.resolve(actor, { ...link, version: undefined } as never), denied('workflow_invalid_contract'));
  const draftLink = { ...link }; delete draftLink.version;
  assert.throws(() => links.resolve(actor, draftLink), denied('resource_link_missing'));
  auth.accounts[0]!.projectIds = [];
  assert.throws(() => links.resolve(actor, link), denied('project_forbidden'));
});

test('board links resolve the project board and cannot mix project identities', t => {
  const { links, store } = setup(t);
  store.put('board', 'board', { boardId: 'board', projectId: 'project', name: 'Project board', revision: 1, cards: [] });
  store.put('project', 'project', { projectId: 'project', defaultBoardId: 'board' });
  assert.equal(links.resolve(actor, readDesignResourceLink('#project=project&board=board')).kind, 'board');
  assert.equal(links.resolve(actor, readDesignResourceLink('#project=project')).boardId, 'board');
  assert.throws(() => links.resolve(actor, readDesignResourceLink('#project=destination&board=board')), denied('resource_forbidden'));
  assert.throws(() => readDesignResourceLink('#project=project&project=destination&board=board'), denied('resource_link_invalid'));
  assert.throws(() => readDesignResourceLink('#project=project&kind=workflow&resource=x&version=1e2'), denied('resource_link_invalid'));
});

test('cross-project template copies require explicit mappings and failed copies roll back all created records', t => {
  const { workflows, artifacts, store } = setup(t);
  const sourceArtifact = artifacts.createCode('project', 'run', 'Source.cs', 'class Source {}');
  const targetArtifact = artifacts.createCode('destination', 'run', 'Copy.cs', 'class Source {}');
  const source = workflows.create(actor, 'project', 'Template');
  workflows.update(actor, source.workflow.workflowId, { expectedRevision: 0, title: 'Template', nodes: [{ instanceId: 'source', kind: 'resource', title: 'Source', ports: [], resourceRef: { resourceId: sourceArtifact.artifactId, version: 1 } }], relations: [], publicPorts: [] });
  workflows.publish(actor, source.workflow.workflowId, 1);
  const request = { targetProjectId: 'destination', title: 'Copy', sourceVersion: 1, moduleMappings: [], resourceMappings: [], workflowMappings: [] };
  assert.throws(() => workflows.copy(actor, source.workflow.workflowId, request), denied('workflow_copy_mapping_required'));
  assert.equal(workflows.list(actor, 'destination').length, 0);
  const copied = workflows.copy(actor, source.workflow.workflowId, { ...request, resourceMappings: [{ from: { resourceId: sourceArtifact.artifactId, version: 1 }, to: { resourceId: targetArtifact.artifactId, version: 1 } }] });
  assert.notEqual(copied.workflow.workflowId, source.workflow.workflowId);
  assert.equal(copied.draft.nodes[0]!.resourceRef?.resourceId, targetArtifact.artifactId);
  assert.equal(store.all('working_set').length, 0); assert.equal(store.all('run').length, 0);
  const count = workflows.list(actor, 'destination').length;
  assert.throws(() => workflows.copy(actor, source.workflow.workflowId, { ...request, resourceMappings: [{ from: { resourceId: sourceArtifact.artifactId, version: 1 }, to: { resourceId: 'missing', version: 1 } }] }), denied('workflow_resource_forbidden'));
  assert.equal(workflows.list(actor, 'destination').length, count);
});
