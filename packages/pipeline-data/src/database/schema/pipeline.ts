// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  SYSTEM_ORG_ID, type Criticality, type PipelineRemediationElection, type EntityLabels, type EntityLink, type Lifecycle, type MetaDataType,
  type OwnerType, type Visibility,
} from '@pipeline-builder/api-core';
import type { RunnerLinkDetail, RunnerLinkStatus } from '@pipeline-builder/api-core/pipeline-runners';
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, integer, varchar, pgTable, text, timestamp, uuid, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import type { PipelineCreationSource } from './reporting-analytics.js';

/**
 * Pipeline builder configuration properties stored in database.
 * Mirrors the canonical BuilderProps from pipeline-core (JSON-serializable form).
 */
export interface PipelineBuilderConfig {
  readonly project: string;
  readonly organization: string;
  readonly pipelineName?: string;
  readonly global?: MetaDataType;
  readonly synth: Record<string, unknown>;
  readonly defaults?: Record<string, unknown>;
  readonly role?: Record<string, unknown>;
  readonly stages?: PipelineStageConfig[];
}

/**
 * Stage configuration stored in database (JSON-serializable).
 */
export interface PipelineStageConfig {
  readonly stageName: string;
  readonly alias?: string;
  readonly steps: Record<string, unknown>[];
}

/**
 * Table for storing pipeline instances and their full configuration.
 *
 * Features * - Full BuilderProps serialization for reconstruction
 * - Organization-level isolation
 * - Pipeline status tracking
 * - Execution history tracking
 * - Flexible tagging system
 *
 * @table pipelines
 */
