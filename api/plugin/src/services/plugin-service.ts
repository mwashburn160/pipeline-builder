// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AsyncLocalStorage } from 'node:async_hooks';

import {
  SYSTEM_ACTOR_ID, checkWriteAccess, ConcurrencyConflictError, ConflictError, ErrorCode, ForbiddenError, NotFoundError, ValidationError, VISIBILITY_WRITE_REFUSAL, entityEvents, createCacheService, createLogger, errorMessage,
  isManagedToolchainPlugin,
  MANAGED_TOOLCHAIN,
  toComplianceAttributes, versionScanFacts, type VulnSeverity,
  type MetadataSources,
  type VisibilityWriteRefusal,
  type WriteAccess,
} from '@pipeline-builder/api-core';
import { deployJobProtocolFromMetadata } from '@pipeline-builder/api-core/pipeline-runners';
import { CoreConstants, ComputeType, PluginType, pluginImageRepository } from '@pipeline-builder/pipeline-core';
import {
  CrudService, buildPluginConditions, distinctPipelines, executeRows, findVersionReferences, parseSemver, pluginResolutionOrderBy,
  refreshLatestForPlugin, runWithTenantContext, satisfiesVersionSpec, schema, semverOrderBy, versionReferencedPredicate, viewerCacheSegment, withTenantTx,
  withViewerContext, type PluginFilter, type UpdateOptions,
} from '@pipeline-builder/pipeline-data';
import { and, eq, inArray, isNotNull, isNull, ne, sql, SQL } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';
import type { PgTable } from 'drizzle-orm/pg-core';

import { installingOrgs } from './ecosystem/install-notify.js';
import { listingsWithPublishers, versions as ecosystemVersions } from './ecosystem/store.js';
import { autoRemovalProtectedSql, autoRemovalReasonSql, recordAutoRemovalSkip, type AutoRemovalProtection } from '../helpers/auto-removal.js';
import { DEFAULT_PLUGIN_VERSION, shouldBecomeDefault } from '../helpers/default-version.js';
import { assertManagedUploadAllowed, assertNotManaged, isYankedVersion } from '../helpers/managed-toolchain.js';
import { pipelinePluginRefs } from '../helpers/pipeline-plugin-refs.js';
import { PLUGIN_SERVER_ONLY_FIELDS } from '../helpers/plugin-helpers.js';

const logger = createLogger('plugin-service');

/** Set while the AUTOMATIC soft-delete sweep runs: its purges honour the auto-removal protection. */
const autoSweep = new AsyncLocalStorage<true>();

/** The user whose explicit purge is running — carried into the teardown's image-discard audit (none for the sweep). */
const purgeActor = new AsyncLocalStorage<string>();

/**
 * Run an owner's purge as `userId`, so the image each purged version discards
 * (and a retry of a failed discard) is audited with who removed it.
 */
export function withPurgeActor<T>(userId: string | undefined, fn: () => Promise<T>): Promise<T> {
  return userId ? purgeActor.run(userId, fn) : fn();
}

/** Server-side cache for plugin reads. */
const pluginCache = createCacheService('plugin:', CoreConstants.CACHE_TTL_ENTITY_SECONDS);

type TenantTx = Parameters<Parameters<typeof withTenantTx>[0]>[0];

export type Plugin = typeof schema.plugin.$inferSelect;
export type PluginInsert = typeof schema.plugin.$inferInsert;
export type PluginUpdate = Partial<Omit<Plugin, 'id' | 'createdAt' | 'createdBy'>>;

/** The version fields {@link PluginService.findOrgsUsingVersion} reads. */
export interface VersionUsageRef {
  /** The row's id: its listing versions (published from it) reach their installers. */
  id?: string;
  orgId: string;
  name: string;
  version: string;
  isDefault: boolean;
  visibility: string | null;
  buildType?: string | null;
}

/**
 * Refuse to let a deploy's ON CONFLICT branch overwrite a plugin version the
 * caller could not modify through PUT/DELETE, or resurrect a tombstone without
 * restore's step-up.
 *
 * The RULE is api-core's `checkWriteAccess` — the same one
 * `requireVisibilityWriteAccess` applies on PUT/DELETE, so this JOB-path gate
 * (a BullMQ worker deploying long after the request is gone) can never drift
 * from the request-path gate. This function adds only what is plugin's own: the
 * tombstone check (which precedes the gate, so not even a system admin
 * resurrects one implicitly) and the per-verdict message.
 */
export function assertMayOverwritePlugin(
  existing: { visibility: string | null; createdBy: string | null; deletedAt: Date | null },
  userId: string,
  access: WriteAccess,
  /** `version`: the row being overwritten. `default`: the live default a deploy would demote. */
  target: 'version' | 'default' = 'version',
): void {
  if (existing.deletedAt) {
    throw new ConflictError(
      'A deleted plugin with this name and version exists. Restore it or purge it before uploading it again.',
    );
  }
  // KEYED, and tested for `!== 'ok'` — see the twin in pipeline-service. The
  // switch this replaces fell out of the block on `case 'ok':`, so a refusal
  // verdict added to the union would have read as permission on an UPLOAD path.
  const verdict = checkWriteAccess(existing, userId, access);
  if (verdict !== 'ok') throw OVERWRITE_REFUSAL[verdict](target);
}

/**
 * What each refusal means for a plugin upload that found an existing row.
 *
 * Takes the `target` because plugin has two collisions to describe and they are
 * not the same event: overwriting the row you named, versus demoting the live
 * default a deploy would replace. `needs-publish` ignores it and reuses
 * api-core's shared sentence.
 */
const OVERWRITE_REFUSAL: Readonly<
  Record<VisibilityWriteRefusal, (target: 'version' | 'default') => Error>
> = {
  'needs-publish': () => new ForbiddenError(VISIBILITY_WRITE_REFUSAL['needs-publish']),
  'not-author': (target) => new ConflictError(target === 'default'
    ? 'The current default version of this plugin belongs to another author.'
    : 'A plugin with this name and version already exists and belongs to another author.'),
};

/**
 * A managed toolchain release is immutable: an upload of an existing
 * (name, version) — live, yanked or a tombstone — is refused rather than
 * overwritten in place. The
 * loader counts a 409 as "already loaded".
 */
/** A yanked version never becomes the default (it stops resolving for the default by definition). */
function yankedNotDefault(name: string): ConflictError {
  return new ConflictError(`This version of ${name} is yanked and cannot be the default. Unyank it first.`);
}

function managedVersionImmutable(name: string, version: string): ConflictError {
  return new ConflictError(
    `${name}@${version} is a managed toolchain release and is immutable; build a new release version instead.`,
    ErrorCode.PLUGIN_VERSION_IMMUTABLE,
    { name, version },
  );
}

/**
 * Serialize every default-changing write to one (org, name) — deploys,
 * promotions, next-default promotion — on a transaction-scoped advisory lock,
 * so none of them can leave two defaults (even when no row exists yet to lock).
 */
