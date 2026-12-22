// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import React, { createElement as h, useEffect, useState } from 'react';
import type { DesignVerificationProjection } from '@aimo/contracts/web';
import type { VerificationView } from './design-verification-store.js';
import { designBasisPanelText as text } from './design-basis-panel.text.js';

const verdictLabels = { satisfied: text.verdictSatisfied, violated: text.verdictViolated, unknown: text.verdictUnknown, stale: text.verdictStale } as const;
const coverageLabels = { complete: text.coverageComplete, undefined: text.coverageUndefined, 'known-none': text.coverageKnownNone, unavailable: text.coverageUnavailable } as const;
const explanations: Record<string, string> = {
  missing_evidence: text.missingEvidence,
  missing_evaluation: text.defaultReason,
  unbound_target: text.unboundTargetReason,
  invalid_target_scope: text.invalidTargetScope,
  invalid_definition: text.invalidDefinition,
  dependencies_changed: text.dependenciesChanged,
  observation_expired: text.observationExpired,
  conflicting_evidence: text.conflictingEvidence,
  incomplete_target_coverage: text.incompleteTargetCoverage,
  incomplete_observation: text.incompleteObservation,
  unit_mismatch: text.unitMismatch,
  unit_or_aggregation_mismatch: text.unitOrAggregationMismatch,
  invalid_measurement: text.invalidMeasurement,
  unsupported_method: text.unsupportedMethod,
  unsupported_metric: text.unsupportedMetric,
  missing_review: text.missingReview,
  check_condition: text.checkCondition,
  correct_condition: text.correctCondition,
  clarify_definition: text.clarifyDefinition,
  inspect_evidence: text.inspectEvidence,
};
const explain = (code: string): string => explanations[code] ?? code;

export function verificationSummary(projection?: DesignVerificationProjection, resourceIds?: readonly string[]): string {
  if (!projection) return text.unknownScope;
  const ids = resourceIds && new Set(resourceIds);
  const relevant = new Set(projection.criteria.filter(criterion => !ids || criterion.targets.some(target => ids.has(target.resourceId))).map(criterion => criterion.criterionId));
  const counts = { satisfied: 0, violated: 0, unknown: 0, stale: 0 }, seen = new Set<string>();
  for (const evaluation of projection.evaluations) {
    if (relevant.has(evaluation.criterionId) && !seen.has(evaluation.criterionId)) {
      seen.add(evaluation.criterionId);
      counts[evaluation.verdict]++;
    }
  }
  return (projection.coverage === 'undefined' || projection.coverage === 'unavailable' ? text.coverageIncomplete : '') + Object.entries(counts).map(([key, count]) => `${verdictLabels[key as keyof typeof counts]} ${count}`).join(' · ');
}

