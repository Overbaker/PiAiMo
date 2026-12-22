// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import React, { Children, isValidElement } from 'react';
/** Deterministic component event harness, matching annotation-overlay.test's hook fake. */
export function componentHooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0;
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect() { cursor++; }, useLayoutEffect() { cursor++; },
  };
  return { render() { cursor = 0; const previous = internals.H; try { internals.H = dispatcher; return render(); } finally { internals.H = previous; } } };
}
export type Element = React.ReactElement<any>;
export const findElements = (tree: React.ReactNode, predicate: (node: Element) => boolean): Element[] =>
  Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as Element) ? [child as Element] : []), ...findElements((child.props as any).children, predicate)]);
