// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { ApiFailure } from '../api.js';
import { actionErrorCopy } from './error-copy.js';
import { modulePickerText } from './module-picker.text.js';
import { canvasResourceUrl } from './location.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { DesignModuleAvailability, DesignModuleRecord, DesignModuleVersion } from '@aimo/contracts/web';
import { NativeModuleReturn } from './native-module-return.js';
import { ModuleSource } from './module-source.js';
import { ModuleNativePanel } from './native-exact-open.js';
import type { DesignCanvasController } from './controller.js';

const kinds: Record<string, string> = { code_package: modulePickerText.codePackage, gh_definition: modulePickerText.grasshopper, parameter_program: modulePickerText.parameterProgram, analysis_adapter: modulePickerText.analysisModule };

export function ModulePicker({ controller, disabled, add, initialVersion, viewOnly = false }: { controller: DesignCanvasController; disabled: boolean; add(module: DesignModuleVersion): Promise<void>; initialVersion?: { moduleId: string; version: number }; viewOnly?: boolean }) {
  const [modules, setModules] = useState<DesignModuleRecord[]>([]), [selection, setSelection] = useState(initialVersion ? JSON.stringify([initialVersion.moduleId, initialVersion.version]) : '');
  const [version, setVersion] = useState<DesignModuleVersion>(), [availability, setAvailability] = useState<DesignModuleAvailability>();
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const generation = useRef(0);
  const [sourceOpen, setSourceOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void controller.api.request<{ modules: DesignModuleRecord[] }>('listDesignModules', { params: { id: controller.snapshot().projectId } })
      .then(value => { if (live) setModules(value.modules); }).catch(error => { if (live) setError(error instanceof ApiFailure ? actionErrorCopy(error).line : modulePickerText.listFailed); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; generation.current++; };
  }, [controller]);
  useEffect(() => {
    const epoch = ++generation.current;
    setVersion(undefined); setAvailability(undefined);
    if (!selection) return;
    const [id, number] = JSON.parse(selection) as [string, number];
    setLoading(true); setError('');
    void Promise.all([
      controller.api.request<DesignModuleVersion>('getDesignModuleVersion', { params: { id, version: String(number) } }),
      controller.api.request<DesignModuleAvailability>('getDesignModuleAvailability', { params: { id, version: String(number) } }),
    ]).then(([value, status]) => { if (epoch === generation.current) { setVersion(value); setAvailability(status); } })
      .catch(error => { if (epoch === generation.current) setError(error instanceof ApiFailure ? actionErrorCopy(error).line : modulePickerText.versionFailed); })
      .finally(() => { if (epoch === generation.current) setLoading(false); });
    return () => { generation.current++; };
  }, [selection, controller]);
  return h('section', { className: 'design-module-picker', 'aria-label': modulePickerText.library },
    !viewOnly && h('select', { 'aria-label': modulePickerText.version, value: selection, disabled, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setSelection(event.target.value) }, h('option', { value: '' }, loading ? modulePickerText.reading : modules.length ? modulePickerText.chooseVersion : modulePickerText.noModules), ...modules.flatMap(module => module.versions.map(number => h('option', { key: `${module.moduleId}:${number}`, value: JSON.stringify([module.moduleId, number]) }, modulePickerText.versionLabel(module.title, number))))),
    error && h('span', { role: 'alert' }, error),
    version && h('div', {},
      h('strong', {}, modulePickerText.moduleLabel(kinds[version.manifest.kind]!, version.manifest.title, version.version)),
      h('p', {}, modulePickerText.environment(version.manifest.environment.runtime, version.manifest.environment.runtimeVersion), ...version.manifest.environment.plugins.map(plugin => modulePickerText.plugin(plugin.name, plugin.version))),
      h('p', {}, version.manifest.ports.map(port => modulePickerText.port(port.direction === 'input' ? modulePickerText.input : modulePickerText.output, port.portId, port.schema.unit ? modulePickerText.unit(port.schema.unit) : '')).join(' · ') || modulePickerText.noPorts),
      h('p', {}, availability?.runnable ? modulePickerText.executorAvailable : availability?.viewable ? availability.reasons.includes('execution_context_required') ? modulePickerText.needsContext : modulePickerText.noExecutor : modulePickerText.sourceUnavailable),
      h('details', { open: sourceOpen, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setSourceOpen(event.currentTarget.open) }, h('summary', {}, modulePickerText.sourceFiles(version.manifest.files.length)), ...version.manifest.files.map(file => h('div', { key: file.path }, file.path)), sourceOpen && h(ModuleSource, { key: `${version.moduleId}:${version.version}`, controller, version })),
      version.manifest.kind === 'gh_definition' && h(NativeModuleReturn, { key: `${version.moduleId}:${version.version}`, controller, version, disabled: disabled || loading, published: receipt => {
        const epoch = generation.current;
        void controller.api.request<{ modules: DesignModuleRecord[] }>('listDesignModules', { params: { id: controller.snapshot().projectId } }).then(value => { if (epoch === generation.current) setModules(value.modules); }).catch(() => { if (epoch === generation.current) setError(modulePickerText.savedListPending(receipt.version.version)); });
      } }),
      version.manifest.kind === 'gh_definition' && h(ModuleNativePanel, { key: `native:${version.moduleId}:${version.version}`, controller, moduleRef: { moduleId: version.moduleId, version: version.version }, title: version.manifest.title, publish: false }),
      h('button', { onClick: () => { const state = controller.snapshot(); const url = new URL(canvasResourceUrl(location.href, { projectId: state.projectId, boardId: state.boardId, resourceKind: 'module', resourceId: version.moduleId, version: version.version })); for (const key of ['canvasEnter', 'canvasRoot', 'canvasPlacement']) url.searchParams.delete(key); void navigator.clipboard.writeText(url.href).catch(() => setError(modulePickerText.copyFailed)); } }, modulePickerText.copyLink),
      !viewOnly && h('button', { disabled: disabled || loading || !availability?.viewable, onClick: () => void add(version) }, modulePickerText.add),
    ),
  );
}
