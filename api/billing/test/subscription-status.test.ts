// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The subscription status catalog: every status is classified, the derived
 * sets and predicates agree with it, and the model's partial unique indexes
 * (which spell the manageable set inline to avoid a model→helper cycle) match.
 */

import { describe, it, expect } from '@jest/globals';
import { SUBSCRIPTION_STATUSES } from '@pipeline-builder/api-core';
import {
  ENTITLED_SUBSCRIPTION_STATUSES, MANAGEABLE_SUBSCRIPTION_STATUSES, SUBSCRIPTION_STATUS_CATALOG,
  TERMINAL_SUBSCRIPTION_STATUSES, isEntitledStatus, isManageableStatus,
} from '../src/helpers/subscription-status.js';
import { Subscription } from '../src/models/subscription.js';

describe('subscription status catalog', () => {
  it('classifies every wire status', () => {
    expect(Object.keys(SUBSCRIPTION_STATUS_CATALOG).sort()).toEqual([...SUBSCRIPTION_STATUSES].sort());
  });

  it('derives the status sets', () => {
    expect([...MANAGEABLE_SUBSCRIPTION_STATUSES].sort()).toEqual(['active', 'past_due', 'trialing']);
    expect([...ENTITLED_SUBSCRIPTION_STATUSES].sort()).toEqual(['active', 'trialing']);
    expect([...TERMINAL_SUBSCRIPTION_STATUSES]).toEqual(['canceled']);
  });

  it('answers the predicates, including for an unmapped provider string', () => {
    expect(isManageableStatus('past_due')).toBe(true);
    expect(isEntitledStatus('past_due')).toBe(false);
    expect(isEntitledStatus('trialing')).toBe(true);
    expect(isManageableStatus('incomplete')).toBe(false);
    expect(isManageableStatus('paused')).toBe(false);
    expect(isEntitledStatus('toString')).toBe(false);
  });

  it('keeps the model partial unique indexes on the manageable set', () => {
    const partials = Subscription.schema.indexes()
      .map(([, opts]) => (opts as { partialFilterExpression?: { status?: { $in?: string[] } } }).partialFilterExpression?.status?.$in)
      .filter((v): v is string[] => Array.isArray(v));
    expect(partials).toHaveLength(2);
    for (const statuses of partials) expect([...statuses].sort()).toEqual([...MANAGEABLE_SUBSCRIPTION_STATUSES].sort());
  });
});