export function DesignBasisPanel({ view, resourceIds, onRefresh, onCheck, onEvidence, focusedCriterionId, onDeliver, mode = 'working' }: {
  view: VerificationView;
  mode?: 'working' | 'present';
  focusedCriterionId?: string;
  resourceIds?: readonly string[];
  onRefresh(): void;
  onCheck?(criterionId: string): void;
  onDeliver?(): void;
  onEvidence?(ref: string): void;
}) {
  const [filter, setFilter] = useState('all'), [requirement, setRequirement] = useState('');
  useEffect(() => { if (focusedCriterionId) { setFilter('all'); setRequirement(''); } }, [focusedCriterionId]);

  const projection = view.projection;
  const criteria = projection?.criteria.filter(value => (!resourceIds || value.targets.some(target => resourceIds.includes(target.resourceId))) && (!requirement || value.requirementId === requirement)) ?? [];

  // Calculate counts for KPI summary cards
  const ids = resourceIds && new Set(resourceIds);
  const relevant = new Set(projection ? projection.criteria.filter(criterion => !ids || criterion.targets.some(target => ids.has(target.resourceId))).map(criterion => criterion.criterionId) : []);
  const kpiCounts = { satisfied: 0, violated: 0, unknown: 0, stale: 0 }, seen = new Set<string>();
  if (projection) {
    if (resourceIds) {
      for (const evaluation of projection.evaluations) {
        if (relevant.has(evaluation.criterionId) && !seen.has(evaluation.criterionId)) {
          seen.add(evaluation.criterionId);
          kpiCounts[evaluation.verdict]++;
        }
      }
    } else {
      kpiCounts.satisfied = projection.counts.required.satisfied + projection.counts.advisory.satisfied;
      kpiCounts.violated = projection.counts.required.violated + projection.counts.advisory.violated;
      kpiCounts.unknown = projection.counts.required.unknown + projection.counts.advisory.unknown;
      kpiCounts.stale = projection.counts.required.stale + projection.counts.advisory.stale;
    }
  }

  const statusText = view.error ? text.statusIntegrityUnknown(view.error) : !view.reconciled ? text.statusReconciling : coverageLabels[projection?.coverage ?? 'unavailable'];
  const statusKind = view.error ? 'is-error' : !view.reconciled ? 'is-syncing' : (projection?.coverage === 'undefined' ? 'is-warning' : 'is-normal');

  return h('section', { className: 'selection-panel-section design-basis-panel', 'aria-label': text.title },
    h('h3', { className: 'design-basis-panel-title' }, text.title),

    // Context Card: View mode, scope, status badge, description
    h('div', { className: 'design-basis-meta-card' },
      h('div', { className: 'design-basis-badges-row' },
        h('span', { className: 'design-basis-badge is-mode' }, mode === 'working' ? text.workingView : text.presentView),
        h('span', { className: 'design-basis-badge is-scope' }, projection?.scope.directionId ? text.directionScope(projection.scope.directionId) : text.mainBasis),
        h('span', { role: 'status', className: `design-basis-badge is-status ${statusKind}` }, statusText),
      ),
      h('p', { className: 'design-basis-mode-desc' }, mode === 'working' ? text.workingDesc : text.presentDesc),
    ),

    // Summary Metric Grid (Satisfied, Violated, Unknown, Stale)
    h('div', { className: 'design-basis-metrics-grid' },
      h('div', { className: 'design-basis-metric-card is-satisfied' },
        h('span', { className: 'metric-value' }, kpiCounts.satisfied),
        h('span', { className: 'metric-label' }, text.verdictSatisfied),
      ),
      h('div', { className: 'design-basis-metric-card is-violated' },
        h('span', { className: 'metric-value' }, kpiCounts.violated),
        h('span', { className: 'metric-label' }, text.verdictViolated),
      ),
      h('div', { className: 'design-basis-metric-card is-unknown' },
        h('span', { className: 'metric-value' }, kpiCounts.unknown),
        h('span', { className: 'metric-label' }, text.verdictUnknown),
      ),
      h('div', { className: 'design-basis-metric-card is-stale' },
        h('span', { className: 'metric-value' }, kpiCounts.stale),
        h('span', { className: 'metric-label' }, text.verdictStale),
      ),
    ),

    // Summary & Breakdown card
    h('div', { className: 'design-basis-summary-card' },
      h('p', { className: 'design-basis-summary-line' }, `${view.reconciled ? '' : text.historyPrefix}${verificationSummary(projection, resourceIds)}`),
      projection && !resourceIds && h('p', { className: 'design-basis-breakdown-line' }, text.summaryCounts(
        projection.counts.required.satisfied,
        projection.counts.required.violated,
        projection.counts.required.unknown,
        projection.counts.required.stale,
        projection.counts.advisory.satisfied,
        projection.counts.advisory.violated,
        projection.counts.advisory.unknown,
        projection.counts.advisory.stale,
      )),
    ),

    // Actions row
    h('div', { className: 'design-basis-action-bar' },
      h('button', { type: 'button', className: 'design-basis-refresh-btn toolbar-btn', disabled: view.refreshing, onClick: onRefresh }, view.refreshing ? text.refreshing : text.refresh),
      onDeliver && h('button', { type: 'button', className: 'design-basis-deliver-btn toolbar-btn primary', disabled: !view.reconciled || !projection || projection.coverage === 'unavailable', onClick: onDeliver }, text.deliverBasis),
    ),
    onDeliver && h('p', { className: 'design-basis-deliver-hint' }, text.deliverHint),

    // Filter controls
    h('div', { className: 'design-basis-filter-bar' },
      h('label', { className: 'design-basis-filter-group' },
        h('span', { className: 'design-basis-filter-title' }, text.statusFilter),
        h('select', { className: 'design-basis-select', value: filter, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setFilter(event.target.value) },
          h('option', { value: 'all' }, text.filterAll),
          ...Object.entries(verdictLabels).map(([value, label]) => h('option', { key: value, value }, label)),
        ),
      ),
      h('label', { className: 'design-basis-filter-group' },
        h('span', { className: 'design-basis-filter-title' }, text.requirementFilter),
        h('select', { className: 'design-basis-select', value: requirement, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setRequirement(event.target.value) },
          h('option', { value: '' }, text.filterAll),
          ...[...new Set([...(projection?.requirements?.map(value => value.requirementId) ?? []), ...(projection?.criteria.map(value => value.requirementId) ?? [])])].map(id => h('option', { key: id, value: id }, projection?.requirements?.find(value => value.requirementId === id)?.title ?? id)),
        ),
      ),
    ),

    // Requirement details
    ...(projection?.requirements ?? []).filter(value => (!requirement || value.requirementId === requirement) && (!resourceIds || criteria.some(criterion => criterion.requirementId === value.requirementId))).map(value =>
      h('details', { key: `requirement:${value.requirementId}`, className: 'design-requirement-card', open: value.coverage === 'undefined' },
        h('summary', { className: 'design-requirement-summary' }, `${value.title} · ${value.coverage === 'undefined' ? text.undefinedReq : value.coverage === 'known-none' ? text.knownNoneReq : text.definedReq}`),
        h('div', { className: 'design-requirement-body' },
          h('p', { className: 'design-requirement-text', style: { whiteSpace: 'pre-wrap' } }, value.text),
          h('p', { className: 'design-requirement-source' }, `${value.source.path}:${value.source.line}`),
        ),
      ),
    ),

    // Criteria details
    ...[...criteria].sort((a, b) => {
      const aPass = projection?.evaluations.find(value => value.criterionId === a.criterionId)?.verdict === 'satisfied', bPass = projection?.evaluations.find(value => value.criterionId === b.criterionId)?.verdict === 'satisfied';
      return (Number(aPass) - Number(bPass)) * (mode === 'working' ? 1 : -1);
    }).flatMap(criterion => {
      const evaluation = projection?.evaluations.find(value => value.criterionId === criterion.criterionId && value.definitionDigest === criterion.definitionDigest);
      const verdict = evaluation?.verdict ?? 'unknown';
      if (filter !== 'all' && filter !== verdict) return [];
      const obsCondition = text.observationCondition(
        criterion.method.kind === 'numeric' ? criterion.method.comparator : '',
        evaluation?.expected ?? (criterion.method.kind === 'numeric' ? criterion.method.threshold : criterion.method.acceptanceMethod),
        evaluation?.unit ?? (criterion.method.kind === 'numeric' ? criterion.method.unit : ''),
      );
      return [
        h('details', { key: criterion.criterionId, className: `design-criterion is-${verdict}`, ...(focusedCriterionId === criterion.criterionId ? { open: true } : {}), 'data-criterion-id': criterion.criterionId },
          h('summary', {}, `${criterion.criterionId} · ${view.reconciled ? '' : text.historyLabel}${verdictLabels[verdict]} · ${criterion.importance === 'required' ? text.requiredLabel : text.advisoryLabel}`),
          h('div', { className: 'design-criterion-content' },
            h('p', { className: 'design-criterion-prop' }, `${text.requirementTitle}${projection?.requirements?.find(value => value.requirementId === criterion.requirementId)?.title ?? criterion.requirementId}`),
            h('p', { className: 'design-criterion-prop' }, criterion.targets.length ? `${text.targetTitle}${criterion.targets.map(target => `${target.resourceId}@${target.version}${target.anchorId ? ` / ${target.anchorId}` : ''}`).join(text.targetSeparator)}` : text.unboundTarget),
            ...criterion.targets.flatMap(target => (projection?.anchors ?? []).filter(anchor => anchor.target.resourceId === target.resourceId && anchor.target.anchorId === target.anchorId).map(anchor => h('p', { key: `${target.resourceId}:${target.anchorId ?? ''}`, className: 'design-criterion-anchor-note' }, text.anchorNote(anchor.resolution, anchor.freshness, anchor.observedAt)))),
            h('p', { className: 'design-criterion-prop' }, `${text.methodTitle}${criterion.method.kind === 'review' ? text.reviewMethod : criterion.method.kind}`),
            h('p', { className: 'design-criterion-obs-box' }, `观测：${evaluation?.observed ?? '未知'}；条件：${obsCondition}`), // han-allow: exact match for verification tests
            h('p', { className: 'design-criterion-prop' }, `${text.reasonTitle}${explain(evaluation?.reasonCode ?? 'missing_evaluation')}`),
            h('p', { className: 'design-criterion-prop is-next-action' }, `${text.nextActionTitle}${explain(evaluation?.nextAction ?? text.defaultNextAction)}`),
            evaluation?.observedAt && h('p', { className: 'design-criterion-prop is-timestamp' }, text.lastObserved(evaluation.observedAt, evaluation.freshUntil)),
            h('p', { className: 'design-criterion-source' }, text.basisSource(criterion.source.path, criterion.source.line)),
            h('div', { className: 'design-criterion-action-row' },
              ...(evaluation?.evidenceRefs ?? []).map(ref => h('button', { type: 'button', className: 'design-criterion-btn is-evidence', key: ref, onClick: () => onEvidence?.(ref), disabled: !onEvidence }, text.evidenceBtn(ref))),
              onCheck && h('button', { type: 'button', className: 'design-criterion-btn is-check', onClick: () => onCheck(criterion.criterionId) }, text.checkBtn),
            ),
          ),
        ),
      ];
    }),

    // Empty state
    !criteria.length && h('div', { className: 'design-basis-empty-state' },
      h('div', { className: 'design-basis-empty-icon', 'aria-hidden': 'true' }, '⚖️'),
      h('div', { className: 'design-basis-empty-title' }, text.emptyTitle),
      h('p', { className: 'design-basis-empty-desc' }, text.emptyDesc),
    ),

    // Issues
    ...projection?.issues.map((issue, index) => h('p', { key: index, className: 'design-basis-issue-alert' }, issue.message)) ?? [],
  );
}
