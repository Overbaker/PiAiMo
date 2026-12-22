// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CodemodeCallsDocument, CodemodeStoreDocument } from '@aimo/host-api';
import { defineDoc } from '@earendil-works/pi-durable';
import type { JsonObject } from '@earendil-works/pi-durable';

export const CodemodeCalls = defineDoc<CodemodeCallsDocument & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.codemode_calls', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ calls: {} }),
});
export const CodemodeStore = defineDoc<CodemodeStoreDocument & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.codemode_store', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ values: {}, revision: 0 }),
});
