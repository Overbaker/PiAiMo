// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { cardViewText } from './card-view.text.js';
import { createElement as h, type ReactNode } from 'react';

export interface CardViewContent { kindText?: string; preview?: string; rotation?: 0 | 90 | 180 | 270; body?: ReactNode; details?: readonly string[]; actions?: ReactNode }

/**
 * The view a card opens when it has no viewer of its own (a live document, a device path, a local draft, a note,
 * a workflow node): its picture or content at full size, its details, and the card's own actions.
 */
export function CardView({ content }: { content: CardViewContent }) {
  const turned = content.rotation === 90 || content.rotation === 270;
  return h('div', { className: 'card-view' },
    content.preview ? h('div', { className: `card-view-picture${turned ? ' is-turned' : ''}` }, h('img', { src: content.preview, alt: '', draggable: false, style: content.rotation ? { transform: `rotate(${content.rotation}deg)` } : undefined }))
      : content.body ? h('div', { className: 'card-view-body' }, content.body) : null,
    (content.kindText || content.details?.length) ? h('section', { className: 'card-view-details', 'aria-label': cardViewText.properties },
      content.kindText && h('span', { className: 'card-view-kind' }, content.kindText),
      content.details?.length ? h('ul', {}, ...content.details.map(detail => h('li', { key: detail }, detail))) : null) : null,
    content.actions && h('section', { className: 'card-view-actions', 'aria-label': cardViewText.actions }, content.actions));
}
