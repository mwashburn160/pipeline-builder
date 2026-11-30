// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

// Mock output-utils to capture console output
const printSection = jest.fn<AnyFn>();
const printKeyValue = jest.fn<AnyFn>();
const printInfo = jest.fn<AnyFn>();
const printSuccess = jest.fn<AnyFn>();
const printError = jest.fn<AnyFn>();
const printWarning = jest.fn<AnyFn>();

jest.unstable_mockModule('../src/utils/output-utils.js', () => ({
  __esModule: true,
  printSection,
  printKeyValue,
  printInfo,
  printSuccess,
  printError,
  printWarning,
  printDebug: jest.fn<AnyFn>(),
  printDivider: jest.fn<AnyFn>(),
  outputData: jest.fn<AnyFn>(),
  formatTable: jest.fn<AnyFn>(),
  ensureOutputDirectory: jest.fn<AnyFn>(),
  fileExists: jest.fn<AnyFn>(),
  unwrapEnvelope: jest.fn<AnyFn>(),
  extractSingleResponse: jest.fn<AnyFn>(),
  extractListResponse: jest.fn<AnyFn>(),
}));

jest.unstable_mockModule('../src/config/cli.constants.js', () => ({
  __esModule: true,
  generateExecutionId: jest.fn(() => 'ABCD1234'),
  formatDuration: jest.fn((ms: number) => `${ms}ms`),
  // Real value needed by the api-client transitively imported via command-utils.
  TIMEOUTS: { CDK_COMMAND: 0, HEALTH_CHECK: 5000, UPLOAD: 300000 },
  // request-context sends it as X-Pb-Client-Version on every platform call.
  APP_VERSION: '0.0.0-test',
  // Env reads go through cliEnv; an empty value counts as unset, as in the real one.
  cliEnv: jest.fn((name: string) => process.env[name] || undefined),
  cliEnvPositiveInt: jest.fn(() => undefined),
}));

const { validateEntityId, printCommandHeader, printSslWarning, printExecutionSummary } =
  await import('../src/utils/command-utils.js');

describe('printCommandHeader', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('should return an execution ID', () => {
    const id = printCommandHeader('Test Command');
    expect(id).toBe('ABCD1234');
  });

  it('should call printSection with title', () => {
    printCommandHeader('Deploy');
    expect(printSection).toHaveBeenCalledWith('Deploy');
  });

  it('suppresses all decorative output when quiet (still returns the id) — keeps --json stdout clean', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const id = printCommandHeader('Status', undefined, { quiet: true });
    expect(id).toBe('ABCD1234');
    expect(printSection).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });
});

describe('printSslWarning', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('should warn when verifySsl is false', () => {
    printSslWarning(false);
    expect(printWarning).toHaveBeenCalledWith('SSL certificate verification is DISABLED');
  });

  it('should not warn when verifySsl is true', () => {
    printSslWarning(true);
    expect(printWarning).not.toHaveBeenCalled();
  });

  it('should not warn when verifySsl is undefined', () => {
    printSslWarning(undefined);
    expect(printWarning).not.toHaveBeenCalled();
  });
});

describe('printExecutionSummary', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('should print key-value with execution ID and duration', () => {
    printExecutionSummary('ABCD1234', 1500);
    expect(printKeyValue).toHaveBeenCalledWith(
      expect.objectContaining({
        'Execution ID': 'ABCD1234',
      }),
    );
  });
});

describe('validateEntityId', () => {
  it('should return trimmed ID for valid ULID (26 chars)', () => {
    const id = '01HQJG5V5Z0000000000000000';
    expect(validateEntityId(id, 'Pipeline')).toBe(id);
  });

  it('should return trimmed ID for valid UUID (36 chars)', () => {
    const id = '550e8400-e29b-41d4-a716-446655440000';
    expect(validateEntityId(id, 'Pipeline')).toBe(id);
  });

  it('should trim whitespace', () => {
    const id = '  01HQJG5V5Z0000000000000000  ';
    expect(validateEntityId(id, 'Pipeline')).toBe(id.trim());
  });

  it('should throw for empty string', () => {
    expect(() => validateEntityId('', 'Pipeline')).toThrow('Pipeline ID must be a non-empty string');
  });

  it('should throw for undefined', () => {
    expect(() => validateEntityId(undefined, 'Plugin')).toThrow('Plugin ID must be a non-empty string');
  });

  it('should warn for non-standard length but not throw', () => {
    const id = 'short-id';
    const result = validateEntityId(id, 'Pipeline');
    expect(result).toBe(id);
    expect(printWarning).toHaveBeenCalledWith(
      'Pipeline ID format may be invalid',
      expect.objectContaining({ actualLength: 8 }),
    );
  });
});

describe('credential progress stays off stdout', () => {
  it('resolveToken + createAuthenticatedClient write nothing to stdout (a --json payload is the only stdout)', async () => {
    const { resolveToken, createAuthenticatedClient } = await import('../src/utils/command-utils.js');
    const saved = process.env.PLATFORM_TOKEN;
    process.env.PLATFORM_TOKEN = 'pb_pat_test';
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await resolveToken({})).toBe('pb_pat_test');
      createAuthenticatedClient({});
      expect(logSpy).not.toHaveBeenCalled();
      expect(printInfo).not.toHaveBeenCalled();
      expect(printSuccess).not.toHaveBeenCalled();
      expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/Initializing API client/);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      if (saved === undefined) delete process.env.PLATFORM_TOKEN; else process.env.PLATFORM_TOKEN = saved;
    }
  });
});
