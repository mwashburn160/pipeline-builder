// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({
  auth: { passwordMinLength: 8 },
}));

const { ORG_SLUG_MAX, ORG_SLUG_MIN, ORG_SLUG_PATTERN, ORG_NAMESPACE_PREFIX, K8S_NAMESPACE_MAX } = await import('../src/constants/org-slug.js');
const apiCore = await import('@pipeline-builder/api-core');
const {
  orgSlugBase, nextOrgSlug, orgSlugCollisionPattern, orgNamespaceName, isValidK8sNamespaceName,
} = await import('../src/helpers/org-slug.js');
const { updateOrganizationSchema } = await import('../src/utils/validation.js');

const RANDOM_BASE = /^org[0-9a-f]{6}$/;
const passesEditSchema = (slug: string) => {
  const parsed = updateOrganizationSchema.safeParse({ slug });
  return parsed.success && parsed.data.slug === slug;
};

describe('org slug rule', () => {
  it('is api-core\'s pipeline-naming slug rule: 2-20 letters and digits, letter first', () => {
    expect(ORG_SLUG_MAX).toBe(apiCore.ORG_SLUG_MAX_LENGTH);
    expect(ORG_SLUG_MAX).toBe(20);
    expect(ORG_SLUG_MIN).toBe(apiCore.ORG_SLUG_MIN_LENGTH);
    expect(ORG_SLUG_PATTERN).toBe(apiCore.ORG_SLUG_PATTERN);
  });

  it('still fits pb-org-<slug> in a DNS-1123 label', () => {
    expect(ORG_NAMESPACE_PREFIX.length + ORG_SLUG_MAX).toBeLessThanOrEqual(K8S_NAMESPACE_MAX);
  });

  it('edit schema refuses a 21-char slug and accepts a 20-char one', () => {
    expect(passesEditSchema('a'.repeat(20))).toBe(true);
    expect(updateOrganizationSchema.safeParse({ slug: 'a'.repeat(21) }).success).toBe(false);
  });

  it('the pattern itself refuses upper case (the edit schema lowercases before it checks)', () => {
    expect(ORG_SLUG_PATTERN.test('Acme')).toBe(false);
  });

  it.each(['acme-corp', 'acme_corp', '-acme', 'acme-', '2acme', 'a', 'ac me'])('refuses %p, saying the rule', (slug) => {
    expect(ORG_SLUG_PATTERN.test(slug)).toBe(false);
    const parsed = updateOrganizationSchema.safeParse({ slug });
    expect(parsed.success).toBe(false);
    if (!parsed.success && slug.length >= 2) {
      expect(parsed.error.issues.map((i) => i.message)).toContain(apiCore.ORG_SLUG_PATTERN_MESSAGE);
    }
  });
});

describe('orgSlugBase', () => {
  it('turns a display name into letters and digits only', () => {
    expect(orgSlugBase('Acme Corp')).toBe('acmecorp');
    expect(orgSlugBase('front-end_team')).toBe('frontendteam');
    expect(orgSlugBase('Ünïcödé Ørg')).toBe('unicodeorg');
  });

  it.each(['日本語チーム', '🚀🔥', '!!!', 'x', '42 Labs', '-9'])('falls back to a letter-led org<hex> for %s', (name) => {
    expect(orgSlugBase(name)).toMatch(RANDOM_BASE);
  });

  it('two non-Latin names do not share a base slug', () => {
    expect(orgSlugBase('日本語チーム')).not.toBe(orgSlugBase('日本語チーム'));
  });

  it('truncates a long name and leaves room for a numeric suffix', () => {
    const base = orgSlugBase(`${'a'.repeat(30)} bbbb`);
    expect(base).toBe('a'.repeat(14));
    expect(nextOrgSlug(base, [base, `${base}999998`])).toBe(`${base}999999`);
    expect(nextOrgSlug(base, [base, `${base}999998`]).length).toBeLessThanOrEqual(ORG_SLUG_MAX);
  });

  it.each(['Acme Corp', '日本語チーム', 'Ünïcödé Ørg', 'x'.repeat(200), 'a - - b', '  --lead and trail--  ', 'Front_End', '7 Seas'])(
    'generated slug for %s passes the edit schema unchanged (with and without a suffix) and has no - or _',
    (name) => {
      const base = orgSlugBase(name);
      for (const slug of [base, nextOrgSlug(base, [base]), nextOrgSlug(base, [base, `${base}999998`])]) {
        expect(passesEditSchema(slug)).toBe(true);
        expect(slug).not.toMatch(/[-_]/);
        expect(isValidK8sNamespaceName(orgNamespaceName(slug))).toBe(true);
      }
    },
  );
});

describe('nextOrgSlug', () => {
  it('uses the base when free', () => {
    expect(nextOrgSlug('acme', [])).toBe('acme');
  });

  it('appends a numeric suffix, no hyphen, max suffix + 1 on collision', () => {
    expect(nextOrgSlug('acmecorp', ['acmecorp'])).toBe('acmecorp2');
    expect(nextOrgSlug('acmecorp', ['acmecorp', 'acmecorp2'])).toBe('acmecorp3');
    expect(nextOrgSlug('acme', ['acme', 'acme4', 'acme2'])).toBe('acme5');
  });

  it('stays unique when the base itself ends in digits', () => {
    const taken = ['acme2', 'acme21', 'acme22'];
    const next = nextOrgSlug('acme2', taken);
    expect(taken).not.toContain(next);
    expect(next).toMatch(ORG_SLUG_PATTERN);
  });

  it('collision pattern matches only base and base<n>', () => {
    const re = orgSlugCollisionPattern('acme');
    expect(re.test('acme')).toBe(true);
    expect(re.test('acme12')).toBe(true);
    expect(re.test('acme-12')).toBe(false);
    expect(re.test('acmecorp')).toBe(false);
    expect(re.test('xacme')).toBe(false);
  });
});

describe('isValidK8sNamespaceName — an org namespace is pb-org-<valid slug>', () => {
  it('accepts the namespace of a valid slug, up to the 20-char maximum', () => {
    expect(isValidK8sNamespaceName(orgNamespaceName('acmecorp'))).toBe(true);
    expect(isValidK8sNamespaceName(orgNamespaceName(`a${'1'.repeat(19)}`))).toBe(true);
  });

  it.each(['acme-corp', 'acme_corp', 'a'.repeat(21), '2acme', 'a'])('rejects the namespace of slug %p', (slug) => {
    expect(isValidK8sNamespaceName(orgNamespaceName(slug))).toBe(false);
  });

  it.each(['pb-org-', 'pb-org-Acme', 'pb-org-a_b', 'acmecorp', ''])('rejects %p', (name) => {
    expect(isValidK8sNamespaceName(name)).toBe(false);
  });
});
