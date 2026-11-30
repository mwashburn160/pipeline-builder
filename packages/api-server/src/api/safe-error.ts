// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { errorMessage } from '@pipeline-builder/api-core';

/** The prefix drizzle-orm's `DrizzleQueryError` puts in front of the SQL and its params. */
const QUERY_ERROR_PREFIX = 'Failed query:';

/**
 * A log-safe rendering of an unknown error. drizzle-orm's `DrizzleQueryError`
 * embeds the failed SQL statement AND the bound parameter values (real data) in
 * its `.message` (`Failed query: <sql>\nparams: <values>`). Never put that in a
 * response, a log line or an audit record — collapse it to the error name.
 *
 * Decided on the RENDERED text, not on `error.message` alone: `errorMessage`
 * also renders a thrown string and the inner errors of an AggregateError, and
 * either can carry a query error's message.
 */
export function safeErrorForLog(error: unknown): string {
  const rendered = errorMessage(error);
  if (!rendered.includes(QUERY_ERROR_PREFIX)) return rendered;
  const name = error instanceof Error && error.message.startsWith(QUERY_ERROR_PREFIX) ? error.name : '';
  return `${name || 'DrizzleQueryError'}: database query failed`;
}
