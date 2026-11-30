// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The anonymous public plugin directory's database connection.
 *
 * A second, SMALL pool that logs in as `ecosystem_public_reader` — a role that
 * can SELECT the `public_*` views and nothing else (postgres-init.sql). It
 * connects like every other client, THROUGH pgbouncer (`DB_HOST` / `DB_PORT`),
 * to the dedicated `pipeline_builder_public` pool, which pgbouncer caps at 5
 * server connections for this user across all pools. It is never the
 * application role and never carries a tenant context: the views filter to
 * public rows themselves, so there is nothing to scope.
 *
 * Not configured (no `ECOSYSTEM_PUBLIC_READER_PASSWORD`) → the public directory
 * is off; callers check {@link isPublicReaderConfigured} and answer 404.
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { pipelineDataConfig } from '../config.js';

import * as schema from './drizzle-schema.js';
import { getSslConfig } from './postgres-connection.js';

/** The reader role's fixed name (postgres-init.sql creates exactly this role). */
export const PUBLIC_READER_ROLE = 'ecosystem_public_reader';

let pool: Pool | null = null;
let readerDb: ReturnType<typeof drizzle<typeof schema>> | null = null;

/** Whether the public reader login is configured (the directory can serve). */
export function isPublicReaderConfigured(): boolean {
  return pipelineDataConfig.publicReader.password !== '';
}

/**
 * The reader's Drizzle instance, created on first use.
 *
 * @throws when the reader isn't configured — check {@link isPublicReaderConfigured} first.
 */
export function getPublicReaderDb(): ReturnType<typeof drizzle<typeof schema>> {
  if (readerDb) return readerDb;
  if (!isPublicReaderConfigured()) {
    throw new Error('ECOSYSTEM_PUBLIC_READER_PASSWORD is not set: the public plugin directory is disabled');
  }
  const cfg = pipelineDataConfig.publicReader;
  pool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: PUBLIC_READER_ROLE,
    password: cfg.password,
    // Below pgbouncer's per-user cap (5), so a replica never queues inside pgbouncer.
    max: cfg.poolSize,
    idleTimeoutMillis: cfg.idleTimeoutMs,
    connectionTimeoutMillis: cfg.connectionTimeoutMs,
    // Client-side bound on one directory query. pgbouncer (transaction mode)
    // refuses a `statement_timeout` startup parameter, so it can't be set there.
    query_timeout: cfg.queryTimeoutMs,
    ssl: getSslConfig(),
    allowExitOnIdle: true,
  });
  readerDb = drizzle(pool, { schema });
  return readerDb;
}

/** Close the reader pool (graceful shutdown; tests). */
export async function closePublicReader(): Promise<void> {
  const p = pool;
  pool = null;
  readerDb = null;
  if (p) await p.end();
}
