// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, afterEach } from '@jest/globals';
import {
  getPrimarySupportAlias,
  getAllSupportAliases,
  resolveRecipientAlias,
  resetSupportAliasesCache,
  DEFAULT_SUPPORT_ALIAS,
} from '../src/utils/alias-resolver.js';
import {
  assertEnvValid, envBool, envBoolStrict, envFloat, envFloatStrict, envInt, envIntStrict, envJson, envList, envOneOf, envOneOfStrict,
  envParsed, envProblems, envStr, resetEnvProblems,
} from '../src/utils/env.js';

const ENV_KEYS = ['T_INT', 'T_BOOL', 'T_STR', 'T_ENUM', 'T_FLOAT', 'T_LIST', 'T_JSON', 'T_PARSED', 'SUPPORT_ALIASES'];
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  resetSupportAliasesCache();
  resetEnvProblems();
});

describe('envInt', () => {
  it('parses a valid int', () => { process.env.T_INT = '42'; expect(envInt('T_INT', 7)).toBe(42); });
  it('falls back on unset', () => { expect(envInt('T_INT', 7)).toBe(7); });
  it('falls back on non-numeric', () => { process.env.T_INT = 'abc'; expect(envInt('T_INT', 7)).toBe(7); });
  it('clamps to min', () => { process.env.T_INT = '0'; expect(envInt('T_INT', 7, { min: 1 })).toBe(1); });
  it('clamps to max', () => { process.env.T_INT = '9999'; expect(envInt('T_INT', 7, { max: 100 })).toBe(100); });
});

describe('start-up validation (assertEnvValid)', () => {
  it('passes when every read value was honoured', () => {
    process.env.T_INT = '42';
    envInt('T_INT', 7, { min: 1 });
    expect(() => assertEnvValid()).not.toThrow();
  });
  it('REGRESSION: a malformed integer refuses the boot, naming the variable', () => {
    process.env.T_INT = '5s';
    expect(envInt('T_INT', 7)).toBe(7);
    expect(() => assertEnvValid()).toThrow(/T_INT="5s" is not an integer/);
  });
  it('REGRESSION: an out-of-range integer refuses the boot', () => {
    process.env.T_INT = '50';
    expect(envInt('T_INT', 2, { min: 0, max: 5 })).toBe(5);
    expect(() => assertEnvValid()).toThrow(/T_INT="50" is outside the allowed range 0\.\.5/);
  });
  it('a default outside the range is clamped quietly (nothing the operator set)', () => {
    expect(envInt('T_INT', 0, { min: 1 })).toBe(1);
    expect(envProblems().size).toBe(0);
  });
  it('REGRESSION: an unrecognised boolean refuses the boot', () => {
    process.env.T_BOOL = 'ture';
    expect(envBool('T_BOOL', false)).toBe(false);
    expect(() => assertEnvValid()).toThrow(/T_BOOL="ture" is not a boolean/);
  });
  it('lists every problem in one error', () => {
    process.env.T_INT = 'x';
    process.env.T_BOOL = 'maybe';
    envInt('T_INT', 1);
    envBool('T_BOOL', true);
    expect(() => assertEnvValid()).toThrow(/T_INT[\s\S]*T_BOOL/);
  });
});

describe('strict readers (entry points with no start-up check)', () => {
  it('return the value when it is valid or unset', () => {
    process.env.T_INT = '9';
    expect(envIntStrict('T_INT', 1, { max: 10 })).toBe(9);
    expect(envBoolStrict('T_BOOL', true)).toBe(true);
    expect(envFloatStrict('T_FLOAT', 0.5)).toBe(0.5);
    expect(envOneOfStrict('T_ENUM', ['a', 'b'] as const, 'a')).toBe('a');
  });
  it('throw a message naming the variable on garbage', () => {
    process.env.T_INT = '9x';
    process.env.T_BOOL = 'nope';
    process.env.T_FLOAT = '1.2.3';
    process.env.T_ENUM = 'c';
    expect(() => envIntStrict('T_INT', 1)).toThrow('Invalid environment variable T_INT="9x" is not an integer');
    expect(() => envBoolStrict('T_BOOL', true)).toThrow(/T_BOOL="nope" is not a boolean/);
    expect(() => envFloatStrict('T_FLOAT', 0)).toThrow(/T_FLOAT="1.2.3" is not a number/);
    expect(() => envOneOfStrict('T_ENUM', ['a', 'b'] as const, 'a')).toThrow(/T_ENUM="c" must be one of a, b/);
  });
  it('throw on an out-of-range integer', () => {
    process.env.T_INT = '11';
    expect(() => envIntStrict('T_INT', 1, { max: 10 })).toThrow(/outside the allowed range/);
  });
});

describe('envFloat', () => {
  it('parses a decimal', () => { process.env.T_FLOAT = '0.25'; expect(envFloat('T_FLOAT', 0)).toBe(0.25); });
  it('falls back on unset', () => { expect(envFloat('T_FLOAT', 0.5)).toBe(0.5); });
  it('rejects trailing garbage', () => {
    process.env.T_FLOAT = '0.5abc';
    expect(envFloat('T_FLOAT', 0)).toBe(0);
    expect(envProblems().get('T_FLOAT')).toMatch(/not a number/);
  });
  it('clamps and records out of range', () => {
    process.env.T_FLOAT = '1.5';
    expect(envFloat('T_FLOAT', 0, { min: 0, max: 1 })).toBe(1);
    expect(envProblems().has('T_FLOAT')).toBe(true);
  });
});

