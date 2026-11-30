// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the tenant-context primitive. Covers:
 * - AsyncLocalStorage scope propagation
 * - withTenantTx GUC plumbing
 * - the warn/strict/silent context-mode toggle for surfacing missing-context bugs
 */

import { jest, describe, it, expect, beforeEach, afterEach, afterAll } from '@jest/globals';

// Mock the drizzle db before importing tenancy so we capture transaction args.
const mockExecute = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockTx = { execute: mockExecute };
const mockTransaction = jest.fn((fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx));
// Spread the real module rather than replacing it: tenancy.ts now also reaches
// postgres-connection transitively (read-connection imports getSslConfig from
// it), and a mock that lists only `db` makes the whole suite fail to LOAD with
// "does not provide an export named 'getSslConfig'" — a failure that looks
// nothing like the thing that caused it.
//
// `jest.requireActual` OUTSIDE the factory, never `await import()` of the same
// specifier INSIDE it. The latter is a self-referential dynamic import: the
// factory waits for jest to supply the module, and jest waits for the factory
// to resolve. It does not error — the suite HANGS at module load, printing
// nothing at all, and jest's default no-timeout-on-load means the whole project
// build sits there. That took a two-hour gate to the wall with 2 of 19 projects
// done and `pipeline-data:build` still "running".
const actualConnection = jest.requireActual(
  '../src/database/postgres-connection.js',
) as Record<string, unknown>;
jest.unstable_mockModule('../src/database/postgres-connection.js', () => ({
  ...actualConnection,
  db: { transaction: mockTransaction },
}));

const {
  getTenantContext,
  runWithTenantContext,
  withTenantTx,
} = await import('../src/database/tenancy.js');

const ORIGINAL_MODE = process.env.RLS_CONTEXT_MODE;

beforeEach(() => {
  mockExecute.mockReset();
  mockTransaction.mockClear();
  mockExecute.mockResolvedValue({ rows: [] });
});

afterAll(() => {
  if (ORIGINAL_MODE === undefined) delete process.env.RLS_CONTEXT_MODE;
  else process.env.RLS_CONTEXT_MODE = ORIGINAL_MODE;
});

describe('runWithTenantContext / getTenantContext', () => {
  it('exposes the active context inside the scope', () => {
    runWithTenantContext({ orgId: 'org-a', isSuperAdmin: false }, () => {
      expect(getTenantContext()).toEqual({ orgId: 'org-a', isSuperAdmin: false });
    });
  });

  it('returns undefined outside any scope', () => {
    expect(getTenantContext()).toBeUndefined();
  });

  it('nested scopes shadow the outer one', () => {
    runWithTenantContext({ orgId: 'outer', isSuperAdmin: false }, () => {
      runWithTenantContext({ orgId: 'inner', isSuperAdmin: true }, () => {
        expect(getTenantContext()).toEqual({ orgId: 'inner', isSuperAdmin: true });
      });
      expect(getTenantContext()?.orgId).toBe('outer');
    });
  });

  it('survives across promise chains', async () => {
    await runWithTenantContext({ orgId: 'org-async', isSuperAdmin: false }, async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 5));
      expect(getTenantContext()?.orgId).toBe('org-async');
    });
  });
});

