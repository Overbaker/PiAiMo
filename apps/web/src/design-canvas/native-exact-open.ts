// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useStatusMessage } from './status-message.js';
import { nativeExactOpenText } from './native-exact-open.text.js';
import { createElement as h, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CanvasDocumentActionReceipt, DesignModuleVersion, DesignModuleVersionRef, DesignNativeModuleBinding, DesignNativeOpenPlan } from '@aimo/contracts/web';
import { confirmAction } from '../dom.js';
import { Button } from '../ui/button.js';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { Icon } from '../ui/icon.js';
import type { DesignCanvasController } from './controller.js';
import { NativeModuleReturn } from './native-module-return.js';
import { bindOpenedDocument, exactOpenHosts, latestExactOpen, moduleFacts, nativeRefusalMessage, newerVersion, presentGhInterface, presentOpenPlan, refusalCode, type ModuleFacts, type OpenedDocument } from './native-exact-open-model.js';
import { findOlderModulePins, projectWorkflowRoots, workflowMatchUrl, type ModulePin } from './workflow-search.js';

const scopeOf = (controller: DesignCanvasController): string => `${controller.api.session?.principal.principalId ?? 'anonymous'}.${controller.snapshot().projectId}`;
/** Pending bind identities (capture + rebind requests) of one module version; the open itself lives in the document-action journal. */
const openedKey = (controller: DesignCanvasController, ref: DesignModuleVersionRef): string => `aimo.canvas.native-open.${scopeOf(controller)}.${JSON.stringify([ref.moduleId, ref.version])}`;
/** Panels and dialogs for one module version reload their binding after a bind without prop threading. */
const openedListeners = new Set<() => void>();
const openedChanged = (): void => { for (const listener of openedListeners) listener(); };
const storage = { getItem: (key: string) => localStorage.getItem(key), setItem: (key: string, value: string) => localStorage.setItem(key, value), removeItem: (key: string) => localStorage.removeItem(key) };

function useModuleFacts(controller: DesignCanvasController, ref: DesignModuleVersionRef): { facts?: ModuleFacts; error?: string } {
  const revision = useSyncExternalStore(moduleFacts.subscribe, moduleFacts.revision);
  const [value, setValue] = useState<{ facts?: ModuleFacts; error?: string }>({});
  useEffect(() => {
    let live = true;
    void moduleFacts.load(controller.api, scopeOf(controller), ref).then(facts => { if (live) setValue({ facts }); }, error => { if (live) setValue({ error: nativeRefusalMessage(error) }); });
    return () => { live = false; };
  }, [controller, ref.moduleId, ref.version, revision]);
  return value;
}

/** Current verified binding; `null` is a truthful "none", `undefined` is still loading. */
function useBinding(controller: DesignCanvasController, ref: DesignModuleVersionRef, enabled: boolean): [DesignNativeModuleBinding | null | undefined, string, () => void] {
  const [binding, setBinding] = useState<DesignNativeModuleBinding | null>(), [error, setError] = useState(''), [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true; setBinding(undefined); setError('');
    void controller.api.request<DesignNativeModuleBinding>('getDesignNativeModuleBinding', { params: { id: ref.moduleId, version: String(ref.version) } })
      .then(value => { if (live) setBinding(value); })
      .catch(failure => { if (!live) return; if (refusalCode(failure) === 'native_binding_missing') setBinding(null); else { setBinding(null); setError(nativeRefusalMessage(failure)); } });
    return () => { live = false; };
  }, [controller, ref.moduleId, ref.version, enabled, epoch]);
  return [binding, error, () => setEpoch(value => value + 1)];
}

