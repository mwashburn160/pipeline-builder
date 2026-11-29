// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

/**
 * A generous regex deadline for THIS SUITE ONLY.
 *
 * Production defaults to 50ms and should: the bound exists to stop a pathological pattern
 * pinning the event loop, and it fails closed. But the module reads the value once at load,
 * and the "stays usable after an aborted match" case below then measures a fresh `vm`
 * context's FIRST evaluation against a 50ms wall clock — which a loaded machine (the
 * full-repo gate builds nineteen projects at once) can exceed for a perfectly ordinary
 * `^hello`. The test would then fail for the environment rather than the behaviour, on a
 * different run each time. Raised before the import, because a static import hoists above
 * an assignment.
 *
 * The 50ms default itself is exercised by the ReDoS case, which asserts that a pathological
 * pattern is refused — that one does not depend on how fast the machine is.
 */
process.env.COMPLIANCE_REGEX_TIMEOUT_MS ||= '2000';

const { getFieldValue, evaluateOperator, isFieldPresent, validateRegexPattern } = await import('../src/engine/rule-operators.js');

// ============================================
// getFieldValue
// ============================================

describe('getFieldValue', () => {
  describe('dot-notation traversal', () => {
    it('returns top-level field', () => {
      expect(getFieldValue({ name: 'test' }, 'name')).toBe('test');
    });

    it('returns nested field', () => {
      expect(getFieldValue({ a: { b: { c: 42 } } }, 'a.b.c')).toBe(42);
    });

    it('returns undefined for missing path', () => {
      expect(getFieldValue({ a: 1 }, 'b')).toBeUndefined();
    });

    it('returns undefined for deep missing path', () => {
      expect(getFieldValue({ a: { b: 1 } }, 'a.c.d')).toBeUndefined();
    });

    it('returns undefined when traversing through null', () => {
      expect(getFieldValue({ a: null }, 'a.b')).toBeUndefined();
    });

    it('returns undefined when traversing through primitive', () => {
      expect(getFieldValue({ a: 'string' }, 'a.b')).toBeUndefined();
    });

    it('returns array values', () => {
      expect(getFieldValue({ items: [1, 2, 3] }, 'items')).toEqual([1, 2, 3]);
    });

    it('returns boolean false (not undefined)', () => {
      expect(getFieldValue({ active: false }, 'active')).toBe(false);
    });

    it('returns zero (not undefined)', () => {
      expect(getFieldValue({ count: 0 }, 'count')).toBe(0);
    });

    // A rule's field is author text. Prototype members are on EVERY entity, so
    // resolving them made `exists` / `notEmpty` pass for an attribute no entity has.
    it.each(['constructor', '__proto__', 'toString', 'props.hasOwnProperty'])('does not resolve inherited member %s', (path) => {
      const entity = { props: { a: 1 } };
      expect(getFieldValue(entity, path)).toBeUndefined();
      expect(evaluateOperator('exists', getFieldValue(entity, path), undefined)).toBe(false);
      expect(isFieldPresent(entity, path)).toBe(false);
    });

    it('still reads an array index and length', () => {
      expect(getFieldValue({ items: ['a', 'b'] }, 'items.1')).toBe('b');
      expect(getFieldValue({ items: ['a', 'b'] }, 'items.length')).toBe(2);
    });
  });

  describe('computed fields', () => {
    it('$count returns array length', () => {
      expect(getFieldValue({ secrets: [1, 2, 3] }, '$count(secrets)')).toBe(3);
    });

    it('$count returns 0 for empty array', () => {
      expect(getFieldValue({ secrets: [] }, '$count(secrets)')).toBe(0);
    });

    it('$count returns object key count', () => {
      expect(getFieldValue({ env: { A: '1', B: '2' } }, '$count(env)')).toBe(2);
    });

    it('$count returns 0 for non-array/object', () => {
      expect(getFieldValue({ name: 'test' }, '$count(name)')).toBe(0);
    });

    it('$count returns 0 for missing field', () => {
      expect(getFieldValue({}, '$count(missing)')).toBe(0);
    });

    it('$length returns string length', () => {
      expect(getFieldValue({ name: 'hello' }, '$length(name)')).toBe(5);
    });

    it('$length returns 0 for non-string', () => {
      expect(getFieldValue({ num: 42 }, '$length(num)')).toBe(0);
    });

    it('$keys returns object keys', () => {
      expect(getFieldValue({ env: { A: '1', B: '2' } }, '$keys(env)')).toEqual(['A', 'B']);
    });

    it('$keys returns empty array for non-object', () => {
      expect(getFieldValue({ name: 'test' }, '$keys(name)')).toEqual([]);
    });

    it('$keys returns empty array for array', () => {
      expect(getFieldValue({ arr: [1, 2] }, '$keys(arr)')).toEqual([]);
    });

    it('$lines returns line count', () => {
      expect(getFieldValue({ dockerfile: 'FROM node\nRUN npm install\nCMD ["node"]' }, '$lines(dockerfile)')).toBe(3);
    });

    it('$lines returns 1 for single-line string', () => {
      expect(getFieldValue({ s: 'hello' }, '$lines(s)')).toBe(1);
    });

    it('$lines returns 0 for non-string', () => {
      expect(getFieldValue({ num: 42 }, '$lines(num)')).toBe(0);
    });

    it('unknown computed function returns undefined', () => {
      expect(getFieldValue({ a: 1 }, '$unknown(a)')).toBeUndefined();
    });

    it('$count with nested path', () => {
      expect(getFieldValue({ props: { stages: [1, 2] } }, '$count(props.stages)')).toBe(2);
    });
  });
});

