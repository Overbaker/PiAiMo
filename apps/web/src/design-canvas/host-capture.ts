// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react';
import type { CanvasCaptureReceived } from '@aimo/contracts/web';
import type { ApiClient } from '../api.js';
import { readApiResponse } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { hostCaptureText as text } from './host-capture.text.js';

/** Additive endpoints deliberately stay outside the frozen route registry. */
export async function captureHttp<T>(api: Pick<ApiClient, 'session'>, path: string, method = 'GET', body?: unknown, keepalive = false, transport: typeof fetch = fetch, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && api.session) headers['X-CSRF-Token'] = api.session.csrfToken;
  const response = await transport(path, { method, headers, credentials: 'same-origin', keepalive, signal, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return response.status === 204 ? undefined as T : await readApiResponse(response, text.destinationFailed) as T;
}
export interface CaptureDestination { projectId: string; areaId: string; tabId: string; focusedAt: string; renewal?: boolean }
export interface DestinationPort {
  focused(): boolean;
  current(): { projectId: string; areaId: string; deviceIds: string[] } | undefined;
  put(deviceId: string, destination: CaptureDestination, isCurrent: () => boolean): Promise<unknown>;
  acquired?(deviceId: string, destination: CaptureDestination): void;
  remove(deviceId: string, tabId: string): Promise<unknown>;
  changed(active: boolean, failed: boolean): void;
}
/** One tab's bounded lease. Blurring stops heartbeats; DELETE is tab-scoped and only used at unload. */
export class CaptureDestinationRegistration {
  private debounce?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private disposed = false;
  private superseded = false;
  private epoch = 0;
  private focusedAt = new Date().toISOString();
  private readonly registered = new Set<string>();
  constructor(private readonly port: DestinationPort, readonly tabId = crypto.randomUUID()) {}
  supersede(focusedAt?: string): void {
    if (focusedAt && focusedAt < this.focusedAt) return;
    this.superseded = true; this.epoch++; clearTimeout(this.debounce); clearInterval(this.heartbeat); this.port.changed(false, false);
  }
  focus(): void {
    this.superseded = false;
    this.focusedAt = new Date(Math.max(Date.now(), Date.parse(this.focusedAt) + 1)).toISOString();
    clearTimeout(this.debounce); clearInterval(this.heartbeat); this.epoch++;
    this.port.changed(false, false);
    if (this.disposed || !this.port.focused()) return;
    this.debounce = setTimeout(() => { void this.register(); this.heartbeat = setInterval(() => { void this.register(true); }, 30_000); }, 1000);
  }
  async register(renewal = false): Promise<void> {
    const current = this.port.current(), epoch = this.epoch;
    if (this.disposed || this.superseded || !this.port.focused() || !current?.deviceIds.length) return;
    const isCurrent = () => !this.disposed && !this.superseded && epoch === this.epoch && this.port.focused();
    const results = await Promise.allSettled(current.deviceIds.map(async deviceId => {
      const destination = { projectId: current.projectId, areaId: current.areaId, tabId: this.tabId, focusedAt: this.focusedAt, renewal };
      await this.port.put(deviceId, destination, isCurrent);
      if (this.disposed) await this.port.remove(deviceId, this.tabId);
      else this.registered.add(deviceId);
      if (!isCurrent()) return;
      if (!renewal) this.port.acquired?.(deviceId, destination);
    }));
    if (!this.disposed && epoch === this.epoch && this.port.focused()) this.port.changed(results.some(result => result.status === 'fulfilled'), results.some(result => result.status === 'rejected'));
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.epoch++; clearTimeout(this.debounce); clearInterval(this.heartbeat);
    this.port.changed(false, false);
    for (const id of this.registered) void this.port.remove(id, this.tabId).catch(() => undefined);
  }
}
/** The service owns placement and references. Undo touches references only, even without an image card. */
export async function undoCaptureReference(controller: Pick<DesignCanvasController, 'reconcileUnsavedArea' | 'unreference'> & Partial<Pick<DesignCanvasController, 'state'>>, capture: CanvasCaptureReceived): Promise<void> {
  const area = await controller.reconcileUnsavedArea(capture.areaId) ?? controller.state?.areas.find(area => area.areaId === capture.areaId);
  const keys = new Set([capture.recordRef, ...(capture.imageRef ? [capture.imageRef] : [])].map(ref => `${ref.artifactId}@${ref.version}`));
  for (const ref of area?.draft.references ?? []) if (keys.has(`${ref.artifactRef.artifactId}@${ref.artifactRef.version}`)) await controller.unreference(ref.cardId, capture.areaId);
}
export function HostCaptureStatus({ controller }: { controller: DesignCanvasController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const [active, setActive] = useState(false), [failed, setFailed] = useState(false), [registration, setRegistration] = useState<CaptureDestinationRegistration>();
  const deviceKey = state.devices.filter(device => device.connectionState !== 'revoked').map(device => device.deviceId).sort().join('|');
  useEffect(() => {
    setActive(false); setFailed(false);
    if (!controller.currentProjectArea() || !deviceKey) return;
    const principalId = controller.api.session?.principal.principalId;
    let mounted = true;
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('aimo-capture-destination');
    const registration = new CaptureDestinationRegistration({
      focused: () => document.visibilityState === 'visible' && document.hasFocus(),
      current: () => { const area = controller.currentProjectArea(); return area ? { projectId: area.projectId, areaId: area.areaId, deviceIds: deviceKey.split('|') } : undefined; },
      put: async (id, destination, isCurrent) => {
        if (!isCurrent() || !controller.currentProjectArea(destination.areaId)) return;
        return captureHttp(controller.api, `/api/v1/devices/${encodeURIComponent(id)}/capture-destination`, 'PUT', destination);
      },
      acquired: (id, destination) => {
        try { channel?.postMessage({ deviceId: id, tabId: destination.tabId, focusedAt: destination.focusedAt }); } catch { /* closed tab */ }
      },
      remove: (id, tabId) => controller.api.session?.principal.principalId === principalId ? captureHttp(controller.api, `/api/v1/devices/${encodeURIComponent(id)}/capture-destination?tabId=${encodeURIComponent(tabId)}`, 'DELETE', undefined, true) : Promise.resolve(),
      changed: (active, failed) => { if (mounted) { setActive(active); setFailed(failed); } },
    });
    if (channel) channel.onmessage = event => {
      const message = event.data;
      if (message?.tabId !== registration.tabId && deviceKey.split('|').includes(message?.deviceId)) registration.supersede(message.focusedAt);
    };
    setRegistration(registration);
    const focus = () => registration.focus(), unload = () => registration.dispose();
    window.addEventListener('focus', focus); window.addEventListener('blur', focus); document.addEventListener('visibilitychange', focus); window.addEventListener('pagehide', unload);
    registration.focus();
    return () => { mounted = false; window.removeEventListener('focus', focus); window.removeEventListener('blur', focus); document.removeEventListener('visibilitychange', focus); window.removeEventListener('pagehide', unload); registration.dispose(); channel?.close(); };
  }, [controller, state.activeAreaId, deviceKey]);
  return h('span', { className: 'host-capture-status' }, active && text.destinationHere,
    failed && h('button', { type: 'button', title: text.destinationFailed, onClick: () => { void registration?.register(); } }, text.retry));
}
export function HostCaptureToast({ controller }: { controller: DesignCanvasController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const [capture, setCapture] = useState<CanvasCaptureReceived>(), [message, setMessage] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const incoming = state.hostCapture;
    if (!incoming || incoming.areaId !== controller.active?.areaId || !document.hasFocus() || document.visibilityState !== 'visible') return;
    setCapture(incoming); setMessage(state.hostCaptureMessage ?? text.received); setError('');
    const timer = setTimeout(() => setCapture(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [state.hostCapture, state.hostCaptureMessage]);
  return capture && h('div', { className: 'design-toast host-capture-toast', role: 'status', 'aria-live': 'polite' }, error || message,
    h('button', { type: 'button', disabled: busy, onClick: () => { setBusy(true); void undoCaptureReference(controller, capture).then(() => setCapture(undefined)).catch(error => setError(error instanceof Error ? error.message : text.destinationFailed)).finally(() => setBusy(false)); } }, error ? text.retry : text.undoReference));
}

/** Preload referenced records for sending, including references without an image. Card-only records load on selection. */
export function CaptureRecordLoader({ controller }: { controller: DesignCanvasController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const refs = state.artifacts.filter(artifact => artifact.mediaType === 'application/vnd.aimo.view-capture+json' && artifact.availability === 'available')
    .filter(artifact => state.areas.some(area => area.draft.references.some(ref => ref.artifactRef.artifactId === artifact.artifactId || artifact.parentRefs.some(parent => parent.artifactId === ref.artifactRef.artifactId))))
    .map(artifact => ({ artifactId: artifact.artifactId, version: artifact.version }));
  const key = refs.map(ref => `${ref.artifactId}@${ref.version}`).join('|');
  useEffect(() => {
    let cancelled = false;
    void (async () => { for (let i = 0; i < refs.length && !cancelled; i += 4) await Promise.allSettled(refs.slice(i, i + 4).map(ref => controller.loadCaptureRecord(ref))); })();
    return () => { cancelled = true; };
  }, [controller, key]);
  return null;
}
