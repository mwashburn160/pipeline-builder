// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Small shared helpers of the ecosystem services (no I/O). */

import { isSystemOrgId, ErrorCode, MAX_RECIPIENT_RULES, type ListingState } from '@pipeline-builder/api-core';
import type { PluginListing } from '@pipeline-builder/pipeline-data';
import { z } from 'zod';

import { EcosystemError } from './context.js';
import { DAY_MS } from '../../helpers/time.js';

/**
 * Recipient rules per relay request: the notification relay refuses a request
 * with more than api-core's `MAX_RECIPIENT_RULES` (`parseEcosystemNotifyRequest`),
 * so every fan-out sends in chunks of that size — the one constant, not a copy.
 */
export const RELAY_RECIPIENT_CHUNK = MAX_RECIPIENT_RULES;

/** The first row, or null. */
export const first = <T>(rows: T[]): T | null => rows[0] ?? null;

const UuidSchema = z.string().uuid();

/**
 * Whether `id` is a UUID — the key type of every ecosystem table. The stores'
 * `byId` reads answer null for anything else: the ids come straight from route
 * params, and comparing a `uuid` column to a non-uuid string is a Postgres cast
 * error (22P02) that `withRoute` would answer as a 400 instead of the caller's 404.
 */
export const isUuid = (id: string): boolean => UuidSchema.safeParse(id).success;

/** A listing counts toward the `listings` quota (and is live in the directory) while in one of these states. */
export const ACTIVE_LISTING_STATES = ['listed', 'unmaintained'] as const satisfies readonly ListingState[];

/** Whether a listing is live in the directory. */
export const isActiveListing = (l: Pick<PluginListing, 'state'>): boolean => (ACTIVE_LISTING_STATES as readonly string[]).includes(l.state);

/** How long a decided submission keeps its submitter email. */
export const EMAIL_RETENTION_DAYS = 90;

/** When a submission decided at `now` has its submitter email purged. */
export const emailPurgeAt = (now: Date): Date => new Date(now.getTime() + EMAIL_RETENTION_DAYS * DAY_MS);

/** A vulnerability id in its canonical form (CVE ids upper-cased). */
export const normalizeVulnId = (id: string): string => (/^cve-/i.test(id) ? id.toUpperCase() : id);

/** `n` rounded to `places` decimals (ratings to 2, hours to 1). */
export const roundTo = (n: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

/** A trimmed, length-capped free-text field, or null when absent or blank. */
export function optionalText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/** A trimmed, length-capped free-text field that must be present (`MISSING_REQUIRED_FIELD` naming `field`). */
export function requiredText(value: unknown, field: string, max: number): string {
  const text = optionalText(value, max);
  if (text === null) throw new EcosystemError(ErrorCode.MISSING_REQUIRED_FIELD, `${field} is required`);
  return text;
}

/**
 * Is this the OFFICIAL publisher — the vendor's own curated catalog?
 *
 * One predicate, because there were three and two of them answered the SAME
 * question in different ways: the uploader-conflict rule ENFORCED on
 * `handle === OFFICIAL_PUBLISHER_HANDLE` while the console's display of that
 * same conflict keyed on `ownerOrgId === SYSTEM_ORG_ID`, and a third site used
 * `tier === 'official'`. They agree only while `ensureOfficialPublisher` holds
 * all three in sync; if they drift, the console shows "no conflict" and the
 * decision then refuses with SEPARATION_OF_DUTIES, or the reverse.
 *
 * Keyed on the OWNER ORG, which is the fact the others are proxies for: a
 * handle can be renamed and a tier is a label, while owning the system org is
 * what makes a publisher the vendor.
 */
export function isOfficialPublisher(publisher: { ownerOrgId?: string | null } | null | undefined): boolean {
  return isSystemOrgId(publisher?.ownerOrgId ?? undefined);
}