async function lockPluginName(tx: TenantTx, orgId: string, name: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${orgId} || ':' || ${name}))`);
}

/**
 * The `metadata_sources` value that MERGES `patch` into each row's own
 * provenance (`coalesce(…, '{}') || patch`), for a multi-row UPDATE where one
 * shared value would overwrite every row's other recorded fields.
 */
export function mergedMetadataSources(patch: MetadataSources): MetadataSources {
  return sql`coalesce(${schema.plugin.metadataSources}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` as unknown as MetadataSources;
}

/** Plugin CRUD service with multi-tenant access control. */
/** {@link PluginService.update} options: the base optimistic-concurrency options
 *  plus the caller's write authority (needed to demote the current default). */
export interface PluginUpdateOptions extends UpdateOptions {
  access?: WriteAccess;
}

/** Parse an `expectedUpdatedAt` option (as CrudService.update does): invalid → 400. */
function expectedTimestamp(value: Date | string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new ValidationError('expectedUpdatedAt must be a valid timestamp');
  return d;
}

export class PluginService extends CrudService<
  Plugin,
  PluginFilter,
  PluginInsert,
  PluginUpdate
> {
  protected get schema(): PgTable {
    return schema.plugin as PgTable;
  }

  protected buildConditions(filter: Partial<PluginFilter>, orgId?: string, parentOrgId?: string): SQL[] {
    // Stamp the caller so the `private` rung matches the author's own rows (see
    // pipeline-data viewer-context). Without it the author can't see their own
    // private plugin.
    return buildPluginConditions(withViewerContext(filter), orgId, parentOrgId);
  }

  protected getSortColumn(sortBy: string): AnyColumn | null {
    const sortableColumns: Record<string, AnyColumn> = {
      id: schema.plugin.id,
      name: schema.plugin.name,
      version: schema.plugin.version,
      createdAt: schema.plugin.createdAt,
      updatedAt: schema.plugin.updatedAt,
      isActive: schema.plugin.isActive,
      isDefault: schema.plugin.isDefault,
    };

    // Own keys only: `sortBy` is client input, and a plain lookup walks the
    // prototype (`?sortBy=constructor` returned a function, not a column).
    return Object.hasOwn(sortableColumns, sortBy) ? sortableColumns[sortBy] : null;
  }

  protected getProjectColumn(): AnyColumn | null {
    return null; // Plugins are org-scoped, not project-scoped
  }

  /**
   * "Take one" ranking for lookups (`/plugins/lookup`, `/plugins/find`): the
   * shared resolution order — own org, then parent org, then the system
   * catalog; the default version; the HIGHEST semver — identical to the
   * pipeline service's contract check (`pluginResolutionOrderBy`).
   */
  protected findFirstOrderBy(_filter: Partial<PluginFilter>, orgId?: string, parentOrgId?: string): SQL[] {
    return pluginResolutionOrderBy(orgId, parentOrgId);
  }

  protected getOrgColumn(): AnyColumn {
    return schema.plugin.orgId;
  }

  protected get conflictTarget(): AnyColumn[] {
    return [schema.plugin.name, schema.plugin.version, schema.plugin.orgId];
  }

  // -- Cached reads -----------------------------------------------------------

  /** findById with server-side cache (keyed by orgId[:p:parentOrgId]:v:viewer:id).
   *  The parent segment keeps a team's parent-widened read from colliding with the
   *  own-org-only read under the same orgId. */
  async findById(id: string, orgId?: string, parentOrgId?: string): Promise<Plugin | null> {
    // The VIEWER is part of the key because it is part of the answer: the read
    // predicate is `org_id = O AND (visibility <> 'private' OR created_by = V)`,
    // so two members of one org legitimately see different rows for one id.
    // Keyed on org alone, an author's private draft was served from cache to the
    // rest of the org. See `viewerCacheSegment`.
    const cacheKey = `${orgId || 'anon'}${parentOrgId ? `:p:${parentOrgId}` : ''}:v:${viewerCacheSegment()}:id:${id}`;
    return pluginCache.getOrSet(cacheKey, () => super.findById(id, orgId, parentOrgId));
  }

  /**
   * Batched, EXACT-id sibling of {@link findById} for bulk routes: the rows among
   * `ids` visible to `orgId` (own org + public; soft-deleted excluded). Uncached.
   * `inArray` (not the prefix-matching id filter) so a bulk visibility check sees
   * precisely the rows named.
   */
  async findByIds(ids: string[], orgId?: string, parentOrgId?: string): Promise<Plugin[]> {
    if (ids.length === 0) return [];
    const conditions = this.buildConditions({} as Partial<PluginFilter>, orgId, parentOrgId);
    return withTenantTx(async (tx) => tx
      .select()
      .from(schema.plugin)
      .where(and(inArray(schema.plugin.id, ids), ...conditions))
      .then((rows) => rows as unknown as Plugin[]));
  }

  // -- Lifecycle hooks — emit events + invalidate cache ---------------------

  private async invalidateAndEmit(eventType: 'created' | 'updated' | 'deleted', id: string, entity: Plugin, userId: string): Promise<void> {
    try {
      await pluginCache.invalidatePattern(`${entity.orgId}:*`);
      // Cross-org sweep, UNCONDITIONAL. A plugin is cached under every viewing
      // org's key whenever it is visible to them — system-org content (shown to
      // every tenant) and any `public` row alike — while a mutation only ever
      // runs under the owner's tenant. Gating on `orgId === SYSTEM_ORG_ID`
      // covered the first case and missed the second, so a public plugin owned
      // by an ordinary org went stale in every OTHER org until its TTL, and a
      // demotion left the pre-demotion copy readable there. Owner org and
      // visibility both drop out of the rule this way.
      await pluginCache.invalidatePattern(`*:id:${entity.id}`);
    } catch (err) {
      logger.debug(`Cache invalidation failed after plugin ${eventType}`, { orgId: entity.orgId, error: errorMessage(err) });
    }
    // Project to compliance-safe attributes: the plugin row's `env`/`buildArgs`
    // maps hold secret VALUES that must never land in Redis / travel to the
    // compliance service. See toComplianceAttributes — keys are preserved for
    // rule evaluation, values are redacted.
    // A kept source's object key and checksum never leave this service either
    // (helpers/plugin-helpers.ts PLUGIN_SERVER_ONLY_FIELDS).
    const attributes = { ...(toComplianceAttributes(entity) as Record<string, unknown>) };
    for (const field of PLUGIN_SERVER_ONLY_FIELDS) delete attributes[field];
    entityEvents.emit({ eventType, target: 'plugin', entityId: id, orgId: entity.orgId, userId, timestamp: new Date(), attributes });
  }

  protected async onAfterCreate(entity: Plugin, userId: string): Promise<void> {
    await this.invalidateAndEmit('created', entity.id, entity, userId);
  }

  protected async onAfterUpdate(id: string, entity: Plugin, userId: string): Promise<void> {
    await this.invalidateAndEmit('updated', id, entity, userId);
  }

  protected async onAfterDelete(id: string, entity: Plugin, userId: string): Promise<void> {
    await this.invalidateAndEmit('deleted', id, entity, userId);
  }

  /** A restored plugin re-enters the live catalog, so it must be re-evaluated for
   *  compliance and its caches invalidated — symmetric with delete. Emitted as
   *  'updated' (the entity keeps its id/history) so the compliance subscriber
   *  re-checks it rather than treating it as gone. */
  protected async onAfterRestore(id: string, entity: Plugin, userId: string): Promise<void> {
    await this.invalidateAndEmit('updated', id, entity, userId);
  }

  /**
   * A soft-delete keeps the tombstone's `isDefault` (the bulk-delete route reads
   * it off the returned row to promote a replacement), and deleting the default
   * promoted the next version. Restoring that tombstone as-is would leave TWO
   * live defaults, so it comes back demoted whenever another live default
   * exists — decided under the same (org, name) lock every default-changing
   * write takes, in the restore's own transaction. With no live default left it
   * keeps the flag and is the default again. Like unyank, taking the default
   * back from the promoted version is a separate, explicit set-default.
   */
  protected override async restoreExtraSet(id: string, tx: TenantTx): Promise<Record<string, unknown>> {
    // A restore restarts the version's automatic-tidying clock (services/tidy/).
    const tidy = { tidyKeptAt: new Date(), tidyWarnedAt: null, tidyDeactivateAfter: null, tidyDeactivatedAt: null };
    const [tombstone] = await tx
      .select({ orgId: schema.plugin.orgId, name: schema.plugin.name, isDefault: schema.plugin.isDefault })
      .from(schema.plugin)
      .where(eq(schema.plugin.id, String(id).toLowerCase()));
    if (!tombstone?.isDefault) return tidy;
    await lockPluginName(tx, tombstone.orgId, tombstone.name);
    const live = await this.selectLiveDefaults(tx, tombstone.orgId, tombstone.name, id);
    return live.length > 0 ? { ...tidy, isDefault: false } : tidy;
  }

  /**
   * Update a plugin. Promoting it to the default (`isDefault: true`) is not a
   * plain column write: a default is singular per (org, name), so the other
   * versions' default flag is cleared IN THE SAME transaction — serialized on
   * the same (org, name) advisory lock {@link deployVersion} takes, so a
   * concurrent promote/deploy can't leave two defaults. Demoting the current
   * default is a change to that row, so the caller needs write access to it on
   * the visibility ladder (`access`, defaulting to the least privilege).
   *
   * `expectedUpdatedAt` (optimistic concurrency) holds on BOTH paths: on the
   * promote path the target row is locked and its `updated_at` compared before
   * anything is demoted, so a stale token is a 412 that changes nothing.
   */
  async update(
    id: string,
    data: PluginUpdate,
    orgId: string,
    userId: string,
    options: PluginUpdateOptions = {},
  ): Promise<Plugin | null> {
    // `access` rides on the base UpdateOptions so the override stays compatible
    // with CrudService.update (which now carries `expectedUpdatedAt`).
    const { access = { isSystemAdmin: false, canPublish: false }, ...baseOptions } = options;
    if (data.isDefault !== true) return super.update(id, data, orgId, userId, baseOptions);
    const expected = expectedTimestamp(baseOptions.expectedUpdatedAt);

    // Same target predicate as CrudService.update (read access + own-org pin +
    // exact id); `orgId` is never writable.
    const conditions = [
      ...this.buildConditions({ id } as Partial<PluginFilter>, orgId),
      ...(orgId ? [eq(schema.plugin.orgId, orgId)] : []),
      eq(schema.plugin.id, String(id).toLowerCase()),
    ];
    const { orgId: _ignoredOrgId, ...safeData } = data;
    const now = new Date();
    const actor = userId || SYSTEM_ACTOR_ID;
    let demotedIds: string[] = [];

    const updated = await withTenantTx(async (tx) => {
      const [target] = await tx
        .select({
          name: schema.plugin.name,
          orgId: schema.plugin.orgId,
          yankedAt: schema.plugin.yankedAt,
          lifecycle: schema.plugin.lifecycle,
          updatedAt: schema.plugin.updatedAt,
          // Same millisecond-precision compare as CrudService.update (Postgres
          // keeps microseconds; the client's copy, milliseconds).
          ...(expected ? { unchanged: sql<boolean>`date_trunc('milliseconds', ${schema.plugin.updatedAt}) = ${expected.toISOString()}::timestamptz` } : {}),
        })
        .from(schema.plugin)
        .where(and(...conditions));
      if (!target) return null;
      const conflict = (currentUpdatedAt: unknown) => new ConcurrencyConflictError(undefined, {
        expectedUpdatedAt: expected!.toISOString(),
        currentUpdatedAt: new Date(currentUpdatedAt as string).toISOString(),
      });
      // Fail fast on a token that is already stale; the final row write below
      // re-checks it, so a change landing in between still rolls everything back.
      if (expected && !(target as { unchanged?: boolean }).unchanged) throw conflict(target.updatedAt);
      // A yanked version must not resolve as the default; unyank it first.
      if (isYankedVersion(target)) throw yankedNotDefault(target.name);

      await lockPluginName(tx, target.orgId, target.name);

      const currentDefaults = await this.selectLiveDefaults(tx, target.orgId, target.name, id).for('update');
      for (const current of currentDefaults) assertMayOverwritePlugin(current, actor, access, 'default');
      demotedIds = currentDefaults.map((c) => c.id);

      await tx
        .update(schema.plugin)
        .set({ isDefault: false, updatedAt: now, updatedBy: actor })
        .where(and(
          eq(schema.plugin.name, target.name),
          eq(schema.plugin.orgId, target.orgId),
          eq(schema.plugin.isDefault, true),
          ne(schema.plugin.id, String(id).toLowerCase()),
        ));

      const [row] = await tx
        .update(schema.plugin)
        .set({ ...safeData, updatedAt: now, updatedBy: actor })
        .where(and(
          ...conditions,
          ...(expected ? [sql`date_trunc('milliseconds', ${schema.plugin.updatedAt}) = ${expected.toISOString()}::timestamptz`] : []),
        ))
        .returning();
      // A token that went stale after the first read: throwing rolls the
      // siblings' demotion back with it.
      if (!row && expected) throw conflict(target.updatedAt);
      return (row as Plugin | undefined) ?? null;
    });

    if (updated) {
      // The demoted siblings changed too: the hook's org-wide sweep covers the
      // owner org's copies, the per-id sweep the other orgs' copies of them.
      await this.invalidateIds(demotedIds);
      try {
        await this.onAfterUpdate(id, updated, userId);
      } catch (err) {
        logger.warn('Lifecycle hook failed', { error: errorMessage(err) });
      }
    }
    return updated;
  }

  /**
   * Bulk update. Runs the SAME post-update lifecycle as a single-row
   * {@link update} for every row that changed — cache invalidation (so reads
   * don't serve the pre-update row until the TTL lapses) and the `updated`
   * entity event the compliance subscriber re-evaluates. The base
   * `CrudService.updateMany` fires no hooks.
   *
   * `mergeMetadataSources` records field provenance the way a single update
   * does (`catalogEditColumns`): it is MERGED into each row's own
   * `metadata_sources` in the same UPDATE (`coalesce(…) || patch`), never
   * written over it — one shared value would wipe the other fields' recorded
   * provenance on every row.
   */
  async updateMany(
    filter: Partial<PluginFilter>,
    data: PluginUpdate,
    orgId: string,
    userId: string,
    opts: { mergeMetadataSources?: MetadataSources } = {},
  ): Promise<Plugin[]> {
    const patch = opts.mergeMetadataSources;
    const write = patch && Object.keys(patch).length > 0 ? { ...data, metadataSources: mergedMetadataSources(patch) } : data;
    const updated = await super.updateMany(filter, write, orgId, userId);
    for (const row of updated) {
      try {
        await this.onAfterUpdate(row.id, row, userId);
      } catch (err) {
        logger.warn('Lifecycle hook failed', { error: errorMessage(err) });
      }
    }
    return updated;
  }

  /**
   * The `(name, version, org_id)` row a deploy would overwrite, IGNORING the
   * visibility ladder and soft-delete state (the unique index ignores both).
   */
  private selectVersionRow(tx: TenantTx, orgId: string, name: string, version: string) {
    return tx
      .select({
        id: schema.plugin.id,
        visibility: schema.plugin.visibility,
        createdBy: schema.plugin.createdBy,
        deletedAt: schema.plugin.deletedAt,
        frozenAt: schema.plugin.frozenAt,
        isDefault: schema.plugin.isDefault,
        yankedAt: schema.plugin.yankedAt,
        lifecycle: schema.plugin.lifecycle,
      })
      .from(schema.plugin)
      .where(and(eq(schema.plugin.name, name), eq(schema.plugin.version, version), eq(schema.plugin.orgId, orgId)));
  }

  /**
   * Fail-fast pre-check for the upload routes: throws the same typed refusal
   * {@link deployVersion} would, BEFORE quota is spent on an image build that
   * could never be persisted. Unlocked — `deployVersion` re-checks under its
   * lock, which is the authoritative guarantee.
   */
  async assertDeployable(orgId: string, name: string, version: string, userId: string, access: WriteAccess): Promise<void> {
    assertManagedUploadAllowed(orgId, name, version);
    const managed = isManagedToolchainPlugin(name);
    await withTenantTx(async (tx) => {
      const [existing] = await this.selectVersionRow(tx, orgId, name, version);
      if (existing && managed) throw managedVersionImmutable(name, version);
      if (existing) {
        assertMayOverwritePlugin(existing, userId, access);
        await this.assertVersionMutable(tx, existing);
      }
      // A managed upload never takes over a default (it never sets one).
      if (managed) return;
      // A re-upload over a yanked version stays yanked, so never takes over the default.
      if (existing && isYankedVersion(existing)) return;
      const currentDefaults = await this.selectLiveDefaults(tx, orgId, name);
      if (shouldBecomeDefault(version, existing?.isDefault === true, currentDefaults)) {
        for (const current of currentDefaults) assertMayOverwritePlugin(current, userId, access, 'default');
      }
    });
  }

  /**
   * Refuse to change a version that is immutable: FROZEN (a publish
   * request references it — `frozen_at` set) or LISTED (a listing version was
   * published from it). Unrequested private/org versions stay overwritable.
   */
  private async assertVersionMutable(tx: TenantTx, row: { id: string; frozenAt: Date | null }): Promise<void> {
    const reason = await this.immutabilityReason(tx, row);
    if (reason) {
      throw new ConflictError(
        reason === 'listed'
          ? 'This plugin version is published to the ecosystem and is immutable. Upload a new version instead.'
          : 'This plugin version is referenced by a publish request and is immutable. Upload a new version instead.',
        ErrorCode.PLUGIN_VERSION_FROZEN,
      );
    }
  }

  /** Why a version is immutable (`frozen` / `listed`), or null when it isn't. */
  private async immutabilityReason(tx: TenantTx, row: { id: string; frozenAt: Date | null }): Promise<'frozen' | 'listed' | null> {
    if (row.frozenAt) return 'frozen';
    return (await this.isListed(tx, row.id)) ? 'listed' : null;
  }

  /** Whether any listing version was published from this org row. */
  private async isListed(tx: TenantTx, pluginId: string): Promise<boolean> {
    return (await executeRows(tx, sql`SELECT 1 FROM plugin_listing_versions WHERE source_plugin_id = ${pluginId} LIMIT 1`)).length > 0;
  }

  /**
   * Freeze a version: called when a publish request references it.
   * The request pins `digest`; if the stored image digest differs the freeze
   * fails closed (409 PLUGIN_DIGEST_MISMATCH) — what was reviewed must be what
   * is published. Idempotent: an already-frozen version keeps its first
   * `frozen_at`. `digest` is null for a version that produces no image.
   *
   * @throws NotFoundError when the version is not a live row of `orgId`.
   */
  async freezeVersion(orgId: string, pluginId: string, digest: string | null): Promise<Plugin> {
    const frozen = await withTenantTx(async (tx) => {
      const [row] = await tx
        .select({ id: schema.plugin.id, imageDigest: schema.plugin.imageDigest })
        .from(schema.plugin)
        .where(and(eq(schema.plugin.id, pluginId), eq(schema.plugin.orgId, orgId), isNull(schema.plugin.deletedAt)))
        .for('update');
      if (!row) throw new NotFoundError('Plugin not found');
      if ((row.imageDigest ?? null) !== (digest ?? null)) {
        throw new ConflictError(
          'The plugin version\'s image digest does not match the digest the request pinned.',
          ErrorCode.PLUGIN_DIGEST_MISMATCH,
        );
      }
      const [updated] = await tx
        .update(schema.plugin)
        .set({ frozenAt: sql`coalesce(${schema.plugin.frozenAt}, now())` })
        .where(eq(schema.plugin.id, pluginId))
        .returning();
      return updated as Plugin;
    });
    await this.invalidate(frozen);
    return frozen;
  }

  /**
   * Whether `row` may be edited / deleted, and if not why. Used by the update,
   * delete and yank routes. Runs in its own read transaction.
   */
  async versionImmutability(row: { id: string; frozenAt: Date | null }): Promise<'frozen' | 'listed' | null> {
    return withTenantTx((tx) => this.immutabilityReason(tx, row));
  }

  /**
   * Number of the org's pipelines (active or not) whose CONFIG references this version: a step
   * (or the synth step) naming the plugin whose `filter.version` spec it
   * satisfies — or, for the default version, a reference with no version spec
   * (those resolve to the default). Same JSON walk as `GET /plugin-usage`, plus
   * the synth plugin and the version spec.
   */
  async countPipelinesUsing(orgId: string, plugin: { name: string; version: string; isDefault: boolean }): Promise<number> {
    const rows = await withTenantTx(async (tx) => executeRows<{ spec: string | null; cnt: string | number }>(tx, sql`
      SELECT ref->'filter'->>'version' AS spec,
             COUNT(DISTINCT p.id) AS cnt
        FROM pipelines p,
             ${pipelinePluginRefs()}
       WHERE p.deleted_at IS NULL
         AND p.org_id = ${orgId}
         AND ref->>'name' = ${plugin.name}
       GROUP BY ref->'filter'->>'version'
    `));
    let total = 0;
    for (const row of rows) {
      const uses = row.spec == null ? plugin.isDefault : satisfiesVersionSpec(plugin.version, row.spec);
      if (!uses) continue;
      const n = typeof row.cnt === 'number' ? row.cnt : parseInt(String(row.cnt), 10);
      if (Number.isFinite(n)) total += n;
    }
    return total;
  }

  /**
   * Orgs whose pipelines use this version, for the N14 deprecation notice.
   * Runs ACROSS orgs (superadmin tenant context), so its result must only ever
   * address the consuming orgs themselves — never be shown to the owner.
   *
   * Two audiences, unioned:
   *  - the OWNER org's own use: its pipeline definitions naming the plugin
   *    unqualified with a version spec this version satisfies (no spec ⇒ only
   *    the default), and deployed step manifests with the exact name@version
   *    from its own namespace — which also catches teams that deployed a
   *    parent's shared plugin;
   *  - the INSTALLING orgs of every listing version published
   *    FROM this row: active explicit installs whose range reaches the
   *    version, plus — for an Official listing — orgs using it through the
   *    implicit install. A `public` row no longer reaches any other org by
   *    itself; only listings do.
   */
  async findOrgsUsingVersion(plugin: VersionUsageRef): Promise<string[]> {
    const owner = plugin.orgId.toLowerCase();
    const repo = pluginImageRepository(plugin);

    const own = await runWithTenantContext({ isSuperAdmin: true }, async () => {
      const defs = await withTenantTx(async (tx) => executeRows<{ org_id: string; spec: string | null }>(tx, sql`
        SELECT DISTINCT p.org_id, ref->'filter'->>'version' AS spec
          FROM pipelines p,
               ${pipelinePluginRefs()}
         WHERE p.is_active = true
           AND p.deleted_at IS NULL
           AND ref->>'name' = ${plugin.name}
           AND COALESCE(ref->>'publisher', '') = ''
           AND p.org_id = ${owner}
      `));
      const m = schema.pipelineStepManifest;
      const ownNamespace = sql`${m.pluginPublisher} IS NULL AND ${repo ? sql`(${m.imageRepository} = ${repo} OR ${m.orgId} = ${owner})` : sql`${m.orgId} = ${owner}`}`;
      const deployed = await withTenantTx(async (tx) => tx
        .selectDistinct({ orgId: m.orgId })
        .from(m)
        .where(and(eq(m.pluginName, plugin.name), eq(m.pluginVersion, plugin.version), ownNamespace,
          // A soft-deleted pipeline's manifest is no longer a use.
          sql`EXISTS (SELECT 1 FROM pipelines pl WHERE pl.id = ${m.pipelineId} AND pl.deleted_at IS NULL)`)));

      const orgs = new Set<string>();
      for (const row of defs) {
        const uses = row.spec == null ? plugin.isDefault : satisfiesVersionSpec(plugin.version, row.spec);
        if (uses && row.org_id) orgs.add(row.org_id.toLowerCase());
      }
      for (const row of deployed) if (row.orgId) orgs.add(row.orgId.toLowerCase());
      return orgs;
    });

    if (plugin.id) {
      const listed = await ecosystemVersions.bySourcePlugins([plugin.id]);
      const owners = await listingsWithPublishers(listed.map((v) => v.listingId));
      for (const v of listed) {
        const { listing, publisher } = owners.get(v.listingId) ?? { listing: null, publisher: null };
        if (!listing || !publisher) continue;
        for (const o of await installingOrgs(publisher, listing, v.version)) own.add(o.orgId);
      }
    }
    return [...own].sort();
  }

  /**
   * Delete a version (soft), with the safety rules:
   * - FROZEN (a pending publish request references it): never deletable
   *   (409 PLUGIN_VERSION_FROZEN) — the request pins this exact version.
   * - IN USE (any pipeline references it): refused with 409
   *   PLUGIN_VERSION_IN_USE, with or without `force`.
   * - LISTED (a listing version was published from it): refused with 409
   *   PLUGIN_VERSION_IN_USE unless `force` — the route pairs `force` with a
   *   step-up. A listing keeps serving its own `public/*` copy, so deleting the
   *   org's source row doesn't break installs.
   * Deleting the default promotes the next one ({@link promoteNextDefault}).
   * The row's quota snapshot is cleared on the tombstone so the slot is refunded
   * at most once (the route refunds `existing.quotaResetAt`). Returns the deleted
   * row, or null when nothing in the caller's org matched.
   */
  async deleteVersion(existing: Plugin, orgId: string, userId: string, opts: { force: boolean }): Promise<{ deleted: Plugin | null; inUse: number; listed: boolean; promoted: Plugin | null }> {
    // A managed toolchain release is deleted only by the Toolchain console.
    assertNotManaged(existing.name);
    const { frozen, listed, inUse } = await this.deleteBlockers(existing, orgId);
    if (frozen) {
      throw new ConflictError(
        'This plugin version is referenced by a publish request and cannot be deleted.',
        ErrorCode.PLUGIN_VERSION_FROZEN,
      );
    }
    // In use by any pipeline: refused, force or not (assertRemovable throws).
    if (inUse > 0) {
      await this.assertRemovable(existing, 'delete');
      // Referenced only by pipeline CONFIGS that never recorded a resolution.
      throw new ConflictError(
        `${existing.name}@${existing.version} is used by ${inUse} of your organization's pipeline${inUse === 1 ? '' : 's'}; update them to another version first. `
          + 'A version a pipeline references cannot be deleted, with or without force.',
        ErrorCode.PLUGIN_VERSION_IN_USE,
        { reason: 'in_use', pipelineCount: inUse },
      );
    }
    if (listed && !opts.force) {
      throw new ConflictError(
        'This plugin version is published to the ecosystem. Delete with force=true (requires re-authentication) to proceed.',
        ErrorCode.PLUGIN_VERSION_IN_USE,
        { reason: 'listed' },
      );
    }
    const deleted = await this.delete(existing.id, orgId, userId);
    if (deleted && existing.quotaResetAt) await this.clearQuotaSnapshot(existing.id);
    const promoted = deleted && existing.isDefault ? await this.promoteNextDefault(orgId, existing, userId) : null;
    return { deleted, inUse, listed, promoted };
  }

  /**
   * What stands in the way of deleting `row`: a pending publish request
   * (`frozen`, never deletable), a listing published from it (`listed`), and
   * the number of the org's pipelines resolving to it (`inUse`).
   */
  async deleteBlockers(row: Plugin, orgId: string): Promise<{ frozen: boolean; listed: boolean; inUse: number }> {
    const reason = await this.versionImmutability(row);
    // In use = referenced by ANY pipeline (declared, deployed — a deleted
    // pipeline's still-running deploy too — or an open deployed exposure; the
    // org's teams and other orgs' installs included), or named by the org's own
    // pipeline configs that never recorded a resolution.
    const [refs, byConfig] = await Promise.all([this.versionReferences(row), this.countPipelinesUsing(orgId, row)]);
    return {
      frozen: reason === 'frozen',
      listed: reason === 'listed',
      inUse: Math.max(distinctPipelines(refs).length, byConfig),
    };
  }

  /** Every pipeline referencing `row`'s image / version (elevated: teams and other orgs count). */
  async versionReferences(row: Pick<Plugin, 'name' | 'version' | 'imageDigest' | 'orgId'>) {
    return runWithTenantContext({ isSuperAdmin: true }, () => findVersionReferences({
      pluginName: row.name, pluginVersion: row.version, imageDigest: row.imageDigest ?? null, ownerOrgId: row.orgId,
    }));
  }

  /**
   * Refuse removing a version any pipeline references — 409
   * PLUGIN_VERSION_IN_USE, with NO force override: a pipeline on it would fail
   * its next pull, and a VULNERABLE one is the worst image to delete out from
   * under a pipeline. The answer is severity-graded (the version's current
   * findings and the version to move to), names the owner org's pipelines
   * (other orgs' only as counts), and — when the version is vulnerable — tells
   * each referencing org's pipeline owners that their pipeline holds it (N32).
   */
  async assertRemovable(row: Plugin, action: 'delete' | 'purge'): Promise<void> {
    const pipelines = distinctPipelines(await this.versionReferences(row));
    if (pipelines.length === 0) return;
    const facts = versionScanFacts(row);
    const severity: VulnSeverity | null = facts.kev > 0 ? 'critical'
      : facts.flagged || (facts.criticalFixable ?? 0) > 0 ? 'error'
        : (facts.highFixable ?? 0) > 0 ? 'warning' : null;
    let suggestedVersion: string | null = null;
    try {
      const next = await this.findFirst({ name: row.name, isActive: true, nameMatch: 'exact', excludeYanked: true, excludeScanFlagged: true } as Partial<PluginFilter>, row.orgId);
      suggestedVersion = next && next.version !== row.version ? next.version : null;
    } catch {
      // The suggestion is a courtesy; the refusal stands without it.
    }
    const own = pipelines.filter((p) => p.orgId.toLowerCase() === row.orgId.toLowerCase());
    const crit = facts.critical ?? facts.criticalFixable ?? (facts.flag?.gated ?? 0);
    const vuln = severity
      ? `; this version has ${crit} Critical${facts.kev ? ` (${facts.kev} on CISA KEV)` : ''} and ${facts.high ?? facts.highFixable ?? 0} High finding${(facts.high ?? facts.highFixable ?? 0) === 1 ? '' : 's'}`
      : '';
    const way = suggestedVersion ? ` — update those pipelines to ${row.name}@${suggestedVersion} first` : ' — update those pipelines to another version first';
    const message = `${row.name}@${row.version} is in use by ${pipelines.length} pipeline${pipelines.length === 1 ? '' : 's'}${vuln}${way}. `
      + `A version a pipeline references cannot be ${action === 'purge' ? 'purged' : 'deleted'}, with or without force.`;
    if (severity) {
      // The notice never stands in the way of the refusal.
      try {
        const { notifyPipelineVulnerable } = await import('./plugin-security-notifications.js');
        for (const p of pipelines) {
          void notifyPipelineVulnerable({
            orgId: p.orgId,
            pipelineId: p.pipelineId,
            pipelineName: p.pipelineName,
            stepKey: p.steps[0] ?? '(a step)',
            plugin: row.name,
            version: row.version,
            severity,
            warnings: [{ code: 'REMOVAL_HELD', severity, message: `Removal of ${row.name}@${row.version} was refused because this pipeline still uses it${vuln}.` }],
            suggestedVersion,
            trigger: 'removal',
          });
        }
      } catch (err) {
        logger.warn('Removal-held notice not sent', { name: row.name, version: row.version, error: errorMessage(err) });
      }
    }
    throw new ConflictError(message, ErrorCode.PLUGIN_VERSION_IN_USE, {
      reason: 'in_use',
      pipelineCount: pipelines.length,
      orgCount: new Set(pipelines.map((p) => p.orgId.toLowerCase())).size,
      pipelines: own.slice(0, 50).map((p) => ({ id: p.pipelineId, name: p.pipelineName, orgId: p.orgId, sources: p.sources, deleted: p.pipelineDeleted })),
      severity,
      vulnerability: {
        flagged: facts.flagged, kev: facts.kev, criticalFixable: facts.criticalFixable, highFixable: facts.highFixable, critical: facts.critical, high: facts.high,
      },
      ...(suggestedVersion ? { suggestedVersion } : {}),
    });
  }

  /**
   * A tombstone any pipeline still references is never purged (the sweep
   * retries it later). The AUTOMATIC sweep ({@link purgeExpired}) also never
   * purges a version protected from automatic removal (helpers/auto-removal.ts).
   * That rule protects LIVE versions only, so an expired tombstone — even the
   * last version of a wholly soft-deleted plugin — is purged; the guard stays
   * so the sweep asks the same question every automatic path does.
   */
  protected override purgeGuard(): SQL {
    const p = schema.plugin;
    const referenced = sql`NOT ${versionReferencedPredicate({ digest: sql`${p.imageDigest}`, name: sql`${p.name}`, version: sql`${p.version}`, orgId: sql`${p.orgId}` })}`;
    return autoSweep.getStore() ? sql`${referenced} AND NOT ${autoRemovalProtectedSql(sql`plugins`)}` : referenced;
  }

  /**
   * The soft-delete purge sweep (automatic): protected tombstones are skipped
   * and counted (`plugin_auto_removal_skipped_total{reason}`), then the
   * expired rest are purged, then the failed source / image deletes of
   * earlier purges are retried (services/version-purge.ts).
   */
  override async purgeExpired(now: Date, limit = 500): Promise<number> {
    try {
      const skipped = await withTenantTx((tx) => executeRows<{ reason: AutoRemovalProtection; n: number }>(tx, sql`
        SELECT r.reason, count(*)::int AS n FROM (
          SELECT ${autoRemovalReasonSql(sql`plugins`)} AS reason FROM plugins
           WHERE deleted_at IS NOT NULL AND purge_after < ${now}
        ) r WHERE r.reason IS NOT NULL GROUP BY r.reason`));
      for (const s of skipped) recordAutoRemovalSkip(s.reason, { path: 'soft-delete-sweep' }, s.n);
    } catch (err) {
      logger.warn('Protected tombstones not counted', { error: errorMessage(err) });
    }
    const purged = await autoSweep.run(true, () => super.purgeExpired(now, limit));
    try {
      const { retryPurgeOrphans } = await import('./version-purge.js');
      await retryPurgeOrphans();
    } catch (err) {
      logger.warn('Failed source / image deletes not retried this sweep', { error: errorMessage(err) });
    }
    return purged;
  }

  /** The rows about to be hard-purged, kept for {@link onAfterPurge}'s teardown outside Postgres. */
  private readonly purging = new Map<string, { id: string; orgId: string; name: string; version: string; imageDigest: string | null }>();

  /**
   * Inside the purge transaction, before the rows go: the versions'
   * remediations that never produced a fix (`to_plugin_id IS NULL` — failed,
   * rejected, cancelled, proposals never published) are deleted with them. A
   * remediation WITH a fix version is the record of that fix and outlives the
   * purge: `plugin_id` goes NULL (FK ON DELETE SET NULL), its name, version and
   * diff (stored under the fix version) stay readable. Their audit entries were
   * written as each stage happened.
   */
  protected override async onBeforePurge(ids: string[], tx: TenantTx): Promise<void> {
    const p = schema.plugin;
    const rows = await tx.select({ id: p.id, orgId: p.orgId, name: p.name, version: p.version, imageDigest: p.imageDigest }).from(p).where(inArray(p.id, ids));
    for (const r of rows) this.purging.set(String(r.id), { id: String(r.id), orgId: String(r.orgId), name: String(r.name), version: String(r.version), imageDigest: (r.imageDigest as string | null) ?? null });
    const r = schema.pluginRemediation;
    const dropped = await tx.delete(r).where(and(inArray(r.pluginId, ids), isNull(r.toPluginId))).returning({ id: r.id });
    if (dropped.length > 0) logger.info('Purged versions\' remediations without a fix deleted with them', { versions: ids.length, remediations: dropped.length });
  }

  /**
   * Every purge — the sweep's and an owner's — removes what the version kept
   * outside Postgres once its row is gone: its kept-source prefix and its image
   * (unless another stored version shares the digest). Never throws; a failed
   * delete is an orphan the next sweep retries.
   */
  protected override async onAfterPurge(ids: string[]): Promise<void> {
    const rows = ids.map((id) => this.purging.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    for (const id of ids) this.purging.delete(id);
    if (rows.length === 0) return;
    const { teardownPurgedVersions } = await import('./version-purge.js');
    await teardownPurgedVersions(rows, { userId: purgeActor.getStore() });
  }

  /** A manual purge of a referenced tombstone is refused 409 (not a silent 404). */
  override async purgeById(id: string, orgId?: string): Promise<string | null> {
    const rows = await runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx((tx) => tx.select().from(schema.plugin)
      .where(and(eq(schema.plugin.id, id), ...(orgId ? [eq(schema.plugin.orgId, orgId)] : [])))));
    const row = (rows as Plugin[])[0];
    if (row) assertNotManaged(row.name);
    if (row) await this.assertRemovable(row, 'purge');
    return super.purgeById(id, orgId);
  }

  /** Forget a version's quota snapshot once its slot has been refunded. */
  async clearQuotaSnapshot(pluginId: string): Promise<void> {
    await this.setQuotaSnapshot(pluginId, null);
  }

  /** Record the quota period a version's slot is charged to (a restore re-charges it), or forget it (`null`). */
  async setQuotaSnapshot(pluginId: string, resetAt: string | Date | null): Promise<void> {
    await withTenantTx((tx) => tx
      .update(schema.plugin)
      .set({ quotaResetAt: resetAt === null ? null : new Date(resetAt) })
      .where(eq(schema.plugin.id, pluginId)));
    // A delete refunds the snapshot of the row `findById` answers — from the
    // cache. A restore re-charges AFTER its own invalidation, so a read in
    // between cached the row without the snapshot and the next delete refunded
    // nothing.
    await this.invalidateIds([pluginId]);
  }

  /**
   * Mark a version deprecated — or clear it. A deprecated version keeps
   * resolving, but lookups carry a warning, synth prints it and AI selection
   * stops offering it. `lifecycle` mirrors `deprecatedAt` for catalog filters.
   * A yanked version stays yanked (its lifecycle is not overwritten).
   */
  async setDeprecated(
    existing: Plugin,
    orgId: string,
    userId: string,
    opts: { deprecated: boolean; message?: string | null },
  ): Promise<Plugin | null> {
    assertNotManaged(existing.name);
    const now = new Date();
    const yanked = isYankedVersion(existing);
    const updated = await withTenantTx(async (tx) => {
      const [row] = await tx
        .update(schema.plugin)
        .set(opts.deprecated
          ? {
            deprecatedAt: existing.deprecatedAt ?? now,
            deprecationMessage: opts.message ?? null,
            ...(yanked ? {} : { lifecycle: 'deprecated' as const }),
            updatedAt: now,
            updatedBy: userId,
          }
          : {
            deprecatedAt: null,
            deprecationMessage: null,
            ...(yanked || existing.lifecycle !== 'deprecated' ? {} : { lifecycle: 'production' as const }),
            updatedAt: now,
            updatedBy: userId,
          })
        .where(and(eq(schema.plugin.id, existing.id), eq(schema.plugin.orgId, orgId), isNull(schema.plugin.deletedAt)))
        .returning();
      return (row as Plugin | undefined) ?? null;
    });
    if (updated) await this.afterWrite(updated, userId);
    return updated;
  }

  /**
   * Yank a version: it stops resolving for ranges / `latest` / the
   * default, while an exact pin still finds it (and is told why). A LISTED
   * version is yanked by the system org on request, never by the org (409
   * PLUGIN_VERSION_FROZEN); one already yanked is a 409 CONFLICT. Yanking the
   * default promotes the next one.
   */
  async yankVersion(existing: Plugin, orgId: string, userId: string, reason: string): Promise<{ yanked: Plugin | null; promoted: Plugin | null }> {
    // Before anything is written: a managed yank must never reach promoteNextDefault.
    assertNotManaged(existing.name);
    if (await withTenantTx((tx) => this.isListed(tx, existing.id))) {
      throw new ConflictError(
        'This plugin version is published to the ecosystem; request a yank from the ecosystem instead.',
        ErrorCode.PLUGIN_VERSION_FROZEN,
      );
    }
    // Re-yanking would overwrite the original yank's time and reason and notify
    // every org on the version a second time.
    if (isYankedVersion(existing)) {
      throw new ConflictError(`${existing.name}@${existing.version} is already yanked.`);
    }
    const now = new Date();
    const yanked = await withTenantTx(async (tx) => {
      const [row] = await tx
        .update(schema.plugin)
        .set({ lifecycle: 'yanked', yankedAt: now, yankReason: reason, isDefault: false, updatedAt: now, updatedBy: userId })
        // Not yanked NOW, not just in the caller's read: two concurrent yanks both pass the check above.
        .where(and(eq(schema.plugin.id, existing.id), eq(schema.plugin.orgId, orgId), isNull(schema.plugin.deletedAt), isNull(schema.plugin.yankedAt)))
        .returning();
      return (row as Plugin | undefined) ?? null;
    });
    if (!yanked && await this.liveRowExists(existing.id, orgId)) {
      throw new ConflictError(`${existing.name}@${existing.version} is already yanked.`);
    }
    if (yanked) await this.afterWrite(yanked, userId);
    const promoted = yanked && existing.isDefault ? await this.promoteNextDefault(orgId, existing, userId) : null;
    // A yanked version stops resolving for ranges: the declared side moves.
    if (yanked) this.refreshDeclared(orgId, existing.name);
    return { yanked, promoted };
  }

  /**
   * Reverse a yank: the version resolves for ranges and `latest` again. Its
   * lifecycle returns to what the timestamps say (`deprecated` when
   * `deprecatedAt` is set, else `production`). It does NOT become the default
   * again — a yank of the default promoted another one, and taking that back
   * is a separate, explicit set-default. A version published to the ecosystem
   * is unyanked by the system org (409 PLUGIN_VERSION_FROZEN here), and one
   * that is not yanked is a 409 CONFLICT.
   */
  /** Whether the row is still there (not soft-deleted): tells a lost race (409) from a gone row (null). */
  private async liveRowExists(id: string, orgId: string): Promise<boolean> {
    const rows = await withTenantTx((tx) => tx.select({ id: schema.plugin.id }).from(schema.plugin)
      .where(and(eq(schema.plugin.id, id), eq(schema.plugin.orgId, orgId), isNull(schema.plugin.deletedAt))));
    return rows.length > 0;
  }

  async unyankVersion(existing: Plugin, orgId: string, userId: string): Promise<Plugin | null> {
    assertNotManaged(existing.name);
    if (await withTenantTx((tx) => this.isListed(tx, existing.id))) {
      throw new ConflictError(
        'This plugin version is published to the ecosystem; request an unyank from the ecosystem instead.',
        ErrorCode.PLUGIN_VERSION_FROZEN,
      );
    }
    if (!isYankedVersion(existing)) {
      throw new ConflictError(`${existing.name}@${existing.version} is not yanked.`);
    }
    const now = new Date();
    const unyanked = await withTenantTx(async (tx) => {
      const [row] = await tx
        .update(schema.plugin)
        .set({
          lifecycle: existing.deprecatedAt ? 'deprecated' : 'production',
          yankedAt: null,
          yankReason: null,
          updatedAt: now,
          updatedBy: userId,
        })
        .where(and(eq(schema.plugin.id, existing.id), eq(schema.plugin.orgId, orgId), isNull(schema.plugin.deletedAt), isNotNull(schema.plugin.yankedAt)))
        .returning();
      return (row as Plugin | undefined) ?? null;
    });
    if (!unyanked && await this.liveRowExists(existing.id, orgId)) {
      throw new ConflictError(`${existing.name}@${existing.version} is not yanked.`);
    }
    if (unyanked) {
      await this.afterWrite(unyanked, userId);
      // It resolves for ranges again: the declared side moves.
      this.refreshDeclared(orgId, existing.name);
    }
    return unyanked;
  }

  /**
   * After the default `removed` was deleted or yanked, make the next version
   * the default: the highest live, active, stable, non-yanked version whose
   * major is not above the removed one's (a new major is never auto-promoted).
   * No-op if a default already exists again (a concurrent deploy) or no
   * candidate qualifies — resolution then falls back to the highest version.
   */
  async promoteNextDefault(orgId: string, removed: { name: string; version: string }, userId: string): Promise<Plugin | null> {
    // Managed toolchain rows never use isDefault: the platform default lives in
    // toolchain_platform_default and moves only through setPlatformDefault.
    if (isManagedToolchainPlugin(removed.name)) return null;
    const removedMajor = parseSemver(removed.version)?.major ?? Number.MAX_SAFE_INTEGER;
    const promoted = await withTenantTx(async (tx) => {
      await lockPluginName(tx, orgId, removed.name);
      const live = await this.selectLiveDefaults(tx, orgId, removed.name);
      if (live.length > 0) return null;

      const candidates = await tx
        .select({ id: schema.plugin.id, version: schema.plugin.version })
        .from(schema.plugin)
        .where(and(
          eq(schema.plugin.orgId, orgId),
          eq(schema.plugin.name, removed.name),
          eq(schema.plugin.isActive, true),
          isNull(schema.plugin.deletedAt),
          isNull(schema.plugin.yankedAt),
          ne(schema.plugin.lifecycle, 'yanked'),
        ))
        .orderBy(...semverOrderBy(schema.plugin.version));
      const next = candidates.find((c) => {
        const v = parseSemver(c.version);
        return v !== null && v.prerelease.length === 0 && v.major <= removedMajor;
      });
      if (!next) return null;

      const [row] = await tx
        .update(schema.plugin)
        .set({ isDefault: true, updatedAt: new Date(), updatedBy: userId })
        .where(eq(schema.plugin.id, next.id))
        .returning();
      return (row as Plugin | undefined) ?? null;
    });
    if (promoted) {
      await this.afterWrite(promoted, userId);
      // The promoted default is the new "latest" the org's pipelines are measured
      // against. Best-effort, like every other caller: a report column must not
      // fail a delete or a yank, and the next pipeline write recomputes it.
      try {
        await refreshLatestForPlugin(promoted.name, { orgId: promoted.orgId }, promoted.version);
      } catch (err) {
        logger.warn('Pipeline latest-version refresh failed', { orgId: promoted.orgId, name: promoted.name, version: promoted.version, error: errorMessage(err) });
      }
    }
    return promoted;
  }

  /**
   * Re-resolve the pipelines declaring the org's plugin `name` after a write
   * that changes what a range resolves to (a new default, a yank, a delete).
   * Fire-and-forget: it never throws and never delays the write's answer.
   */
  refreshDeclared(orgId: string, name: string): void {
    void import('./declared-resolution-refresh.js')
      .then(({ refreshDeclaredResolutions }) => refreshDeclaredResolutions({ pluginName: name, orgId }))
      .catch((err: unknown) => logger.warn('Declared resolution refresh not started', { orgId, name, error: errorMessage(err) }));
  }

  /**
   * Soft-delete managed release halves inside the CALLER's transaction (the
   * Toolchain release delete, which removes the release row in the same one).
   * The same tombstone columns as {@link CrudService.delete}, purge deadline
   * included; the caller runs {@link afterManagedWrite} after COMMIT.
   */
  async tombstoneManagedRows(tx: TenantTx, ids: readonly string[], userId: string): Promise<Plugin[]> {
    if (ids.length === 0) return [];
    const now = new Date();
    const rows = await tx
      .update(schema.plugin)
      .set({ isActive: false, updatedAt: now, updatedBy: userId, deletedAt: now, deletedBy: userId, ...this.purgeAfterStamp(now) })
      .where(and(inArray(schema.plugin.id, [...ids]), isNull(schema.plugin.deletedAt)))
      .returning();
    return rows as Plugin[];
  }

  /**
   * The post-COMMIT lifecycle (cache invalidation + entity event) for managed
   * release halves the Toolchain service wrote directly. Best-effort, like
   * every other hook here.
   */
  async afterManagedWrite(rows: readonly Plugin[], userId: string, event: 'updated' | 'deleted' = 'updated'): Promise<void> {
    for (const row of rows) {
      try {
        await this.invalidateAndEmit(event, row.id, row, userId);
      } catch (err) {
        logger.warn('Lifecycle hook failed', { error: errorMessage(err) });
      }
    }
  }

  /** Post-write lifecycle for the service's own direct writes (cache + event). */
  private async afterWrite(row: Plugin, userId: string): Promise<void> {
    try {
      await this.onAfterUpdate(row.id, row, userId);
    } catch (err) {
      logger.warn('Lifecycle hook failed', { error: errorMessage(err) });
    }
  }

  /** Cache invalidation alone (no entity event) — for writes that change no
   *  compliance-relevant attribute, like a freeze. */
  private async invalidate(row: Plugin): Promise<void> {
    try {
      await pluginCache.invalidatePattern(`${row.orgId}:*`);
      await pluginCache.invalidatePattern(`*:id:${row.id}`);
    } catch (err) {
      logger.debug('Cache invalidation failed', { orgId: row.orgId, error: errorMessage(err) });
    }
  }

  /** Drop every org's cached copy of these rows (see {@link invalidateAndEmit}). */
  private async invalidateIds(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      try {
        await pluginCache.invalidatePattern(`*:id:${id}`);
      } catch (err) {
        logger.debug('Cache invalidation failed', { id, error: errorMessage(err) });
      }
    }
  }

  /** The live default version(s) of `name` — the rows a deploy (or a promote
   *  of `exceptId`) would demote. */
  private selectLiveDefaults(tx: TenantTx, orgId: string, name: string, exceptId?: string) {
    return tx
      .select({
        id: schema.plugin.id,
        version: schema.plugin.version,
        visibility: schema.plugin.visibility,
        createdBy: schema.plugin.createdBy,
        deletedAt: schema.plugin.deletedAt,
      })
      .from(schema.plugin)
      .where(and(
        eq(schema.plugin.name, name),
        eq(schema.plugin.orgId, orgId),
        eq(schema.plugin.isDefault, true),
        isNull(schema.plugin.deletedAt),
        ...(exceptId ? [ne(schema.plugin.id, String(exceptId).toLowerCase())] : []),
      ));
  }

  /**
   * Atomically deploy a plugin version as default (clears old defaults for same
   * name+org). Re-deploying an existing `(name, version)` updates it in place —
   * but only when that row is LIVE and the caller may write it per the
   * visibility ladder (see {@link assertMayOverwritePlugin}). The unique index is
   * org-wide and blind to visibility and soft-delete, so without that check the
   * ON CONFLICT branch let any `plugins:write` member overwrite another author's
   * private plugin or a public one without `plugins:publish`, and silently
   * un-delete a tombstone past restore's step-up.
   */
  async deployVersion(
    data: PluginInsert,
    userId: string,
    access: WriteAccess,
  ): Promise<Plugin> {
    const { row, created, demotedIds, becameDefault } = await withTenantTx(async (tx) => {
      // Serialize ALL deploys for the same (org, name) — including the FIRST,
      // when no default row exists yet for the `FOR UPDATE` below to lock. Two
      // concurrent first-time deploys of a brand-new plugin name would otherwise
      // each lock zero rows, each unset zero defaults, and each insert
      // isDefault=true → TWO defaults (ambiguous "the default" resolution). A
      // transaction-scoped advisory lock keyed on (orgId, name) makes them run
      // one-at-a-time regardless of whether any row exists.
      await lockPluginName(tx, data.orgId!, data.name);

      // The row this deploy's ON CONFLICT would land on (any visibility, any
      // soft-delete state). Serialized by the advisory lock above, so the check
      // can't be raced by a concurrent deploy of the same name.
      // `version` falls back to the column default, which is what the INSERT would store.
      const version = data.version ?? DEFAULT_PLUGIN_VERSION;
      // Managed toolchain names (authoritative — every upload path, the build
      // worker included, lands here): system org only, never a prerelease,
      // never an overwrite, never a default.
      const managed = isManagedToolchainPlugin(data.name);
      if (managed) assertManagedUploadAllowed(data.orgId!, data.name, version);
      const [existing] = await this.selectVersionRow(tx, data.orgId!, data.name, version).for('update');
      if (existing && managed) throw managedVersionImmutable(data.name, version);
      if (existing) {
        assertMayOverwritePlugin(existing, userId, access);
        // Authoritative immutability check: the upload route's
        // pre-check is unlocked, so a publish request could freeze this version
        // between that check and here. Re-checked under the advisory lock.
        await this.assertVersionMutable(tx, existing);
      }

      // Lock the current live default(s) for this name. Whether the upload takes
      // over as the default is one rule: not for a new major, a prerelease
      // or an older version (see shouldBecomeDefault).
      const currentDefaults = await this.selectLiveDefaults(tx, data.orgId!, data.name)
        .for('update');
      // A managed upload is never the default, not even the first one. Nor is a
      // re-upload over a YANKED version: the conflict branch below leaves the
      // yank (yankedAt / yankReason / lifecycle) in place — un-yanking is the
      // explicit unyank operation, with its own listing check and notices — so
      // the row still must not resolve as the default.
      const becomeDefault = !managed
        && !(existing && isYankedVersion(existing))
        && shouldBecomeDefault(version, existing?.isDefault === true, currentDefaults);

      if (becomeDefault) {
        // Taking over the default is a change to the current default row(s), so
        // the caller needs the same write access to them as to an overwrite.
        // Without this, any `plugins:write` member could demote another author's
        // private plugin by uploading a version of the same name.
        for (const current of currentDefaults) assertMayOverwritePlugin(current, userId, access, 'default');

        // Unset the CURRENT default for this plugin name in the org. Scope to
        // `isDefault = true` (mirrors pipeline-service) so we don't stamp
        // updatedAt/updatedBy on every non-default version and churn their
        // recently-updated ordering + cache keys.
        await tx
          .update(schema.plugin)
          .set({
            isDefault: false,
            updatedAt: new Date(),
            updatedBy: userId,
          })
          .where(
            and(
              eq(schema.plugin.name, data.name),
              eq(schema.plugin.orgId, data.orgId!),
              eq(schema.plugin.isDefault, true),
            ),
          );
      }

      // Upsert the version (default only per the rule above)
      const [upserted] = await tx
        .insert(schema.plugin)
        .values({
          ...data,
          version,
          pluginType: data.pluginType as PluginType,
          computeType: data.computeType as ComputeType,
          visibility: data.visibility,
          // Catalog ownership: always the creating user on the insert branch (a
          // client-supplied ownerId is ignored, matching the pipeline convention
          // so a member can't mint a plugin owned by someone else). Not touched on
          // the conflict (re-upload) branch, so a re-upload never steals ownership.
          ownerId: userId,
          ownerType: 'user',
          isDefault: becomeDefault,
          isActive: true,
          createdBy: userId,
        })
        .onConflictDoUpdate({
          target: [schema.plugin.name, schema.plugin.version, schema.plugin.orgId],
          set: {
            description: data.description,
            ...(data.category !== undefined ? { category: data.category } : {}),
            keywords: data.keywords,
            metadata: data.metadata,
            pluginType: data.pluginType as PluginType,
            computeType: data.computeType as ComputeType,
            timeout: data.timeout,
            failureBehavior: data.failureBehavior,
            secrets: data.secrets,
            primaryOutputDirectory: data.primaryOutputDirectory,
            env: data.env,
            buildArgs: data.buildArgs,
            installCommands: data.installCommands,
            commands: data.commands,
            dockerfile: data.dockerfile,
            buildType: data.buildType,
            // A re-upload is a new image: the old digest/signature no longer
            // describes this row (null when the new version builds no image).
            imageDigest: data.imageDigest ?? null,
            imageSource: data.imageSource ?? null,
            // The re-uploaded version's contract, docs and trust metadata
            // replace the old ones — a re-upload is a new artefact.
            requiredMetadata: data.requiredMetadata,
            requiredVars: data.requiredVars,
            metadataTypes: data.metadataTypes,
            varsTypes: data.varsTypes,
            smokeTest: data.smokeTest ?? null,
            networkEgress: data.networkEgress,
            readmeMd: data.readmeMd ?? null,
            readmeHtml: data.readmeHtml ?? null,
            license: data.license ?? null,
            changelog: data.changelog ?? null,
            homepageUrl: data.homepageUrl ?? null,
            sourceUrl: data.sourceUrl ?? null,
            documentationUrl: data.documentationUrl ?? null,
            icon: data.icon ?? null,
            // Catalog metadata + its provenance describe THIS upload.
            summary: data.summary ?? null,
            displayName: data.displayName ?? null,
            metadataSources: data.metadataSources ?? {},
            // The re-upload charged its own quota slot; a later delete refunds that one.
            quotaResetAt: data.quotaResetAt ?? null,
            // Scan facts describe the OLD image; the build worker records the new
            // image's. Null until then, never stale.
            vulnCritical: data.vulnCritical ?? null,
            vulnHigh: data.vulnHigh ?? null,
            vulnMedium: data.vulnMedium ?? null,
            vulnLow: data.vulnLow ?? null,
            vulnCriticalFixable: data.vulnCriticalFixable ?? null,
            vulnHighFixable: data.vulnHighFixable ?? null,
            scannedAt: data.scannedAt ?? null,
            // A rescan flag described the OLD image; the new one starts unflagged.
            scanFlaggedAt: null,
            scanFlag: null,
            runAsRoot: data.runAsRoot ?? null,
            visibility: data.visibility,
            isDefault: becomeDefault,
            isActive: true,
            updatedBy: userId,
            updatedAt: new Date(),
          },
        })
        .returning();

      // A managed half registers its release: `toolchain_release` holds one row
      // per release version, shared by both halves, and the release is complete
      // once both halves of that version exist. In the same transaction, so a
      // half never lands without its release row. RLS admits it: only the
      // system org reaches this branch (asserted above), and the release tables
      // are writable by the system org's own scope. Never a default.
      // The cdk-synth half also records the deploy-job protocol its image ships
      // (its metadata's DEPLOY_JOB_PROTOCOL_METADATA_KEY; null without one): what
      // decides whether a pipeline pinned to the release can be deployed through
      // a runner. A managed version is never overwritten, so this is set once.
      if (managed && data.name === MANAGED_TOOLCHAIN.synth) {
        const deployJobProtocol = deployJobProtocolFromMetadata(data.metadata);
        await tx.insert(schema.toolchainRelease)
          .values({ releaseVersion: version, createdBy: userId, deployJobProtocol })
          .onConflictDoUpdate({ target: schema.toolchainRelease.releaseVersion, set: { deployJobProtocol } });
      } else if (managed) {
        await tx.insert(schema.toolchainRelease)
          .values({ releaseVersion: version, createdBy: userId })
          .onConflictDoNothing({ target: schema.toolchainRelease.releaseVersion });
      }

      return {
        row: upserted as Plugin,
        created: !existing,
        demotedIds: becomeDefault ? currentDefaults.map((c) => c.id).filter((id) => id !== existing?.id) : [],
        becameDefault: becomeDefault,
      };
    });
    // After COMMIT, never inside the transaction: a concurrent read between an
    // in-tx invalidation and the commit would re-cache the pre-deploy rows.
    await this.invalidateIds(demotedIds);
    try {
      await this.invalidateAndEmit(created ? 'created' : 'updated', row.id, row, userId);
    } catch (err) {
      logger.warn('Lifecycle hook failed', { error: errorMessage(err) });
    }
    // The new default is what the org's pipelines now resolve as "latest" (the
    // version-gap columns of the outdated-plugin report). Best-effort: a report
    // column must never fail a deploy, and the next pipeline write recomputes it.
    if (becameDefault) {
      try {
        await refreshLatestForPlugin(row.name, { orgId: row.orgId }, row.version);
      } catch (err) {
        logger.warn('Pipeline latest-version refresh failed', { orgId: row.orgId, name: row.name, version: row.version, error: errorMessage(err) });
      }
    }
    // A new version (default or not) can be what a declared range now resolves to.
    this.refreshDeclared(row.orgId, row.name);
    return row;
  }
}

export const pluginService = new PluginService();
