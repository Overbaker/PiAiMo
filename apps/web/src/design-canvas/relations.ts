// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { relationsText } from './relations.text.js';
import type { DesignRelationKind } from '@aimo/contracts/web';
export const relationPresentation: Record<DesignRelationKind, { label: string; description: string; color: string; dash?: string; readonly?: boolean }> = {
  contains: { label: relationsText.contains, description: relationsText.containsDescription, color: 'var(--md-sys-color-outline)', dash: '1 4' },
  references: { label: relationsText.references, description: relationsText.referencesDescription, color: 'var(--md-sys-color-secondary)', dash: '5 5' },
  data_binding: { label: relationsText.data, description: relationsText.dataDescription, color: 'var(--md-sys-color-primary)' },
  depends_on: { label: relationsText.dependsOn, description: relationsText.dependsOnDescription, color: 'var(--md-sys-color-warning)', dash: '8 3' },
  derived_from: { label: relationsText.derivedFrom, description: relationsText.derivedFromDescription, color: 'var(--md-sys-color-tertiary)', dash: '2 4', readonly: true },
  navigates_to: { label: relationsText.navigatesTo, description: relationsText.navigatesToDescription, color: 'var(--md-sys-color-success)', dash: '10 3 2 3' },
};
export const relationKinds = Object.keys(relationPresentation) as DesignRelationKind[];