/** Compact card body: kind, pinned version, archived interface line and any newer version. */
export function ModuleCardSummary({ controller, moduleRef }: { controller: DesignCanvasController; moduleRef: DesignModuleVersionRef }) {
  const { facts, error } = useModuleFacts(controller, moduleRef);
  const newer = newerVersion(moduleRef, facts?.record);
  const gh = facts?.kind === 'gh_definition', iface = facts?.iface && presentGhInterface(facts.iface);
  return h('div', { className: 'native-module-card' },
    h('div', { className: 'native-module-card-head' },
      h('span', {}, nativeExactOpenText.moduleVersion(gh ? nativeExactOpenText.ghDefinition : nativeExactOpenText.module, moduleRef.version)),
      newer !== undefined && h('span', { className: 'native-module-new-version', title: nativeExactOpenText.newerPinned(newer, moduleRef.version) }, nativeExactOpenText.newVersion(newer)),
    ),
    h('small', { className: 'card-detail' }, error ? error : !facts ? nativeExactOpenText.loadingInterface : gh ? iface?.summary ?? facts.interfaceError ?? nativeExactOpenText.unverified : nativeExactOpenText.nonGhInterface),
    gh && iface && iface.limits.length > 0 && h('small', { className: 'card-detail native-module-limit' }, nativeExactOpenText.limits(iface.limits[0], iface.limits.length > 1 ? nativeExactOpenText.more(iface.limits.length) : '')),
  );
}

function InterfaceDetails({ facts }: { facts: ModuleFacts }) {
  if (facts.kind !== 'gh_definition') return h('p', {}, nativeExactOpenText.nonGh);
  if (!facts.iface) return h('p', { role: 'status' }, facts.interfaceError ?? nativeExactOpenText.unverified);
  const iface = presentGhInterface(facts.iface);
  return h('div', { className: 'native-module-interface' },
    h('p', {}, iface.summary),
    iface.parameters.length > 0 && h('ul', { 'aria-label': nativeExactOpenText.parameters }, ...iface.parameters.map(parameter => h('li', { key: parameter.id }, h('strong', {}, parameter.label), h('span', {}, parameter.range)))),
    h('p', {}, iface.ports),
    iface.plugins.length > 0 && h('ul', { 'aria-label': nativeExactOpenText.plugins }, ...iface.plugins.map(plugin => h('li', { key: plugin.id, className: plugin.attention ? 'is-attention' : '' }, h('strong', {}, plugin.label), h('span', {}, plugin.status)))),
    iface.limits.length > 0 && h('ul', { 'aria-label': nativeExactOpenText.environmentLimits, className: 'native-module-limits' }, ...iface.limits.map(limit => h('li', { key: limit }, limit))),
    h('small', {}, nativeExactOpenText.archivedNote),
  );
}

async function bindWithConfirmation(controller: DesignCanvasController, opened: OpenedDocument): Promise<string> {
  const ok = await confirmAction(nativeExactOpenText.bindTitle, nativeExactOpenText.bindPrompt(opened.moduleRef.version), nativeExactOpenText.bind);
  if (!ok) return '';
  const project = controller.snapshot().projectId;
  await bindOpenedDocument({
    api: controller.api, storage, key: openedKey(controller, opened.moduleRef), opened,
    capture: (target, clientRequestId) => controller.documentAction(target, 'snapshot', { name: 'definition-snapshot.gh', clientRequestId }),
    check: () => { if (controller.snapshot().projectId !== project) throw Error(nativeExactOpenText.projectChanged); },
  });
  controller.forgetExactOpens(opened.moduleRef);
  openedChanged();
  return nativeExactOpenText.bound;
}

/**
 * Plans, explains and dispatches one exact open. The request identity is fixed per host for the
 * life of the dialog, so a retry after a lost receipt reuses the original request.
 */
