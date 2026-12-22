// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { AdapterRegistry, ReviewResult } from '../contracts/index.js';
import { MemoryError, parse } from '../contracts/index.js';
import { FileArtifacts } from '../adapters/index.js';
import type { JsonlPeer } from './index.js';

/** Credentials and original project sources remain in the host; the child owns its journal. */
export async function remoteAdapters(peer: JsonlPeer, artifactsDirectory: string): Promise<AdapterRegistry> {
  const profile = await peer.call<string>('port.index.profile', {});
  return {
    source: { host: { read: (scope, ref, signal) => peer.call('port.source', { scope, ref }, 30000, signal) } },
    policy: { host: { get: scope => peer.call('port.policy', { scope }), authorize: (scope, action, refs) => peer.call('port.authorize', { scope, action, refs }) } },
    artifact: { local: new FileArtifacts(artifactsDirectory) },
    capacity: { host: { async acquire(scope, model, signal, ownerId) {
      if (!ownerId) throw new MemoryError('owner_required');
      await peer.call('port.capacity.acquire', { scope, model, ownerId }, 600000, signal);
      return () => { void peer.call('port.capacity.release', { ownerId }).catch(() => {}); };
    } } },
    review: { host: { async review(request, signal) {
      const cancel = () => { void peer.call('port.review.cancel', { ownerId: request.ownerId }).catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        await peer.call('port.review.start', request);
        if (signal.aborted) cancel();
        // Cancellation requests abortion, but only the host's physical completion releases this promise.
        for (;;) {
          const state = await peer.call<{ done: boolean; result?: ReviewResult; error?: { code: string; usage?: unknown; observedModel?: unknown } }>('port.review.result', { ownerId: request.ownerId });
          if (state.done) {
            if (state.error) throw Object.assign(new MemoryError(state.error.code), state.error.usage ? { usage: parse('usage', state.error.usage), ...(state.error.observedModel ? { observedModel: parse('model', state.error.observedModel) } : {}) } : {});
            return parse<ReviewResult>('review', state.result);
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } finally { signal.removeEventListener('abort', cancel); }
    } } },
    index: { host: {
      profile,
      upsert: (document, key) => peer.call('port.index.upsert', { document, key }, 180000),
      remove: (scope, memoryId, revision, key) => peer.call('port.index.remove', { scope, memoryId, revision, key }, 180000),
      search: (scope, query, limit) => peer.call('port.index.search', { scope, query, limit }, 180000),
    } },
  };
}
