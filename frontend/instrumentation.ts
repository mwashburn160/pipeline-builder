// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Next.js instrumentation hook: `register()` runs once when the server starts,
 * before it serves a request. It validates the runtime configuration, so a
 * malformed variable stops the server with a message naming it instead of
 * failing whichever request first reads it. See `src/lib/config.ts`.
 */
import { validateServerConfig } from '@/lib/config';

export function register(): void {
  validateServerConfig();
}