describe('withTenantTx', () => {
  // The drizzle `sql` tagged template returns an SQL object whose chunks
  // carry both string fragments and parameter values. Walk the chunks
  // to assert the right GUC names and values are bound for each call.
  const chunksOf = (call: unknown): string =>
    JSON.stringify((call as { queryChunks?: unknown }).queryChunks ?? call);

  it('SET LOCALs both RLS GUCs + statement_timeout in a single round-trip', async () => {
    await runWithTenantContext({ orgId: 'org-x', isSuperAdmin: true }, async () => {
      await withTenantTx(async () => 'ok');
    });
    // Two RLS GUCs + statement_timeout are now composed into ONE set_config
    // statement (one round-trip), not three separate tx.execute() calls.
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const stmt = chunksOf(mockExecute.mock.calls[0][0]);
    expect(stmt).toContain('app.org_id');
    expect(stmt).toContain('org-x');
    expect(stmt).toContain('app.is_sysadmin');
    expect(stmt).toContain('true');
    expect(stmt).toContain('statement_timeout');
  });

  it('binds statement_timeout from the env value in the combined statement', async () => {
    const ORIGINAL_TIMEOUT = process.env.DB_STATEMENT_TIMEOUT_MS;
    process.env.DB_STATEMENT_TIMEOUT_MS = '12345';
    try {
      await runWithTenantContext({ orgId: 'org-t', isSuperAdmin: false }, async () => {
        await withTenantTx(async () => 'ok');
      });
      const stmt = chunksOf(mockExecute.mock.calls[0][0]);
      expect(stmt).toContain('statement_timeout');
      expect(stmt).toContain('12345');
    } finally {
      if (ORIGINAL_TIMEOUT === undefined) delete process.env.DB_STATEMENT_TIMEOUT_MS;
      else process.env.DB_STATEMENT_TIMEOUT_MS = ORIGINAL_TIMEOUT;
    }
  });

  it('omits statement_timeout from the statement when disabled with 0', async () => {
    const ORIGINAL_TIMEOUT = process.env.DB_STATEMENT_TIMEOUT_MS;
    process.env.DB_STATEMENT_TIMEOUT_MS = '0';
    try {
      await runWithTenantContext({ orgId: 'org-z', isSuperAdmin: false }, async () => {
        await withTenantTx(async () => 'ok');
      });
      // Still one round-trip, but only the two RLS GUCs — no statement_timeout.
      expect(mockExecute).toHaveBeenCalledTimes(1);
      const stmt = chunksOf(mockExecute.mock.calls[0][0]);
      expect(stmt).toContain('app.org_id');
      expect(stmt).toContain('app.is_sysadmin');
      expect(stmt).not.toContain('statement_timeout');
    } finally {
      if (ORIGINAL_TIMEOUT === undefined) delete process.env.DB_STATEMENT_TIMEOUT_MS;
      else process.env.DB_STATEMENT_TIMEOUT_MS = ORIGINAL_TIMEOUT;
    }
  });

  it('returns the inner fn result', async () => {
    const result = await runWithTenantContext({ orgId: 'o', isSuperAdmin: false }, () =>
      withTenantTx(async () => 42),
    );
    expect(result).toBe(42);
  });

  describe('context-mode handling', () => {
    let warnSpy: ReturnType<typeof jest.spyOn>;
    beforeEach(() => {
      warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
      warnSpy.mockRestore();
    });

    it('strict mode: throws when called outside any tenant scope', async () => {
      process.env.RLS_CONTEXT_MODE = 'strict';
      await expect(withTenantTx(async () => 'unreachable')).rejects.toThrow(/outside a tenant scope/);
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('warn mode (default): still runs but logs a warning with stack', async () => {
      process.env.RLS_CONTEXT_MODE = 'warn';
      await withTenantTx(async () => 'ok');
      expect(mockTransaction).toHaveBeenCalledTimes(1);
      // The transaction ran with empty GUCs — first execute should bind ''
      // for app.org_id. (The captured `sql` template includes the parameter
      // as part of its serialized form via Drizzle's tag mechanism; this
      // test asserts the call shape, not the exact SQL.)
    });

    it('silent mode: no warning, no throw, transaction still runs', async () => {
      process.env.RLS_CONTEXT_MODE = 'silent';
      await withTenantTx(async () => 'ok');
      expect(mockTransaction).toHaveBeenCalledTimes(1);
    });

    it('an unknown mode value is refused, naming the variable (a typo never silently means warn)', async () => {
      process.env.RLS_CONTEXT_MODE = 'something-else';
      await expect(withTenantTx(async () => 'ok')).rejects.toThrow(/RLS_CONTEXT_MODE="something-else" must be one of silent, warn, strict/);
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('no override + NODE_ENV=production defaults to strict (throws)', async () => {
      delete process.env.RLS_CONTEXT_MODE;
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await expect(withTenantTx(async () => 'unreachable')).rejects.toThrow(/outside a tenant scope/);
        expect(mockTransaction).not.toHaveBeenCalled();
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    });

    it('no override + non-production defaults to warn (still runs)', async () => {
      delete process.env.RLS_CONTEXT_MODE;
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'test';
      try {
        await withTenantTx(async () => 'ok');
        expect(mockTransaction).toHaveBeenCalledTimes(1);
      } finally {
        process.env.NODE_ENV = originalEnv;
      }
    });

    it('strict mode does NOT throw when context IS active', async () => {
      process.env.RLS_CONTEXT_MODE = 'strict';
      await expect(
        runWithTenantContext({ orgId: 'o', isSuperAdmin: false }, () => withTenantTx(async () => 'ok')),
      ).resolves.toBe('ok');
    });
  });
});