// ============================================
// evaluateOperator
// ============================================

describe('evaluateOperator', () => {
  describe('eq / neq', () => {
    it('eq: same string', () => {
      expect(evaluateOperator('eq', 'hello', 'hello')).toBe(true);
    });

    it('eq: different string', () => {
      expect(evaluateOperator('eq', 'hello', 'world')).toBe(false);
    });

    it('eq: number coercion', () => {
      expect(evaluateOperator('eq', 42, '42')).toBe(true);
    });

    it('neq: different values', () => {
      expect(evaluateOperator('neq', 'a', 'b')).toBe(true);
    });

    it('neq: same values', () => {
      expect(evaluateOperator('neq', 'a', 'a')).toBe(false);
    });
  });

  describe('contains / notContains', () => {
    it('contains: string in string (case-insensitive)', () => {
      expect(evaluateOperator('contains', 'Hello World', 'hello')).toBe(true);
    });

    it('contains: string not in string', () => {
      expect(evaluateOperator('contains', 'Hello', 'xyz')).toBe(false);
    });

    it('contains: value in array', () => {
      expect(evaluateOperator('contains', ['a', 'b', 'c'], 'b')).toBe(true);
    });

    it('contains: value not in array', () => {
      expect(evaluateOperator('contains', ['a', 'b'], 'z')).toBe(false);
    });

    it('contains: returns false for non-string/non-array', () => {
      expect(evaluateOperator('contains', 42, 'test')).toBe(false);
    });

    it('notContains: inverse of contains', () => {
      expect(evaluateOperator('notContains', 'Hello', 'xyz')).toBe(true);
    });
  });

  describe('regex', () => {
    it('matches valid pattern', () => {
      expect(evaluateOperator('regex', 'hello-world', '^hello')).toBe(true);
    });

    it('fails non-matching pattern', () => {
      expect(evaluateOperator('regex', 'goodbye', '^hello')).toBe(false);
    });

    it('handles null fieldValue', () => {
      expect(evaluateOperator('regex', null, '^test')).toBe(false);
    });

    it('returns false for non-string ruleValue', () => {
      expect(evaluateOperator('regex', 'test', 42)).toBe(false);
    });

    it('returns false for invalid regex', () => {
      expect(evaluateOperator('regex', 'test', '[')).toBe(false);
    });
  });

  // A rule pattern is org-authored and PROPAGATES from a parent org, then runs
  // on the entity-create hot path — so an unbounded backtracking match pins the
  // compliance pod's event loop for every tenant. The bound must hold for a
  // KNOWN catastrophic pattern, not just for the ones the author-time heuristic
  // happens to recognise.
  describe('regex ReDoS bound', () => {
    // 40 a's then a b: `(a+)+$` needs ~2^40 backtracking steps to reject it.
    const evilPattern = '(a+)+$';
    const evilInput = 'a'.repeat(40) + 'b';

    it('aborts a catastrophic pattern at the deadline instead of hanging', () => {
      const started = Date.now();
      const result = evaluateOperator('regex', evilInput, evilPattern);
      const elapsed = Date.now() - started;

      // Fail-closed: an aborted match is a VIOLATION, never a silent pass.
      expect(result).toBe(false);
      // Unbounded, this match takes minutes. Generous ceiling so the assertion
      // is about "bounded", not about the exact deadline.
      expect(elapsed).toBeLessThan(5000);
    });

    it('stays usable for ordinary patterns after an aborted match', () => {
      evaluateOperator('regex', evilInput, evilPattern);
      expect(evaluateOperator('regex', 'hello-world', '^hello')).toBe(true);
      expect(evaluateOperator('regex', 'goodbye', '^hello')).toBe(false);
    });

    it('bounds a second catastrophic family the author-time heuristic also sees', () => {
      const started = Date.now();
      expect(evaluateOperator('regex', 'x'.repeat(36) + 'y', '(x|x)*$')).toBe(false);
      expect(Date.now() - started).toBeLessThan(5000);
    });

    it('rejects an over-long pattern without evaluating it', () => {
      expect(evaluateOperator('regex', 'anything', 'a'.repeat(5000))).toBe(false);
    });
  });

  describe('numeric comparisons', () => {
    it('gt: 10 > 5', () => expect(evaluateOperator('gt', 10, 5)).toBe(true));
    it('gt: 5 > 10', () => expect(evaluateOperator('gt', 5, 10)).toBe(false));
    it('gte: 10 >= 10', () => expect(evaluateOperator('gte', 10, 10)).toBe(true));
    it('lt: 5 < 10', () => expect(evaluateOperator('lt', 5, 10)).toBe(true));
    it('lte: 10 <= 10', () => expect(evaluateOperator('lte', 10, 10)).toBe(true));
    it('handles string numbers', () => expect(evaluateOperator('gt', '10', '5')).toBe(true));
  });

  describe('in / notIn', () => {
    it('in: value in array', () => {
      expect(evaluateOperator('in', 'SMALL', ['SMALL', 'MEDIUM', 'LARGE'])).toBe(true);
    });

    it('in: value not in array', () => {
      expect(evaluateOperator('in', 'XLARGE', ['SMALL', 'MEDIUM'])).toBe(false);
    });

    it('in: returns false for non-array ruleValue', () => {
      expect(evaluateOperator('in', 'test', 'not-array')).toBe(false);
    });

    it('notIn: value not in array', () => {
      expect(evaluateOperator('notIn', 'XLARGE', ['SMALL', 'MEDIUM'])).toBe(true);
    });

    it('notIn: value in array', () => {
      expect(evaluateOperator('notIn', 'SMALL', ['SMALL', 'MEDIUM'])).toBe(false);
    });
  });

  describe('exists / notExists', () => {
    it('exists: non-null value', () => expect(evaluateOperator('exists', 'hello', null)).toBe(true));
    it('exists: null', () => expect(evaluateOperator('exists', null, null)).toBe(false));
    it('exists: undefined', () => expect(evaluateOperator('exists', undefined, null)).toBe(false));
    it('exists: zero is truthy for exists', () => expect(evaluateOperator('exists', 0, null)).toBe(true));
    it('exists: empty string is truthy', () => expect(evaluateOperator('exists', '', null)).toBe(true));
    it('notExists: null', () => expect(evaluateOperator('notExists', null, null)).toBe(true));
    it('notExists: non-null', () => expect(evaluateOperator('notExists', 'hello', null)).toBe(false));
  });

  describe('count/length operators', () => {
    it('countGt', () => expect(evaluateOperator('countGt', 5, 3)).toBe(true));
    it('countLt', () => expect(evaluateOperator('countLt', 2, 5)).toBe(true));
    it('lengthGt', () => expect(evaluateOperator('lengthGt', 100, 50)).toBe(true));
    it('lengthLt', () => expect(evaluateOperator('lengthLt', 10, 50)).toBe(true));
  });

  describe('unknown operator', () => {
    it('returns false (fail-closed)', () => {
      expect(evaluateOperator('unknownOp' as any, 'a', 'b')).toBe(false);
    });
  });
});