export const pipeline = pgTable('pipelines', {
  // Primary key
  id: uuid('id').primaryKey().defaultRandom(),

  // Organization and access control
  orgId: varchar('org_id', { length: 255 })
    .default(SYSTEM_ORG_ID)
    .notNull(),

  // Audit fields
  createdBy: text('created_by')
    .default(SYSTEM_ORG_ID)
    .notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedBy: text('updated_by')
    .default(SYSTEM_ORG_ID)
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),

  // Core pipeline information
  project: varchar('project', { length: 255 })
    .notNull(),
  organization: varchar('organization', { length: 255 })
    .notNull(),
  pipelineName: varchar('pipeline_name', { length: 255 }),
  description: text('description'),
  keywords: jsonb('keywords')
    .$type<string[]>()
    .default([])
    .notNull(),

  // Pipeline configuration
  props: jsonb('props')
    .$type<PipelineBuilderConfig>()
    .notNull(),

  /**
   * How this pipeline came to exist — set by whichever create path made it
   * (`manual`, `template`, `ai`, `bulk`, `cdk`). Stamped at creation rather than
   * inferred later, because nothing in a stored config says how it was authored,
   * and the adoption section's whole question is whether the golden paths are
   * being used: an org whose pipelines are all hand-built has a different story
   * from one templating them.
   */
  creationSource: varchar('creation_source', { length: 20 })
    .$type<PipelineCreationSource>(),

  // Developer-portal catalog metadata (ownership / lifecycle / classification).
  // ownerId defaults to the creating user (set at insert), so every pipeline has
  // an owner for "my services" views; ownerType distinguishes user vs team.
  ownerId: text('owner_id'),
  ownerType: varchar('owner_type', { length: 10 }).$type<OwnerType>(),
  lifecycle: varchar('lifecycle', { length: 20 })
    .$type<Lifecycle>()
    .default('production' as Lifecycle)
    .notNull(),
  criticality: varchar('criticality', { length: 10 }).$type<Criticality>(),
  labels: jsonb('labels')
    .$type<EntityLabels>()
    .default({})
    .notNull(),
  links: jsonb('links')
    .$type<EntityLink[]>()
    .default([])
    .notNull(),

  // Access and visibility — the shared three-rung ladder (see api-core's
  // `Visibility`): `private` is author-only (`created_by`), `org` is the whole
  // owning org, `public` reaches the org's teams and — from the system org —
  // every org. Constrained at the SQL layer too via a CHECK in postgres-init.sql
  // so a typo can't sneak past the application layer.
  visibility: varchar('visibility', { length: 10 })
    .$type<Visibility>()
    .default('private')
    .notNull(),
  isDefault: boolean('is_default')
    .default(false)
    .notNull(),
  isActive: boolean('is_active')
    .default(true)
    .notNull(),

  // Deletion tracking (soft delete)
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: text('deleted_by'),
  // Soft-delete purge deadline: the retention sweep hard-deletes tombstoned
  // rows once `purge_after` has passed (set on delete alongside deleted_at).
  purgeAfter: timestamp('purge_after', { withTimezone: true }),

  // Plugin security fixes election (nightly CVE remediation, Stage 3):
  // inherit (the org's pluginRemediation.rollout), off, propose or apply.
  remediationUpgrades: varchar('remediation_upgrades', { length: 10 })
    .$type<PipelineRemediationElection>()
    .default('inherit')
    .notNull(),
}, (table) => ({
  remediationUpgradesCheck: check('pipeline_remediation_upgrades_check',
    sql`${table.remediationUpgrades} IN ('inherit', 'off', 'propose', 'apply')`),
  // Partial index over just the tombstones — drives the retention purge sweep
  // (`WHERE deleted_at IS NOT NULL AND purge_after < now`) without scanning live rows.
  purgeIdx: index('pipeline_purge_idx').on(table.purgeAfter).where(sql`deleted_at IS NOT NULL`),
  // Mirrors the indexes postgres-init.sql creates, name for name (the SQL file is
  // what deploys; schema-reflection.test.ts keeps the two in lock-step).
  orgIdIdx: index('idx_pipelines_org_id').on(table.orgId).where(sql`deleted_at IS NULL`),
  projectIdx: index('idx_pipelines_project').on(table.project).where(sql`deleted_at IS NULL`),
  organizationIdx: index('idx_pipelines_organization').on(table.organization).where(sql`deleted_at IS NULL`),
  projectOrgIdx: index('idx_pipelines_project_org').on(table.project, table.organization).where(sql`deleted_at IS NULL`),
  visibilityIdx: index('idx_pipelines_visibility').on(table.visibility).where(sql`deleted_at IS NULL`),
  isDefaultIdx: index('idx_pipelines_is_default')
    .on(table.project, table.organization, table.isDefault).where(sql`is_default = true AND deleted_at IS NULL`),
  activeIdx: index('idx_pipelines_is_active').on(table.isActive).where(sql`deleted_at IS NULL`),
  orgCreatedIdx: index('idx_pipelines_org_created').on(table.orgId, sql`${table.createdAt} DESC`).where(sql`deleted_at IS NULL`),

  // Developer-portal catalog indexes: "my services" (owner) + lifecycle filter.
  ownerIdx: index('pipeline_owner_idx').on(table.orgId, table.ownerId),
  lifecycleIdx: index('pipeline_lifecycle_idx').on(table.orgId, table.lifecycle),

  // Composite index for filtered queries (orgId + visibility + isActive)
  orgVisibilityActiveIdx: index('pipeline_org_visibility_active_idx').on(table.orgId, table.visibility, table.isActive),
  // Drives the "my private drafts" leg of the visibility predicate.
  createdByIdx: index('pipeline_created_by_idx').on(table.orgId, table.createdBy),

  // Unique constraint on project + organization + orgId
  projectOrgUnique: uniqueIndex('pipeline_project_org_unique')
    .on(table.project, table.organization, table.orgId),
}));

/** A pipeline's CodePipeline + stack names. */
export interface DeployedNames { pipelineName: string; stackName: string }

/** The registry's `identity_mismatch`: the names the record derives vs. the names deployed. */
export interface RegistryIdentityMismatch { expected: DeployedNames; actual: DeployedNames }

