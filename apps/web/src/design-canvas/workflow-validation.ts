// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowValidationText } from './workflow-validation.text.js';
import { createElement as h } from 'react';
import type { DesignWorkflowNode, DesignWorkflowValidation, ErrorDetails } from '@aimo/contracts/web';

export type WorkflowValidationResult =
  | { status: 'idle' }
  | { status: 'validating' }
  | { status: 'success'; data: DesignWorkflowValidation }
  | { status: 'failure'; code: string; message: string; details?: ErrorDetails };

export interface WorkflowValidationProps {
  validation: WorkflowValidationResult | null;
  nodes: DesignWorkflowNode[];
  onFocusNode?(instanceId: string): void;
  onDismiss?(): void;
  /** Instance paths a failure names, e.g. from `locateFailure`; each can be located on the canvas. */
  located?: Array<{ instancePath: string[]; title: string }>;
  onLocatePath?(instancePath: string[]): void;
}

/** Map expanded instance paths back to top-level draft nodes. */
export function mapInstancePaths(instancePaths: string[], nodes: DesignWorkflowNode[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const node of nodes) map.set(node.instanceId, []);
  for (const path of instancePaths) {
    const root = path.split('/')[0]!;
    const list = map.get(root);
    if (list) list.push(path);
    else map.set(root, [path]);
  }
  return map;
}

/** In-place workflow validation feedback display. */
export function WorkflowValidation({ validation, nodes, onFocusNode, onDismiss, located = [], onLocatePath }: WorkflowValidationProps) {
  if (!validation || validation.status === 'idle') return null;
  if (validation.status === 'validating') {
    return h('div', { className: 'design-workflow-validation is-validating', role: 'status', 'aria-live': 'polite' },
      h('span', {}, workflowValidationText.validating),
    );
  }
  if (validation.status === 'success') {
    const pathMap = mapInstancePaths(validation.data.instancePaths, nodes);
    return h('div', { className: 'design-workflow-validation is-success', role: 'status', 'aria-label': workflowValidationText.passed },
      h('div', { className: 'design-validation-header' },
        h('strong', {}, workflowValidationText.passedHeading),
        onDismiss && h('button', { className: 'design-validation-close', 'aria-label': workflowValidationText.close, onClick: onDismiss }, workflowValidationText.closeSymbol),
      ),
      h('div', { className: 'design-validation-metrics' },
        h('span', {}, workflowValidationText.expandedNodes(validation.data.expandedNodeCount)),
        h('span', {}, workflowValidationText.executableRelations(validation.data.executableRelations.length)),
      ),
      nodes.length > 0 && h('details', { className: 'design-validation-details' },
        h('summary', {}, workflowValidationText.nodeMapping(validation.data.instancePaths.length)),
        h('ul', {}, ...nodes.map(node => {
          const paths = pathMap.get(node.instanceId) ?? [];
          return h('li', { key: node.instanceId },
            h('button', {
              className: 'design-validation-node-link',
              onClick: () => onFocusNode?.(node.instanceId),
              'aria-label': workflowValidationText.locateNode(node.title),
            }, node.title),
            h('small', {}, paths.length > 1 ? workflowValidationText.expandedInstances(paths.length) : workflowValidationText.nodeId(node.instanceId)),
          );
        })),
      ),
    );
  }
  if (validation.status === 'failure') {
    return h('div', { className: 'design-workflow-validation is-failure', role: 'alert', 'aria-label': workflowValidationText.failed },
      h('div', { className: 'design-validation-header' },
        h('strong', {}, workflowValidationText.failedHeading),
        onDismiss && h('button', { className: 'design-validation-close', 'aria-label': workflowValidationText.close, onClick: onDismiss }, workflowValidationText.closeSymbol),
      ),
      h('div', { className: 'design-validation-summary' },
        h('span', { className: 'design-validation-code' }, workflowValidationText.errorCode(validation.code)),
        h('p', { className: 'design-validation-message' }, validation.message),
      ),
      located.length > 0
        ? h('ul', { className: 'design-validation-located', 'aria-label': workflowValidationText.failedSteps }, ...located.map(entry => h('li', { key: entry.instancePath.join('/') },
          h('button', { type: 'button', className: 'design-validation-node-link', 'aria-label': workflowValidationText.locate(entry.title), onClick: () => onLocatePath ? onLocatePath(entry.instancePath) : onFocusNode?.(entry.instancePath[0]!) }, entry.title),
          h('small', {}, workflowValidationText.instancePath(entry.instancePath.join(' / '))),
        )))
        : h('div', { className: 'design-validation-unlocated' },
          h('span', { className: 'design-validation-unlocated-note' }, workflowValidationText.unlocated),
        ),
    );
  }
  return null;
}
