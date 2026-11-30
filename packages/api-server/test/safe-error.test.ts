// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { safeErrorForLog } from '../src/api/safe-error.js';

const QUERY = 'Failed query: select * from "users" where "email" = $1\nparams: alice@example.com';

describe('safeErrorForLog', () => {
  it('collapses a drizzle query error to its name', () => {
    const rendered = safeErrorForLog(new Error(QUERY));
    expect(rendered).not.toContain('alice@example.com');
    expect(rendered).toContain('database query failed');
  });

  it('REGRESSION: never renders the SQL or params however the query error arrives', () => {
    // The check read `error.message` of a top-level Error only, while the
    // rendering (`errorMessage`) also reaches a thrown string and the inner
    // errors of an AggregateError (`Promise.any`, a pool fan-out) — so those
    // carried the statement and its bound values into the log line.
    const aggregate = new AggregateError([new Error(QUERY)], '');
    for (const err of [QUERY, aggregate]) {
      const rendered = safeErrorForLog(err);
      expect(rendered).not.toContain('alice@example.com');
      expect(rendered).not.toContain('select *');
    }
  });

  it('passes an ordinary error through', () => {
    expect(safeErrorForLog(new Error('boom'))).toBe('boom');
  });
});