describe('envList', () => {
  it('trims and drops blanks', () => { process.env.T_LIST = ' a, b ,,c '; expect(envList('T_LIST')).toEqual(['a', 'b', 'c']); });
  it('falls back on unset', () => { expect(envList('T_LIST', ['x'])).toEqual(['x']); });
});

describe('envOneOf', () => {
  const MODES = ['warn', 'strict'] as const;
  it('matches case-insensitively and returns the canonical spelling', () => {
    process.env.T_ENUM = ' STRICT ';
    expect(envOneOf('T_ENUM', MODES, 'warn')).toBe('strict');
  });
  it('falls back on unset', () => { expect(envOneOf('T_ENUM', MODES, 'warn')).toBe('warn'); });
  it('records a value outside the set', () => {
    process.env.T_ENUM = 'strcit';
    expect(envOneOf('T_ENUM', MODES, 'warn')).toBe('warn');
    expect(() => assertEnvValid()).toThrow(/T_ENUM="strcit" must be one of warn, strict/);
  });
});

describe('envJson', () => {
  const asObject = (v: unknown): Record<string, number> => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('must be a JSON object');
    return v as Record<string, number>;
  };

  it('defaults when unset or blank, and parses a valid value', () => {
    expect(envJson('T_JSON', { a: 1 }, asObject)).toEqual({ a: 1 });
    process.env.T_JSON = '  ';
    expect(envJson('T_JSON', { a: 1 }, asObject)).toEqual({ a: 1 });
    process.env.T_JSON = '{"b":2}';
    expect(envJson('T_JSON', { a: 1 }, asObject)).toEqual({ b: 2 });
    expect(envProblems().size).toBe(0);
  });

  it('records malformed JSON without echoing the value, and the boot check refuses it', () => {
    process.env.T_JSON = '{"token":"secret"';
    expect(envJson('T_JSON', { a: 1 }, asObject)).toEqual({ a: 1 });
    expect(envProblems().get('T_JSON')).toBe('T_JSON is not valid JSON');
    expect(() => assertEnvValid()).toThrow('T_JSON is not valid JSON');
  });

  it('records a shape the parser rejects, with its message', () => {
    process.env.T_JSON = '[1,2]';
    expect(envJson('T_JSON', { a: 1 }, asObject)).toEqual({ a: 1 });
    expect(envProblems().get('T_JSON')).toBe('T_JSON must be a JSON object');
  });
});

describe('envParsed', () => {
  const code = (raw: string): string => {
    if (!/^[a-z]{3}$/i.test(raw)) throw new Error('must be a 3-letter code');
    return raw.toLowerCase();
  };

  it('defaults when unset, parses the trimmed value', () => {
    expect(envParsed('T_PARSED', 'usd', code)).toBe('usd');
    process.env.T_PARSED = ' EUR ';
    expect(envParsed('T_PARSED', 'usd', code)).toBe('eur');
  });

  it('falls back and records the parser message with the raw value', () => {
    process.env.T_PARSED = 'dollars';
    expect(envParsed('T_PARSED', 'usd', code)).toBe('usd');
    expect(envProblems().get('T_PARSED')).toBe('T_PARSED="dollars" must be a 3-letter code');
  });
});

describe('envBool', () => {
  it.each([['true', true], ['false', false], ['1', true], ['0', false], ['TRUE', true]])('parses %s', (v, exp) => {
    process.env.T_BOOL = v as string; expect(envBool('T_BOOL', !exp)).toBe(exp);
  });
  it('falls back on unset', () => { expect(envBool('T_BOOL', true)).toBe(true); });
});

describe('envStr', () => {
  it('returns the value', () => { process.env.T_STR = 'hi'; expect(envStr('T_STR', 'def')).toBe('hi'); });
  it('falls back on unset/empty', () => { expect(envStr('T_STR', 'def')).toBe('def'); });
});

describe('support alias resolver', () => {
  it('primary + all reflect SUPPORT_ALIASES (order preserved)', () => {
    process.env.SUPPORT_ALIASES = 'support@x, help@x';
    resetSupportAliasesCache();
    expect(getPrimarySupportAlias()).toBe('support@x');
    expect(getAllSupportAliases()).toEqual(['support@x', 'help@x']);
  });
  it('falls back to the default when unset', () => {
    resetSupportAliasesCache();
    expect(getPrimarySupportAlias()).toBe(DEFAULT_SUPPORT_ALIAS);
    expect(getAllSupportAliases()).toEqual([DEFAULT_SUPPORT_ALIAS]);
  });
  it('resolves any configured alias to the system org', () => {
    process.env.SUPPORT_ALIASES = 'support@x,help@x';
    resetSupportAliasesCache();
    const r = resolveRecipientAlias('help@x');
    expect(r.wasAlias).toBe(true);
    expect(r.resolvedOrgId).not.toBe('help@x');
  });
  it('passes a non-alias recipient through unchanged', () => {
    process.env.SUPPORT_ALIASES = 'support@x';
    resetSupportAliasesCache();
    const r = resolveRecipientAlias('org-123');
    expect(r.wasAlias).toBe(false);
    expect(r.resolvedOrgId).toBe('org-123');
  });
});
