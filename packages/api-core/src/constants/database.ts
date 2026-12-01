// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Where application clients reach Postgres when `DB_HOST` / `DB_PORT` are unset.
 * Every client connects THROUGH pgbouncer (the transaction pooler) on every
 * shipped target — only pgbouncer itself talks to `postgres:5432` — so the code
 * default matches the deployments instead of bypassing the pool.
 */
export const DEFAULT_DB_HOST = 'pgbouncer';
export const DEFAULT_DB_PORT = 6432;