/**
 * Pipeline deployment registry.
 * Maps deployed CodePipeline ARNs back to pipeline records and org IDs.
 * Populated by the deploy command after successful CDK deploy.
 * Used by the pipeline-events Lambda to resolve EventBridge events to org-scoped records.
 *
 * @table pipeline_registry
 */
export const pipelineRegistry = pgTable('pipeline_registry', {
  id: uuid('id').primaryKey().defaultRandom(),
  // The platform's pipeline record id — a STABLE uuid created with the pipeline
  // record, known at CDK synth, and applied to the live CodePipeline as the
  // `pb.pipeline-id` tag. The events Lambda reads that tag and reports
  // against this id, so it IS the event join key (replacing the masked ARN —
  // it carries no AWS account/region, so no masking is needed). Unique: one
  // registry row per pipeline + the upsert key for (re)registration.
  pipelineId: uuid('pipeline_id').notNull(),
  orgId: varchar('org_id', { length: 255 }).notNull(),
  pipelineName: varchar('pipeline_name', { length: 255 }).notNull(),
  region: varchar('region', { length: 30 }),
  project: varchar('project', { length: 255 }),
  organization: varchar('organization', { length: 255 }),
  lastDeployed: timestamp('last_deployed', { withTimezone: true }),
  stackName: varchar('stack_name', { length: 255 }),
  // Set when the names recorded above (the ones the pipeline ACTUALLY deployed
  // as: the CLI's synth, the first event's CodePipeline name) differ from the
  // names its record derives (deployedPipelineNames): `{ expected, actual }`.
  // Pipeline runners address the derived names, so a mismatched deployment
  // cannot be operated through them. NULL = they agree.
  identityMismatch: jsonb('identity_mismatch').$type<RegistryIdentityMismatch>(),
  // The cross-account runner link:
  //  - `runner_id` — the runner that starts/stops the pipeline. Set by a single
  //    match (discovery, rediscovery, the background probe at registration, or
  //    Find runner again) or a verified run; cleared when the runner is revoked
  //    or answers that the pipeline's identity tag is missing/mismatched.
  //  - `runner_link_status` / `runner_link_checked_at` / `runner_link_detail` —
  //    the last probe's outcome, written by every probe. The detail carries
  //    runner LABELS only, never an account id or a URL.
  runnerId: uuid('runner_id'),
  runnerLinkStatus: varchar('runner_link_status', { length: 16 }).$type<RunnerLinkStatus>().notNull().default('unlinked'),
  runnerLinkCheckedAt: timestamp('runner_link_checked_at', { withTimezone: true }),
  runnerLinkDetail: jsonb('runner_link_detail').$type<RunnerLinkDetail>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  orgIdIdx: index('registry_org_id_idx').on(table.orgId),
  orgRegionIdx: index('registry_org_region_idx').on(table.orgId, table.region),
  // One registry row per pipeline (the registration upsert's conflict target).
  pipelineIdUnique: uniqueIndex('registry_pipeline_id_idx').on(table.pipelineId),
}));

/**
 * Event source identifiers for pipeline_events.
 */
export type EventSource = 'codepipeline' | 'codebuild' | 'plugin-build';

/**
 * Event type granularity levels for pipeline_events.
 */
export type EventType = 'PIPELINE' | 'STAGE' | 'ACTION' | 'BUILD';

/**
 * Pipeline execution and build events.
 * Captures CodePipeline/CodeBuild state changes from EventBridge
 * and plugin Docker build outcomes from BullMQ.
 * All events are org-scoped for multi-tenant reporting.
 *
 * @table pipeline_events
 */
