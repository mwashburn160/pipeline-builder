// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Row-level security, observed on a REAL Postgres.
 *
 * `postgres-init-rls-drift.test.ts` pins what the init file SAYS; this suite
 * applies the shipped `postgres-init.sql` to an in-process Postgres (PGlite)
 * and checks what the database actually DOES when the application role runs a
 * query under a tenant scope — the only thing that matters for isolation:
 *
 *   - every org-scoped table: another org's rows are invisible and unwritable;
 *     the system org's rows are readable but NOT writable or deletable (the
 *     read carve-out must never be a write carve-out); a row can't be moved to
 *     another org; a sysadmin reaches everything;
 *   - the dedicated policies: templates' public-only system catalog, messages'
 *     recipient read + read-state-only update, attachments following their
 *     message, dashboard panels following their dashboard;
 *   - managed toolchain tables: `toolchain_*` system-org only; an org's
 *     override + history own-org (history append-only), system org reads all;
 *   - reflection: every table with an `org_id` has RLS enabled AND forced.
 */

import { randomUUID } from 'crypto';
import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { SYSTEM_ORG, asTenant, bootInitDb } from '../src/testing/pglite-init.js';

const ORG_A = 'org-a';
const ORG_B = 'org-b';

let db: PGlite;

// Booting WASM Postgres and applying the full init script takes a few seconds.
beforeAll(async () => { db = await bootInitDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

// ---------------------------------------------------------------------------
// Generic seeding: one valid row per table per org, from the catalog.
// ---------------------------------------------------------------------------

interface ColumnInfo {
  column_name: string;
  data_type: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
  character_maximum_length: number | null;
}

interface ForeignKey { column: string; refTable: string; refColumn: string }

async function columnsOf(table: string): Promise<ColumnInfo[]> {
  return (await db.query<ColumnInfo>(
    `SELECT column_name, data_type, is_nullable, column_default, character_maximum_length
       FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`, [table])).rows;
}

async function foreignKeysOf(table: string): Promise<ForeignKey[]> {
  return (await db.query<ForeignKey>(
    `SELECT a.attname AS column, cf.relname AS "refTable", af.attname AS "refColumn"
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_class cf ON cf.oid = c.confrelid
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND t.relname = $1`, [table])).rows;
}

/** First literal a CHECK constraint allows for `column`, when it is an enum-style IN list. */
async function allowedLiteral(table: string, column: string): Promise<string | undefined> {
  const defs = (await db.query<{ def: string }>(
    `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      WHERE c.contype = 'c' AND t.relname = $1`, [table])).rows.map((r) => r.def);
  for (const def of defs) {
    // Only enum-style lists: `col = ANY (ARRAY['a'::text, …])` / `col IN (…)`.
    if (!new RegExp(`\\(?${column}\\)?(?:::text)? = ANY`).test(def)) continue;
    const m = def.match(/'([^']*)'::(?:character varying|text)/);
    if (m) return m[1];
  }
  return undefined;
}

/** Hand-picked values for CHECKs that are not IN-lists. */
const OVERRIDES: Record<string, Record<string, unknown>> = {
  plugins: { version: '1.0.0' },
  plugin_listing_versions: { version: '1.0.0' },
  ecosystem_notification_queue: { event: 'N1' },
  plugin_kept_setup_images: { image_digest: `sha256:${'a'.repeat(64)}` },
};

/**
 * Insert (as the superuser, bypassing RLS) a minimal valid row of `table` owned
 * by `orgId`, recursively creating any required parent row in the same org.
 * Returns the full inserted row.
 */
async function seed(table: string, orgId: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const cols = await columnsOf(table);
  const fks = await foreignKeysOf(table);
  const values: Record<string, unknown> = {};
  /**
   * Timestamp columns get STRICTLY INCREASING values in column order, not all
   * `new Date()`.
   *
   * `report_runs` has `CHECK (period_end > period_start)`, and two `new Date()`
   * calls in this loop land in the same millisecond often enough that the
   * generic insert violated it intermittently — a flake that looked like PGlite
   * misbehaving rather than a synthesizer that cannot satisfy an ordering
   * constraint. `information_schema.columns` is read in ordinal position and a
   * `<start, end>` pair is always declared in that order, so stepping forward
   * per column satisfies the whole class rather than special-casing this table.
   */
  const timeBase = Date.now();
  let timeStep = 0;
  for (const col of cols) {
    const name = col.column_name;
    if (name in extra) { values[name] = extra[name]; continue; }
    if (name === 'org_id') { values[name] = orgId; continue; }
    if (col.is_nullable === 'YES' || col.column_default !== null) continue;
    const override = OVERRIDES[table]?.[name];
    if (override !== undefined) { values[name] = override; continue; }
    const fk = fks.find((f) => f.column === name);
    if (fk) {
      const parent = await seed(fk.refTable, orgId);
      values[name] = parent[fk.refColumn];
      continue;
    }
    const literal = await allowedLiteral(table, name);
    if (literal !== undefined) { values[name] = literal; continue; }
    switch (col.data_type) {
      case 'uuid': values[name] = randomUUID(); break;
      case 'integer': case 'bigint': case 'smallint': case 'numeric': case 'double precision': case 'real': values[name] = 1; break;
      case 'boolean': values[name] = false; break;
      case 'timestamp with time zone': case 'timestamp without time zone': case 'date': values[name] = new Date(timeBase + (timeStep++ * 1000)).toISOString(); break;
      case 'jsonb': case 'json': values[name] = '{}'; break;
      case 'ARRAY': values[name] = '{}'; break;
      default: {
        const s = `s${randomUUID().replace(/-/g, '')}`;
        values[name] = col.character_maximum_length ? s.slice(0, col.character_maximum_length) : s;
      }
    }
  }
  const names = Object.keys(values);
  const sql = `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`;
  return (await db.query<Record<string, unknown>>(sql, names.map((n) => values[n]))).rows[0];
}

/** The table's primary key column (every org-scoped table has a single-column PK). */
async function pkOf(table: string): Promise<string> {
  const r = await db.query<{ attname: string }>(
    `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = $1::regclass AND i.indisprimary`, [table]);
  return r.rows[0].attname;
}

/** Tables governed by the GENERIC org-scope policy set (have `org_id` + rls_org_read). */
async function genericTables(): Promise<string[]> {
  // `org_toolchain_default*` reuse the rls_org_* names for their own-org legs but
  // have NO system-row-visible carve-out (system org reads all instead), so the
  // generic expectations don't apply — they get their own suite below.
  const dedicated = new Set([
    'messages', 'message_attachments', 'pipeline_templates',
    'org_toolchain_default', 'org_toolchain_default_history',
  ]);
  const r = await db.query<{ tablename: string }>(
    `SELECT DISTINCT p.tablename FROM pg_policies p
       JOIN information_schema.columns c ON c.table_name = p.tablename AND c.column_name = 'org_id'
      WHERE p.policyname = 'rls_org_read' ORDER BY 1`);
  return r.rows.map((x) => x.tablename).filter((t) => !dedicated.has(t));
}

async function expectRlsError(p: Promise<unknown>): Promise<void> {
  await expect(p).rejects.toThrow(/row-level security|violates|insufficient|permission|may only update read state/i);
}

// ---------------------------------------------------------------------------

describe('reflection: every tenant table is RLS-enabled and FORCEd', () => {
  it('every table with an org_id column has ROW LEVEL SECURITY enabled and forced', async () => {
    const r = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM information_schema.columns col
                       WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'org_id')
        ORDER BY 1`);
    expect(r.rows.length).toBeGreaterThanOrEqual(32);
    const bad = r.rows.filter((x) => !x.relrowsecurity || !x.relforcerowsecurity).map((x) => x.relname);
    expect(bad).toEqual([]);
  });

  it('dashboard_panels (scoped through its dashboard) is enabled and forced too', async () => {
    const r = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'dashboard_panels'");
    expect(r.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });

  it('no tenant table carries a FOR ALL policy (reads and writes are separate)', async () => {
    const r = await db.query<{ tablename: string }>(
      "SELECT tablename FROM pg_policies WHERE cmd = 'ALL' AND policyname <> 'rls_ecosystem_app'");
    expect(r.rows).toEqual([]);
  });

  it('the install-time policy helper is not left behind for the app role', async () => {
    const r = await db.query("SELECT 1 FROM pg_proc WHERE proname = 'pb_reset_policies'");
    expect(r.rows).toEqual([]);
  });

  it('the application role cannot bypass RLS', async () => {
    const r = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'pb_app'");
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});

describe('generic org-scoped tables — per-table isolation', () => {
  it('isolates every table: cross-org invisible + unwritable, system readable but not writable', async () => {
    const tables = await genericTables();
    expect(tables.length).toBeGreaterThanOrEqual(28);
    const failures: string[] = [];

    for (const table of tables) {
      const pk = await pkOf(table);
      const a = await seed(table, ORG_A);
      const b = await seed(table, ORG_B);
      const sys = await seed(table, SYSTEM_ORG);
      const check = (cond: boolean, what: string) => { if (!cond) failures.push(`${table}: ${what}`); };

      await asTenant(db, { orgId: ORG_A }, async (q) => {
        const seen = (await q.query<Record<string, unknown>>(`SELECT ${pk} AS id FROM ${table}`)).rows.map((r) => r.id);
        check(seen.includes(a[pk]), 'own row visible');
        check(seen.includes(sys[pk]), 'system row visible');
        check(!seen.includes(b[pk]), 'other org row invisible');

        const updB = await q.query(`UPDATE ${table} SET org_id = org_id WHERE ${pk} = $1`, [b[pk]]);
        check(updB.affectedRows === 0, 'cannot update other org row');
        const updSys = await q.query(`UPDATE ${table} SET org_id = org_id WHERE ${pk} = $1`, [sys[pk]]);
        check(updSys.affectedRows === 0, 'cannot update system row');
        const delB = await q.query(`DELETE FROM ${table} WHERE ${pk} = $1`, [b[pk]]);
        check(delB.affectedRows === 0, 'cannot delete other org row');
        const delSys = await q.query(`DELETE FROM ${table} WHERE ${pk} = $1`, [sys[pk]]);
        check(delSys.affectedRows === 0, 'cannot delete system row');
        const updOwn = await q.query(`UPDATE ${table} SET org_id = org_id WHERE ${pk} = $1`, [a[pk]]);
        check(updOwn.affectedRows === 1, 'can update own row');
      });

      // Moving a row to another org is refused (WITH CHECK on UPDATE).
      await asTenant(db, { orgId: ORG_A }, async (q) => {
        let refused = false;
        try { await q.query(`UPDATE ${table} SET org_id = $2 WHERE ${pk} = $1`, [a[pk], ORG_B]); } catch { refused = true; }
        check(refused, 'cannot move own row to another org');
      });

      // A sysadmin reaches every org's rows.
      await asTenant(db, { orgId: ORG_A, isSysadmin: true }, async (q) => {
        const seen = (await q.query<Record<string, unknown>>(`SELECT ${pk} AS id FROM ${table} WHERE ${pk} = ANY($1)`, [[a[pk], b[pk], sys[pk]]])).rows;
        check(seen.length === 3, 'sysadmin sees all orgs');
        const del = await q.query(`DELETE FROM ${table} WHERE ${pk} = $1`, [b[pk]]);
        check(del.affectedRows === 1, 'sysadmin can delete any org row');
      });

      // No tenant context: only the system carve-out is readable.
      await asTenant(db, {}, async (q) => {
        const seen = (await q.query<Record<string, unknown>>(`SELECT ${pk} AS id FROM ${table} WHERE ${pk} = ANY($1)`, [[a[pk], b[pk]]])).rows;
        check(seen.length === 0, 'no context sees no tenant rows');
      });
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('an INSERT for another org is refused', async () => {
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query('INSERT INTO dora_settings (org_id) VALUES ($1)', [ORG_B])));
  });
});

describe('pipeline_templates — public-only system catalog', () => {
  it('another org sees the system org PUBLIC templates only', async () => {
    const pub = await seed('pipeline_templates', SYSTEM_ORG, { visibility: 'public' });
    const priv = await seed('pipeline_templates', SYSTEM_ORG, { visibility: 'private' });
    const orgRung = await seed('pipeline_templates', SYSTEM_ORG, { visibility: 'org' });
    const other = await seed('pipeline_templates', ORG_B, { visibility: 'public' });
    const own = await seed('pipeline_templates', ORG_A, { visibility: 'private' });
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const ids = (await q.query<{ id: string }>('SELECT id FROM pipeline_templates')).rows.map((r) => r.id);
      expect(ids).toContain(pub.id);
      expect(ids).toContain(own.id);
      expect(ids).not.toContain(priv.id);
      expect(ids).not.toContain(orgRung.id);
      expect(ids).not.toContain(other.id);
      expect((await q.query('DELETE FROM pipeline_templates WHERE id = $1', [pub.id])).affectedRows).toBe(0);
      expect((await q.query("UPDATE pipeline_templates SET name = 'x' WHERE id = $1", [pub.id])).affectedRows).toBe(0);
    });
  });
});

describe('messages — recipient read + read-state-only update', () => {
  async function message(from: string, to: string, extra: Record<string, unknown> = {}) {
    return seed('messages', from, { recipient_org_id: to, ...extra });
  }

  it('the recipient reads it and stamps read state; a third org sees nothing', async () => {
    const m = await message(ORG_A, ORG_B);
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      expect((await q.query('SELECT id FROM messages WHERE id = $1', [m.id])).rows).toHaveLength(1);
      const upd = await q.query(
        `UPDATE messages SET read_by = coalesce(read_by, '{}'::jsonb) || $2::jsonb, updated_at = now(), updated_by = 'u-b'
          WHERE id = $1 AND NOT (coalesce(read_by, '{}'::jsonb) ? $3) RETURNING read_by`,
        [m.id, JSON.stringify({ [ORG_B]: 'now' }), ORG_B]);
      expect(upd.rows).toHaveLength(1);
    });
    await asTenant(db, { orgId: 'org-c' }, async (q) => {
      expect((await q.query('SELECT id FROM messages WHERE id = $1', [m.id])).rows).toHaveLength(0);
    });
  });

  it('the recipient can NOT rewrite content, re-route, or delete it', async () => {
    const m = await message(ORG_A, ORG_B);
    await expectRlsError(asTenant(db, { orgId: ORG_B }, (q) =>
      q.query("UPDATE messages SET content = 'forged' WHERE id = $1", [m.id])));
    await expectRlsError(asTenant(db, { orgId: ORG_B }, (q) =>
      q.query('UPDATE messages SET recipient_org_id = $2 WHERE id = $1', [m.id, 'org-c'])));
    await expectRlsError(asTenant(db, { orgId: ORG_B }, (q) =>
      q.query('UPDATE messages SET is_active = false, deleted_at = now() WHERE id = $1', [m.id])));
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      expect((await q.query('DELETE FROM messages WHERE id = $1', [m.id])).affectedRows).toBe(0);
    });
  });

  it('a broadcast is readable and read-markable by any org, but not editable', async () => {
    const m = await message(SYSTEM_ORG, '*');
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const upd = await q.query(
        'UPDATE messages SET read_by = read_by || $2::jsonb WHERE id = $1 RETURNING id', [m.id, JSON.stringify({ [ORG_A]: 'now' })]);
      expect(upd.rows).toHaveLength(1);
      expect((await q.query('DELETE FROM messages WHERE id = $1', [m.id])).affectedRows).toBe(0);
    });
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("UPDATE messages SET subject = 'forged' WHERE id = $1", [m.id])));
  });

  it('deleteThread: the root sender soft-deletes the whole thread, including the other side’s replies', async () => {
    const root = await message(ORG_A, ORG_B);
    const replyFromB = await message(ORG_B, ORG_A, { thread_id: root.id });
    const replyFromA = await message(ORG_A, ORG_B, { thread_id: root.id });
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const r = await q.query(
        `UPDATE messages SET is_active = false, deleted_at = now(), deleted_by = 'u-a', updated_at = now(), updated_by = 'u-a'
          WHERE thread_id = $1 AND is_active = true AND (org_id = $2 OR recipient_org_id = $2)`, [root.id, ORG_A]);
      expect(r.affectedRows).toBe(2);
      const alive = await q.query('SELECT id FROM messages WHERE id = ANY($1) AND is_active', [[replyFromA.id, replyFromB.id]]);
      expect(alive.rows).toHaveLength(0);
    });
  });

  it('deleteThread batch: the root owner stamps and later clears delete_batch_id on the other side’s replies', async () => {
    const root = await message(ORG_A, ORG_B);
    const replyFromB = await message(ORG_B, ORG_A, { thread_id: root.id });
    const batch = randomUUID();
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const del = await q.query(
        `UPDATE messages SET is_active = false, deleted_at = now(), deleted_by = 'u-a', delete_batch_id = $3
          WHERE thread_id = $1 AND is_active = true AND (org_id = $2 OR recipient_org_id = $2)`, [root.id, ORG_A, batch]);
      expect(del.affectedRows).toBe(1);
      const restore = await q.query(
        `UPDATE messages SET is_active = true, deleted_at = NULL, deleted_by = NULL, purge_after = NULL, delete_batch_id = NULL
          WHERE thread_id = $1 AND delete_batch_id = $2 RETURNING id`, [root.id, batch]);
      expect(restore.rows.map((r) => (r as { id: string }).id)).toEqual([replyFromB.id]);
    });
  });

  it('a participant cannot soft-delete the other side’s messages in a thread it does not own', async () => {
    const root = await message(ORG_A, ORG_B);
    const replyFromA = await message(ORG_A, ORG_B, { thread_id: root.id });
    await expectRlsError(asTenant(db, { orgId: ORG_B }, (q) =>
      q.query('UPDATE messages SET is_active = false, deleted_at = now() WHERE id = $1', [replyFromA.id])));
  });

  it('the sender still edits its own message', async () => {
    const m = await message(ORG_A, ORG_B);
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      expect((await q.query("UPDATE messages SET content = 'edited' WHERE id = $1", [m.id])).affectedRows).toBe(1);
    });
  });
});

describe('message_attachments — follow the message; writes are the uploader’s', () => {
  it('the recipient reads an attachment on a message it received, but cannot delete it', async () => {
    const m = await seed('messages', ORG_A, { recipient_org_id: ORG_B });
    const att = await seed('message_attachments', ORG_A, { message_id: m.id });
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      expect((await q.query('SELECT id FROM message_attachments WHERE id = $1', [att.id])).rows).toHaveLength(1);
      expect((await q.query('DELETE FROM message_attachments WHERE id = $1', [att.id])).affectedRows).toBe(0);
    });
    await asTenant(db, { orgId: 'org-c' }, async (q) => {
      expect((await q.query('SELECT id FROM message_attachments WHERE id = $1', [att.id])).rows).toHaveLength(0);
    });
  });
});

describe('dashboard_panels — scoped through the dashboard', () => {
  it('system panels are readable but not deletable; other orgs’ panels are invisible', async () => {
    const sysPanel = await seed('dashboard_panels', SYSTEM_ORG);
    const bPanel = await seed('dashboard_panels', ORG_B);
    const aPanel = await seed('dashboard_panels', ORG_A);
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const ids = (await q.query<{ id: string }>('SELECT id FROM dashboard_panels')).rows.map((r) => r.id);
      expect(ids).toContain(sysPanel.id);
      expect(ids).toContain(aPanel.id);
      expect(ids).not.toContain(bPanel.id);
      expect((await q.query('DELETE FROM dashboard_panels WHERE id = $1', [sysPanel.id])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM dashboard_panels WHERE id = $1', [aPanel.id])).affectedRows).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------
// Managed toolchain releases.
// ---------------------------------------------------------------------------

const SYSTEM_ONLY_TOOLCHAIN_TABLES = [
  'toolchain_release', 'toolchain_platform_default', 'toolchain_default_history', 'toolchain_rollout',
] as const;

/** Seed one release + platform default + history + a canary row naming ORG_A (as superuser). */
async function seedToolchain(version: string): Promise<void> {
  await db.query("INSERT INTO toolchain_release (release_version, created_by) VALUES ($1, 'u-sys')", [version]);
  await db.query(
    `INSERT INTO toolchain_platform_default (release_version, set_by) VALUES ($1, 'u-sys')
     ON CONFLICT (singleton) DO UPDATE SET release_version = EXCLUDED.release_version`, [version]);
  await db.query("INSERT INTO toolchain_default_history (release_version, set_by, kind) VALUES ($1, 'u-sys', 'initial')", [version]);
  await db.query(
    `INSERT INTO toolchain_rollout (org_id, release_version, added_by) VALUES ($1, $2, 'u-sys')
     ON CONFLICT (org_id) DO UPDATE SET release_version = EXCLUDED.release_version`, [ORG_A, version]);
}

describe('toolchain_* — system org only', () => {
  beforeAll(async () => { await seedToolchain('1.0.0'); });

  it('every toolchain table is RLS-enabled and FORCEd', async () => {
    const r = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      'SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY 1',
      [[...SYSTEM_ONLY_TOOLCHAIN_TABLES, 'org_toolchain_default', 'org_toolchain_default_history']]);
    expect(r.rows).toHaveLength(6);
    expect(r.rows.filter((x) => !x.relrowsecurity || !x.relforcerowsecurity)).toEqual([]);
  });

  it('a customer org reads no row of any toolchain_* table — not even the canary row naming it', async () => {
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      for (const t of SYSTEM_ONLY_TOOLCHAIN_TABLES) {
        expect({ t, n: (await q.query(`SELECT 1 FROM ${t}`)).rows.length }).toEqual({ t, n: 0 });
      }
    });
  });

  it('a customer org can neither insert, update nor delete toolchain_* rows', async () => {
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO toolchain_release (release_version, created_by) VALUES ('9.9.9', 'u-a')")));
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO toolchain_rollout (org_id, release_version, added_by) VALUES ($1, '1.0.0', 'u-a')", [ORG_B])));
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO toolchain_default_history (release_version, set_by, kind) VALUES ('1.0.0', 'u-a', 'set')")));
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      expect((await q.query("UPDATE toolchain_platform_default SET set_by = 'u-a'")).affectedRows).toBe(0);
      expect((await q.query("UPDATE toolchain_rollout SET added_by = 'u-a' WHERE org_id = $1", [ORG_A])).affectedRows).toBe(0);
      for (const t of SYSTEM_ONLY_TOOLCHAIN_TABLES) {
        expect({ t, n: (await q.query(`DELETE FROM ${t}`)).affectedRows }).toEqual({ t, n: 0 });
      }
    });
  });

  it('no tenant context sees nothing', async () => {
    await asTenant(db, {}, async (q) => {
      for (const t of SYSTEM_ONLY_TOOLCHAIN_TABLES) {
        expect({ t, n: (await q.query(`SELECT 1 FROM ${t}`)).rows.length }).toEqual({ t, n: 0 });
      }
    });
  });

  it('the system org (without the superadmin flag) and a sysadmin read and write them', async () => {
    for (const scope of [{ orgId: SYSTEM_ORG }, { orgId: ORG_A, isSysadmin: true }]) {
      await asTenant(db, scope, async (q) => {
        for (const t of SYSTEM_ONLY_TOOLCHAIN_TABLES) {
          expect({ t, n: (await q.query(`SELECT 1 FROM ${t}`)).rows.length > 0 }).toEqual({ t, n: true });
        }
        await q.query("INSERT INTO toolchain_release (release_version, created_by) VALUES ('1.1.0', 'u-sys')");
        await q.query("INSERT INTO toolchain_default_history (release_version, previous_release_version, set_by, kind) VALUES ('1.1.0', '1.0.0', 'u-sys', 'set')");
        expect((await q.query("UPDATE toolchain_platform_default SET release_version = '1.1.0'")).affectedRows).toBe(1);
        expect((await q.query("UPDATE toolchain_rollout SET release_version = '1.1.0' WHERE org_id = $1", [ORG_A])).affectedRows).toBe(1);
      });
    }
  });

  it('the platform default is a singleton and must name an existing release', async () => {
    await expect(db.query("INSERT INTO toolchain_platform_default (release_version, set_by) VALUES ('1.0.0', 'u-sys')"))
      .rejects.toThrow(/duplicate key|unique/i);
    await expect(db.query("INSERT INTO toolchain_platform_default (singleton, release_version, set_by) VALUES (false, '1.0.0', 'u-sys')"))
      .rejects.toThrow(/check constraint/i);
    await expect(db.query("UPDATE toolchain_platform_default SET release_version = '7.7.7'"))
      .rejects.toThrow(/foreign key/i);
  });

  it('a release referenced by the default, a canary or an org default cannot be deleted', async () => {
    await expect(db.query("DELETE FROM toolchain_release WHERE release_version = '1.0.0'")).rejects.toThrow(/foreign key/i);
  });

  it('release versions are plain X.Y.Z and history kinds are an enum', async () => {
    await expect(db.query("INSERT INTO toolchain_release (release_version, created_by) VALUES ('1.0.0-dev.1', 'u-sys')"))
      .rejects.toThrow(/check constraint/i);
    await expect(db.query("INSERT INTO toolchain_default_history (release_version, set_by, kind) VALUES ('1.0.0', 'u-sys', 'promote')"))
      .rejects.toThrow(/check constraint/i);
  });
});

describe('org_toolchain_default (+ history) — own org; system org reads all', () => {
  beforeAll(async () => {
    await db.query("INSERT INTO toolchain_release (release_version, created_by) VALUES ('2.0.0', 'u-sys') ON CONFLICT DO NOTHING");
    for (const org of [ORG_A, ORG_B, SYSTEM_ORG]) {
      await db.query(
        "INSERT INTO org_toolchain_default (org_id, release_version, set_by) VALUES ($1, '2.0.0', 'u') ON CONFLICT (org_id) DO NOTHING", [org]);
      await db.query("INSERT INTO org_toolchain_default_history (org_id, release_version, set_by) VALUES ($1, '2.0.0', 'u')", [org]);
    }
  });

  it('an org reads only its own override and history — no system-row carve-out', async () => {
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      for (const t of ['org_toolchain_default', 'org_toolchain_default_history']) {
        const orgs = [...new Set((await q.query<{ org_id: string }>(`SELECT org_id FROM ${t}`)).rows.map((r) => r.org_id))];
        expect({ t, orgs }).toEqual({ t, orgs: [ORG_A] });
      }
    });
  });

  it('an org writes only its own override', async () => {
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      expect((await q.query("UPDATE org_toolchain_default SET reason = 'x' WHERE org_id = $1", [ORG_A])).affectedRows).toBe(1);
      expect((await q.query("UPDATE org_toolchain_default SET reason = 'x' WHERE org_id = $1", [ORG_B])).affectedRows).toBe(0);
      expect((await q.query("UPDATE org_toolchain_default SET reason = 'x' WHERE org_id = $1", [SYSTEM_ORG])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM org_toolchain_default WHERE org_id = $1', [ORG_B])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM org_toolchain_default WHERE org_id = $1', [ORG_A])).affectedRows).toBe(1);
      await q.query("INSERT INTO org_toolchain_default (org_id, release_version, set_by) VALUES ($1, '2.0.0', 'u-a')", [ORG_A]);
    });
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO org_toolchain_default (org_id, release_version, set_by) VALUES ('org-c', '2.0.0', 'u-a')")));
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query('UPDATE org_toolchain_default SET org_id = $2 WHERE org_id = $1', [ORG_A, 'org-c'])));
  });

  it('an org appends to its own history but can never rewrite or delete it, nor write another org’s', async () => {
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      await q.query('INSERT INTO org_toolchain_default_history (org_id, release_version, set_by) VALUES ($1, NULL, $2)', [ORG_A, 'u-a']);
      expect((await q.query("UPDATE org_toolchain_default_history SET reason = 'x' WHERE org_id = $1", [ORG_A])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM org_toolchain_default_history WHERE org_id = $1', [ORG_A])).affectedRows).toBe(0);
    });
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO org_toolchain_default_history (org_id, release_version, set_by) VALUES ($1, '2.0.0', 'u-a')", [ORG_B])));
  });

  it('the system org reads every org’s override and history, but writes only its own', async () => {
    await asTenant(db, { orgId: SYSTEM_ORG }, async (q) => {
      for (const t of ['org_toolchain_default', 'org_toolchain_default_history']) {
        const orgs = new Set((await q.query<{ org_id: string }>(`SELECT org_id FROM ${t}`)).rows.map((r) => r.org_id));
        expect({ t, all: [ORG_A, ORG_B, SYSTEM_ORG].every((o) => orgs.has(o)) }).toEqual({ t, all: true });
      }
      expect((await q.query("UPDATE org_toolchain_default SET reason = 'x' WHERE org_id = $1", [ORG_B])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM org_toolchain_default WHERE org_id = $1', [ORG_B])).affectedRows).toBe(0);
    });
  });

  it('a sysadmin (the resolver’s elevated read, the org-purge cascade) reaches every row', async () => {
    await asTenant(db, { isSysadmin: true }, async (q) => {
      expect((await q.query('SELECT 1 FROM org_toolchain_default WHERE org_id = ANY($1)', [[ORG_A, ORG_B]])).rows).toHaveLength(2);
      expect((await q.query('DELETE FROM org_toolchain_default_history WHERE org_id = $1', [ORG_B])).affectedRows).toBeGreaterThan(0);
    });
  });

  it('no tenant context sees nothing', async () => {
    await asTenant(db, {}, async (q) => {
      expect((await q.query('SELECT 1 FROM org_toolchain_default')).rows).toEqual([]);
      expect((await q.query('SELECT 1 FROM org_toolchain_default_history')).rows).toEqual([]);
    });
  });
});

describe('dora_deployments — the deploy key is per org', () => {
  // The upsert `upsertDeployments` issues. Under forced RLS another org's row
  // is invisible, so a key without org_id let it collide with this org's
  // upsert and fail the statement instead of landing a separate deploy.
  const upsert = `INSERT INTO dora_deployments (org_id, execution_id, environment, deployed_at, succeeded)
    VALUES ($1, $2, 'production', now(), $3)
    ON CONFLICT (org_id, execution_id, environment) DO UPDATE SET succeeded = excluded.succeeded`;

  it('two orgs record the same execution id + environment without colliding', async () => {
    const executionId = `exec-${randomUUID()}`;
    await seed('dora_deployments', ORG_B, { execution_id: executionId, environment: 'production' });
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      await q.query(upsert, [ORG_A, executionId, true]);
      // A redelivery of the same deploy upserts in place rather than adding a row.
      await q.query(upsert, [ORG_A, executionId, false]);
      const own = (await q.query<{ succeeded: boolean }>(
        'SELECT succeeded FROM dora_deployments WHERE execution_id = $1', [executionId])).rows;
      expect(own).toEqual([{ succeeded: false }]);
    });
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      const theirs = (await q.query<{ org_id: string }>(
        'SELECT org_id FROM dora_deployments WHERE execution_id = $1', [executionId])).rows;
      expect(theirs).toEqual([{ org_id: ORG_B }]);
    });
  });
});

// ---------------------------------------------------------------------------

describe('pipeline runner tables — own org only (no system-org read carve-out)', () => {
  // A runner row carries its org's Function URL (a secret): unlike the generic
  // tables, the SYSTEM org's rows must not be readable by every tenant.
  it('pipeline_runners: own row visible; other org AND system org invisible and unwritable', async () => {
    const insert = (org: string) => db.query<{ id: string }>(
      "INSERT INTO pipeline_runners (org_id, label, function_url) VALUES ($1, 'r', 'https://abc.lambda-url.us-east-1.on.aws/') RETURNING id", [org]);
    const a = (await insert(ORG_A)).rows[0]!.id;
    const b = (await insert(ORG_B)).rows[0]!.id;
    const sys = (await insert(SYSTEM_ORG)).rows[0]!.id;
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const seen = (await q.query<{ id: string }>('SELECT id FROM pipeline_runners WHERE id = ANY($1)', [[a, b, sys]])).rows.map((r) => r.id);
      expect(seen).toEqual([a]);
      expect((await q.query('UPDATE pipeline_runners SET label = label WHERE id = ANY($1)', [[b, sys]])).affectedRows).toBe(0);
      expect((await q.query('DELETE FROM pipeline_runners WHERE id = ANY($1)', [[b, sys]])).affectedRows).toBe(0);
    });
    await expectRlsError(asTenant(db, { orgId: ORG_A }, (q) =>
      q.query("INSERT INTO pipeline_runners (org_id, label, function_url) VALUES ($1, 'x', 'https://x.lambda-url.us-east-1.on.aws/')", [ORG_B])));
    await asTenant(db, { orgId: ORG_A, isSysadmin: true }, async (q) => {
      expect((await q.query('SELECT id FROM pipeline_runners WHERE id = ANY($1)', [[a, b, sys]])).rows).toHaveLength(3);
    });
  });

  it('pipeline_run_requests: own org only, and the status/action vocabulary is enforced', async () => {
    const insert = (org: string) => db.query<{ id: string }>(
      "INSERT INTO pipeline_run_requests (org_id, pipeline_id, action, requested_by, expires_at) VALUES ($1, $2, 'start', 'u1', now() + interval '10 minutes') RETURNING id",
      [org, randomUUID()]);
    const a = (await insert(ORG_A)).rows[0]!.id;
    const sys = (await insert(SYSTEM_ORG)).rows[0]!.id;
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const seen = (await q.query<{ id: string }>('SELECT id FROM pipeline_run_requests WHERE id = ANY($1)', [[a, sys]])).rows.map((r) => r.id);
      expect(seen).toEqual([a]);
    });
    await expect(db.query("UPDATE pipeline_run_requests SET status = 'bogus' WHERE id = $1", [a])).rejects.toThrow(/check/i);
    await expect(db.query("INSERT INTO pipeline_run_requests (org_id, pipeline_id, action, requested_by, expires_at) VALUES ('o', $1, 'ping', 'u', now())", [randomUUID()])).rejects.toThrow(/check/i);
    await expect(db.query("UPDATE pipeline_run_requests SET status = 'claimed' WHERE id = $1", [a])).rejects.toThrow(/check/i);
    // A pending runner has no URL yet; the status vocabulary is closed.
    await expect(db.query("INSERT INTO pipeline_runners (org_id, label) VALUES ('o', 'x') RETURNING status")).resolves.toMatchObject({ rows: [{ status: 'pending' }] });
    await expect(db.query("INSERT INTO pipeline_runners (org_id, label, status) VALUES ('o', 'x', 'paused')")).rejects.toThrow(/check/i);
    await expect(db.query("INSERT INTO pipeline_runners (org_id, label, function_url, health) VALUES ('o', 'x', 'https://x', 'offline')")).rejects.toThrow(/check/i);
  });

  it('deploys: the new action/status vocabulary, one ACTIVE deploy per pipeline, and pipeline_runner_deploys own org only', async () => {
    const pipe = randomUUID();
    const req = (org: string, status: string, action = 'deploy') => db.query<{ id: string }>(
      "INSERT INTO pipeline_run_requests (org_id, pipeline_id, action, requested_by, expires_at, status) VALUES ($1, $2, $3, 'u1', now() + interval '10 minutes', $4) RETURNING id",
      [org, pipe, action, status]);
    const first = (await req(ORG_A, 'queued')).rows[0]!.id;
    // A second ACTIVE deploy of the same pipeline is refused, whatever active status either holds.
    for (const status of ['queued', 'delivering', 'deploying']) await expect(req(ORG_A, status)).rejects.toThrow(/unique|duplicate/i);
    await db.query("UPDATE pipeline_run_requests SET status = 'deploying' WHERE id = $1", [first]);
    await expect(req(ORG_A, 'queued')).rejects.toThrow(/unique|duplicate/i);
    // Finished deploys do not hold the slot; an undeploy is not a deploy.
    for (const status of ['deployed', 'failed', 'expired', 'cancelled']) await expect(req(ORG_A, status)).resolves.toBeTruthy();
    await expect(req(ORG_A, 'undeploying', 'undeploy')).resolves.toBeTruthy();
    await expect(req(ORG_A, 'undeployed', 'undeploy')).resolves.toBeTruthy();
    // Runner columns default to nothing.
    await expect(db.query("INSERT INTO pipeline_runners (org_id, label) VALUES ('o', 'defaults') RETURNING capabilities, pipeline_prefixes, share_deploys_with_teams"))
      .resolves.toMatchObject({ rows: [{ capabilities: [], pipeline_prefixes: [], share_deploys_with_teams: false }] });

    const deploy = (org: string, requestId: string) => db.query(
      'INSERT INTO pipeline_runner_deploys (request_id, org_id, pipeline_id, region, pipeline_name, stack_name, image_digest, toolchain_release, grant_expires_at) '
      + "VALUES ($1, $2, $3, 'us-east-1', 'p', 's', 'sha256:x', '1.0.0', now() + interval '45 minutes')", [requestId, org, pipe]);
    await deploy(ORG_A, first);
    const sysReq = (await db.query<{ id: string }>(
      "INSERT INTO pipeline_run_requests (org_id, pipeline_id, action, requested_by, expires_at, status) VALUES ($1, $2, 'deploy', 'u1', now(), 'failed') RETURNING id",
      [SYSTEM_ORG, pipe])).rows[0]!.id;
    await deploy(SYSTEM_ORG, sysReq);
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      const seen = (await q.query<{ request_id: string }>('SELECT request_id FROM pipeline_runner_deploys WHERE request_id = ANY($1)', [[first, sysReq]])).rows.map((r) => r.request_id);
      expect(seen).toEqual([first]);
      expect((await q.query("UPDATE pipeline_runner_deploys SET stage = 'starting' WHERE request_id = $1", [sysReq])).affectedRows).toBe(0);
    });
    await expect(db.query("UPDATE pipeline_runner_deploys SET stage = 'bogus' WHERE request_id = $1", [first])).rejects.toThrow(/check/i);
    // The deploy row goes with its request.
    await db.query('DELETE FROM pipeline_run_requests WHERE id = $1', [first]);
    expect((await db.query('SELECT 1 FROM pipeline_runner_deploys WHERE request_id = $1', [first])).rows).toHaveLength(0);
  });

  it('pipeline_registry carries the nullable runner link', async () => {
    const r = await db.query<{ is_nullable: string; data_type: string }>(
      "SELECT is_nullable, data_type FROM information_schema.columns WHERE table_name = 'pipeline_registry' AND column_name = 'runner_id'");
    expect(r.rows[0]).toEqual({ is_nullable: 'YES', data_type: 'uuid' });
  });
});
