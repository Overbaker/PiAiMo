// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nativeModuleReturnText } from './native-module-return.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { DesignModuleVersion, DesignNativeModuleReturnReceipt } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { moduleFacts, nativeRefusalMessage } from './native-exact-open-model.js';

export function NativeModuleReturn({ controller, version, disabled, published }: { controller: DesignCanvasController; version: DesignModuleVersion; disabled: boolean; published(receipt: DesignNativeModuleReturnReceipt): void }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const live = useRef(true), pending = useRef(false);
  useEffect(() => () => { live.current = false; }, []);
  return h('section', { 'aria-label': nativeModuleReturnText.publish },
    h('button', { disabled: disabled || busy, onClick: () => {
      if (pending.current) return; pending.current = true; setBusy(true); setMessage(nativeModuleReturnText.checking);
      void controller.publishNativeModule(version.moduleId, version.version).then(receipt => {
        moduleFacts.invalidate(version.moduleId);
        if (live.current) { setMessage(nativeModuleReturnText.saved(receipt.version.version)); published(receipt); }
      }).catch(error => {
        if (live.current) setMessage(error instanceof ApiFailure ? nativeRefusalMessage(error) : error instanceof Error ? error.message : nativeModuleReturnText.unconfirmed);
      }).finally(() => { pending.current = false; if (live.current) setBusy(false); });
    } }, busy ? nativeModuleReturnText.saving : nativeModuleReturnText.publish),
    h('small', {}, nativeModuleReturnText.note),
    message && h('p', { role: 'status' }, message),
  );
}