export const pipelineEvent = pgTable('pipeline_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  pipelineId: uuid('pipeline_id'),
  orgId: varchar('org_id', { length: 255 }).notNull(),
  eventSource: varchar('event_source', { length: 50 }).$type<EventSource>().notNull(),
  eventType: varchar('event_type', { length: 50 }).$type<EventType>().notNull(),
  status: varchar('status', { length: 20 }).notNull(),
  executionId: varchar('execution_id', { length: 255 }),
  stageName: varchar('stage_name', { length: 255 }),
  actionName: varchar('action_name', { length: 255 }),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  durationMs: integer('duration_ms'),
  // DORA deploy-attribution (all nullable; populated at ingest when the source
  // event carries them — events without deploy context leave them NULL). `environment`
  // is the deploy target (e.g. "production"); its presence marks an execution
  // as a real deployment, letting DORA scope past generic pipeline runs.
  // `commitSha`/`commitRef` capture the source revision for lead-time work.
  commitSha: varchar('commit_sha', { length: 255 }),
  commitRef: varchar('commit_ref', { length: 255 }),
  environment: varchar('environment', { length: 255 }),
  // DORA true-lead-time attribution. The forwarder resolves the source
  // commit range in-account and reports the OLDEST unshipped commit's timestamp
  // + how many commits shipped. Both nullable — events whose source type/token
  // can't be resolved leave them NULL and lead time reports `unknown`.
  commitTimestamp: timestamp('commit_timestamp', { withTimezone: true }),
  commitCount: integer('commit_count'),
  // Per-plugin runtime telemetry: the plugin an ACTION/BUILD event ran,
  // joined at ingest from `pipeline_step_manifests` on (pipeline_id,
  // stage_name, action_name). `pluginPublisher` is NULL for an own-org plugin;
  // all three are NULL for non-plugin actions and unrecorded synths.
  pluginPublisher: varchar('plugin_publisher', { length: 39 }),
  // The publisher's ID (a handle can change on a claim or profile change; the
  // listing stats join on this, never on the handle). NULL like pluginPublisher.
  pluginPublisherId: uuid('plugin_publisher_id'),
  pluginName: varchar('plugin_name', { length: 255 }),
  pluginVersion: varchar('plugin_version', { length: 50 }),
  /**
   * What KIND of thing broke, for a failed action. Assigned at ingest by the
   * failure classifier, not derived at read time: the error text is scrubbed and
   * eventually swept, so a category computed later would have nothing to read —
   * and the AI summary is shown the category, never the raw error.
   */
  failureCategory: varchar('failure_category', { length: 30 }),
  /**
   * The managed toolchain release
   * a `synth` or `self-mutation` ACTION ran on. Stamped at ingest from the
   * PLATFORM's deployed step manifest for the pipeline (its `build-image`
   * entry) — never from the payload or a pipeline tag, both of which the
   * customer controls. NULL for every other row, and for a pipeline whose
   * manifest records no release. The canary gate and the Affected view are
   * queries over these rows (`api/reporting/toolchain-runs.ts`).
   */
  toolchainRelease: varchar('toolchain_release', { length: 50 }),
  /**
   * Provenance. `sourceEventId` is the EventBridge event id the forwarder
   * received this state change as (NULL for plugin-build events) — the
   * strongest dedup key there is, and the thread an audit row or a DORA
   * deploy follows back to the exact AWS event. `ingestKeyId` is the access-key
   * id of the `reporting:ingest` credential that wrote the row: a key ID, never
   * the secret, so a forged or misrouted row names the credential behind it.
   */
  sourceEventId: varchar('source_event_id', { length: 128 }),
  ingestKeyId: varchar('ingest_key_id', { length: 255 }),
  detail: jsonb('detail').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  // No bare org_id / pipeline_id index (each leads a non-partial composite:
  // event_org_type_created_idx, event_pipeline_type_started_idx) and no bare
  // low-cardinality event_type / status index — see postgres-init.sql.
  // execution_id keeps its own: its composite (event_exec_commit_ts_idx) is partial.
  executionIdIdx: index('event_execution_id_idx').on(table.executionId),
  createdAtIdx: index('event_created_at_idx').on(table.createdAt),
  orgTypeCreatedIdx: index('event_org_type_created_idx').on(table.orgId, table.eventType, table.createdAt),
  orgSourceStatusIdx: index('event_org_source_status_idx').on(table.orgId, table.eventSource, table.status),
  // Idempotency for events WITHOUT a producer event id (plugin-build events:
  // a BullMQ retry/stalled-recovery re-records the same BUILD outcome for the
  // same job). Paired with `onConflictDoNothing` in ingestEvents /
  // recordBuildEvent.
  //
  // Partial on `source_event_id IS NULL`: an event that HAS an EventBridge id
  // dedups on that id alone (`event_source_event_idx` below). The composite
  // key is not unique per state change — a stage or action RETRIED in the same
  // execution emits a second, genuine FAILED/SUCCEEDED event with the very same
  // (pipeline, execution, type, status, stage, action), which this index used
  // to swallow as a duplicate (losing the retry from rates, MTTR and the
  // timeline). Events without an executionId (rare) aren't deduped, which is safe.
  // Includes pipeline_id so a (theoretical) execution-id reuse across pipelines
  // can't collide (the ARN is not part of the row).
  //
  // COALESCE the nullable parts to sentinels (expression index): PIPELINE/STAGE/
  // BUILD events leave stage_name/action_name NULL (plugin-build also pipeline_id
  // NULL), and Postgres treats NULLs as DISTINCT in a unique index — so the plain
  // column index never matches for those types and onConflictDoNothing can't dedup
  // their at-least-once re-deliveries. Collapsing NULL→'' makes equal events equal.
  // (drizzle's uniqueIndex can't express NULLS NOT DISTINCT on a partial index, so
  // we use the equivalent expression index.) Created by postgres-init.sql.
  dedupIdx: uniqueIndex('event_dedup_idx')
    .on(
      sql`coalesce(${table.pipelineId}::text, '')`,
      table.executionId,
      table.eventType,
      table.status,
      sql`coalesce(${table.stageName}, '')`,
      sql`coalesce(${table.actionName}, '')`,
    )
    .where(sql`execution_id IS NOT NULL AND source_event_id IS NULL`),
  // Strongest dedup key when the producer has one: an EventBridge event id is
  // unique per AWS state change, so an SQS redelivery or DLQ redrive of the same
  // event collapses here even without an execution_id. Partial — plugin-build
  // events carry none. A second ON CONFLICT DO NOTHING arbiter for ingestEvents.
  // Created by postgres-init.sql.
  sourceEventIdx: uniqueIndex('event_source_event_idx')
    .on(table.sourceEventId)
    .where(sql`source_event_id IS NOT NULL`),
  // DORA deploy-scoped reads: only PIPELINE-level executions tagged with a
  // deploy environment. `event_type` is in the index because the events Lambda
  // tags EVERY event of a deployed pipeline (STAGE/ACTION too), while the DORA
  // scan wants only `event_type='PIPELINE'` — including it restores selectivity.
  // Partial (environment IS NOT NULL) keeps it small — events without a deploy
  // environment aren't indexed. The default run-based DORA path (no environment) can't use
  // this partial index; it relies on event_pipeline_type_started_idx below.
  // Created by postgres-init.sql.
  // The canary gate's scan: one release's stamped toolchain runs over a window.
  // Partial — only synth / self-mutation rows carry a release. Created by
  // postgres-init.sql.
  toolchainReleaseIdx: index('event_toolchain_release_idx')
    .on(table.toolchainRelease, table.createdAt)
    .where(sql`toolchain_release IS NOT NULL`),
  envTypeStartedIdx: index('event_env_type_started_idx')
    .on(table.environment, table.eventType, table.startedAt)
    .where(sql`environment IS NOT NULL`),
  // started_at range scans: every Category-1 report and the default run-based
  // DORA path filters `event_type='PIPELINE' AND started_at BETWEEN …` joined on
  // pipeline_id, but the other event composite index is on created_at, not
  // started_at — so the range scan had no ideal index. This composite serves the
  // join-driven scan by pipeline_id. Created by postgres-init.sql.
  pipelineTypeStartedIdx: index('event_pipeline_type_started_idx')
    .on(table.pipelineId, table.eventType, table.startedAt),
  // DORA deploy-basis scan: deployment frequency / deploy-time CFR /
  // lead time all group deploy-stage events by environment over a completed_at
  // window. This composite serves that grouped org-scoped scan directly.
  // Created by postgres-init.sql.
  orgEnvCompletedIdx: index('event_org_env_completed_idx')
    .on(table.orgId, table.environment, table.completedAt),
  // DORA lead time: the `exec_commits` CTE probes commit-carrying events by
  // execution_id and takes MIN(commit_timestamp). Partial + execution_id-leading so
  // the IN-list probe is an index scan and the MIN comes from the index. A bare
  // index on commit_timestamp would not serve it — nothing filters on a range.
  // Created by postgres-init.sql.
  execCommitTsIdx: index('event_exec_commit_ts_idx')
    .on(table.executionId, table.commitTimestamp)
    .where(sql`commit_timestamp IS NOT NULL`),
  // Per-plugin runtime reporting (success rate / duration per plugin version).
  // Partial: the bulk of non-plugin events is never indexed.
  pluginIdx: index('event_plugin_idx')
    .on(table.pluginPublisher, table.pluginName, table.pluginVersion, table.completedAt)
    .where(sql`plugin_name IS NOT NULL`),
  // Listing adoption / success rate (plugin stats sweep), keyed on the publisher id.
  pluginPublisherIdIdx: index('event_plugin_publisher_id_idx')
    .on(table.pluginPublisherId, table.pluginName, table.completedAt)
    .where(sql`plugin_publisher_id IS NOT NULL`),
}));