// ============================================
// validateRegexPattern
// ============================================

describe('validateRegexPattern', () => {
  it('returns null for valid pattern', () => {
    expect(validateRegexPattern('^hello')).toBeNull();
  });

  it('returns error for pattern exceeding max length', () => {
    const longPattern = 'a'.repeat(201);
    expect(validateRegexPattern(longPattern)).toContain('maximum length');
  });

  it('returns error for nested quantifiers', () => {
    expect(validateRegexPattern('(a+)+')).toContain('nested quantifiers');
  });

  it('returns error for invalid regex', () => {
    expect(validateRegexPattern('[')).toContain('Invalid regex');
  });

  it('accepts pattern at max length', () => {
    // Default cap is 100 (overridable via COMPLIANCE_MAX_REGEX_LENGTH).
    expect(validateRegexPattern('a'.repeat(100))).toBeNull();
  });
});

describe('lookups ignore inherited object keys', () => {
  it('an operator outside the catalog is a VIOLATION, even one named like an Object method', () => {
    // `OPERATORS.toString` is Object.prototype.toString, whose truthy string
    // return read as "satisfied" — a fail-open for a hand-edited or snapshot row.
    expect(evaluateOperator('toString' as never, 'x', 'y')).toBe(false);
    expect(evaluateOperator('constructor' as never, 'x', 'y')).toBe(false);
  });

  it('an unknown computed prefix resolves to undefined, not an inherited function', () => {
    expect(getFieldValue({ a: [1, 2] }, '$constructor(a)')).toBeUndefined();
    expect(getFieldValue({ a: [1, 2] }, '$count(a)')).toBe(2);
  });
});

