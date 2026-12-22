// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { uploadQueueText } from './upload-queue.text.js';
import type { DesignCanvasController } from './controller.js';

type Point = { x: number; y: number };

/** A file on its way to the project, shown as a local card until its artifact card replaces it. */
export interface LocalUpload {
  id: string; areaId: string; name: string; size: number; mediaType: string;
  /** Object URL of an image file; revoked when the card is replaced or removed. */
  previewUrl?: string;
  position: Point; width: number; height: number;
  status: 'waiting' | 'uploading' | 'failed'; error?: string;
}

/** At most this many files upload at once; the rest wait their turn. */
const PARALLEL_UPLOADS = 3;
const CARD_WIDTH = 340, COLUMN = 380, ROW = 300;

export const uploadCardSize = (file: Pick<File, 'type'>): { width: number; height: number } => ({ width: CARD_WIDTH, height: file.type === 'application/pdf' ? 380 : 250 });
/** Several files dropped or pasted together land in rows of three from the first position. */
export const cascade = (origin: Point, index: number): Point => ({ x: origin.x + (index % 3) * COLUMN, y: origin.y + Math.floor(index / 3) * ROW });

/**
 * Uploads files through the controller's upload path, a bounded number at a time. Local cards never
 * enter the task area: only the uploaded artifact is placed, at the local card's position.
 */
export class UploadQueue {
  private entries: LocalUpload[] = [];
  private readonly files = new Map<string, File>();
  private readonly uploaders = new Map<string, () => Promise<unknown>>();
  private readonly settle = new Map<string, (ok: boolean) => void>();
  private readonly listeners = new Set<() => void>();
  private active = 0;
  constructor(private readonly controller: DesignCanvasController) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): readonly LocalUpload[] => this.entries;
  private set(entries: LocalUpload[]): void { this.entries = entries; for (const listener of this.listeners) listener(); }
  private update(id: string, patch: Partial<LocalUpload>): void { this.set(this.entries.map(entry => entry.id === id ? { ...entry, ...patch } : entry)); }

  /** Resolves when every file has been placed or has failed; failed cards stay until retried or removed. */
  add(files: File[], areaId: string, positions?: Point[], upload?: (file: File, position: Point) => Promise<unknown>): Promise<{ uploaded: number; failed: number; error?: string }> {
    const places = positions ?? this.defaultPlaces(areaId, files);
    const added = files.map((file, index): LocalUpload => ({
      id: `upload:${crypto.randomUUID()}`, areaId, name: file.name, size: file.size, mediaType: file.type,
      ...(file.type.startsWith('image/') ? { previewUrl: URL.createObjectURL(file) } : {}),
      position: places[index] ?? cascade(places[0] ?? { x: 0, y: 0 }, index), ...uploadCardSize(file), status: 'waiting',
    }));
    const results = added.map((entry, index) => {
      const file = files[index]!;
      this.files.set(entry.id, file);
      // Capture paste has its own atomic placement endpoint; retries retain that same operation and identity.
      if (upload) this.uploaders.set(entry.id, () => upload(file, entry.position));
      return this.outcome(entry.id);
    });
    this.set([...this.entries, ...added]); this.pump();
    return Promise.all(results).then(values => {
      const failed = values.filter(value => !value.ok);
      return { uploaded: values.length - failed.length, failed: failed.length, ...(failed[0]?.error ? { error: failed[0].error } : {}) };
    });
  }
  retry(id: string): void {
    const entry = this.entries.find(value => value.id === id);
    if (entry?.status !== 'failed') return;
    const { error: _error, ...rest } = entry; void _error;
    this.set(this.entries.map(value => value.id === id ? { ...rest, status: 'waiting' } : value)); this.pump();
  }
  remove(id: string): void {
    const entry = this.entries.find(value => value.id === id);
    if (!entry || entry.status === 'uploading') return;
    this.forget(entry); this.settle.get(id)?.(false); this.settle.delete(id);
  }
  /** Releases every local preview, e.g. when the canvas closes. */
  clear(): void { for (const entry of this.entries) if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl); this.files.clear(); this.uploaders.clear(); this.settle.clear(); this.set([]); }

  private outcome(id: string): Promise<{ ok: boolean; error?: string }> {
    return new Promise(resolve => this.settle.set(id, ok => resolve({ ok, ...(ok ? {} : { error: this.entries.find(value => value.id === id)?.error }) })));
  }
  private forget(entry: LocalUpload): void {
    if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    this.files.delete(entry.id); this.uploaders.delete(entry.id); this.set(this.entries.filter(value => value.id !== entry.id));
  }
  private pump(): void {
    while (this.active < PARALLEL_UPLOADS) {
      const next = this.entries.find(value => value.status === 'waiting');
      if (!next) return;
      const file = this.files.get(next.id);
      if (!file) { this.forget(next); continue; }
      this.active++; this.update(next.id, { status: 'uploading' });
      const upload = this.uploaders.get(next.id) ?? (() => this.controller.uploadReference(file, next.areaId, next.position));
      void upload().then(() => {
        const entry = this.entries.find(value => value.id === next.id);
        if (entry) this.forget(entry);
        this.settle.get(next.id)?.(true); this.settle.delete(next.id);
      }, (error: unknown) => {
        // The first attempt's promise reports the failure; a retry keeps the card and reports nothing further.
        this.update(next.id, { status: 'failed', error: interfaceError(error, uploadQueueText.incomplete) });
        this.settle.get(next.id)?.(false); this.settle.delete(next.id);
      }).finally(() => { this.active--; this.pump(); });
    }
  }
  /** Files added without a position take the canvas's first clear spots, around the uploads still on their way. */
  private defaultPlaces(areaId: string, files: readonly File[]): Point[] {
    const waiting = this.entries.filter(value => value.areaId === areaId).map(value => ({ ...value.position, width: value.width, height: value.height }));
    return this.controller.clearSpots(areaId, files.map(uploadCardSize), waiting);
  }
}

const queues = new WeakMap<DesignCanvasController, UploadQueue>();
/** One queue per canvas controller, shared by the library button, the canvas menu, drop and paste. */
export function uploadQueueFor(controller: DesignCanvasController): UploadQueue {
  let queue = queues.get(controller);
  if (!queue) { queue = new UploadQueue(controller); queues.set(controller, queue); }
  return queue;
}
