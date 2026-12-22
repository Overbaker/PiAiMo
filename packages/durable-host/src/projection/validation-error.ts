// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ProjectionEventDraft } from './projector-store.js';

export class ProjectionValidationError extends Error {
  readonly eventId: string;
  readonly eventType: ProjectionEventDraft['type'];
  readonly issues: readonly string[];

  constructor(event: ProjectionEventDraft, cause: Error) {
    const issues = 'issues' in cause && Array.isArray(cause.issues)
      ? cause.issues.filter((issue): issue is string => typeof issue === 'string') : [];
    super(`Invalid Durable projection event ${event.type} (${event.eventId}): ${cause.message}${issues.length ? ' ' + issues.join('; ') : ''}`, { cause });
    this.name = 'ProjectionValidationError';
    this.eventId = event.eventId;
    this.eventType = event.type;
    this.issues = issues;
  }
}