/**
 * Manual post-deploy outcome markers. A user marks a deployment
 * `failed` (production incident linked to a deploy) or `restored` (recovered).
 * These feed the DORA post-deploy Change Failure Rate component and the median
 * time to restore (restored − failed, the same execution's pair). Correlated to a
 * deploy execution by `executionId`.
 *
 * @table deployment_outcomes
 */
export const deploymentOutcome = pgTable('deployment_outcomes', {
  id: uuid('id').primaryKey().defaultRandom(),
  executionId: varchar('execution_id', { length: 255 }).notNull(),
  orgId: varchar('org_id', { length: 255 }).notNull(),
  environment: varchar('environment', { length: 255 }),
  outcome: varchar('outcome', { length: 20 }).$type<'failed' | 'restored'>().notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  orgEnvIdx: index('deployment_outcomes_org_env_idx').on(table.orgId, table.environment),
  executionIdx: index('deployment_outcomes_execution_idx').on(table.executionId),
  // Idempotent re-marking: one row per (org, execution, outcome). Re-posting the
  // same outcome for a deploy is a no-op/refresh (onConflictDoUpdate the `at`), so
  // a failed→restored pair is two rows while a duplicate POST doesn't double-count.
  // org_id leads: under forced RLS an index without it lets one org's row (which
  // the other org cannot see) collide with — and block — the other org's upsert.
  orgExecutionOutcomeUnique: uniqueIndex('deployment_outcomes_org_execution_outcome_unique')
    .on(table.orgId, table.executionId, table.outcome),
}));