export function ExactOpenDialog({ controller, moduleRef, title, onClose, onOpened }: { controller: DesignCanvasController; moduleRef: DesignModuleVersionRef; title: string; onClose(): void; onOpened?(opened: OpenedDocument): void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const { facts } = useModuleFacts(controller, moduleRef);
  const [binding, bindingError] = useBinding(controller, moduleRef, true);
  const [plan, setPlan] = useState<DesignNativeOpenPlan>(), [planError, setPlanError] = useState('');
  const [hostKey, setHostKey] = useState(''), [working, setWorking] = useState(false), [message, setMessage] = useState(''), [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<OpenedDocument>();
  const requestIds = useRef(new Map<string, string>()), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    void controller.api.request<DesignNativeOpenPlan>('getDesignNativeOpenPlan', { params: { id: moduleRef.moduleId, version: String(moduleRef.version) } })
      .then(value => { if (live.current) setPlan(value); }, error => { if (live.current) setPlanError(nativeRefusalMessage(error)); });
    void controller.refreshDevices().then(() => Promise.allSettled(controller.snapshot().devices.filter(device => device.connectionState === 'online').map(device => controller.refreshDocumentDevice(device.deviceId)))).catch(() => undefined);
  }, [controller, moduleRef.moduleId, moduleRef.version]);
  const hosts = useMemo(() => exactOpenHosts(state.devices, state.targetLists, state.capabilityCatalogs), [state.devices, state.targetLists, state.capabilityCatalogs]);
  useEffect(() => { if (!hosts.some(host => host.key === hostKey)) setHostKey((hosts.find(host => !host.blockers.length) ?? hosts[0])?.key ?? ''); }, [hosts, hostKey]);
  const host = hosts.find(value => value.key === hostKey);
  const facts2 = facts?.iface ? presentGhInterface(facts.iface) : undefined;
  const view = plan && presentOpenPlan(plan, host, bindingError ? null : binding, facts2);
  const open = async (): Promise<void> => {
    if (!host || working) return;
    setWorking(true); setFailed(false); setMessage(nativeExactOpenText.waiting);
    let clientRequestId = requestIds.current.get(host.key);
    if (!clientRequestId) { clientRequestId = crypto.randomUUID(); requestIds.current.set(host.key, clientRequestId); }
    try {
      const receipt: CanvasDocumentActionReceipt = await controller.documentAction(host.target, 'open_exact', { moduleRef: { moduleId: moduleRef.moduleId, version: moduleRef.version }, clientRequestId });
      // The controller recorded the confirmed open in the document-action journal before releasing the request.
      if (receipt.action !== 'open_exact' || !receipt.target) throw Error(nativeExactOpenText.missingIdentity);
      const value: OpenedDocument = latestExactOpen(controller.confirmedExactOpens(), moduleRef) ?? { moduleRef: { ...moduleRef }, openExecutionId: receipt.executionId, target: receipt.target, openedAt: new Date().toISOString() };
      requestIds.current.delete(host.key); openedChanged();
      if (!live.current) return;
      setOpened(value); setMessage(receipt.message); onOpened?.(value);
    } catch (error) { if (live.current) { setFailed(true); setMessage(nativeRefusalMessage(error)); } }
    finally { if (live.current) setWorking(false); }
  };
  const bind = async (): Promise<void> => {
    if (!opened || working) return;
    setWorking(true); setFailed(false);
    try { const text = await bindWithConfirmation(controller, opened); if (live.current && text) { setMessage(text); moduleFacts.invalidate(moduleRef.moduleId); } }
    catch (error) { if (live.current) { setFailed(true); setMessage(nativeRefusalMessage(error)); } }
    finally { if (live.current) setWorking(false); }
  };
  const retrying = !!host && requestIds.current.has(host.key) && failed;
  return h(Dialog, { open: true, onOpenChange: (value: boolean) => { if (!value && !working) onClose(); } },
    h(DialogContent, { title: nativeExactOpenText.openTitle(title, moduleRef.version), closeLabel: nativeExactOpenText.closeOpen, size: 'md' },
      h('section', { className: 'native-exact-open', 'aria-label': nativeExactOpenText.plan },
        planError ? h('p', { role: 'alert' }, planError) : !view ? h('p', { role: 'status' }, nativeExactOpenText.loadingPlan) : h('div', {},
          h('p', {}, h('strong', {}, nativeExactOpenText.entryPrefix), view.entry),
          h('label', {}, h('span', {}, nativeExactOpenText.where),
            h('select', { 'aria-label': nativeExactOpenText.host, value: hostKey, disabled: working || !!opened, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setHostKey(event.target.value) },
              hosts.length ? null : h('option', { value: '' }, nativeExactOpenText.noHost),
              ...hosts.map(value => h('option', { key: value.key, value: value.key }, nativeExactOpenText.hostLabel(value.label, value.blockers.length ? nativeExactOpenText.blockerSuffix(value.blockers[0]) : ''))))),
          h('h3', {}, nativeExactOpenText.effects),
          h('ul', {}, ...view.will.map(text => h('li', { key: text }, text)), h('li', {}, view.wont)),
          h('h3', {}, nativeExactOpenText.preconditions),
          h('ul', { className: 'native-exact-preconditions' }, ...view.preconditions.map(item => h('li', { key: item.text, className: `is-${item.level}` }, item.level === 'note' ? h('span', { className: 'native-exact-note', 'aria-hidden': true }, nativeExactOpenText.bullet) : h(Icon, { name: item.level === 'ok' ? 'check' : 'close', size: 14 }), h('span', {}, item.text)))),
          bindingError && h('p', { role: 'alert' }, bindingError),
          view.blockers.length > 0 && !opened && h('p', { role: 'alert' }, nativeExactOpenText.blocked(view.blockers.join(nativeExactOpenText.separator))),
        ),
        h('div', { className: 'native-exact-actions' },
          !opened && h(Button, { variant: 'default', size: 'default', disabled: working || !view?.canOpen, onClick: () => void open() }, working ? nativeExactOpenText.opening : retrying ? nativeExactOpenText.check : nativeExactOpenText.confirm),
          opened && h(Button, { variant: 'default', size: 'default', disabled: working, onClick: () => void bind() }, nativeExactOpenText.bindSource),
          h(Button, { size: 'default', disabled: working, onClick: onClose }, opened ? nativeExactOpenText.done : nativeExactOpenText.cancel),
        ),
        message && h('p', { role: failed ? 'alert' : 'status' }, message),
      ),
    ));
}

