// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { errorMessage } from './response.js';

/**
 * One set of field names for the facts the log view leads with.
 *
 * The stored log line is the service's whole JSON record, and the viewer shows
 * `error`, `status`, `code` and `requestId` first. A call site that logs a
 * failure as `err:` or `errorMessage:` puts the reason under a name nobody
 * filters on, so failures go through {@link logFields.failure}; the build's
 * lint rule (`no-restricted-syntax` on logger calls) refuses the stray keys.
 * `requestId` is stamped by the logger from the request scope.
 */
export const logFields = {
  /** `{ error, status?, code? }` for a failure — the reason as text, never the raw error object. */
  failure(err: unknown, extra: { status?: number; code?: string } = {}): { error: string; status?: number; code?: string } {
    return {
      error: errorMessage(err),
      ...(extra.status !== undefined ? { status: extra.status } : {}),
      ...(extra.code !== undefined ? { code: extra.code } : {}),
    };
  },
};
