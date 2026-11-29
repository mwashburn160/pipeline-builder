// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org slug generation and the per-org namespace-name check. The rule itself
 * (length bounds + shape) lives in constants/org-slug.ts.
 */

import { randomBytes } from 'node:crypto';
import slugify from 'slugify';
import { K8S_NAMESPACE_MAX, ORG_NAMESPACE_PREFIX, ORG_SLUG_MAX, ORG_SLUG_MIN, ORG_SLUG_PATTERN } from '../constants/org-slug.js';
import { escapeRegex } from '../utils/regex.js';

/** Room kept at the end of a generated base slug for a numeric collision
 *  suffix (up to `999999`), so `<base><n>` never exceeds ORG_SLUG_MAX. */
const SUFFIX_RESERVE = 6;
const BASE_MAX = ORG_SLUG_MAX - SUFFIX_RESERVE;

/**
 * Derive the base slug for an org name: transliterated, lowercased, with every
 * character but letters and digits dropped (`Acme Corp` → `acmecorp`). A name
 * that leaves fewer than ORG_SLUG_MIN characters or starts with a digit (CJK,
 * emoji, punctuation-only, `42 Labs`) gets a random letter-led `org<6 hex>`
 * base, so such names never collapse onto one shared slug.
 */
export function orgSlugBase(name: string): string {
  const slug = slugify(name, { lower: true, strict: true })
    .replace(/[^a-z0-9]/g, '')
    .slice(0, BASE_MAX);
  if (slug.length < ORG_SLUG_MIN || !/^[a-z]/.test(slug)) return `org${randomBytes(3).toString('hex')}`;
  return slug;
}

/** Build a regex matching `base` and `base<n>` — the existing slugs that a
 *  new org deriving `base` must not collide with. */
export function orgSlugCollisionPattern(base: string): RegExp {
  return new RegExp(`^${escapeRegex(base)}([0-9]+)?$`, 'i');
}

/**
 * Pick `base`, or `base<max existing suffix + 1>` (no hyphen — a slug holds
 * none) when `base` is taken: `acmecorp`, `acmecorp2`, `acmecorp3`… The first
 * duplicate is `2`. Every `base<n>` is in `existing` (they all match
 * {@link orgSlugCollisionPattern}), so max + 1 is never taken, even for a base
 * that ends in digits.
 */
export function nextOrgSlug(base: string, existing: readonly string[]): string {
  if (existing.length === 0) return base;
  const suffixes = existing.map((slug) => {
    const digits = slug.slice(base.length);
    return /^[0-9]+$/.test(digits) ? parseInt(digits, 10) : 1;
  });
  return `${base}${Math.max(1, ...suffixes) + 1}`;
}

/** The k8s namespace name for an org slug. */
export function orgNamespaceName(slug: string): string {
  return `${ORG_NAMESPACE_PREFIX}${slug}`;
}

/** True when `name` is an org's k8s namespace: `pb-org-<slug>` for a slug
 *  that satisfies ORG_SLUG_PATTERN, and a valid DNS-1123 label (lowercase
 *  alphanumeric / hyphen, ≤63 chars, no leading/trailing hyphen). */
export function isValidK8sNamespaceName(name: string): boolean {
  return name.length <= K8S_NAMESPACE_MAX
    && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name)
    && name.startsWith(ORG_NAMESPACE_PREFIX)
    && ORG_SLUG_PATTERN.test(name.slice(ORG_NAMESPACE_PREFIX.length));
}
