// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The payment providers billing can run on (`BILLING_PROVIDER`). One catalog,
 * read by the billing service (which provider it charges through) and by
 * platform (whether signup provisions a subscription at all: on an AWS
 * Marketplace deployment entitlements come from AWS, never from signup).
 */
export const BILLING_PROVIDERS = ['stub', 'aws-marketplace', 'stripe'] as const;
export type BillingProvider = (typeof BILLING_PROVIDERS)[number];

/** The provider when `BILLING_PROVIDER` is unset: the no-charge local/dev stub. */
export const DEFAULT_BILLING_PROVIDER: BillingProvider = 'stub';
