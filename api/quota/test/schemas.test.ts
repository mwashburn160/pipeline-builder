// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect } from '@jest/globals';
import { MOCK_TIER_NAMES } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// Mock dependencies required by schemas module
jest.unstable_mockModule('../src/config.js', () => ({
  config: {
    quota: {
      defaults: { plugins: 100, pipelines: 10, apiCalls: -1 },
      resetDays: 3,
    },
  },
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: jest.fn(),
  DEFAULT_TIER: 'developer',
  VALID_QUOTA_TYPES: ['plugins', 'pipelines', 'apiCalls'] as const,
  PLAN_TIERS: {},
  VALID_TIERS: [...MOCK_TIER_NAMES],
  isValidTier: jest.fn(),
  getTierLimits: jest.fn(),
  isValidQuotaType: jest.fn(),
}));

const { UpdateQuotaSchema, EntitlementSyncSchema, IncrementQuotaSchema, ResetQuotaSchema } = await import('../src/validation/schemas.js');

// Tests

describe('UpdateQuotaSchema', () => {
  // The org's NAME and SLUG are platform-owned identity: the slug is set once
  // at creation and never changes (it names the org's pipelines and runner
  // prefixes; platform refuses a change with ORG_SLUG_IMMUTABLE). This route
  // edits tier and limits only, so a body naming either is a 400, never a
  // silent write past platform's rule.
  it('rejects a slug change', () => {
    expect(UpdateQuotaSchema.safeParse({ slug: 'my-org' }).success).toBe(false);
  });

  it('rejects a name change', () => {
    expect(UpdateQuotaSchema.safeParse({ name: 'My Org' }).success).toBe(false);
  });

  it('rejects an identity field riding along a limit change', () => {
    expect(UpdateQuotaSchema.safeParse({ tier: 'pro', slug: 'other' }).success).toBe(false);
  });

  it('should accept valid tier update', () => {
    const result = UpdateQuotaSchema.safeParse({ tier: 'pro' });
    expect(result.success).toBe(true);
  });

  it('should accept valid quota limits update', () => {
    const result = UpdateQuotaSchema.safeParse({
      quotas: { plugins: 500, pipelines: 50, apiCalls: -1 },
    });
    expect(result.success).toBe(true);
  });

  it('should accept partial quota limits', () => {
    const result = UpdateQuotaSchema.safeParse({ quotas: { plugins: 200 } });
    expect(result.success).toBe(true);
  });

  it('should reject empty body', () => {
    const result = UpdateQuotaSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('should reject invalid tier value', () => {
    const result = UpdateQuotaSchema.safeParse({ tier: 'basic' });
    expect(result.success).toBe(false);
  });

  it('should reject quota below -1', () => {
    const result = UpdateQuotaSchema.safeParse({ quotas: { plugins: -5 } });
    expect(result.success).toBe(false);
  });

  it('should reject non-integer quota', () => {
    const result = UpdateQuotaSchema.safeParse({ quotas: { plugins: 1.5 } });
    expect(result.success).toBe(false);
  });

  it('should accept combined update', () => {
    const result = UpdateQuotaSchema.safeParse({
      tier: 'enterprise',
      quotas: { plugins: -1 },
    });
    expect(result.success).toBe(true);
  });
});

describe('EntitlementSyncSchema', () => {
  const occurredAt = '2026-11-01T10:00:00.000Z';

  it('accepts billing\'s body: tier, limits and the change moment', () => {
    const result = EntitlementSyncSchema.safeParse({ tier: 'pro', quotas: { plugins: 500 }, occurredAt });
    expect(result.success).toBe(true);
  });

  it('requires `occurredAt`: without it a stale retry cannot be told from a fresh sync', () => {
    expect(EntitlementSyncSchema.safeParse({ tier: 'pro' }).success).toBe(false);
  });

  it('rejects a non-ISO `occurredAt`', () => {
    expect(EntitlementSyncSchema.safeParse({ tier: 'pro', occurredAt: 'yesterday' }).success).toBe(false);
  });

  it('rejects identity fields like the staff route', () => {
    expect(EntitlementSyncSchema.safeParse({ tier: 'pro', slug: 'x', occurredAt }).success).toBe(false);
  });
});

describe('IncrementQuotaSchema', () => {
  it('should accept valid quota type with default amount', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.amount).toBe(1);
    }
  });

  it('should accept valid quota type with custom amount', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'apiCalls', amount: 5 });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.amount).toBe(5);
    }
  });

  it('should accept all valid quota types', () => {
    for (const type of ['plugins', 'pipelines', 'apiCalls']) {
      const result = IncrementQuotaSchema.safeParse({ quotaType: type });
      expect(result.success).toBe(true);
    }
  });

  it('should reject invalid quota type', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'invalid' });
    expect(result.success).toBe(false);
  });

  it('should reject missing quota type', () => {
    const result = IncrementQuotaSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('should reject amount less than 1', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: 0 });
    expect(result.success).toBe(false);
  });

  it('should reject negative amount', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: -1 });
    expect(result.success).toBe(false);
  });

  it('should reject non-integer amount', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: 1.5 });
    expect(result.success).toBe(false);
  });

  // Per-call ceiling — bounds the per-request blast radius. A buggy or
  // malicious caller passing `amount: 1_000_000` could exhaust the org's
  // quota in a single call without this cap.
  it('accepts amount up to the 1000 ceiling', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: 1000 });
    expect(result.success).toBe(true);
  });

  it('rejects amount above 1000', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: 1001 });
    expect(result.success).toBe(false);
  });

  it('rejects an absurdly large amount', () => {
    const result = IncrementQuotaSchema.safeParse({ quotaType: 'plugins', amount: 1_000_000 });
    expect(result.success).toBe(false);
  });
});

describe('ResetQuotaSchema', () => {
  it('should accept no fields (reset all)', () => {
    const result = ResetQuotaSchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.quotaType).toBeUndefined();
    }
  });

  it('should accept valid quota type', () => {
    const result = ResetQuotaSchema.safeParse({ quotaType: 'plugins' });
    expect(result.success).toBe(true);
  });

  it('should accept all valid quota types', () => {
    for (const type of ['plugins', 'pipelines', 'apiCalls']) {
      const result = ResetQuotaSchema.safeParse({ quotaType: type });
      expect(result.success).toBe(true);
    }
  });

  it('should reject invalid quota type', () => {
    const result = ResetQuotaSchema.safeParse({ quotaType: 'invalid' });
    expect(result.success).toBe(false);
  });
});