/** Full module panel: public interface, environment limits, binding, exact open and publish-return. */
export function ModuleNativePanel({ controller, moduleRef, title, publish = true, onPublished }: { controller: DesignCanvasController; moduleRef: DesignModuleVersionRef; title: string; publish?: boolean; onPublished?(version: number): void }) {
  const { facts, error } = useModuleFacts(controller, moduleRef);
  const gh = facts?.kind === 'gh_definition';
  const [binding, bindingError, reloadBinding] = useBinding(controller, moduleRef, gh);
  const [dialog, setDialog] = useState(false), [working, setWorking] = useState(false), { message, role, show: setMessage } = useStatusMessage();
  // Confirmed opens come from the journal, so an open recovered through document operation checking is offered like a direct one.
  useSyncExternalStore(controller.subscribe, controller.snapshot);
  const opened = latestExactOpen(controller.confirmedExactOpens(), moduleRef);
  useEffect(() => { const reread = () => reloadBinding(); openedListeners.add(reread); return () => { openedListeners.delete(reread); }; }, [controller, moduleRef.moduleId, moduleRef.version]);
  const newer = newerVersion(moduleRef, facts?.record);
  const bind = async (): Promise<void> => {
    if (!opened || working) return; setWorking(true);
    try { const text = await bindWithConfirmation(controller, opened); if (text) { setMessage(text); reloadBinding(); } }
    catch (failure) { setMessage(nativeRefusalMessage(failure), true); }
    finally { setWorking(false); }
  };
  return h('section', { className: 'native-module-panel', 'aria-label': nativeExactOpenText.nativeModule(title) },
    h('h3', {}, nativeExactOpenText.interface),
    error ? h('p', { role: 'alert' }, error) : !facts ? h('p', { role: 'status' }, nativeExactOpenText.loadingInterface) : h(InterfaceDetails, { facts }),
    newer !== undefined && h('p', { className: 'native-module-new-version', role: 'status' }, nativeExactOpenText.published(newer, moduleRef.version)),
    newer !== undefined && h(NewVersionImpact, { controller, moduleId: moduleRef.moduleId, latest: newer }),
    gh && h('h3', {}, nativeExactOpenText.nativeBinding),
    gh && h('p', { role: 'status' }, bindingError ? bindingError : binding === undefined ? nativeExactOpenText.checkingBinding : binding ? nativeExactOpenText.binding(binding.sourceTarget.deviceId, binding.documentId.slice(0, 8), binding.generation, new Date(binding.boundAt).toLocaleString('zh-CN')) : nativeExactOpenText.unbound),
    gh && opened && h('p', {}, nativeExactOpenText.lastOpen(new Date(opened.openedAt).toLocaleString('zh-CN'))),
    gh && h('div', { className: 'native-exact-actions' },
      h(Button, { disabled: working, onClick: () => setDialog(true) }, nativeExactOpenText.open),
      opened && h(Button, { disabled: working, onClick: () => void bind() }, binding ? nativeExactOpenText.rebind : nativeExactOpenText.bindLast),
    ),
    message && h('p', { role }, message),
    gh && publish && facts && h(NativeModuleReturn, { controller, version: { moduleId: moduleRef.moduleId, version: moduleRef.version } as DesignModuleVersion, disabled: working, published: receipt => onPublished?.(receipt.version.version) }),
    dialog && h(ExactOpenDialog, { controller, moduleRef, title, onClose: () => { setDialog(false); reloadBinding(); }, onOpened: () => reloadBinding() }),
  );
}

