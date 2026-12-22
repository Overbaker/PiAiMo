import type { DesignWorkflowNode } from './generated/types.js';

export type DesignNodePrimitive = NonNullable<DesignWorkflowNode['primitive']>;

/** Workflow nodes present as two primitives: a resource node is a file resource; module, subworkflow, action and adapter are operation subtypes. */
export function designNodePrimitive(kind: DesignWorkflowNode['kind']): DesignNodePrimitive {
  return kind === 'resource' ? 'file_resource' : 'operation';
}
