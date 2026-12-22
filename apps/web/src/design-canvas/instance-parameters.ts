// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { parameterErrorCopy } from './parameter-error-copy.js';
import { actionErrorCopy } from './error-copy.js';
import { instanceParametersText } from './instance-parameters.text.js';
import { createElement as h, useEffect, useState } from 'react';
import { parseJson, PROGRAM_MEDIA_TYPE, validateProgram } from '@aimo/contracts/web';
import type { Artifact, DesignModuleVersion, DesignWorkflowNode, DownloadTicket, JsonObject, ParameterProgram } from '@aimo/contracts/web';
import { ApiFailure, safeTicketUrl } from '../api.js';
import type { DesignCanvasController } from './controller.js';

export function InstanceParameters({ controller, node, drafts, disabled, save }: { controller: DesignCanvasController; node: DesignWorkflowNode; drafts: Map<string, JsonObject>; disabled: boolean; save(values: JsonObject): Promise<void> }) {
  const draftKey = JSON.stringify([node.instanceId, node.moduleRef?.moduleId, node.moduleRef?.version]);
  const [program, setProgram] = useState<ParameterProgram>(), [values, setValues] = useState<JsonObject>({});
  const [status, setStatus] = useState(instanceParametersText.reading), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      const ref = node.moduleRef!;
      const module = await controller.api.request<DesignModuleVersion>('getDesignModuleVersion', { params: { id: ref.moduleId, version: String(ref.version) }, signal: abort.signal });
      if (module.manifest.kind !== 'parameter_program' || !module.manifest.programRef) { if (!abort.signal.aborted) setStatus(instanceParametersText.noForm); return; }
      const source = module.manifest.programRef;
      const artifact = await controller.api.request<Artifact>('getArtifact', { params: { id: source.artifactId }, query: { version: source.version }, signal: abort.signal });
      if (artifact.projectId !== controller.snapshot().projectId || artifact.mediaType !== PROGRAM_MEDIA_TYPE || artifact.size > 524288) throw new Error(instanceParametersText.wrongProject);
      const ticket = await controller.api.request<DownloadTicket>('createDownloadTicket', { params: { id: source.artifactId }, body: { version: source.version, purpose: 'preview' }, signal: abort.signal });
      const response = await fetch(safeTicketUrl(ticket.downloadUrl), { credentials: 'same-origin', signal: abort.signal });
      if (!response.ok) throw new Error(instanceParametersText.readRetry);
      const value = validateProgram(parseJson(await response.text(), { maxBytes: 524288, maxStringLength: 262144 }));
      if (abort.signal.aborted) return;
      setProgram(value); setValues(structuredClone(drafts.get(draftKey) ?? node.parameters ?? value.values));
      setStatus(drafts.has(draftKey) ? instanceParametersText.unsaved : instanceParametersText.saved);
    })().catch(error => { if (!abort.signal.aborted) { setError(error instanceof ApiFailure ? actionErrorCopy(error).line : error instanceof Error ? error.message : instanceParametersText.readFailed); setStatus(instanceParametersText.unavailable); } });
    return () => abort.abort();
  }, [controller, node.instanceId, node.moduleRef?.moduleId, node.moduleRef?.version]);
  const change = (name: string, value: string | number | boolean): void => {
    const next = { ...values, [name]: value }; setValues(next); drafts.set(draftKey, next); setStatus(instanceParametersText.modified); setError('');
  };
  const errors = program?.parameters.map(def => parameterErrorCopy(def, values[def.name])).filter(Boolean) ?? [];
  return h('section', { className: 'design-instance-parameters', 'aria-label': instanceParametersText.instanceParameters },
    h('strong', {}, instanceParametersText.title(node.title)),
    program && h('form', { onSubmit: event => {
      event.preventDefault(); if (saving || disabled || errors.length) return;
      const snapshot = structuredClone(values); setSaving(true); setError('');
      void save(snapshot).then(() => { drafts.delete(draftKey); setStatus(instanceParametersText.saved); }).catch(error => setError(error instanceof ApiFailure ? actionErrorCopy(error).line : error instanceof Error ? error.message : instanceParametersText.saveFailed)).finally(() => setSaving(false));
    } }, ...program.parameters.map(def => h('label', { key: def.name }, h('span', {}, def.label + (def.unit ? instanceParametersText.unit(def.unit) : '')),
      def.type === 'enum' ? h('select', { 'aria-label': def.label, value: String(values[def.name] ?? ''), disabled: disabled || saving, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => change(def.name, event.target.value) }, ...def.options!.map(value => h('option', { key: value, value }, value)))
        : h('input', { 'aria-label': def.label, disabled: disabled || saving, type: def.type === 'boolean' ? 'checkbox' : ['number', 'integer'].includes(def.type) ? 'number' : 'text', ...(def.type === 'boolean' ? { checked: values[def.name] === true } : { value: String(values[def.name] ?? '') }), min: def.minimum, max: def.maximum, step: def.step ?? (def.type === 'integer' ? 1 : 'any'), onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(def.name, def.type === 'boolean' ? event.target.checked : ['number', 'integer'].includes(def.type) && event.target.value !== '' ? Number(event.target.value) : event.target.value) }),
    )), h('button', { type: 'submit', disabled: disabled || saving || errors.length > 0 || !drafts.has(draftKey) }, instanceParametersText.save)),
    h('span', { role: 'status' }, saving ? instanceParametersText.saving : status),
    (error || errors.length > 0) && h('p', { role: 'alert' }, error || errors.join(instanceParametersText.separator)),
  );
}