/**
 * Downstream impact of a newer module version: every step in this project's workflows that still
 * pins an older version, with its instance path and a canonical link. Nothing is re-pinned here.
 */
function NewVersionImpact({ controller, moduleId, latest }: { controller: DesignCanvasController; moduleId: string; latest: number }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const roots = useMemo(() => projectWorkflowRoots(state), [state.areas, state.workflows]);
  const rootsKey = JSON.stringify([roots.map(root => [root.workflowId, root.version, root.placementId]), state.workflows.map(workflow => [workflow.workflowId, workflow.draftRevision])]);
  const [result, setResult] = useState<{ pins: ModulePin[]; incomplete: boolean }>(), [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController(); setResult(undefined); setError('');
    void findOlderModulePins(roots, moduleId, latest, (id, version) => controller.workflow(id, version), { signal: abort.signal })
      .then(value => { if (!abort.signal.aborted) setResult(value); }, failure => { if (!abort.signal.aborted) setError(nativeRefusalMessage(failure)); });
    return () => abort.abort();
  }, [controller, moduleId, latest, rootsKey]);
  const locate = (pin: ModulePin): void => { history.pushState(null, '', workflowMatchUrl(location.href, controller.snapshot(), pin)); window.dispatchEvent(new PopStateEvent('popstate')); };
  return h('section', { className: 'native-module-impact', 'aria-label': nativeExactOpenText.versionImpact },
    h('h3', {}, nativeExactOpenText.versionImpact),
    error ? h('p', { role: 'alert' }, error) : !result ? h('p', { role: 'status' }, nativeExactOpenText.findingReferences)
      : result.pins.length === 0 ? h('p', { role: 'status' }, result.incomplete ? nativeExactOpenText.incompleteEmpty : nativeExactOpenText.noOlder(latest))
      : h('div', {},
        h('p', { role: 'status' }, nativeExactOpenText.references(result.pins.length, latest, result.incomplete ? nativeExactOpenText.partial : '')),
        h('ul', { 'aria-label': nativeExactOpenText.olderSteps }, ...result.pins.map(pin => h('li', { key: JSON.stringify([pin.root.workflowId, pin.root.version, pin.root.placementId, pin.instancePath]) },
          h('span', {}, h('strong', {}, nativeExactOpenText.pinName(pin.title, pin.pinnedVersion)), h('small', {}, nativeExactOpenText.instance(pin.breadcrumbs.join(nativeExactOpenText.trailSeparator), pin.instancePath.join(nativeExactOpenText.trailSeparator)))),
          h(Button, { size: 'sm', 'aria-label': nativeExactOpenText.locateLabel(pin.breadcrumbs.join(nativeExactOpenText.trailSeparator), pin.title), onClick: () => locate(pin) }, nativeExactOpenText.locate))))),
  );
}

/** Left-rail dock for a selected workflow step that references a module version. */
export function ModuleNativeDock({ controller, moduleRef, title, onClose }: { controller: DesignCanvasController; moduleRef: DesignModuleVersionRef; title: string; onClose(): void }) {
  return h('aside', { className: 'stitch-session-dock nodrag native-module-dock', 'aria-label': nativeExactOpenText.moduleDetails(title) },
    h('header', { className: 'selection-panel-header' },
      h('div', {}, h('span', { className: 'design-kind is-module' }, nativeExactOpenText.module), h('strong', { title }, nativeExactOpenText.versionName(title, moduleRef.version))),
      h('button', { type: 'button', className: 'drawer-close-btn', onClick: onClose, 'aria-label': nativeExactOpenText.closeDetails }, h(Icon, { name: 'close', size: 14 })),
    ),
    h(ModuleNativePanel, { key: JSON.stringify([moduleRef.moduleId, moduleRef.version]), controller, moduleRef, title }),
  );
}
