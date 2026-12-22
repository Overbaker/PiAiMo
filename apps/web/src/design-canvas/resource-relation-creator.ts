// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { errorMessage } from './error-copy.js';
import { resourceRelationCreatorText } from './resource-relation-creator.text.js';
import React, { createElement as h, useState } from 'react';
import type { Artifact, DesignResource } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';

export function ResourceRelationCreator({ controller, resources }: { controller: DesignCanvasController; resources: DesignResource[] }) {
  const [source, setSource] = useState(''), [target, setTarget] = useState('');
  const [kind, setKind] = useState<'references' | 'navigates_to' | 'contains'>('references');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const represented = new Set(controller.state.resources.flatMap(resource => resource.artifactRef ? [`${resource.artifactRef.artifactId}@${resource.artifactRef.version}`] : []));
  const options: { id: string; title: string; resource?: DesignResource; artifact?: Artifact }[] = [
    ...resources.filter(resource => !resource.trashedAt).map(resource => ({ id: resource.resourceId, resource, title: `${resource.title}${resource.artifactRef ? ` · v${resource.artifactRef.version}` : ''}` })),
    ...controller.state.artifacts.filter(artifact => !represented.has(`${artifact.artifactId}@${artifact.version}`)).map(artifact => ({ id: `upload:${artifact.artifactId}@${artifact.version}`, artifact, title: `${artifact.name} · v${artifact.version}` })),
  ];
  const groups = new Map<string, typeof options>();
  for (const option of options) groups.set(option.title, [...(groups.get(option.title) ?? []), option]);
  for (const group of groups.values()) if (group.length > 1) {
    for (const option of group) {
      let length = Math.min(6, option.id.length);
      while (length < option.id.length && group.some(other => other.id !== option.id && other.id.slice(-length) === option.id.slice(-length))) length++;
      option.title += ` · ${option.id.slice(-length)}`;
    }
  }
  const save = async () => {
    const from = options.find(option => option.id === source), to = options.find(option => option.id === target);
    if (!from || !to) throw new Error(resourceRelationCreatorText.unavailable);
    const resolve = async (option: typeof from) => option.resource ?? await controller.ensureArtifactResource(option.artifact!);
    const sourceResource = await resolve(from), targetResource = await resolve(to);
    await controller.createResourceRelation(sourceResource.resourceId, targetResource.resourceId, kind);
  };
  const select = (label: string, value: string, change: (value: string) => void) => h('select', { 'aria-label': label, value, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => change(event.target.value) }, h('option', { value: '' }, label), ...options.map(option => h('option', { key: option.id, value: option.id, title: option.id }, option.title)));
  return h('details', { className: 'design-relations' }, h('summary', null, resourceRelationCreatorText.add),
    h('form', { onSubmit: (event: React.FormEvent) => { event.preventDefault(); if (busy || !source || !target) return; setBusy(true); setError(''); void save().then(() => { setSource(''); setTarget(''); }).catch(error => setError(error instanceof Error ? errorMessage(error) : resourceRelationCreatorText.saveFailed)).finally(() => setBusy(false)); } },
      select(resourceRelationCreatorText.source, source, setSource),
      h('select', { 'aria-label': resourceRelationCreatorText.purpose, value: kind, disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setKind(event.target.value as typeof kind) }, h('option', { value: 'references' }, resourceRelationCreatorText.reference), h('option', { value: 'navigates_to' }, resourceRelationCreatorText.navigate), h('option', { value: 'contains' }, resourceRelationCreatorText.contains)),
      select(resourceRelationCreatorText.target, target, setTarget),
      h('button', { type: 'submit', disabled: busy || !options.some(option => option.id === source) || !options.some(option => option.id === target) }, busy ? resourceRelationCreatorText.saving : resourceRelationCreatorText.save),
      h('small', null, resourceRelationCreatorText.hint), error && h('p', { role: 'alert' }, error)));
}