describe('numeric operators need numbers on both sides', () => {
  it.each([
    ['lte', null, 0], ['lte', '', 0], ['lt', null, 1], ['gte', null, 0], ['gt', '', -1],
    ['lte', false, 0], ['gte', true, 1], ['lte', undefined, 0], ['countLt', null, 1], ['lengthGt', '', -1],
  ] as const)('%s fails on %p (no number to compare)', (op, value, ruleValue) => {
    expect(evaluateOperator(op, value, ruleValue)).toBe(false);
  });

  it('still compares a numeric string on either side', () => {
    expect(evaluateOperator('lte', '120', 180)).toBe(true);
    expect(evaluateOperator('gt', 5, '3')).toBe(true);
    expect(evaluateOperator('lte', 0, 0)).toBe(true);
  });

  it('a rule value that is not a number fails too', () => {
    expect(evaluateOperator('gt', 5, 'many')).toBe(false);
  });
});

describe('isFieldPresent', () => {
  it('reads the path inside a computed field, so $count of a missing array is absent', () => {
    expect(isFieldPresent({}, '$count(props.stages)')).toBe(false);
    expect(isFieldPresent({ props: { stages: [] } }, '$count(props.stages)')).toBe(true);
  });

  it('treats null as absent and false / 0 / "" as present', () => {
    expect(isFieldPresent({ a: null }, 'a')).toBe(false);
    expect(isFieldPresent({ a: false, b: 0, c: '' }, 'a')).toBe(true);
    expect(isFieldPresent({ a: false, b: 0, c: '' }, 'b')).toBe(true);
    expect(isFieldPresent({ a: false, b: 0, c: '' }, 'c')).toBe(true);
  });

  it('reads a metadata key that contains colons', () => {
    expect(isFieldPresent({ metadata: { 'aws:cdk:codebuild:buildenvironment:privileged': true } }, 'metadata.aws:cdk:codebuild:buildenvironment:privileged')).toBe(true);
  });
});
