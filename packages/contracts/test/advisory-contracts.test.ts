import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract } from '../src/index.js';
import { routeRegistry } from '../src/generated/routes.js';

test('review waiver requests require bounded nonblank reasons and published session routes', () => {
  assertContract('AdvisoryReviewWaiver', { waive: [{ obligationId: 'appearance', reason: 'client accepted as is' }] });
  for (const reason of ['', ' ', '\t\n', 'x'.repeat(2001), 1]) assert.throws(() => assertContract('AdvisoryReviewWaiver', { waive: [{ obligationId: 'appearance', reason }] }));
  assert.throws(() => assertContract('AdvisoryReviewWaiver', { waive: [] }));
  for (const name of ['getAdvisoryReviews', 'waiveAdvisoryReviews']) assert.equal(routeRegistry.find(route => route.operationId === name)?.auth, 'session');
});

test('review summaries never accept an invented passing state or negative plan revision', () => {
  for (const state of ['pass', 'fail', 'unknown', 'pending', 'waived']) assertContract('AdvisoryReviews', { planRevision: 1, obligations: [{ obligationId: 'appearance', required: true, state, reason: null }] });
  assert.throws(() => assertContract('AdvisoryReviews', { planRevision: 1, obligations: [{ obligationId: 'appearance', required: true, state: 'approved', reason: null }] }));
  assert.throws(() => assertContract('AdvisoryReviews', { planRevision: -1, obligations: [] }));
});