/**
 * Per-org ingestion health. The AWS events Lambda periodically posts
 * forwarded/dropped counters + the last event timestamp so the Reports UI can
 * show whether events are flowing / stale / dropping. One row per org.
 *
 * @table ingest_health
 */
export const ingestHealth = pgTable('ingest_health', {
  orgId: varchar('org_id', { length: 255 }).primaryKey(),
  lastEventAt: timestamp('last_event_at', { withTimezone: true }),
  forwarded: bigint('forwarded', { mode: 'number' }),
  dropped: bigint('dropped', { mode: 'number' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Production incidents ingested from the org's incident tooling. The
 * user points their Alertmanager / PagerDuty / Datadog webhook at
 * `POST /api/reports/incidents` (machine `reporting:ingest` scope). Each incident
 * carries its external id, the affected `environment`, when it opened, and when
 * it was resolved (nullable — a later resolve updates it). DORA correlates each
 * incident to the most recent successful deploy to `environment` within
 * `DORA_INCIDENT_WINDOW_HOURS`, turning it into an automated post-deploy failure
 * (Change Failure Rate) and a real recovery time (`resolved_at − opened_at` MTTR).
 * `incident_id` is UNIQUE per org so a resolve re-post is an idempotent upsert.
 *
 * @table incidents
 */
export const incident = pgTable('incidents', {
  id: uuid('id').primaryKey().defaultRandom(),
  // External incident id from the source system (PagerDuty/Datadog/Alertmanager).
  // Unique PER ORG (see incidentOrgUnique) — the idempotency + upsert key.
  incidentId: varchar('incident_id', { length: 255 }).notNull(),
  orgId: varchar('org_id', { length: 255 }).notNull(),
  // Affected deploy environment (e.g. "production"). Correlated to a deploy env.
  environment: varchar('environment', { length: 255 }).notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  // NULL while the incident is open; a later resolve webhook sets it (idempotent
  // upsert). `resolved_at − opened_at` is the real MTTR for the correlated deploy.
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  severity: varchar('severity', { length: 50 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  // Correlation scan: most-recent-deploy-before-open lookups group by (org, env)
  // and range on opened_at.
  orgEnvOpenedIdx: index('incidents_org_env_opened_idx').on(table.orgId, table.environment, table.openedAt),
  // Idempotent upsert / dedup: one row per (org, incident_id). A resolve re-post
  // updates resolved_at instead of inserting a duplicate.
  orgIncidentUnique: uniqueIndex('incidents_org_incident_unique').on(table.orgId, table.incidentId),
}));

/**
 * Per-org DORA computation + retention overrides. One row per org (org_id PK).
 * `incidentWindowHours` overrides the global `DORA_INCIDENT_WINDOW_HOURS`
 * used to correlate an ingested incident to the most recent successful deploy.
 * `eventRetentionDays` / `doraRetentionDays` override the global reporting
 * retention windows for the split sweep — standard events (`environment IS NULL`)
 * vs DORA source (deploy stages + `deployment_outcomes` + `incidents`). Any NULL /
 * absent value falls back to its env default. Set self-serve by an org admin via
 * `PUT /api/reports/settings/incidents`. This table is itself never purged.
 *
 * @table dora_settings
 */
export const doraSettings = pgTable('dora_settings', {
  orgId: varchar('org_id', { length: 255 }).primaryKey(),
  incidentWindowHours: integer('incident_window_hours'),
  // Retention overrides (days). NULL ⇒ use the global env default
  // (REPORTING_EVENT_RETENTION_DAYS / REPORTING_DORA_RETENTION_DAYS).
  eventRetentionDays: integer('event_retention_days'),
  doraRetentionDays: integer('dora_retention_days'),
  /**
   * Stakeholder-report POLICY — admin-owned, deliberately NOT on
   * `report_definitions`. A lead composes the report; who may receive it is the
   * org's call, so a lead cannot widen their own report's audience.
   *
   * Sharing starts OFF: minting a public link turns internal delivery numbers
   * into a URL anyone holding it can read, which is a decision an admin makes
   * once for the org, not a checkbox on every report.
   */
  reportExternalSharing: boolean('report_external_sharing').default(false).notNull(),
  /** Allowed recipient domains. NULL ⇒ org members only, no external addresses. */
  reportRecipientDomains: jsonb('report_recipient_domains').$type<string[]>(),
  /** An external address needs an admin's approval before anything is delivered. */
  reportRequireApproval: boolean('report_require_approval').default(true).notNull(),
  // `report_snapshot_retention_days` was DELETED here. It promised a per-org override for
  // how long a published report's snapshot is kept, and it was UNREACHABLE in both
  // directions: no route ever wrote it and no sweep ever read it, so an admin could not
  // set it and it would not have mattered if they had. Snapshot lifetime comes from the
  // run's own `purge_after` (reporting-retention.ts), and the per-org dimension is the
  // TIER plus the retention / DORA-history packs.
  /**
   * Optional, OFF by default: minutes the org reckons it saves per pipeline
   * created, for the adoption section. Off by default because a
   * platform-supplied number here would be the platform marking its own homework;
   * it only means anything when the customer chose it.
   */
  timeSavedMinutesPerPipeline: integer('time_saved_minutes_per_pipeline'),
  /**
   * The org's needs-attention thresholds, overriding the defaults PER FIELD.
   *
   * One jsonb rather than five columns: the set is closed and small, it is read as a
   * unit by exactly one evaluator, and an org that sets one threshold must keep the
   * defaults for the other four — which a partial object expresses directly and five
   * nullable columns would only imply.
   *
   * Configurable at all because 90% success is a crisis for a deploy pipeline and
   * unremarkable for a flaky integration suite somebody is already rewriting; a
   * platform-imposed number would be wrong for one of them by construction.
   */
  reportAttentionThresholds: jsonb('report_attention_thresholds').$type<Record<string, number>>(),
  /**
   * When this org spent its ONE free watermarked report preview.
   *
   * Once, ever, and never reset — not per month, not per user. The preview exists so a
   * lead can see their own numbers in the format before asking anyone to pay for it,
   * which takes exactly one report; a renewable preview is just the product for free.
   * Stored as the INSTANT rather than a boolean so support can answer "when did they
   * try it" without a separate audit lookup.
   */
  reportPreviewUsedAt: timestamp('report_preview_used_at', { withTimezone: true }),
  /**
   * The `occurredAt` of the last APPLIED Stakeholder Reports entitlement push.
   *
   * A watermark, so an out-of-order push cannot resume an account whose add-on lapsed:
   * billing's legs are best-effort and retried, so "lapsed at 10:00" and "renewed at
   * 10:05" can arrive in either order, and applying the older one last would leave a
   * lapsed account producing reports (or a paying one paused).
   */
  reportEntitlementSyncedAt: timestamp('report_entitlement_synced_at', { withTimezone: true }),
  /**
   * The org's DEFAULT report timezone and week start, which a new report is created with.
   *
   * On the report policy rather than on the platform org, because platform's organization
   * has no timezone concept to extend and inventing one there would give the same setting
   * two owners. An admin sets it once (`org_settings:write`, the same gate as the rest of the
   * policy) and every lead's new report starts correct instead of starting in UTC and
   * being noticed a week later, when a Monday report has put Sunday evening's deploys in
   * the wrong week.
   *
   * NULL ⇒ the deployment default. Per-report values always win: a distributed team can
   * have one report cut in Chicago and another in Berlin.
   */
  reportDefaultTimezone: varchar('report_default_timezone', { length: 64 }),
  reportDefaultWeekStart: varchar('report_default_week_start', { length: 10 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * TypeScript types representing database rows
 */
export type Pipeline = typeof pipeline.$inferSelect;
export type PipelineInsert = typeof pipeline.$inferInsert;

export type PipelineRegistry = typeof pipelineRegistry.$inferSelect;
export type PipelineRegistryInsert = typeof pipelineRegistry.$inferInsert;

export type PipelineEvent = typeof pipelineEvent.$inferSelect;
export type PipelineEventInsert = typeof pipelineEvent.$inferInsert;

export type DeploymentOutcome = typeof deploymentOutcome.$inferSelect;
export type DeploymentOutcomeInsert = typeof deploymentOutcome.$inferInsert;

export type IngestHealth = typeof ingestHealth.$inferSelect;
export type IngestHealthInsert = typeof ingestHealth.$inferInsert;

export type Incident = typeof incident.$inferSelect;
export type IncidentInsert = typeof incident.$inferInsert;

export type DoraSettings = typeof doraSettings.$inferSelect;
export type DoraSettingsInsert = typeof doraSettings.$inferInsert;

/**
 * Helper types for working with partial updates
 */
export type PipelineUpdate = Partial<Omit<PipelineInsert, 'id' | 'createdAt' | 'createdBy'>>;
