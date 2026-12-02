-- ============================================================================
-- Complete Updated Database Schema for pipeline_builder
-- Includes ALL required columns for pipelines and plugins tables
-- ============================================================================
-- NOTE: Subscription tiers (developer | pro | team | enterprise), per-tier
-- quota limits (incl. the `seats` limit), and billing plans are NOT stored in
-- Postgres — they live in MongoDB (quota, billing, and platform services). Seat
-- enforcement is applied live at invite time against org membership. See
-- packages/api-core/src/types/plan-tiers.ts and mongodb-init.js. This file
-- carries only the pipeline_builder relational schema (pipelines, plugins, …).
-- ============================================================================

\connect pipeline_builder

-- ============================================================================
-- Application login role (what makes row-level security actually enforce)
-- ============================================================================
-- This script runs as the bootstrap superuser (POSTGRES_USER). That role OWNS
-- every object created below, and a superuser bypasses row-level security
-- unconditionally — even on tables with FORCE ROW LEVEL SECURITY. So services
-- must never connect as it. They connect as the role named by DB_USER, created
-- here as NOSUPERUSER NOBYPASSRLS, owning nothing and holding only DML grants
-- (see "Application role grants" at the end of this file). Because it is not
-- the owner, the RLS policies apply to it with or without FORCE. The superuser
-- is kept for this init script, backup/restore and manual DDL only.
--
-- The name and password come from the postgres container's environment
-- (DB_USER / DB_PASSWORD, the same values the services use), read with psql's
-- \getenv so no credential lives in this file. Init fails loudly if either is
-- missing, or if DB_USER names a superuser / BYPASSRLS role.
\getenv pb_app_user DB_USER
\getenv pb_app_password DB_PASSWORD
\if :{?pb_app_user}
\else
\set pb_app_user ''
\endif
\if :{?pb_app_password}
\else
\set pb_app_password ''
\endif
-- \gset swallows the result row so the password is never echoed to the init log.
SELECT set_config('pb.app_user', :'pb_app_user', false) AS pb_app_user_set,
       set_config('pb.app_password', :'pb_app_password', false) AS pb_app_password_set \gset
\unset pb_app_password
\unset pb_app_password_set

DO $$
DECLARE
    app_user     TEXT := current_setting('pb.app_user');
    app_password TEXT := current_setting('pb.app_password');
BEGIN
    IF app_user = '' OR app_password = '' THEN
        RAISE EXCEPTION 'postgres-init: DB_USER and DB_PASSWORD must be set in the postgres container environment (the application role cannot be created without them)';
    END IF;
    IF app_user = current_user
       OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_user AND (rolsuper OR rolbypassrls)) THEN
        RAISE EXCEPTION 'postgres-init: DB_USER (%) must be a dedicated non-superuser role, not the bootstrap superuser (%); superusers bypass row-level security', app_user, current_user;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_user) THEN
        EXECUTE format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', app_user, app_password);
    ELSE
        EXECUTE format('CREATE ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', app_user, app_password);
    END IF;
END $$;
SELECT set_config('pb.app_password', '', false) AS pb_app_password_cleared \gset

-- ============================================================================
-- Replication role (read replicas)
-- ============================================================================
-- The login pg_basebackup and the standbys' walreceiver use. It is NOT the
-- application role and NOT the superuser:
--
--   * The application role is created NOREPLICATION above, deliberately — a
--     role that can stream WAL can read every row in the cluster regardless of
--     row-level security, because replication operates below RLS entirely.
--     Granting REPLICATION to the role the services log in as would hand every
--     service a way around tenant isolation.
--   * The bootstrap superuser could do it, but then the standby would hold
--     superuser credentials for the sole purpose of copying WAL.
--
-- So: LOGIN REPLICATION, and nothing else. No CREATEDB, no CREATEROLE, no
-- BYPASSRLS, and no grants on any table — a replication connection does not use
-- them. This role cannot run an ordinary query against application data.
--
-- OPTIONAL, like the public-directory reader: with DB_REPLICATION_PASSWORD
-- unset the role is not created and the standby's seeding step fails loudly
-- rather than silently starting a second, independent cluster. That is the
-- intended behaviour on a deploy with no replica configured.
\getenv pb_repl_user DB_REPLICATION_USER
\getenv pb_repl_password DB_REPLICATION_PASSWORD
\if :{?pb_repl_user}
\else
\set pb_repl_user ''
\endif
\if :{?pb_repl_password}
\else
\set pb_repl_password ''
\endif
SELECT set_config('pb.repl_user', :'pb_repl_user', false) AS pb_repl_user_set,
       set_config('pb.repl_password', :'pb_repl_password', false) AS pb_repl_password_set \gset
\unset pb_repl_password
\unset pb_repl_password_set

DO $$
DECLARE
    repl_user     TEXT := current_setting('pb.repl_user');
    repl_password TEXT := current_setting('pb.repl_password');
BEGIN
    IF repl_user = '' OR repl_password = '' THEN
        RAISE NOTICE 'postgres-init: DB_REPLICATION_USER/PASSWORD unset; not creating a replication role (read replicas disabled)';
        RETURN;
    END IF;
    -- Must not collide with the application role: that role is NOREPLICATION on
    -- purpose, and an ALTER here would silently grant it REPLICATION and with
    -- it the ability to read every tenant's rows below RLS.
    IF repl_user = current_setting('pb.app_user') THEN
        RAISE EXCEPTION 'postgres-init: DB_REPLICATION_USER must not equal DB_USER; the application role is NOREPLICATION deliberately (replication streams WAL, which bypasses row-level security)';
    END IF;
    IF repl_user = current_user THEN
        RAISE EXCEPTION 'postgres-init: DB_REPLICATION_USER (%) must not be the bootstrap superuser (%)', repl_user, current_user;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = repl_user) THEN
        EXECUTE format('ALTER ROLE %I WITH LOGIN REPLICATION NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L', repl_user, repl_password);
    ELSE
        EXECUTE format('CREATE ROLE %I WITH LOGIN REPLICATION NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L', repl_user, repl_password);
    END IF;
END $$;
SELECT set_config('pb.repl_password', '', false) AS pb_repl_password_cleared \gset

-- ============================================================================
-- Create update trigger function
-- ============================================================================

CREATE OR REPLACE FUNCTION update_modified_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE 'plpgsql';

-- ============================================================================
-- PLUGINS TABLE (Complete with all columns)
-- ============================================================================

CREATE TABLE IF NOT EXISTS plugins (    -- Identity & Audit Fields
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Plugin Information
    name VARCHAR(255) NOT NULL,
    description TEXT,
    keywords JSONB NOT NULL DEFAULT '[]',
    category VARCHAR(50) NOT NULL DEFAULT 'unknown',
    version VARCHAR(50) NOT NULL DEFAULT '1.0.0',
    metadata JSONB NOT NULL DEFAULT '{}',

    -- Build Configuration
    plugin_type VARCHAR(50) NOT NULL DEFAULT 'CodeBuildStep',
    compute_type VARCHAR(50) NOT NULL DEFAULT 'SMALL',
    timeout INTEGER,
    failure_behavior VARCHAR(10) NOT NULL DEFAULT 'fail'
                             CHECK (failure_behavior IN ('fail', 'warn', 'ignore')),
    secrets JSONB NOT NULL DEFAULT '[]',
    dockerfile TEXT,
    build_type VARCHAR(20) NOT NULL DEFAULT 'build_image',
    primary_output_directory VARCHAR(28),

    -- Supply chain (set by the build worker after push + sign + SBOM attest; NULL
    -- for plugins with no image). Synth pins CodeBuild to image_digest, never the
    -- mutable name:version tag. image_source: 'built' (BuildKit provenance) vs
    -- 'uploaded' (a prebuilt image.tar the platform never saw built).
    image_digest VARCHAR(71) CONSTRAINT plugin_image_digest_check
                             CHECK (image_digest IS NULL OR image_digest ~ '^sha256:[0-9a-f]{64}$'),
    image_source VARCHAR(10) CONSTRAINT plugin_image_source_check
                             CHECK (image_source IS NULL OR image_source IN ('built', 'uploaded')),

    -- Runtime Configuration
    env JSONB NOT NULL DEFAULT '{}',
    build_args JSONB NOT NULL DEFAULT '{}',
    install_commands TEXT[] NOT NULL DEFAULT '{}',
    commands TEXT[] NOT NULL DEFAULT '{}',

    -- Spec contract (persisted from the validated spec, not just checked):
    -- required_* list the {{ pipeline.metadata.X }} / {{ pipeline.vars.X }} keys
    -- a pipeline must supply; *_types declare their coercion type. smoke_test is
    -- the spec's smoke-test declaration. network_egress is the declared outbound
    -- hostname list (spec `network.egress`), shown to consumers and diffed in review.
    required_metadata JSONB NOT NULL DEFAULT '[]',
    required_vars JSONB NOT NULL DEFAULT '[]',
    metadata_types JSONB NOT NULL DEFAULT '{}',
    vars_types JSONB NOT NULL DEFAULT '{}',
    smoke_test JSONB,
    network_egress JSONB NOT NULL DEFAULT '[]',

    -- Documentation (README stored as the source markdown AND pre-sanitized
    -- HTML, rendered once at upload so no read path renders untrusted markdown).
    readme_md TEXT,
    readme_html TEXT,
    license VARCHAR(64),                -- SPDX identifier
    changelog TEXT,
    homepage_url VARCHAR(2048),
    source_url VARCHAR(2048),
    -- icon: curated key {key, badge?}; uploaded_icon: storage keys of the
    -- re-encoded WebP renditions (never the raw upload, never SVG).
    icon JSONB,
    uploaded_icon JSONB,

    -- Catalog metadata (detected from the package, then accepted or edited):
    -- summary is the card one-liner; display_name falls back to name when NULL.
    -- metadata_sources records per descriptive field where its value came from
    -- ('spec' | 'readme' | 'dockerfile' | 'derived' | 'user').
    summary VARCHAR(160),
    display_name VARCHAR(100),
    documentation_url VARCHAR(2048),
    metadata_sources JSONB NOT NULL DEFAULT '{}',

    -- Vulnerability scan (grype over the SBOM at build; nightly rescan) and
    -- the image's effective USER. NULL = not scanned / not an image plugin.
    vuln_critical INTEGER,
    vuln_high INTEGER,
    vuln_medium INTEGER,
    vuln_low INTEGER,
    -- The critical/high findings grype reports a fixed version for — what the
    -- platform floor PLUGIN_VULN_MAX_FINDINGS gates on. NULL = unscanned.
    vuln_critical_fixable INTEGER,
    vuln_high_fixable INTEGER,
    scanned_at TIMESTAMPTZ,
    -- Set by the nightly rescan while the fixable criticals exceed the floor
    -- (cleared when resolved): {gated, high, maxFindings, failOn?, kev?, findings[]}.
    scan_flagged_at TIMESTAMPTZ,
    scan_flag JSONB,
    -- The LAST rescan's findings, written whether or not the gating flag tripped.
    -- `scan_flag` is set only while fixable criticals exceed the floor, so a
    -- version carrying only High findings stored nothing — and the vulnerability
    -- report section, whose job is to show Critical AND High exposure, had no
    -- source to read. What a report SHOWS and what a build REFUSES are different
    -- questions.
    scan_summary JSONB,
    run_as_root BOOLEAN,

    -- Version lifecycle. breaking: publisher-marked major that `latest`
    -- installs never cross without re-approval. frozen_at: set the moment a
    -- publish request references this version; re-upload is then refused (409).
    -- yanked_at / deprecated_at are the authoritative lifecycle timestamps
    -- (lifecycle 'yanked' / 'deprecated' mirror them for catalog filtering).
    breaking BOOLEAN NOT NULL DEFAULT false,
    frozen_at TIMESTAMPTZ,
    yanked_at TIMESTAMPTZ,
    yank_reason TEXT,
    deprecated_at TIMESTAMPTZ,
    deprecation_message TEXT,

    -- Developer-portal catalog metadata (ownership / lifecycle / classification)
    owner_id TEXT,
    owner_type VARCHAR(10) CHECK (owner_type IN ('user', 'team')),
    -- Plugins additionally carry 'yanked' (pipelines/templates do not).
    lifecycle VARCHAR(20) NOT NULL DEFAULT 'production'
                        CHECK (lifecycle IN ('experimental', 'production', 'deprecated', 'yanked')),
    criticality VARCHAR(10) CHECK (criticality IN ('low', 'medium', 'high', 'critical')),
    labels JSONB NOT NULL DEFAULT '{}',
    links JSONB NOT NULL DEFAULT '[]',

    -- Access Control & Status. The shared three-rung sharing ladder:
    --   private — only the author (created_by) sees or edits it
    --   org     — everyone in the owning org sees it
    --   public  — the org and its teams; from the system org, every org
    visibility VARCHAR(10) NOT NULL DEFAULT 'private'
                        CHECK (visibility IN ('private', 'org', 'public')),
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,

    -- Soft Delete
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,

    -- Quota period (resetAt) this version's `plugins` slot was charged to at
    -- upload; NULL when none was charged or it was already refunded. Delete and
    -- purge refund conditionally on it, then clear it.
    quota_reset_at TIMESTAMPTZ,

    -- Kept build context (nightly CVE remediation): the version's ZIP copied to
    -- the plugin-sources bucket at store time (<orgId>/<pluginId>/<version>/<sha256>.zip), its SHA-256
    -- (checked before any rebuild; a mismatch fails closed), size, and when it
    -- was kept. source_kind 'none' = no kept source (a prebuilt-image upload, or
    -- a source lost after a restore): overlay-only remediation.
    source_key TEXT,
    source_sha256 VARCHAR(64) CONSTRAINT plugin_source_sha256_check
                        CHECK (source_sha256 IS NULL OR source_sha256 ~ '^[0-9a-f]{64}$'),
    source_size_bytes BIGINT,
    source_kind VARCHAR(10) NOT NULL DEFAULT 'none' CONSTRAINT plugin_source_kind_check
                        CHECK (source_kind IN ('zip', 'none')),
    source_kept_at TIMESTAMPTZ,
    -- Set on every version a by-name delete (DELETE /plugins/by-name/:name)
    -- soft-deleted; by-name restore and purge act on that batch only.
    delete_batch_id UUID,
    -- Automatic tidying (docs/plugin-publishing.md "Automatic tidying"):
    -- last_used_at = when POST /plugins/lookup last resolved the version, at
    -- most hourly; tidy_kept_at = the owner's Keep or a restore restarted the
    -- clock; tidy_warned_at / tidy_deactivate_after = the digest warning and the
    -- deactivation date it announced; tidy_deactivated_at = tidying set
    -- is_active = false, and an exact pin still resolves it with a warning.
    last_used_at TIMESTAMPTZ,
    tidy_kept_at TIMESTAMPTZ,
    tidy_warned_at TIMESTAMPTZ,
    tidy_deactivate_after TIMESTAMPTZ,
    tidy_deactivated_at TIMESTAMPTZ,
    -- 'zip' carries key + checksum + size; 'none' carries none of them.
    CONSTRAINT plugin_source_coherence_check
        CHECK ((source_kind = 'zip' AND source_key IS NOT NULL AND source_sha256 IS NOT NULL AND source_size_bytes IS NOT NULL)
            OR (source_kind = 'none' AND source_key IS NULL AND source_sha256 IS NULL AND source_size_bytes IS NULL))
);

-- ============================================================================
-- PIPELINES TABLE (Complete with all columns)
-- ============================================================================

CREATE TABLE IF NOT EXISTS pipelines (    -- Identity & Audit Fields
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Pipeline Information
    project VARCHAR(255) NOT NULL,
    organization VARCHAR(255) NOT NULL,
    pipeline_name VARCHAR(255),
    description TEXT,
    keywords JSONB NOT NULL DEFAULT '[]',
    -- How this pipeline came to exist, stamped by whichever create path made it.
    -- Nothing in a stored config says how it was authored, and the adoption
    -- section's whole question is whether the golden paths are being used.
    creation_source VARCHAR(20)
        CONSTRAINT pipeline_creation_source_check
        CHECK (creation_source IS NULL OR creation_source IN ('manual', 'template', 'ai', 'bulk', 'cdk')),
    props JSONB NOT NULL DEFAULT '{}',

    -- Developer-portal catalog metadata (ownership / lifecycle / classification)
    owner_id TEXT,
    owner_type VARCHAR(10) CHECK (owner_type IN ('user', 'team')),
    lifecycle VARCHAR(20) NOT NULL DEFAULT 'production'
                        CHECK (lifecycle IN ('experimental', 'production', 'deprecated')),
    criticality VARCHAR(10) CHECK (criticality IN ('low', 'medium', 'high', 'critical')),
    labels JSONB NOT NULL DEFAULT '{}',
    links JSONB NOT NULL DEFAULT '[]',

    -- Access Control & Status. The shared three-rung sharing ladder:
    --   private — only the author (created_by) sees or edits it
    --   org     — everyone in the owning org sees it
    --   public  — the org and its teams; from the system org, every org
    visibility VARCHAR(10) NOT NULL DEFAULT 'private'
                        CHECK (visibility IN ('private', 'org', 'public')),
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,

    -- Soft Delete
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,

    -- Plugin security fixes election (nightly CVE remediation, Stage 3):
    -- inherit (the org's pluginRemediation.rollout), off, propose or apply.
    remediation_upgrades VARCHAR(10) NOT NULL DEFAULT 'inherit'
        CONSTRAINT pipeline_remediation_upgrades_check
        CHECK (remediation_upgrades IN ('inherit', 'off', 'propose', 'apply'))
);

-- ============================================================================
-- PIPELINE TEMPLATES TABLE (Golden-path parameterized starters)
-- ============================================================================

CREATE TABLE IF NOT EXISTS pipeline_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    name VARCHAR(255) NOT NULL,
    description TEXT,
    keywords JSONB NOT NULL DEFAULT '[]',
    category VARCHAR(50) NOT NULL DEFAULT 'general',

    -- Template body (BuilderProps with {{ vars.* }} placeholders) + input contract
    props JSONB NOT NULL DEFAULT '{}',
    inputs JSONB NOT NULL DEFAULT '[]',

    -- Developer-portal catalog metadata
    owner_id TEXT,
    owner_type VARCHAR(10) CHECK (owner_type IN ('user', 'team')),
    lifecycle VARCHAR(20) NOT NULL DEFAULT 'production'
                        CHECK (lifecycle IN ('experimental', 'production', 'deprecated')),
    criticality VARCHAR(10) CHECK (criticality IN ('low', 'medium', 'high', 'critical')),
    labels JSONB NOT NULL DEFAULT '{}',
    links JSONB NOT NULL DEFAULT '[]',

    -- Access Control & Status. The shared three-rung sharing ladder:
    --   private — only the author (created_by) sees or edits it
    --   org     — everyone in the owning org sees it
    --   public  — shared beyond the org (parent org's teams; the system org's
    --             public templates are the golden-path catalog every org sees)
    visibility VARCHAR(10) NOT NULL DEFAULT 'private'
                        CHECK (visibility IN ('private', 'org', 'public')),
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,

    -- Soft Delete
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS pipeline_template_org_id_idx ON pipeline_templates(org_id);
CREATE INDEX IF NOT EXISTS pipeline_template_active_idx ON pipeline_templates(is_active);
CREATE INDEX IF NOT EXISTS pipeline_template_category_idx ON pipeline_templates(category);
CREATE INDEX IF NOT EXISTS pipeline_template_org_visibility_active_idx ON pipeline_templates(org_id, visibility, is_active);
-- Drives the "my private drafts" leg of the visibility predicate.
CREATE INDEX IF NOT EXISTS pipeline_template_created_by_idx ON pipeline_templates(org_id, created_by);
CREATE INDEX IF NOT EXISTS pipeline_template_owner_idx ON pipeline_templates(org_id, owner_id);
CREATE INDEX IF NOT EXISTS pipeline_template_lifecycle_idx ON pipeline_templates(org_id, lifecycle);
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_template_name_org_unique ON pipeline_templates(name, org_id);

-- ============================================================================
-- MESSAGES TABLE (Internal messaging between organizations and system org)
-- ============================================================================

CREATE TABLE IF NOT EXISTS messages (    -- Identity & Audit Fields
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Threading
    thread_id UUID,

    -- Message Routing
    recipient_org_id VARCHAR(255) NOT NULL,

    -- Optional per-user targeting WITHIN the recipient org (NULL = whole org
    -- sees it). Enforced in buildMessageConditions against the viewer's userId.
    recipient_user_id VARCHAR(255),

    -- Message Content
    message_type VARCHAR(20) NOT NULL DEFAULT 'conversation'
                        CHECK (message_type IN ('conversation', 'announcement')),
    -- Logical channel/inbox bucket (e.g. 'support', 'help'). NULL for
    -- org-to-org conversations that don't belong to a channel.
    channel VARCHAR(50),
    subject VARCHAR(500) NOT NULL,
    content TEXT NOT NULL,
    -- Set when the author edits the content after sending (NULL = never edited).
    -- Distinct from updated_at (which also moves on read-receipt/system updates).
    edited_at TIMESTAMPTZ,

    -- Status
    -- read_by is the per-participant read-receipt map: orgId → ISO timestamp.
    -- Empty {} means nobody has read it yet.
    read_by JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- hidden_by is the per-participant INBOX map: orgId → ISO timestamp, set
    -- when an org removes a message from its own view. The message itself is
    -- untouched — the other participants, the retention sweep and the audit
    -- trail all still see it — so this is NOT a delete and never destroys the
    -- other side's copy of a conversation.
    hidden_by JSONB NOT NULL DEFAULT '{}'::jsonb,
    priority VARCHAR(20) NOT NULL DEFAULT 'normal'
                        CHECK (priority IN ('normal', 'high', 'urgent')),

    -- Messages carry NO sharing rung: visibility is the bespoke sender /
    -- recipient / broadcast predicate (plus per-user recipient_user_id
    -- narrowing) in buildMessageConditions. The sharing column this replaced
    -- was written as a hardcoded 'private' and never read.
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,

    -- Soft Delete
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    -- Groups the rows one conversation delete tombstoned (root + cascaded
    -- replies) so restoring the root restores exactly that set. Cleared on restore.
    delete_batch_id UUID
);

-- ============================================================================
-- PIPELINE REGISTRY TABLE (Maps deployed CodePipeline ARNs to org IDs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS pipeline_registry (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pipeline_id UUID NOT NULL,
    org_id VARCHAR(255) NOT NULL,
    pipeline_name VARCHAR(255) NOT NULL,
    region VARCHAR(30),
    project VARCHAR(255),
    organization VARCHAR(255),
    last_deployed TIMESTAMPTZ,
    stack_name VARCHAR(255),
    -- Set when the recorded names (the ones ACTUALLY deployed: the CLI's synth,
    -- the first event's CodePipeline name) differ from the names the pipeline
    -- record derives: { expected: {pipelineName, stackName}, actual: {...} }.
    -- Pipeline runners address the derived names. NULL = they agree.
    identity_mismatch JSONB,
    -- The runner (pipeline_runners.id) that starts/stops this pipeline. Set by
    -- a single match (discovery, rediscovery, the background probe at
    -- registration, Find runner again) or a verified run; cleared when the
    -- runner is revoked or reports the pipeline's `pb.pipeline-id` tag
    -- missing/mismatched. NULL = not linked (Run goes to discovery).
    runner_id UUID,
    -- The last probe's outcome, written by every probe. The detail holds runner
    -- LABELS only ({ runnersChecked, matched, errorCode }), never an account id.
    runner_link_status VARCHAR(16) NOT NULL DEFAULT 'unlinked'
                        CHECK (runner_link_status IN ('linked', 'unlinked', 'not_found', 'ambiguous', 'checking')),
    runner_link_checked_at TIMESTAMPTZ,
    runner_link_detail JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- PIPELINE RUNNERS (cross-account execution: a Lambda in a CUSTOMER account)
-- ============================================================================
-- An ACCOUNT CONNECTOR (`infra setup-account`): its row id is the connector id
-- (the signed request's `aud`, never changes) and `label` its free-text name.
-- The platform holds no AWS access and no credential for it — only how to reach
-- it, and the AWS account it was pinned to (`aws_account_id`, recorded from its
-- first reply). Delivery is PUSH: the pipeline service POSTs a
-- signed run request to `function_url` (a Lambda Function URL or API Gateway
-- endpoint), a secret of the owning org, and the answer is the HTTP response.
-- Register-then-deploy: a runner is created `pending` (no URL yet), its stack is
-- deployed with its id, and the URL is set by a PATCH that must answer a signed
-- ping — only then is it `active`. Pending runners older than 24 h are swept.

CREATE TABLE IF NOT EXISTS pipeline_runners (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    -- The connector's name: free text, 1-64 characters, no control characters
    -- (api-core runnerLabelError); unique per org among non-revoked connectors,
    -- ignoring case (index below). Editable from the dashboard at any time.
    label VARCHAR(64) NOT NULL,
    function_url TEXT,
    share_with_teams BOOLEAN NOT NULL DEFAULT true,
    version VARCHAR(32),
    regions TEXT[] NOT NULL DEFAULT '{}',
    health VARCHAR(16) NOT NULL DEFAULT 'healthy'
                        CHECK (health IN ('healthy', 'unreachable')),
    status VARCHAR(16) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'active', 'revoked')),
    consecutive_failures INT NOT NULL DEFAULT 0,
    created_by VARCHAR(255),
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    last_delivery_at TIMESTAMPTZ,
    -- What the runner's bundle reported in its last pong (`deploy:1`: deploys
    -- enabled), and the pipeline-name prefixes its stack allows (`*` = all).
    -- The platform never signs a gated action for a runner without its capability.
    capabilities TEXT[] NOT NULL DEFAULT '{}',
    pipeline_prefixes TEXT[] NOT NULL DEFAULT '{}',
    -- Teams this runner is shared with may also DEPLOY through it (off by default).
    share_deploys_with_teams BOOLEAN NOT NULL DEFAULT false,
    -- Pinning: the AWS account and home region the connector first answered
    -- from, and (while set) the DIFFERENT account / home region a later reply
    -- came from — nothing is delivered until an admin confirms it (confirm-account).
    aws_account_id VARCHAR(12),
    aws_home_region VARCHAR(32),
    account_mismatch_id VARCHAR(12),
    home_region_mismatch VARCHAR(32),
    -- EventBridge reporting health from its last events:1 pong.
    reporting_failed_events INT,
    reporting_last_event_at TIMESTAMPTZ
);

-- One signed run request (start / stop / discovery probe / deploy / undeploy)
-- for a runner. The row is the durable state; the `runner-dispatch` BullMQ job
-- (jobId = id) only drives push delivery. A deploy / undeploy the runner
-- accepted is `deploying` / `undeploying` until the sweep's signed
-- deploy_status poll sees its CodeBuild job finish.
CREATE TABLE IF NOT EXISTS pipeline_run_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    pipeline_id UUID NOT NULL,
    action VARCHAR(10) NOT NULL CHECK (action IN ('start', 'stop', 'probe', 'deploy', 'undeploy')),
    execution_id VARCHAR(100),
    parent_request_id UUID,
    requested_by VARCHAR(255) NOT NULL,
    requested_at TIMESTAMPTZ DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'delivering', 'started', 'stopped', 'failed', 'expired',
                                          'deploying', 'deployed', 'cancelled', 'undeploying', 'undeployed')),
    runner_id UUID,
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    last_delivery_error VARCHAR(64),
    result_execution_id VARCHAR(100),
    error_code VARCHAR(64),
    -- When the runner accepted a start/stop (the dispatcher's success verdict);
    -- NULL until then, and for every request that was never accepted.
    accepted_at TIMESTAMPTZ,
    -- The target of pipeline_runner_deploys' (request_id, org_id) key: a deploy
    -- half can only name a request of its own org (FK checks bypass RLS).
    CONSTRAINT pipeline_run_requests_id_org_uq UNIQUE (id, org_id)
);

-- The deploy half of a `deploy` / `undeploy` run request: what the runner's
-- CodeBuild job runs, where it is, and the job's credentials. `grant_hash` is
-- the sha256 (hex) of the single-use job grant (`pb_dg_...`), the only form the
-- grant is kept in clear; `grant_enc` is the grant under the org's
-- encryptSecret (re-signed on a redelivery), wiped at the exchange and at any
-- terminal status. `session_hash` is the sha256 of the session token
-- (`pb_ds_...`) the exchange issued, nulled at any terminal status. `build_id`
-- is `<project>:<uuid>` (no account id). No route, log, audit entry or export
-- carries grant_enc, grant_hash or session_hash.
CREATE TABLE IF NOT EXISTS pipeline_runner_deploys (
    request_id UUID PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    pipeline_id UUID NOT NULL,
    region VARCHAR(30) NOT NULL,
    pipeline_name VARCHAR(255) NOT NULL,
    stack_name VARCHAR(255) NOT NULL,
    image_digest VARCHAR(80) NOT NULL,
    toolchain_release VARCHAR(50) NOT NULL,
    build_id VARCHAR(255),
    stage VARCHAR(16) NOT NULL DEFAULT 'queued'
          CONSTRAINT pipeline_runner_deploys_stage_check
          CHECK (stage IN ('queued', 'starting', 'authenticating', 'fetching', 'prechecking', 'cleaning',
                           'synthesizing', 'deploying', 'registering', 'removing', 'done')),
    deadline_at TIMESTAMPTZ,
    next_poll_at TIMESTAMPTZ,
    grant_hash VARCHAR(64),
    grant_enc TEXT,
    grant_expires_at TIMESTAMPTZ NOT NULL,
    grant_used_at TIMESTAMPTZ,
    session_hash VARCHAR(64),
    session_expires_at TIMESTAMPTZ,
    cancel_requested_at TIMESTAMPTZ,
    cancelled_by VARCHAR(255),
    result_code VARCHAR(64),
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Tied to its request AND that request's org: a row can never carry another
    -- org's id for a request (RLS reads it by org_id).
    CONSTRAINT pipeline_runner_deploys_request_fk FOREIGN KEY (request_id, org_id)
        REFERENCES pipeline_run_requests(id, org_id) ON DELETE CASCADE
);

-- ============================================================================
-- PIPELINE RUNNER SIGNING KEYS (one Ed25519 key set per owning org)
-- ============================================================================
-- Every runner-key change draws `runner_key_version` from this one sequence
-- (key rows and key-settings rows alike). An org's key version is the MAX over
-- the rows of its effective-key chain (itself + ancestors); it only ever rises
-- (rows are never deleted outside an org purge), so each replica's 60 s poll
-- catches any change a pub/sub message missed.
CREATE SEQUENCE IF NOT EXISTS pipeline_runner_key_version_seq;

-- `private_key_enc`: the PKCS#8 PEM as a JSON EncryptedBlob (encryptSecret,
-- per-org HKDF or per-org KMS). NULL exactly when retired (CHECK). It never
-- leaves the pipeline service: no route, log, audit entry or org export.
-- States: next (published, signs from activates_at) -> active (signs) ->
-- retiring (published until retire_after) -> retired (kept for audit, wiped).
-- At most one next, one active and one retiring per org (partial unique indexes).
CREATE TABLE IF NOT EXISTS pipeline_runner_signing_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    kid VARCHAR(64) NOT NULL,
    public_jwk JSONB NOT NULL,
    private_key_enc TEXT,
    state VARCHAR(16) NOT NULL
          CONSTRAINT pipeline_runner_signing_keys_state_check
          CHECK (state IN ('next', 'active', 'retiring', 'retired')),
    activates_at TIMESTAMPTZ NOT NULL,
    retire_after TIMESTAMPTZ,
    retired_at TIMESTAMPTZ,
    retired_reason VARCHAR(16)
          CONSTRAINT pipeline_runner_signing_keys_retired_reason_check
          CHECK (retired_reason IS NULL OR retired_reason IN ('finished', 'revoked', 'cancelled', 'mode_switch')),
    runner_key_version BIGINT NOT NULL DEFAULT nextval('pipeline_runner_key_version_seq'),
    age_reminder_sent_at TIMESTAMPTZ,
    age_followup_sent_at TIMESTAMPTZ,
    created_by VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pipeline_runner_signing_keys_wiped_check
        CHECK ((state = 'retired') = (private_key_enc IS NULL)),
    CONSTRAINT pipeline_runner_signing_keys_retire_after_check
        CHECK (state <> 'retiring' OR retire_after IS NOT NULL)
);

-- An org's key mode. A missing row = `inherit` for a sub-organization, `own`
-- for a root org. During a transition (to_own, to_inherit, ancestry) the
-- previous effective key org's keys stay published for this org's runners
-- until transition_until; signing moves to the new effective key org at
-- switch_at. effective_key_org_id = the effective key org as last resolved
-- (how the sweep notices an ancestry change).
CREATE TABLE IF NOT EXISTS pipeline_runner_key_settings (
    org_id VARCHAR(255) PRIMARY KEY,
    mode VARCHAR(16) NOT NULL
         CONSTRAINT pipeline_runner_key_settings_mode_check
         CHECK (mode IN ('inherit', 'own')),
    mode_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_key_org_id VARCHAR(255),
    transition_kind VARCHAR(16),
    previous_key_org_id VARCHAR(255),
    switch_at TIMESTAMPTZ,
    transition_until TIMESTAMPTZ,
    runner_key_version BIGINT NOT NULL DEFAULT nextval('pipeline_runner_key_version_seq'),
    updated_by VARCHAR(255),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pipeline_runner_key_settings_transition_check CHECK (
        (transition_kind IS NULL AND previous_key_org_id IS NULL AND switch_at IS NULL AND transition_until IS NULL)
        OR (transition_kind IN ('to_own', 'to_inherit', 'ancestry') AND switch_at IS NOT NULL AND transition_until IS NOT NULL)
    )
);

-- An org's DEFAULT account connector: the runner a deploy, the Source
-- connection listing and a repository read use when nothing more specific
-- chooses one (an explicit choice, then the pipeline's last deploy runner, then
-- this). One row per org. A team may name one of its parent's connectors shared
-- with it for deploys. Revoking a connector, or its owner un-sharing it, deletes
-- the defaults on it; deleting the connector row cascades them away. A missing
-- row with exactly one eligible connector = that connector, implicitly.
CREATE TABLE IF NOT EXISTS pipeline_runner_defaults (
    org_id VARCHAR(255) PRIMARY KEY,
    runner_id UUID NOT NULL REFERENCES pipeline_runners(id) ON DELETE CASCADE,
    set_by VARCHAR(255) NOT NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The deployment-wide runner switches: at most one row (the PK can only hold
-- TRUE); a missing row = not paused. `deliveries_paused` is the system-org
-- "Pause all pipeline runs" toggle: nothing is signed or delivered and runs
-- answer 409 RUNNERS_UNAVAILABLE while it is on. System-org only (RLS).
CREATE TABLE IF NOT EXISTS pipeline_runner_platform_settings (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE
              CONSTRAINT pipeline_runner_platform_settings_singleton_check CHECK (singleton),
    deliveries_paused BOOLEAN NOT NULL DEFAULT false,
    paused_at TIMESTAMPTZ,
    paused_by VARCHAR(255),
    pause_reason TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- PIPELINE EVENTS TABLE (Execution and build events for reporting)
-- ============================================================================

CREATE TABLE IF NOT EXISTS pipeline_events (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pipeline_id UUID,
    org_id VARCHAR(255) NOT NULL,
    event_source VARCHAR(50) NOT NULL
                        CHECK (event_source IN ('codepipeline', 'codebuild', 'plugin-build')),
    event_type VARCHAR(50) NOT NULL
                        CHECK (event_type IN ('PIPELINE', 'STAGE', 'ACTION', 'BUILD')),
    status VARCHAR(20) NOT NULL,
    execution_id VARCHAR(255),
    stage_name VARCHAR(255),
    action_name VARCHAR(255),
    error_message TEXT,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    duration_ms INTEGER,
    -- DORA deploy-attribution (nullable; populated at ingest when present).
    -- `environment` marks a real deployment; commit_sha/ref capture the source.
    commit_sha VARCHAR(255),
    commit_ref VARCHAR(255),
    environment VARCHAR(255),
    -- DORA true-lead-time attribution: oldest unshipped commit time +
    -- shipped-commit count. Nullable; unresolvable sources leave them NULL.
    commit_timestamp TIMESTAMPTZ,
    commit_count INTEGER,
    -- Per-plugin runtime telemetry: the plugin an ACTION/BUILD event ran,
    -- joined at ingest from pipeline_step_manifests on (pipeline_id,
    -- stage_name, action_name). NULL for non-plugin actions / unrecorded synths.
    plugin_publisher VARCHAR(39),
    -- The publisher's id (handles change; the listing stats join on this).
    plugin_publisher_id UUID,
    plugin_name VARCHAR(255),
    plugin_version VARCHAR(50),
    -- What KIND of thing broke, for a failed action. Assigned at INGEST by the
    -- failure classifier: the error text is scrubbed and eventually swept, so a
    -- category derived later would have nothing to read — and the AI summary is
    -- shown the category, never the raw error.
    failure_category VARCHAR(30),
    -- The managed toolchain release a synth / self-mutation ACTION ran on,
    -- stamped at ingest from the PLATFORM's deployed step manifest (its
    -- build-image entry) — never from the payload or a pipeline tag. NULL on
    -- every other row. The canary gate and the Affected view read it.
    toolchain_release VARCHAR(50),
    -- Provenance: the EventBridge event id the forwarder received this state
    -- change as (NULL for plugin-build events, which have no AWS origin), and
    -- the access-key id of the ingest credential that wrote the row. A key ID,
    -- never the secret — it is what lets a forged or misrouted row name the
    -- credential behind it.
    source_event_id VARCHAR(128),
    ingest_key_id VARCHAR(255),
    detail JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- Developer-portal catalog indexes (plugins + pipelines)
-- ============================================================================
-- owner = "my services" view, lifecycle = catalog filter. The catalog columns
-- and their enum CHECKs are declared in the CREATE TABLE statements above.
CREATE INDEX IF NOT EXISTS plugin_owner_idx ON plugins(org_id, owner_id);
CREATE INDEX IF NOT EXISTS plugin_lifecycle_idx ON plugins(org_id, lifecycle);
CREATE INDEX IF NOT EXISTS pipeline_owner_idx ON pipelines(org_id, owner_id);
CREATE INDEX IF NOT EXISTS pipeline_lifecycle_idx ON pipelines(org_id, lifecycle);

-- ============================================================================
-- DASHBOARDS + DASHBOARD PANELS (user-editable observability dashboards)
-- ============================================================================
--
-- Mirror of the drizzle schema in
-- packages/pipeline-data/src/database/drizzle-schema.ts. The drizzle migration
-- is the runtime source of truth for the platform service; this block exists
-- so a fresh deploy that hasn't run the migration yet still has the tables
-- present (matches what we do for plugins, pipelines, compliance, etc.).

CREATE TABLE IF NOT EXISTS dashboards (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    name VARCHAR(150) NOT NULL,
    description TEXT,

    -- react-grid-layout coordinate set keyed by panel id.
    layout_json JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Visibility ladder: private → just creator, org → same-org members,
    -- public → every authenticated user (used for the 5 default dashboards).
    visibility VARCHAR(10) NOT NULL DEFAULT 'private'
                    CHECK (visibility IN ('private', 'org', 'public')),

    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

-- Listing is org-scoped and visibility-filtered, so both columns get indexed.
CREATE INDEX IF NOT EXISTS dashboard_org_visibility_idx
    ON dashboards(org_id, visibility) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS dashboard_created_by_idx
    ON dashboards(created_by) WHERE deleted_at IS NULL;

-- Same-org duplicate-name guard (soft-deleted rows excluded so reuse works).
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_org_name_unique
    ON dashboards(org_id, name) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS dashboard_panels (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dashboard_id UUID NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
    -- Catalog key, validated server-side against api/ops-center/src/observability/catalog.ts
    query_key VARCHAR(100) NOT NULL,
    -- 'stat' | 'line' | 'table' | 'stacked-bar' (renderer falls back to 'line' on unknown)
    viz_kind VARCHAR(30) NOT NULL DEFAULT 'line',
    title VARCHAR(200) NOT NULL,
    -- Tailwind col-span tier (1-12; only 3/4/6/8/9/12 are renderable)
    span INTEGER NOT NULL DEFAULT 6,
    group_by VARCHAR(50),
    format VARCHAR(20),
    -- 0-based render order within the dashboard
    position INTEGER NOT NULL DEFAULT 0
);

-- The render path is "fetch all panels for dashboard X in order".
CREATE INDEX IF NOT EXISTS dashboard_panel_dashboard_position_idx
    ON dashboard_panels(dashboard_id, position);

-- updated_at trigger (matches the pattern other tables use)
DROP TRIGGER IF EXISTS update_dashboards_modtime ON dashboards;
CREATE TRIGGER update_dashboards_modtime
    BEFORE UPDATE ON dashboards
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- per-org operator-authored alert rules.
-- ============================================================================
-- Materialized into a Prometheus rule_files YAML via the platform endpoint
-- GET /api/observability/alert-rules/materialized.yml. Tenancy gate: the
-- API rejects expressions that don't substring-contain org_id="<orgId>".
CREATE TABLE IF NOT EXISTS org_alert_rules (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    name VARCHAR(100) NOT NULL,
    expr TEXT NOT NULL,
    for_duration VARCHAR(20) NOT NULL DEFAULT '5m',
    severity VARCHAR(20) NOT NULL DEFAULT 'warning'
                    CHECK (severity IN ('warning', 'critical')),
    summary TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',

    enabled BOOLEAN NOT NULL DEFAULT true,

    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS org_alert_rule_org_enabled_idx
    ON org_alert_rules(org_id, enabled) WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS org_alert_rule_org_name_uq
    ON org_alert_rules(org_id, name) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS update_org_alert_rules_modtime ON org_alert_rules;
CREATE TRIGGER update_org_alert_rules_modtime
    BEFORE UPDATE ON org_alert_rules
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- ORG ALERT DESTINATIONS (multi-tenant alerting routing table)
-- ============================================================================
--
-- Mirror of drizzle schema in
-- packages/pipeline-data/src/database/drizzle-schema.ts. Routes Alertmanager
-- webhooks tagged with `tenancy=org` to the destinations each org has
-- configured.

CREATE TABLE IF NOT EXISTS org_alert_destinations (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Channel + target. Slack: webhook URL. Webhook: HTTPS URL. In-app: ignored.
    channel VARCHAR(20) NOT NULL
                    CHECK (channel IN ('slack', 'webhook', 'in-app', 'email')),
    target TEXT NOT NULL DEFAULT '',
    label VARCHAR(100) NOT NULL,

    min_severity VARCHAR(10) NOT NULL DEFAULT 'warning'
                    CHECK (min_severity IN ('warning', 'critical')),
    enabled BOOLEAN NOT NULL DEFAULT true,

    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS org_alert_destination_org_idx
    ON org_alert_destinations(org_id, enabled) WHERE deleted_at IS NULL;

DROP TRIGGER IF EXISTS update_org_alert_destinations_modtime ON org_alert_destinations;
CREATE TRIGGER update_org_alert_destinations_modtime
    BEFORE UPDATE ON org_alert_destinations
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- ALERT DESTINATION STATUS (per-destination delivery health)
-- ============================================================================
--
-- Mirror of drizzle schema in
-- packages/pipeline-data/src/database/schema/alert.ts. Written best-effort by
-- ops-center's alert relay after every delivery attempt; operational state
-- (ops-center's retention sweep drops a row unattempted for 30 days).

CREATE TABLE IF NOT EXISTS alert_destination_status (
    destination_id VARCHAR(64) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    channel VARCHAR(20) NOT NULL,
    last_attempt_at TIMESTAMPTZ NOT NULL,
    last_ok BOOLEAN NOT NULL,
    last_error_kind VARCHAR(20)
                    CHECK (last_error_kind IS NULL OR last_error_kind IN ('timeout', 'rejected', 'unreachable', 'unknown-channel')),
    last_success_at TIMESTAMPTZ,
    last_failure_at TIMESTAMPTZ,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    notified_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS alert_destination_status_last_attempt_idx
    ON alert_destination_status(last_attempt_at);
CREATE INDEX IF NOT EXISTS alert_destination_status_org_idx
    ON alert_destination_status(org_id);

-- ============================================================================
-- Triggers for automatic updated_at timestamp
-- ============================================================================

DROP TRIGGER IF EXISTS update_plugins_modtime ON plugins;
-- A write that changes ONLY last_used_at (automatic tidying's hourly use stamp)
-- is bookkeeping: it leaves updated_at alone, so an editor's optimistic
-- concurrency token stays valid. Every other write bumps it as before.
CREATE TRIGGER update_plugins_modtime 
    BEFORE UPDATE ON plugins 
    FOR EACH ROW 
    WHEN (NEW.last_used_at IS NOT DISTINCT FROM OLD.last_used_at
          OR (to_jsonb(NEW) - ARRAY['last_used_at', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['last_used_at', 'updated_at']))
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipelines_modtime ON pipelines;
CREATE TRIGGER update_pipelines_modtime
    BEFORE UPDATE ON pipelines
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_messages_modtime ON messages;
CREATE TRIGGER update_messages_modtime
    BEFORE UPDATE ON messages
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipeline_registry_modtime ON pipeline_registry;
CREATE TRIGGER update_pipeline_registry_modtime
    BEFORE UPDATE ON pipeline_registry
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipeline_runners_modtime ON pipeline_runners;
CREATE TRIGGER update_pipeline_runners_modtime
    BEFORE UPDATE ON pipeline_runners
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipeline_runner_signing_keys_modtime ON pipeline_runner_signing_keys;
CREATE TRIGGER update_pipeline_runner_signing_keys_modtime
    BEFORE UPDATE ON pipeline_runner_signing_keys
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipeline_runner_key_settings_modtime ON pipeline_runner_key_settings;
CREATE TRIGGER update_pipeline_runner_key_settings_modtime
    BEFORE UPDATE ON pipeline_runner_key_settings
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_pipeline_runner_platform_settings_modtime ON pipeline_runner_platform_settings;
CREATE TRIGGER update_pipeline_runner_platform_settings_modtime
    BEFORE UPDATE ON pipeline_runner_platform_settings
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- Indexes for Performance
-- ============================================================================

-- Plugins indexes
CREATE INDEX IF NOT EXISTS idx_plugins_org_id
    ON plugins(org_id) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_name
    ON plugins(name) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_name_version
    ON plugins(name, version) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_visibility
    ON plugins(visibility) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_is_default
    ON plugins(name, is_default) WHERE is_default = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_category
    ON plugins(category);

CREATE INDEX IF NOT EXISTS idx_plugins_is_active
    ON plugins(is_active) WHERE deleted_at IS NULL;


-- Plugins composite indexes (matching Drizzle schema)
CREATE INDEX IF NOT EXISTS plugin_org_visibility_active_idx
    ON plugins(org_id, visibility, is_active);

-- Drives the "my private drafts" leg of the visibility predicate.
CREATE INDEX IF NOT EXISTS plugin_created_by_idx
    ON plugins(org_id, created_by);

CREATE INDEX IF NOT EXISTS idx_plugins_org_created
    ON plugins(org_id, created_at DESC) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plugins_org_name
    ON plugins(org_id, name) WHERE deleted_at IS NULL;

-- By-name restore / purge find the batch a by-name delete stamped.
CREATE INDEX IF NOT EXISTS plugin_delete_batch_idx
    ON plugins(org_id, delete_batch_id) WHERE delete_batch_id IS NOT NULL;

-- Plugins unique constraint (required for ON CONFLICT upsert in plugin upload)
CREATE UNIQUE INDEX IF NOT EXISTS plugin_name_version_org_unique
    ON plugins(name, version, org_id);

-- Plugins version format check
DO $$ BEGIN
    ALTER TABLE plugins ADD CONSTRAINT plugin_version_check
        CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Pipelines indexes
CREATE INDEX IF NOT EXISTS idx_pipelines_org_id
    ON pipelines(org_id) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_project
    ON pipelines(project) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_organization
    ON pipelines(organization) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_project_org
    ON pipelines(project, organization) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_visibility
    ON pipelines(visibility) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_is_default
    ON pipelines(project, organization, is_default)
    WHERE is_default = true AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pipelines_is_active
    ON pipelines(is_active) WHERE deleted_at IS NULL;

-- Pipelines composite indexes (matching Drizzle schema)
CREATE INDEX IF NOT EXISTS pipeline_org_visibility_active_idx
    ON pipelines(org_id, visibility, is_active);

-- Drives the "my private drafts" leg of the visibility predicate.
CREATE INDEX IF NOT EXISTS pipeline_created_by_idx
    ON pipelines(org_id, created_by);

CREATE INDEX IF NOT EXISTS idx_pipelines_org_created
    ON pipelines(org_id, created_at DESC) WHERE deleted_at IS NULL;

-- Pipelines unique constraint (required for ON CONFLICT upsert in pipeline create)
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_project_org_unique
    ON pipelines(project, organization, org_id);

-- Pipeline Registry indexes
-- pipeline_id is UNIQUE — the registry upsert uses ON CONFLICT (pipeline_id),
-- which requires a unique index to match against.
CREATE UNIQUE INDEX IF NOT EXISTS registry_pipeline_id_idx
    ON pipeline_registry(pipeline_id);

CREATE INDEX IF NOT EXISTS registry_org_id_idx
    ON pipeline_registry(org_id);

CREATE INDEX IF NOT EXISTS registry_org_region_idx
    ON pipeline_registry(org_id, region);

-- Pipeline runner / run request indexes
CREATE INDEX IF NOT EXISTS pipeline_runners_org_idx
    ON pipeline_runners(org_id, status);
-- One name per org among its non-revoked connectors, ignoring case: the CLI
-- finds a connector by its id or name (409 RUNNER_LABEL_TAKEN).
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runners_org_label_uq
    ON pipeline_runners(org_id, lower(label)) WHERE status <> 'revoked';
CREATE INDEX IF NOT EXISTS pipeline_run_requests_runner_status_idx
    ON pipeline_run_requests(runner_id, status);
CREATE INDEX IF NOT EXISTS pipeline_run_requests_status_expiry_idx
    ON pipeline_run_requests(status, expires_at);
CREATE INDEX IF NOT EXISTS pipeline_run_requests_pipeline_idx
    ON pipeline_run_requests(org_id, pipeline_id);
-- At most ONE pending (queued|delivering) start per pipeline: two simultaneous
-- Re-runs cannot both enqueue; the loser's insert fails 23505 and it reuses
-- the winner's request.
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_run_requests_one_pending_start_uq
    ON pipeline_run_requests(pipeline_id)
    WHERE action = 'start' AND status IN ('queued', 'delivering');
-- At most ONE active (queued|delivering|deploying) deploy per pipeline: a
-- second Deploy reuses it (same runner) or answers 409 DEPLOY_IN_PROGRESS.
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_run_requests_one_active_deploy_uq
    ON pipeline_run_requests(pipeline_id)
    WHERE action = 'deploy' AND status IN ('queued', 'delivering', 'deploying');
CREATE INDEX IF NOT EXISTS pipeline_runner_deploys_pipeline_idx
    ON pipeline_runner_deploys(org_id, pipeline_id);
CREATE INDEX IF NOT EXISTS pipeline_runner_deploys_poll_idx
    ON pipeline_runner_deploys(next_poll_at) WHERE next_poll_at IS NOT NULL;

-- Runner signing keys: a kid names one key on the whole deployment; at most
-- one next, one active and one retiring key per org (a concurrent second
-- rotate loses with 23505 and answers 409).
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runner_signing_keys_kid_uq
    ON pipeline_runner_signing_keys(kid);
CREATE INDEX IF NOT EXISTS pipeline_runner_signing_keys_org_state_idx
    ON pipeline_runner_signing_keys(org_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runner_signing_keys_one_next_uq
    ON pipeline_runner_signing_keys(org_id) WHERE state = 'next';
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runner_signing_keys_one_active_uq
    ON pipeline_runner_signing_keys(org_id) WHERE state = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runner_signing_keys_one_retiring_uq
    ON pipeline_runner_signing_keys(org_id) WHERE state = 'retiring';

-- Pipeline Events indexes
-- No single-column org_id / pipeline_id index: each is the LEADING column of a
-- non-partial composite below (event_org_type_created_idx,
-- event_pipeline_type_started_idx), which serves the same lookups. No bare
-- event_type / status index either: both are low-cardinality and every query
-- pairs them with a selective column (org_id, pipeline_id, toolchain_release,
-- plugin_*, a time range) that has its own index.
-- execution_id stays: its only composite (event_exec_commit_ts_idx) is PARTIAL
-- (commit_timestamp IS NOT NULL), so it cannot serve a plain execution_id probe
-- (e.g. DORA's `d.execution_id = o.execution_id AND d.event_type = 'STAGE'`).
CREATE INDEX IF NOT EXISTS event_execution_id_idx
    ON pipeline_events(execution_id);

CREATE INDEX IF NOT EXISTS event_created_at_idx
    ON pipeline_events(created_at);

CREATE INDEX IF NOT EXISTS event_org_type_created_idx
    ON pipeline_events(org_id, event_type, created_at);

CREATE INDEX IF NOT EXISTS event_org_source_status_idx
    ON pipeline_events(org_id, event_source, status);

-- The toolchain canary gate's scan: one release's stamped runs over a window.
-- Partial: only synth / self-mutation rows carry a release. Matches the drizzle
-- event_toolchain_release_idx.
CREATE INDEX IF NOT EXISTS event_toolchain_release_idx
    ON pipeline_events(toolchain_release, created_at)
    WHERE toolchain_release IS NOT NULL;

-- DORA deploy-scoped reads (partial: only PIPELINE events tagged with an
-- environment). event_type is included because the events Lambda tags every
-- event of a deployed pipeline (STAGE/ACTION too), so it restores selectivity.
CREATE INDEX IF NOT EXISTS event_env_type_started_idx
    ON pipeline_events(environment, event_type, started_at)
    WHERE environment IS NOT NULL;

-- started_at range scans: every Category-1 report and the default run-based
-- DORA path filters event_type='PIPELINE' AND started_at BETWEEN ... joined on
-- pipeline_id, but event_org_type_created_idx is on created_at, not started_at.
-- This composite serves the join-driven scan by pipeline_id. Matches the drizzle
-- event_pipeline_type_started_idx.
CREATE INDEX IF NOT EXISTS event_pipeline_type_started_idx
    ON pipeline_events(pipeline_id, event_type, started_at);

-- DORA deploy-basis scan: deployment frequency / deploy-time CFR /
-- lead time group deploy-stage events by environment over a completed_at window.
CREATE INDEX IF NOT EXISTS event_org_env_completed_idx
    ON pipeline_events(org_id, environment, completed_at);

-- DORA lead time: the `exec_commits` CTE probes commit-carrying events by
-- execution_id and takes MIN(commit_timestamp). Partial + execution_id-leading so
-- the IN-list probe is an index scan and the MIN comes from the index, instead of
-- a full scan of pipeline_events per DORA query. A bare index on commit_timestamp
-- would not serve this: nothing filters on a commit_timestamp RANGE.
CREATE INDEX IF NOT EXISTS event_exec_commit_ts_idx
    ON pipeline_events(execution_id, commit_timestamp)
    WHERE commit_timestamp IS NOT NULL;

-- Per-plugin runtime reporting (success rate / duration per plugin version):
-- partial, so the bulk of non-plugin events is never indexed.
CREATE INDEX IF NOT EXISTS event_plugin_idx
    ON pipeline_events(plugin_publisher, plugin_name, plugin_version, completed_at)
    WHERE plugin_name IS NOT NULL;
-- Listing adoption / success rate (the plugin stats sweep), keyed on the publisher id.
CREATE INDEX IF NOT EXISTS event_plugin_publisher_id_idx
    ON pipeline_events(plugin_publisher_id, plugin_name, completed_at)
    WHERE plugin_publisher_id IS NOT NULL;

-- Idempotency dedup for at-least-once EventBridge/SQS re-deliveries (and BullMQ
-- plugin-build re-runs): the partial UNIQUE index used as the ON CONFLICT DO
-- NOTHING arbiter in reporting-service.ingestEvents and recordBuildEvent. Without
-- it, ON CONFLICT DO NOTHING has no constraint to match and silently inserts
-- duplicates. COALESCE the nullable parts because Postgres treats NULLs as
-- DISTINCT in a unique index — PIPELINE/STAGE/BUILD events leave stage_name/
-- action_name (and plugin-build, pipeline_id) NULL, so a plain unique index never
-- dedups them. Must match the drizzle `event_dedup_idx` expression index.
-- Partial on `source_event_id IS NULL`: an event that carries an EventBridge id
-- dedups on that id alone (`event_source_event_idx` below), because the composite
-- key repeats for a genuine stage/action RETRY in the same execution (same key,
-- new EventBridge id) and must not swallow it. Only events without one (the
-- plugin-build re-runs) dedup on the composite key.
CREATE UNIQUE INDEX IF NOT EXISTS event_dedup_idx
    ON pipeline_events (
        coalesce(pipeline_id::text, ''),
        execution_id,
        event_type,
        status,
        coalesce(stage_name, ''),
        coalesce(action_name, '')
    )
    WHERE execution_id IS NOT NULL AND source_event_id IS NULL;

-- Strongest dedup key when the producer has one: an EventBridge event id is
-- unique per AWS state change, so an SQS redelivery or a DLQ redrive of the same
-- event collapses here even when the composite key above could not (no
-- execution_id). Partial: plugin-build events carry none. Second ON CONFLICT DO
-- NOTHING arbiter for ingestEvents. Must match the drizzle `event_source_event_idx`.
CREATE UNIQUE INDEX IF NOT EXISTS event_source_event_idx
    ON pipeline_events (source_event_id)
    WHERE source_event_id IS NOT NULL;

-- ============================================================================
-- DEPLOYMENT OUTCOMES (manual post-deploy failed/restored markers — DORA)
-- ============================================================================
-- Feeds the post-deploy Change Failure Rate component and real MTTR
-- (restored − deployed). Correlated to a deploy execution by execution_id.
CREATE TABLE IF NOT EXISTS deployment_outcomes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    execution_id VARCHAR(255) NOT NULL,
    org_id VARCHAR(255) NOT NULL,
    environment VARCHAR(255),
    outcome VARCHAR(20) NOT NULL CHECK (outcome IN ('failed', 'restored')),
    at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS deployment_outcomes_org_env_idx
    ON deployment_outcomes(org_id, environment);
CREATE INDEX IF NOT EXISTS deployment_outcomes_execution_idx
    ON deployment_outcomes(execution_id);
-- Idempotent re-marking: one row per (org, execution, outcome) — a duplicate
-- POST is an upsert (refreshes `at`), a failed→restored pair stays two rows.
-- org_id leads: under forced RLS an index without it lets one org's row (which
-- the other org cannot see) collide with, and block, another org's upsert.
CREATE UNIQUE INDEX IF NOT EXISTS deployment_outcomes_org_execution_outcome_unique
    ON deployment_outcomes(org_id, execution_id, outcome);

-- ============================================================================
-- INGEST HEALTH (per-org events-Lambda forwarded/dropped/last-seen — DORA)
-- ============================================================================
CREATE TABLE IF NOT EXISTS ingest_health (
    org_id VARCHAR(255) PRIMARY KEY,
    last_event_at TIMESTAMPTZ,
    forwarded BIGINT,
    dropped BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- INCIDENTS (production incidents webhooked from PagerDuty/Datadog/Alertmanager
-- — automated post-deploy CFR + real MTTR — DORA)
-- ============================================================================
-- Ingested via POST /api/reports/incidents (machine `reporting:ingest` scope).
-- DORA correlates each incident to the most recent successful deploy to its
-- `environment` with completed_at <= opened_at within DORA_INCIDENT_WINDOW_HOURS,
-- turning it into a post-deploy failure (CFR) and a real recovery time
-- (resolved_at - opened_at) for MTTR. incident_id is UNIQUE PER ORG so a later
-- resolve re-post is an idempotent upsert (updates resolved_at).
CREATE TABLE IF NOT EXISTS incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id VARCHAR(255) NOT NULL,
    org_id VARCHAR(255) NOT NULL,
    environment VARCHAR(255) NOT NULL,
    opened_at TIMESTAMPTZ NOT NULL,
    resolved_at TIMESTAMPTZ,
    severity VARCHAR(50) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS incidents_org_env_opened_idx
    ON incidents(org_id, environment, opened_at);
-- Idempotent upsert / dedup: one row per (org, incident_id). A resolve re-post
-- updates resolved_at instead of inserting a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS incidents_org_incident_unique
    ON incidents(org_id, incident_id);

-- ============================================================================
-- DORA SETTINGS (per-org overrides for DORA computation)
-- ============================================================================
-- One row per org. `incident_window_hours` overrides the global
-- DORA_INCIDENT_WINDOW_HOURS used to correlate an ingested incident to the most
-- recent successful deploy (a NULL/absent row falls back to the env default).
-- Set self-serve by an org admin via PUT /api/reports/settings/incidents.
CREATE TABLE IF NOT EXISTS dora_settings (
    org_id VARCHAR(255) PRIMARY KEY,
    incident_window_hours INTEGER,
    -- Per-org retention overrides (days). NULL => use the global env
    -- default (REPORTING_EVENT_RETENTION_DAYS / REPORTING_DORA_RETENTION_DAYS).
    -- event_retention_days governs standard events (pipeline_events WHERE
    -- environment IS NULL); dora_retention_days governs the DORA source (deploy
    -- stages + deployment_outcomes + incidents). This table is never purged.
    event_retention_days INTEGER,
    dora_retention_days INTEGER,
    -- Stakeholder-report POLICY, admin-owned. These are deliberately not on
    -- report_definitions: a lead must not be able to widen their own report's
    -- audience. Sharing is OFF until an admin opts in, and an address outside
    -- report_recipient_domains is refused at the recipient-add route.
    --   report_external_sharing  -- may a lead mint a public share link at all
    --   report_recipient_domains -- JSON array of allowed email domains; NULL =>
    --                               org members only, no external addresses
    --   report_require_approval  -- an external address needs an admin's approval
    --                               before it can be delivered to
    report_external_sharing BOOLEAN NOT NULL DEFAULT FALSE,
    report_recipient_domains JSONB,
    report_require_approval BOOLEAN NOT NULL DEFAULT TRUE,
    -- How long a published report's SNAPSHOT is kept, INDEPENDENT of the raw-event
    -- purge. They must be separate: the whole reason a snapshot exists is that a
    -- manager can still read last quarter's report after its events are gone.
    -- Optional, OFF by default: minutes the org reckons it saves per pipeline
    -- created, for the adoption section. A platform-supplied number here would be
    -- the platform marking its own homework.
    time_saved_minutes_per_pipeline INTEGER,
    -- The org's needs-attention thresholds, overriding the defaults PER FIELD. One
    -- jsonb rather than five columns: an org that sets one threshold keeps the
    -- defaults for the other four, which a partial object says outright.
    report_attention_thresholds JSONB,
    -- When this org spent its ONE free watermarked report preview. Once, ever, never
    -- reset: the preview exists so a lead can see their own numbers before asking anyone
    -- to pay, which takes one report. A renewable preview is the product for free.
    report_preview_used_at TIMESTAMPTZ,
    -- The occurredAt of the last APPLIED Stakeholder Reports entitlement push. A
    -- watermark: billing's legs are best-effort and retried, so "lapsed at 10:00" and
    -- "renewed at 10:05" can arrive in either order, and applying the older one last
    -- would leave a lapsed account producing reports (or a paying one paused).
    report_entitlement_synced_at TIMESTAMPTZ,
    -- The org's DEFAULT report timezone + week start, which a NEW report is created with.
    -- Here rather than on the platform org because platform has no timezone concept to
    -- extend, and inventing one there would give the same setting two owners. NULL => the
    -- deployment default; a per-report value always wins.
    report_default_timezone VARCHAR(64),
    report_default_week_start VARCHAR(10),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Messages indexes
CREATE INDEX IF NOT EXISTS message_org_id_idx
    ON messages(org_id);

CREATE INDEX IF NOT EXISTS message_recipient_org_id_idx
    ON messages(recipient_org_id);

CREATE INDEX IF NOT EXISTS message_thread_id_idx
    ON messages(thread_id);

CREATE INDEX IF NOT EXISTS message_message_type_idx
    ON messages(message_type);

CREATE INDEX IF NOT EXISTS message_channel_idx
    ON messages(channel);

CREATE INDEX IF NOT EXISTS message_created_at_idx
    ON messages(created_at);

CREATE INDEX IF NOT EXISTS message_active_idx
    ON messages(is_active);

CREATE INDEX IF NOT EXISTS message_read_by_idx
    ON messages USING GIN (read_by);

CREATE INDEX IF NOT EXISTS message_hidden_by_idx
    ON messages USING GIN (hidden_by);

CREATE INDEX IF NOT EXISTS message_recipient_active_created_idx
    ON messages(recipient_org_id, is_active, created_at);

-- Composite index for per-user targeted inbox lookups.
CREATE INDEX IF NOT EXISTS message_recipient_user_idx
    ON messages(recipient_org_id, recipient_user_id, is_active);
-- ============================================================================
-- Message Attachments — file/image blobs live in S3-compatible object storage
-- (RustFS); this table holds metadata + the storage key only. message_id is NULL
-- for a pending upload (uploaded but not yet attached to a sent message).
-- ============================================================================
CREATE TABLE IF NOT EXISTS message_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    message_id UUID,
    uploaded_by TEXT NOT NULL,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(128) NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key VARCHAR(512) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS message_attachment_message_id_idx
    ON message_attachments(message_id);
CREATE INDEX IF NOT EXISTS message_attachment_org_id_idx
    ON message_attachments(org_id);
CREATE INDEX IF NOT EXISTS message_org_active_idx
    ON messages(org_id, is_active);

-- ============================================================================
-- SUPPORT CASE TABLES
-- ============================================================================
-- The WORKFLOW axis of a support case. `messages` carries the conversation
-- (identity, threading, priority, read state, attachments, soft delete); what it
-- has no column for is status, ownership, resolution and the response clock.
-- Kept separate rather than widening `messages`, which also carries
-- announcements and ordinary conversations that have no status and no response
-- target.

CREATE TABLE IF NOT EXISTS support_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The root messages.id, and the CANONICAL case identity.
    thread_id UUID NOT NULL,
    -- The TENANT org, never the system org.
    org_id VARCHAR(255) NOT NULL,
    -- Per-org, customer-quotable number (rendered ACME-1042). Allocated from
    -- support_case_counters in the same transaction as this insert.
    display_number INTEGER NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'open',
    severity VARCHAR(16) NOT NULL DEFAULT 'normal',
    -- The support level held at OPEN, frozen: a mid-case downgrade must not
    -- change the promise underneath someone already waiting.
    level VARCHAR(32) NOT NULL,
    -- Opened by spending a one-time incident rather than against a contact seat.
    opened_with_incident BOOLEAN NOT NULL DEFAULT FALSE,
    -- The two owners, moving independently. NEITHER is created_by, which stays
    -- the immutable audit fact of who raised the case.
    assigned_to TEXT,
    tenant_contact TEXT,
    -- The response clock. awaiting_total_seconds is subtracted from ageing, so
    -- the tenant's silence is not counted as our delay.
    -- response_due_at is computed ONCE at open against the business calendar and
    -- never recomputed: a change to the working week or the holiday list must
    -- not move a promise already made. NULL means no published target for the
    -- level, or a calendar too broken to derive one -- never a wrong deadline.
    response_due_at TIMESTAMPTZ,
    first_response_at TIMESTAMPTZ,
    -- CSAT, 1-5, set by the TENANT once the case is closed. NULL = not rated,
    -- which is the usual state and stays distinguishable from a bad rating.
    -- Columns rather than a table because a case has exactly one rating. It is
    -- the only signal that says whether the ANSWER helped: first-response
    -- latency only says whether we answered fast, and a desk can hit every
    -- target while being bad at support.
    satisfaction INTEGER,
    satisfaction_comment TEXT,
    satisfaction_at TIMESTAMPTZ,
    awaiting_since TIMESTAMPTZ,
    awaiting_total_seconds INTEGER NOT NULL DEFAULT 0,
    closed_at TIMESTAMPTZ,
    closed_by TEXT,
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    purge_after TIMESTAMPTZ
);

-- THE queue query: every open case across ALL tenants, oldest first. The one
-- shape with no org predicate to narrow it, so the only one that scans. Partial
-- because the queue never asks about closed cases.
-- The on-call sweep's only query: premium cases with no first response whose
-- target is approaching. PARTIAL on purpose — the rows it wants are a tiny and
-- shrinking fraction (unanswered premium cases), so the index stays small while
-- the table grows, and without it the sweep is a scan every tick forever.
--
-- `response_due_at` leads because that is the range the sweep bounds on; the
-- other three predicates are in the WHERE so they cost nothing per row.
--
-- `level`, NOT `is_premium`: that column is on support_CONTACTS, where it marks
-- an upgraded contact. A case freezes the opening contact's effective level at
-- open, so the case's own promise is `level = 'support_premium'` and a later
-- change to the contact must not move it.
CREATE INDEX IF NOT EXISTS support_case_response_due_idx
    ON support_cases(response_due_at)
    WHERE level = 'support_premium' AND first_response_at IS NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS support_case_queue_idx
    ON support_cases(created_at)
    WHERE status IN ('open', 'awaiting_support') AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS support_case_org_status_idx
    ON support_cases(org_id, status);
-- The rolling-window case count behind the FAIR-USE allowance. Leading org_id
-- because the count is always scoped to an account subtree, then created_at so
-- the window is a range scan and not a filter over the org's whole history.
CREATE INDEX IF NOT EXISTS support_case_org_created_idx
    ON support_cases(org_id, created_at);
CREATE INDEX IF NOT EXISTS support_case_assigned_idx
    ON support_cases(assigned_to, status)
    WHERE assigned_to IS NOT NULL;
-- "My cases" for a contact, and the lookup that finds a departing contact's
-- open cases so they are reassigned rather than orphaned.
CREATE INDEX IF NOT EXISTS support_case_tenant_contact_idx
    ON support_cases(tenant_contact, status)
    WHERE tenant_contact IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS support_case_thread_uq
    ON support_cases(thread_id);
-- The number customers quote back is unique per org, enforced not assumed: a
-- bypassed counter becomes a failed insert instead of two cases sharing one id.
CREATE UNIQUE INDEX IF NOT EXISTS support_case_org_number_uq
    ON support_cases(org_id, display_number)
    WHERE deleted_at IS NULL;

-- Per-org allocator for display_number. Postgres sequences are global and
-- cannot be per-org without one sequence per tenant, so the counter is a row:
-- UPDATE ... SET next_number = next_number + 1 RETURNING next_number inside the
-- insert transaction, where the row lock serialises concurrent opens in one org.
CREATE TABLE IF NOT EXISTS support_case_counters (
    org_id VARCHAR(255) PRIMARY KEY,
    next_number INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The members authorised to open cases: what the per-contact price bills for.
-- The COUNT is capped against effective supportContacts at designation time,
-- the same shape seats are capped at invite time.
CREATE TABLE IF NOT EXISTS support_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    user_id TEXT NOT NULL,
    designated_by TEXT NOT NULL,
    designated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Whether this contact is UPGRADED to premium: 24x7, the 8-hour any-day
    -- target, and the only contacts who may declare urgent severity. A column on
    -- the CONTACT rather than a level on the org, because the account holds one
    -- baseline covering everyone and upgrades a subset. Without it the
    -- support_premium_contacts cap would grant a quota over nothing.
    is_premium BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT
);

-- One LIVE designation per (org, user); partial so a revoked row does not block
-- re-designating the same person later.
CREATE UNIQUE INDEX IF NOT EXISTS support_contact_org_user_uq
    ON support_contacts(org_id, user_id)
    WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS support_contact_org_active_idx
    ON support_contacts(org_id, is_active);
-- The premium SUBSET, counted against support_premium_contacts on every upgrade.
-- Partial on both flags because that is the only question asked of it.
CREATE INDEX IF NOT EXISTS support_contact_org_premium_idx
    ON support_contacts(org_id, user_id)
    WHERE is_active = TRUE AND is_premium = TRUE;

-- Canned staff replies: the vendor's own wording for recurring questions,
-- authored once and reused across every customer. SYSTEM-WIDE on purpose -- no
-- org_id, because scoping them per tenant would defeat the point -- so RLS does
-- not apply and the routes are system-admin gated on read as well as write.
CREATE TABLE IF NOT EXISTS support_canned_responses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- The picker's only query: live templates, alphabetical.
CREATE INDEX IF NOT EXISTS support_canned_active_idx
    ON support_canned_responses(is_active, title);

-- Staff-only notes. A SEPARATE TABLE rather than a flag on `messages`: messages
-- are read through one shared visibility predicate, so a flag means every read
-- path that forgets the extra condition leaks an internal note to the tenant. A
-- separate table cannot leak by omission -- it has to be joined deliberately.
CREATE TABLE IF NOT EXISTS support_case_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id UUID NOT NULL,
    -- Denormalised so a note can never be served without its tenant scope.
    org_id VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS support_case_note_case_idx
    ON support_case_notes(case_id, is_active);

-- ============================================================================
-- COMPLIANCE POLICIES TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_policies (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    name VARCHAR(255) NOT NULL,
    description TEXT,
    version VARCHAR(50) NOT NULL DEFAULT '1.0.0',
    is_template BOOLEAN NOT NULL DEFAULT false,

    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS compliance_policy_org_active_idx
    ON compliance_policies(org_id, is_active);
CREATE INDEX IF NOT EXISTS compliance_policy_template_idx
    ON compliance_policies(is_template);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_policy_name_org_version_unique
    ON compliance_policies(org_id, name, version);

-- ============================================================================
-- COMPLIANCE RULES TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_rules (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL DEFAULT '000000000000000000000001',
    created_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL DEFAULT '000000000000000000000001',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    name VARCHAR(255) NOT NULL,
    description TEXT,
    policy_id UUID REFERENCES compliance_policies(id) ON DELETE SET NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    target VARCHAR(20) NOT NULL,
    severity VARCHAR(10) NOT NULL DEFAULT 'error',

    tags JSONB NOT NULL DEFAULT '[]',

    effective_from TIMESTAMPTZ,
    effective_until TIMESTAMPTZ,

    scope VARCHAR(10) NOT NULL DEFAULT 'org',
    suppress_notification BOOLEAN NOT NULL DEFAULT false,

    -- Org -> team hierarchy: enforce this parent rule on descendant team orgs.
    propagate_to_children BOOLEAN NOT NULL DEFAULT false,

    field VARCHAR(100),
    operator VARCHAR(20),
    value JSONB,

    conditions JSONB,
    condition_mode VARCHAR(5) DEFAULT 'all',

    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS compliance_rule_org_target_active_idx
    ON compliance_rules(org_id, target, is_active);
CREATE INDEX IF NOT EXISTS compliance_rule_org_policy_idx
    ON compliance_rules(org_id, policy_id);
CREATE INDEX IF NOT EXISTS compliance_rule_priority_idx
    ON compliance_rules(priority);
CREATE INDEX IF NOT EXISTS compliance_rule_scope_idx
    ON compliance_rules(scope);
CREATE INDEX IF NOT EXISTS compliance_rule_effective_from_idx
    ON compliance_rules(effective_from);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_rule_name_org_unique
    ON compliance_rules(org_id, name);

-- Partial GIN index backing the set-tag containment query (findPublishedRuleIdsBySetTag)
-- for the compliance content add-ons (set:standard / set:advanced). Curated published
-- catalog only, so the index stays small.
CREATE INDEX IF NOT EXISTS compliance_rule_published_tags_gin_idx
    ON compliance_rules USING gin (tags jsonb_path_ops) WHERE scope = 'published';

-- Per-org watermark for the billing->compliance entitlement sync (PUT /entitlements/:orgId).
-- Billing stamps each push with occurredAt; the route skips any push not strictly newer,
-- so out-of-order deliveries can't revert a newer entitlement state. Sync metadata only.
CREATE TABLE IF NOT EXISTS compliance_entitlement_watermark (
    org_id TEXT PRIMARY KEY,
    last_occurred_at TIMESTAMPTZ NOT NULL
);

-- ============================================================================
-- COMPLIANCE RULE HISTORY TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_rule_history (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_id UUID NOT NULL REFERENCES compliance_rules(id) ON DELETE CASCADE,
    org_id VARCHAR(255) NOT NULL,
    change_type VARCHAR(20) NOT NULL,
    previous_state JSONB,
    changed_by TEXT NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS compliance_rule_history_rule_changed_idx
    ON compliance_rule_history(rule_id, changed_at);
CREATE INDEX IF NOT EXISTS compliance_rule_history_org_changed_idx
    ON compliance_rule_history(org_id, changed_at);
CREATE INDEX IF NOT EXISTS compliance_rule_history_rule_id_idx
    ON compliance_rule_history(rule_id);

-- ============================================================================
-- COMPLIANCE AUDIT LOG TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_audit_log (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    user_id TEXT NOT NULL,
    target VARCHAR(20) NOT NULL,
    action VARCHAR(20) NOT NULL,
    entity_id VARCHAR(255),
    entity_name VARCHAR(255),
    result VARCHAR(10) NOT NULL,
    violations JSONB DEFAULT '[]',
    rule_count INTEGER NOT NULL,
    scan_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS compliance_audit_org_created_idx
    ON compliance_audit_log(org_id, created_at);
-- DESC twin for the dominant newest-first audit listing (index-only scans for
-- `ORDER BY created_at DESC LIMIT n`).
CREATE INDEX IF NOT EXISTS compliance_audit_org_created_desc_idx
    ON compliance_audit_log(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS compliance_audit_org_target_result_idx
    ON compliance_audit_log(org_id, target, result);
CREATE INDEX IF NOT EXISTS compliance_audit_scan_id_idx
    ON compliance_audit_log(scan_id);

-- ============================================================================
-- COMPLIANCE EXEMPTIONS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_exemptions (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    rule_id UUID NOT NULL REFERENCES compliance_rules(id) ON DELETE CASCADE,
    entity_type VARCHAR(20) NOT NULL,
    entity_id UUID NOT NULL,
    entity_name VARCHAR(255),
    reason TEXT NOT NULL,
    approved_by TEXT,
    rejection_reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    expires_at TIMESTAMPTZ,
    -- When the pre-expiry warning went out; one warning per exemption.
    expiry_warned_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS compliance_exemption_org_rule_entity_unique
    ON compliance_exemptions(org_id, rule_id, entity_id);
CREATE INDEX IF NOT EXISTS compliance_exemption_org_status_idx
    ON compliance_exemptions(org_id, status);
CREATE INDEX IF NOT EXISTS compliance_exemption_expires_at_idx
    ON compliance_exemptions(expires_at);
CREATE INDEX IF NOT EXISTS compliance_exemption_entity_id_idx
    ON compliance_exemptions(entity_id);

-- ============================================================================
-- COMPLIANCE RULE SUBSCRIPTIONS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_rule_subscriptions (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    rule_id UUID NOT NULL REFERENCES compliance_rules(id) ON DELETE CASCADE,
    subscribed_by TEXT NOT NULL,
    subscribed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN NOT NULL DEFAULT true,
    pinned_version JSONB,
    unsubscribed_at TIMESTAMPTZ,
    unsubscribed_by TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS compliance_rule_sub_org_rule_unique
    ON compliance_rule_subscriptions(org_id, rule_id);
CREATE INDEX IF NOT EXISTS compliance_rule_sub_org_active_idx
    ON compliance_rule_subscriptions(org_id, is_active);
CREATE INDEX IF NOT EXISTS compliance_rule_sub_rule_idx
    ON compliance_rule_subscriptions(rule_id);

-- ============================================================================
-- COMPLIANCE SCANS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_scans (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    target VARCHAR(20) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    triggered_by VARCHAR(20) NOT NULL,
    user_id TEXT NOT NULL,
    total_entities INTEGER NOT NULL DEFAULT 0,
    processed_entities INTEGER NOT NULL DEFAULT 0,
    pass_count INTEGER NOT NULL DEFAULT 0,
    warn_count INTEGER NOT NULL DEFAULT 0,
    block_count INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    cancelled_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS compliance_scan_org_created_idx
    ON compliance_scans(org_id, created_at);
CREATE INDEX IF NOT EXISTS compliance_scan_org_status_idx
    ON compliance_scans(org_id, status);

-- ============================================================================
-- COMPLIANCE SCAN SCHEDULES TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_scan_schedules (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    target VARCHAR(20) NOT NULL,
    cron_expression VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_run_at TIMESTAMPTZ,
    next_run_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT
);

CREATE INDEX IF NOT EXISTS compliance_scan_schedule_active_next_idx
    ON compliance_scan_schedules(is_active, next_run_at);
CREATE INDEX IF NOT EXISTS compliance_scan_schedule_org_idx
    ON compliance_scan_schedules(org_id);

-- Compliance triggers
DROP TRIGGER IF EXISTS update_compliance_policies_modtime ON compliance_policies;
CREATE TRIGGER update_compliance_policies_modtime
    BEFORE UPDATE ON compliance_policies
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_compliance_rules_modtime ON compliance_rules;
CREATE TRIGGER update_compliance_rules_modtime
    BEFORE UPDATE ON compliance_rules
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_compliance_exemptions_modtime ON compliance_exemptions;
CREATE TRIGGER update_compliance_exemptions_modtime
    BEFORE UPDATE ON compliance_exemptions
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

DROP TRIGGER IF EXISTS update_compliance_scan_schedules_modtime ON compliance_scan_schedules;
CREATE TRIGGER update_compliance_scan_schedules_modtime
    BEFORE UPDATE ON compliance_scan_schedules
    FOR EACH ROW
    EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- Verify Schema
-- ============================================================================

\echo ''
\echo '=== PLUGINS TABLE STRUCTURE ==='
SELECT 
    column_name,
    data_type,
    character_maximum_length,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_name = 'plugins'
ORDER BY ordinal_position;

\echo ''
\echo '=== PIPELINES TABLE STRUCTURE ==='
SELECT 
    column_name,
    data_type,
    character_maximum_length,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_name = 'pipelines'
ORDER BY ordinal_position;

\echo ''
\echo '=== MESSAGES TABLE STRUCTURE ==='
SELECT
    column_name,
    data_type,
    character_maximum_length,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_name = 'messages'
ORDER BY ordinal_position;

-- ============================================================================
-- COMPLIANCE NOTIFICATION PREFERENCES (one row per org)
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_notification_preferences (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL UNIQUE,
    notify_on_block BOOLEAN NOT NULL DEFAULT true,
    notify_on_warning BOOLEAN NOT NULL DEFAULT false,
    email_enabled BOOLEAN NOT NULL DEFAULT false,
    digest_mode VARCHAR(20) NOT NULL DEFAULT 'immediate', -- immediate | daily | weekly
    digest_schedule VARCHAR(100),
    last_digest_at TIMESTAMPTZ,
    target_users JSONB, -- null = all org admins
    webhook_url VARCHAR(500),
    webhook_secret VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TRIGGER trigger_compliance_notification_preferences_updated
    BEFORE UPDATE ON compliance_notification_preferences
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();

-- ============================================================================
-- COMPLIANCE NOTIFICATION LOG (delivery history + retry queue)
-- ============================================================================

CREATE TABLE IF NOT EXISTS compliance_notification_log (    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    channel VARCHAR(20) NOT NULL, -- in-app | webhook | digest
    status VARCHAR(20) NOT NULL, -- sent | failed | pending
    payload JSONB NOT NULL,
    webhook_response_code INTEGER,
    webhook_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS compliance_notification_org_created_idx
    ON compliance_notification_log (org_id, created_at);

-- ============================================================================
-- STAKEHOLDER REPORTS (scheduled manager-facing reports)
-- ============================================================================
-- `report_runs` is the load-bearing table: the retention sweep purges raw
-- pipeline_events by tier, so without a frozen snapshot last quarter's report
-- cannot be regenerated once its events are gone — and a number a manager read
-- on Monday must still read the same on Friday.

CREATE TABLE IF NOT EXISTS report_definitions (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    -- Runs re-check THIS user's permissions; a scheduled run has no caller.
    owner_id TEXT NOT NULL,
    name VARCHAR(200) NOT NULL,
    template VARCHAR(40) NOT NULL,
    sections JSONB NOT NULL DEFAULT '[]',
    cadence VARCHAR(20) NOT NULL,
    -- Periods are cut in THIS zone, never the database session's.
    timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
    week_start VARCHAR(10) NOT NULL DEFAULT 'monday',
    scope JSONB NOT NULL,
    recipients JSONB NOT NULL DEFAULT '[]',
    auto_send BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    paused_reason VARCHAR(30),
    next_run_at TIMESTAMPTZ,
    last_run_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    purge_after TIMESTAMPTZ,
    CONSTRAINT report_definition_cadence_check
        CHECK (cadence IN ('weekly', 'monthly', 'quarterly')),
    CONSTRAINT report_definition_template_check
        CHECK (template IN ('weekly_delivery', 'monthly_health', 'quarterly_review')),
    CONSTRAINT report_definition_week_start_check
        CHECK (week_start IN ('monday', 'sunday')),
    CONSTRAINT report_definition_paused_reason_check
        CHECK (paused_reason IS NULL OR paused_reason IN ('entitlement', 'owner_inactive', 'permission_lost'))
);

CREATE INDEX IF NOT EXISTS report_definition_org_idx
    ON report_definitions (org_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS report_definition_owner_idx
    ON report_definitions (owner_id) WHERE deleted_at IS NULL;
-- The scheduler's claim scan: due, live, unpaused definitions only.
CREATE INDEX IF NOT EXISTS report_definition_due_idx
    ON report_definitions (next_run_at) WHERE deleted_at IS NULL AND is_active = true;
CREATE INDEX IF NOT EXISTS report_definition_purge_idx
    ON report_definitions (purge_after) WHERE deleted_at IS NOT NULL;

CREATE TRIGGER trigger_report_definitions_updated
    BEFORE UPDATE ON report_definitions
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();

CREATE TABLE IF NOT EXISTS report_runs (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    definition_id VARCHAR(255) NOT NULL,
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    period_label VARCHAR(20) NOT NULL,
    -- Regenerating a period produces N+1 and supersedes the old row rather than
    -- overwriting it: a manager who already read v1 must still be able to see it.
    version INTEGER NOT NULL DEFAULT 1,
    status VARCHAR(20) NOT NULL DEFAULT 'drafting',
    snapshot JSONB,
    ai_draft TEXT,
    lead_notes TEXT,
    -- The ASKS: what the lead needs a decision on, from whom, by when. Separate
    -- from lead_notes because they are the only part of a report with a recipient
    -- and a deadline — buried in narrative, a request for a decision reads as
    -- commentary and gets no answer.
    failure_reason TEXT,
    -- What happened when this run was DELIVERED: counts per channel, and the notes a
    -- lead needs to read ("no outbound email is configured, so 12 recipients were not
    -- mailed"). On the run because the question is asked days later about one specific
    -- report, and lead_notes is frozen at publish -- which is when delivery happens.
    delivery JSONB,
    published_by TEXT,
    published_at TIMESTAMPTZ,
    superseded_by VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    purge_after TIMESTAMPTZ,
    CONSTRAINT report_run_status_check
        CHECK (status IN ('drafting', 'ready_for_review', 'published', 'failed')),
    CONSTRAINT report_run_period_order_check CHECK (period_end > period_start)
);

-- The idempotency key. A retry, a catch-up pass and a manual backfill can all ask
-- for the same period; without this each would insert a row.
CREATE UNIQUE INDEX IF NOT EXISTS report_run_period_unique
    ON report_runs (definition_id, period_start, version);
CREATE INDEX IF NOT EXISTS report_run_definition_idx
    ON report_runs (definition_id, period_start) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS report_run_org_idx
    ON report_runs (org_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS report_run_purge_idx
    ON report_runs (purge_after) WHERE deleted_at IS NOT NULL;

CREATE TRIGGER trigger_report_runs_updated
    BEFORE UPDATE ON report_runs
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();

CREATE TABLE IF NOT EXISTS report_share_links (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    run_id VARCHAR(255) NOT NULL,
    -- SHA-256 of the token, never the token: a stored token is a stored
    -- credential for org data that anyone holding the link can read.
    token_hash VARCHAR(64) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    revoked_by TEXT,
    redact_names BOOLEAN NOT NULL DEFAULT false,
    view_count INTEGER NOT NULL DEFAULT 0,
    last_viewed_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The public route's only lookup. Unique so a hash can never resolve to two runs.
CREATE UNIQUE INDEX IF NOT EXISTS report_share_link_token_unique
    ON report_share_links (token_hash);
CREATE INDEX IF NOT EXISTS report_share_link_run_idx
    ON report_share_links (run_id);
CREATE INDEX IF NOT EXISTS report_share_link_org_idx
    ON report_share_links (org_id);

CREATE TABLE IF NOT EXISTS report_recipients (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    email VARCHAR(320) NOT NULL,
    display_name VARCHAR(200),
    -- Nothing is delivered before this: otherwise a lead could send org data to
    -- any address simply by typing it.
    verified_at TIMESTAMPTZ,
    verification_token_hash VARCHAR(64),
    -- When the CURRENT verification token was minted (first send or a resend):
    -- the 7-day window runs from here, so a link re-sent after day 7 verifies.
    verification_issued_at TIMESTAMPTZ,
    unsubscribed_at TIMESTAMPTZ,
    -- The recipient's STABLE unsubscribe nonce, minted once with the row. Stored in the
    -- CLEAR, unlike every other token here: it authorizes one self-limiting action
    -- ("stop emailing this address"), and every report email has to rebuild the link, so
    -- a hash could not be turned back into the URL. A signed URL would be invalidated by
    -- the default ephemeral service key on every restart.
    unsubscribe_token VARCHAR(64),
    bounce_count INTEGER NOT NULL DEFAULT 0,
    last_bounce_at TIMESTAMPTZ,
    approved_by TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    purge_after TIMESTAMPTZ
);

-- One row per address per org, so re-adding a recipient reuses its verification
-- and unsubscribe state rather than resetting them.
CREATE UNIQUE INDEX IF NOT EXISTS report_recipient_org_email_unique
    ON report_recipients (org_id, email);
CREATE INDEX IF NOT EXISTS report_recipient_org_idx
    ON report_recipients (org_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS report_recipient_purge_idx
    ON report_recipients (purge_after) WHERE deleted_at IS NOT NULL;
-- The unsubscribe link's only lookup. UNIQUE so one token can never resolve to two
-- addresses, and partial because a row minted before the column existed has none.
CREATE UNIQUE INDEX IF NOT EXISTS report_recipient_unsub_token_unique
    ON report_recipients (unsubscribe_token) WHERE unsubscribe_token IS NOT NULL;

-- =============================================================================
-- Reporting analytics layer (dora_deployments, execution_daily_rollups,
-- pipeline_plugin_resolution, plugin_vuln_exposure)
-- =============================================================================
-- Reporting used to scan `pipeline_events` directly for everything. That worked
-- with one dashboard over 30 days and breaks for scheduled reports: a quarterly
-- window re-derives the same aggregates on every read, and the retention sweep
-- then deletes the rows the numbers came from. These four are the DERIVED layer
-- every report section and dashboard reads instead — rebuildable while the events
-- exist, and the retained form afterwards.

-- One row per deploy: an execution that reached an environment. Lead time is
-- stored PER EXECUTION here, never recomputed per event — a deploy emits both a
-- STAGE and an ACTION event carrying the same commit range, so the per-event form
-- double-counts.
CREATE TABLE IF NOT EXISTS dora_deployments (
    org_id VARCHAR(255) NOT NULL,
    execution_id VARCHAR(255) NOT NULL,
    environment VARCHAR(255) NOT NULL,
    pipeline_id VARCHAR(255),
    deployed_at TIMESTAMPTZ NOT NULL,
    succeeded BOOLEAN NOT NULL,
    -- The OLDEST unshipped commit in this deploy's range, and the measured
    -- commit->deploy time. NULL lead time means UNKNOWN, never a proxy.
    earliest_commit_at TIMESTAMPTZ,
    lead_time_seconds INTEGER,
    commit_count INTEGER,
    commit_sha VARCHAR(255),
    -- Why lead time is absent, when it is: the three causes need different fixes
    -- and the report shows the reason rather than a silent gap.
    lead_time_gap VARCHAR(30)
        CONSTRAINT dora_deployment_gap_check
        CHECK (lead_time_gap IS NULL OR lead_time_gap IN ('no_token', 'rate_limited', 'unsupported_source', 'no_commit_data')),
    -- The EventBridge event id of the deploy STAGE event that last wrote this
    -- row, so a DORA number traces back to the exact pipeline_events row (and
    -- AWS event) behind it. NULL when the deploy came from a producer without one.
    source_event_id VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- One row per org, execution and environment: a redelivered event
    -- (EventBridge to SQS is at-least-once) upserts instead of inserting a second
    -- deploy. org_id leads the key: under forced RLS a key without it lets one
    -- org's (invisible) row collide with another org's upsert, which then fails.
    PRIMARY KEY (org_id, execution_id, environment)
);

CREATE INDEX IF NOT EXISTS dora_deployment_org_env_deployed_idx
    ON dora_deployments (org_id, environment, deployed_at);
CREATE INDEX IF NOT EXISTS dora_deployment_org_deployed_idx
    ON dora_deployments (org_id, deployed_at);
CREATE INDEX IF NOT EXISTS dora_deployment_pipeline_idx
    ON dora_deployments (pipeline_id, deployed_at);
-- The promotion view: one commit's path across environments.
CREATE INDEX IF NOT EXISTS dora_deployment_commit_idx
    ON dora_deployments (org_id, commit_sha) WHERE commit_sha IS NOT NULL;

CREATE TRIGGER trigger_dora_deployments_updated
    BEFORE UPDATE ON dora_deployments
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();

-- Pre-aggregated counts and timings, one row per org, pipeline, stage and UTC
-- DAY. The grain is a day because report periods re-bucket in the REPORT's own
-- timezone by summing days. `stage_name = ''` is the pipeline-level row.
CREATE TABLE IF NOT EXISTS execution_daily_rollups (
    org_id VARCHAR(255) NOT NULL,
    day TIMESTAMPTZ NOT NULL,
    pipeline_id VARCHAR(255) NOT NULL,
    stage_name VARCHAR(255) NOT NULL DEFAULT '',
    runs INTEGER NOT NULL DEFAULT 0,
    succeeded INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    -- category -> count. A JSON map rather than a column per category, because
    -- the failure taxonomy grows.
    failures_by_category JSONB NOT NULL DEFAULT '{}'::jsonb,
    p50_ms INTEGER,
    p90_ms INTEGER,
    p95_ms INTEGER,
    -- Summed execution duration. The resource-consumption section's only input;
    -- deliberately never converted to money anywhere.
    build_seconds INTEGER NOT NULL DEFAULT 0,
    -- When this row was last rebuilt, so a late-event rebuild is visible.
    computed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (org_id, day, pipeline_id, stage_name)
);

CREATE INDEX IF NOT EXISTS execution_rollup_org_day_idx
    ON execution_daily_rollups (org_id, day);
CREATE INDEX IF NOT EXISTS execution_rollup_pipeline_day_idx
    ON execution_daily_rollups (pipeline_id, day);

-- What a pipeline's DECLARED plugin steps resolve to. Recomputed on pipeline
-- write and on plugin publish rather than resolved per read: the outdated-plugin
-- section compares "in use" against "latest available" for every step of every
-- pipeline, which is not a read-time query anyone can afford in a report.
CREATE TABLE IF NOT EXISTS pipeline_plugin_resolution (
    org_id VARCHAR(255) NOT NULL,
    pipeline_id VARCHAR(255) NOT NULL,
    stage_name VARCHAR(255) NOT NULL,
    step_name VARCHAR(255) NOT NULL,
    plugin_publisher VARCHAR(39),
    plugin_name VARCHAR(255) NOT NULL,
    declared_version VARCHAR(50),
    resolved_version VARCHAR(50),
    -- The record the step resolved to (a `plugins` row or a listing version)
    -- and the image digest it is pinned to: a version string alone cannot say
    -- whether a pipeline is on the rebuilt, patched image or the old one.
    resolved_plugin_id VARCHAR(255),
    resolved_digest VARCHAR(71)
        CONSTRAINT pipeline_plugin_resolution_digest_check
        CHECK (resolved_digest IS NULL OR resolved_digest ~ '^sha256:[0-9a-f]{64}$'),
    latest_version VARCHAR(50),
    version_gap VARCHAR(10)
        CONSTRAINT pipeline_plugin_resolution_gap_check
        CHECK (version_gap IS NULL OR version_gap IN ('major', 'minor', 'patch', 'none')),
    within_policy BOOLEAN NOT NULL DEFAULT TRUE,
    -- The root org of a TEAM's pipeline (NULL for a root org's): the plugin
    -- service re-resolving a pipeline after a publish / yank / delete has no
    -- request to read the hierarchy from, so the write that knew it records it.
    root_org_id VARCHAR(255),
    computed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (pipeline_id, stage_name, step_name)
);

CREATE INDEX IF NOT EXISTS pipeline_plugin_resolution_org_idx
    ON pipeline_plugin_resolution (org_id);
CREATE INDEX IF NOT EXISTS pipeline_plugin_resolution_plugin_idx
    ON pipeline_plugin_resolution (plugin_publisher, plugin_name);
-- "Which pipelines are behind?" — the outdated section's driving scan.
CREATE INDEX IF NOT EXISTS pipeline_plugin_resolution_gap_idx
    ON pipeline_plugin_resolution (org_id, version_gap);
-- "Which pipelines declare this version / image?" — the rescan fan-out and the
-- advisory search.
CREATE INDEX IF NOT EXISTS pipeline_plugin_resolution_version_idx
    ON pipeline_plugin_resolution (plugin_name, resolved_version, resolved_digest);

-- One PIPELINE's exposure to one vulnerable plugin version. Per-pipeline rather
-- than per-version because the question a manager asks is "which of our pipelines
-- is exposed", and answering that from a version-level table means re-deriving the
-- pipeline set on every read. Opened by the nightly rescan, closed by a deploy
-- that moves the pipeline off the version.
CREATE TABLE IF NOT EXISTS plugin_vuln_exposure (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    pipeline_id VARCHAR(255) NOT NULL,
    plugin_publisher VARCHAR(39),
    plugin_name VARCHAR(255) NOT NULL,
    plugin_version VARCHAR(50) NOT NULL,
    -- Keyed by image DIGEST, not version string: a version rebuilt on a patched
    -- base image is a different artifact with different findings, and keying on
    -- the string would report the old one forever.
    image_digest VARCHAR(71)
        CONSTRAINT plugin_vuln_exposure_digest_check
        CHECK (image_digest IS NULL OR image_digest ~ '^sha256:[0-9a-f]{64}$'),
    source VARCHAR(10) NOT NULL
        CONSTRAINT plugin_vuln_exposure_source_check
        CHECK (source IN ('declared', 'deployed')),
    critical_count INTEGER NOT NULL DEFAULT 0,
    high_count INTEGER NOT NULL DEFAULT 0,
    top_findings JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- EVERY Critical/High finding key (`id|package|packageVersion`) of the
    -- version at its last refresh — uncapped, because an acceptance is checked
    -- against it.
    finding_keys TEXT[] NOT NULL DEFAULT '{}',
    flagged_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fixed_at TIMESTAMPTZ,
    -- `fixed` = the pipeline moved to another version; `removed` = the step,
    -- pipeline or deploy is gone (the triage fields stay, so a re-added step
    -- gets an unexpired acceptance back).
    triage_state VARCHAR(20) NOT NULL DEFAULT 'open'
        CONSTRAINT plugin_vuln_exposure_triage_check
        CHECK (triage_state IN ('open', 'accepted', 'false_positive', 'fixed', 'removed')),
    -- An acceptance is TIME-BOXED: a permanent mute is how a finding is forgotten.
    -- It covers the finding keys frozen at the decision, never a finding since,
    -- and KEV findings only when it said so (accepted_kev).
    accepted_until TIMESTAMPTZ,
    accepted_finding_keys TEXT[] NOT NULL DEFAULT '{}',
    accepted_kev BOOLEAN NOT NULL DEFAULT FALSE,
    triage_reason TEXT,
    triaged_by TEXT,
    triaged_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One live exposure per (pipeline, plugin version, image digest, source): a
-- nightly rescan refreshes the counts rather than opening a new row every night,
-- and a version REBUILT on a patched base (same string, new digest) is a
-- different artifact with its own row. NULLS NOT DISTINCT so an image-less
-- version (no digest) still has exactly one row to refresh.
CREATE UNIQUE INDEX IF NOT EXISTS plugin_vuln_exposure_unique
    ON plugin_vuln_exposure (pipeline_id, plugin_name, plugin_version, image_digest, source)
    NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS plugin_vuln_exposure_org_open_idx
    ON plugin_vuln_exposure (org_id, triage_state) WHERE fixed_at IS NULL;
CREATE INDEX IF NOT EXISTS plugin_vuln_exposure_digest_idx
    ON plugin_vuln_exposure (image_digest);

CREATE TRIGGER trigger_plugin_vuln_exposure_updated
    BEFORE UPDATE ON plugin_vuln_exposure
    FOR EACH ROW EXECUTE FUNCTION update_modified_column();

-- The last /plugins/lookup outcome per pipeline STEP, recorded when synth (CLI
-- or the CodeBuild Lambda) sends the step's context: what synth was TOLD — the
-- version, the image, every graded warning, and a refusal (deleted / not
-- installed / policy / signature; never vulnerability state).
CREATE TABLE IF NOT EXISTS pipeline_step_lookups (
    org_id VARCHAR(255) NOT NULL,
    pipeline_id VARCHAR(255) NOT NULL,
    step_key VARCHAR(512) NOT NULL,
    plugin_publisher VARCHAR(39),
    plugin_name VARCHAR(255) NOT NULL,
    requested_version VARCHAR(50),
    resolved_version VARCHAR(50),
    resolved_plugin_id VARCHAR(255),
    image_digest VARCHAR(71)
        CONSTRAINT pipeline_step_lookups_digest_check
        CHECK (image_digest IS NULL OR image_digest ~ '^sha256:[0-9a-f]{64}$'),
    warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    refusal JSONB,
    looked_up_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (pipeline_id, step_key)
);

CREATE INDEX IF NOT EXISTS pipeline_step_lookups_org_idx
    ON pipeline_step_lookups (org_id);

-- The latest security-scanner report a pipeline RUN uploaded, per (pipeline,
-- tool, stage): what the pipeline's own scan steps found in what it builds.
CREATE TABLE IF NOT EXISTS pipeline_security_reports (
    id VARCHAR(255) PRIMARY KEY,
    org_id VARCHAR(255) NOT NULL,
    pipeline_id VARCHAR(255) NOT NULL,
    tool VARCHAR(64) NOT NULL,
    format VARCHAR(16) NOT NULL,
    stage VARCHAR(255) NOT NULL DEFAULT '',
    execution_id VARCHAR(255),
    critical_count INTEGER NOT NULL DEFAULT 0,
    high_count INTEGER NOT NULL DEFAULT 0,
    medium_count INTEGER NOT NULL DEFAULT 0,
    low_count INTEGER NOT NULL DEFAULT 0,
    kev_count INTEGER NOT NULL DEFAULT 0,
    critical_fixable INTEGER NOT NULL DEFAULT 0,
    high_fixable INTEGER NOT NULL DEFAULT 0,
    findings JSONB NOT NULL DEFAULT '[]'::jsonb,
    truncated BOOLEAN NOT NULL DEFAULT FALSE,
    submitted_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS pipeline_security_reports_unique
    ON pipeline_security_reports (pipeline_id, tool, stage);
CREATE INDEX IF NOT EXISTS pipeline_security_reports_org_idx
    ON pipeline_security_reports (org_id);

\echo ''
\echo '=== INDEXES ==='
SELECT 
    schemaname,
    tablename,
    indexname,
    indexdef
FROM pg_indexes
WHERE tablename IN ('plugins', 'pipelines', 'messages', 'pipeline_registry', 'pipeline_events',
    'compliance_policies', 'compliance_rules', 'compliance_scans', 'compliance_exemptions')
ORDER BY tablename, indexname;

\echo ''
\echo '=== PIPELINE REGISTRY TABLE STRUCTURE ==='
SELECT
    column_name,
    data_type,
    character_maximum_length,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_name = 'pipeline_registry'
ORDER BY ordinal_position;

\echo ''
\echo '=== PIPELINE EVENTS TABLE STRUCTURE ==='
SELECT
    column_name,
    data_type,
    character_maximum_length,
    is_nullable,
    column_default
FROM information_schema.columns
WHERE table_name = 'pipeline_events'
ORDER BY ordinal_position;

\echo ''
\echo '=== TRIGGERS ==='
SELECT
    trigger_name,
    event_manipulation,
    event_object_table,
    action_statement
FROM information_schema.triggers
WHERE event_object_table IN ('plugins', 'pipelines', 'messages', 'pipeline_registry')
ORDER BY event_object_table, trigger_name;

-- ============================================================================
-- PLUGIN ECOSYSTEM
-- ============================================================================
-- Two kinds of table live here:
--   * ECOSYSTEM-GLOBAL (publishers, listings, listing versions, the publish
--     request queue, reviews, advisories, anonymous submissions, …): the
--     directory is instance-wide, so these carry NO org_id and are not tenant
--     scoped. Writes are gated in the service layer (system-org-only approval,
--     and approves them). Their RLS stance is set in the ROW-LEVEL SECURITY section below.
--   * ORG-SCOPED (pipeline_step_manifests, plugin_installs,
--     plugin_install_policies, plugin_advisory_deliveries,
--     plugin_security_notification_prefs): carry org_id and
--     get the standard rls_org_* policies + FORCE like every other tenant table.
-- Anonymous visitors read the directory only through the two public_* views at
-- the end of this section, as the ecosystem_public_reader role.

-- Trigram matching on listing names ("terafrom" -> terraform). pg_trgm is a
-- trusted extension, so the bootstrap owner can create it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Publisher: an org's public identity (one per root org). owner_org_id is NULL
-- for the platform-owned `community` publisher that anonymous submissions land
-- under. Deliberately NOT named org_id: a publisher outlives its org (the org's
-- purge marks listings `unmaintained`; installed versions keep resolving
-- from public/*), so it is not part of the org cascade.
CREATE TABLE IF NOT EXISTS publishers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_org_id VARCHAR(255) UNIQUE,
    handle VARCHAR(39) NOT NULL UNIQUE
                        CHECK (handle ~ '^[a-z0-9][a-z0-9-]*$'),
    display_name VARCHAR(255) NOT NULL,
    description TEXT,
    homepage_url VARCHAR(2048),
    tier VARCHAR(20) NOT NULL DEFAULT 'community'
                        CHECK (tier IN ('official', 'verified', 'community', 'unverified')),
    verified_at TIMESTAMPTZ,
    -- Verified publisher downgraded below Team: tier stays until this passes (N29).
    verified_grace_until TIMESTAMPTZ,
    terms_version VARCHAR(50),
    terms_accepted_at TIMESTAMPTZ,
    suspended_at TIMESTAMPTZ,
    suspend_reason TEXT,
    -- W7 roll-ups (stats sweep): run-weighted 30-day success rate and the
    -- install-weighted mean health score of its listings (NULL: none).
    success_rate_30d DOUBLE PRECISION,
    health_score INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Listing: a plugin NAME published by a publisher. Reviews, installs, stats and
-- search attach here; the per-version records are plugin_listing_versions.
CREATE TABLE IF NOT EXISTS plugin_listings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    publisher_id UUID NOT NULL REFERENCES publishers(id),
    name VARCHAR(255) NOT NULL,
    category VARCHAR(50) NOT NULL DEFAULT 'unknown',
    summary VARCHAR(300),
    description TEXT,
    readme_html TEXT,
    license VARCHAR(64),
    homepage_url VARCHAR(2048),
    source_url VARCHAR(2048),
    icon JSONB,
    uploaded_icon JSONB,
    keywords JSONB NOT NULL DEFAULT '[]',
    state VARCHAR(20) NOT NULL DEFAULT 'listed'
                        CHECK (state IN ('listed', 'unmaintained', 'suspended', 'transferred')),
    -- Publisher pause: no new installs; existing installs keep resolving.
    paused_at TIMESTAMPTZ,
    featured BOOLEAN NOT NULL DEFAULT false,
    latest_version VARCHAR(50),
    -- Maintained by plugin_listings_search_vector_update() below; never written
    -- by the application.
    search_vector TSVECTOR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_listing_publisher_name_unique
    ON plugin_listings(publisher_id, name);
CREATE INDEX IF NOT EXISTS plugin_listing_state_category_idx
    ON plugin_listings(state, category);
CREATE INDEX IF NOT EXISTS plugin_listing_updated_at_idx
    ON plugin_listings(updated_at);
CREATE INDEX IF NOT EXISTS plugin_listing_search_vector_idx
    ON plugin_listings USING gin (search_vector);
CREATE INDEX IF NOT EXISTS plugin_listing_name_trgm_idx
    ON plugin_listings USING gin (name gin_trgm_ops);

-- Weighted full-text vector: name A, keywords + category B, summary C, README
-- (tags stripped) + description D. A trigger rather than a generated column
-- because flattening the keywords JSONB array needs a set-returning function.
-- The 'english' config must match the one the search route passes to
-- websearch_to_tsquery.
CREATE OR REPLACE FUNCTION plugin_listings_search_vector_update()
RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector :=
        setweight(to_tsvector('english', coalesce(NEW.name, '')), 'A')
        || setweight(to_tsvector('english',
               coalesce(NEW.category, '') || ' ' ||
               coalesce((SELECT string_agg(k, ' ') FROM jsonb_array_elements_text(coalesce(NEW.keywords, '[]'::jsonb)) AS k), '')
           ), 'B')
        || setweight(to_tsvector('english', coalesce(NEW.summary, '')), 'C')
        || setweight(to_tsvector('english',
               coalesce(regexp_replace(NEW.readme_html, '<[^>]*>', ' ', 'g'), '') || ' ' ||
               coalesce(NEW.description, '')
           ), 'D');
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS plugin_listings_search_vector_trigger ON plugin_listings;
CREATE TRIGGER plugin_listings_search_vector_trigger
    BEFORE INSERT OR UPDATE ON plugin_listings
    FOR EACH ROW
    EXECUTE PROCEDURE plugin_listings_search_vector_update();

-- A version published to a listing: the copy in the read-only public/*
-- namespace. spec_snapshot freezes the resolved plugin record at
-- approval, so consumers keep synthesizing after the publisher org's own
-- plugins row is deleted or purged; source_plugin_id is provenance only
-- (no FK: the org row is soft-deleted and purged on its own schedule).
CREATE TABLE IF NOT EXISTS plugin_listing_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES plugin_listings(id) ON DELETE CASCADE,
    source_plugin_id UUID,
    version VARCHAR(50) NOT NULL
                        CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$'),
    image_digest VARCHAR(71)
                        CHECK (image_digest IS NULL OR image_digest ~ '^sha256:[0-9a-f]{64}$'),
    image_repository VARCHAR(512),      -- public/<handle>/<name>
    spec_snapshot JSONB NOT NULL DEFAULT '{}',
    breaking BOOLEAN NOT NULL DEFAULT false,
    paused_at TIMESTAMPTZ,
    yanked_at TIMESTAMPTZ,
    yank_reason TEXT,
    deprecated_at TIMESTAMPTZ,
    deprecation_message TEXT,
    changelog TEXT,
    vuln_critical INTEGER,
    vuln_high INTEGER,
    vuln_critical_fixable INTEGER,
    vuln_high_fixable INTEGER,
    scanned_at TIMESTAMPTZ,
    -- The nightly rescan's flag (gated findings over PLUGIN_VULN_MAX_FINDINGS),
    -- scanned from this version's own public/* image.
    scan_flagged_at TIMESTAMPTZ,
    scan_flag JSONB,
    -- The LAST rescan's findings, written whether or not the gating flag tripped.
    -- `scan_flag` is set only while fixable criticals exceed the floor, so a
    -- version carrying only High findings stored nothing — and the vulnerability
    -- report section, whose job is to show Critical AND High exposure, had no
    -- source to read. What a report SHOWS and what a build REFUSES are different
    -- questions.
    scan_summary JSONB,
    -- Base image config `created`, recorded at publish (image freshness), NULL = unknown.
    base_image_created_at TIMESTAMPTZ,
    -- When maintenance collected the public/* image of this long-yanked,
    -- unreferenced version (NULL = still in the registry).
    image_collected_at TIMESTAMPTZ,
    -- Kept build context (nightly CVE remediation): the version's ZIP copied to
    -- the plugin-sources bucket at store time (listings/<listingId>/<version>/<sha256>.zip, so it
    -- outlives the publisher org's row), its SHA-256
    -- (checked before any rebuild; a mismatch fails closed), size, and when it
    -- was kept. source_kind 'none' = no kept source (a prebuilt-image upload, or
    -- a source lost after a restore): overlay-only remediation.
    source_key TEXT,
    source_sha256 VARCHAR(64) CONSTRAINT plugin_listing_versions_source_sha256_check
                        CHECK (source_sha256 IS NULL OR source_sha256 ~ '^[0-9a-f]{64}$'),
    source_size_bytes BIGINT,
    source_kind VARCHAR(10) NOT NULL DEFAULT 'none' CONSTRAINT plugin_listing_versions_source_kind_check
                        CHECK (source_kind IN ('zip', 'none')),
    source_kept_at TIMESTAMPTZ,
    published_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_by TEXT NOT NULL,
    -- 'zip' carries key + checksum + size; 'none' carries none of them.
    CONSTRAINT plugin_listing_versions_source_coherence_check
        CHECK ((source_kind = 'zip' AND source_key IS NOT NULL AND source_sha256 IS NOT NULL AND source_size_bytes IS NOT NULL)
            OR (source_kind = 'none' AND source_key IS NULL AND source_sha256 IS NULL AND source_size_bytes IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_listing_version_unique
    ON plugin_listing_versions(listing_id, version);
-- GC guard + digest lookups (a public/* image is GC'd only when yanked
-- > 180 days and unreferenced).
CREATE INDEX IF NOT EXISTS plugin_listing_version_digest_idx
    ON plugin_listing_versions(image_digest);

-- Security advisories. Declared before the request queue, which points at
-- the advisory a security-fix request remediates.
CREATE TABLE IF NOT EXISTS plugin_advisories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES plugin_listings(id),
    publisher_id UUID NOT NULL REFERENCES publishers(id),
    affected_range VARCHAR(255) NOT NULL,   -- semver range
    fixed_version VARCHAR(50),
    severity VARCHAR(10) NOT NULL
                        CHECK (severity IN ('critical', 'high', 'medium', 'low')),
    summary VARCHAR(300) NOT NULL,
    details_md TEXT,
    details_html TEXT,
    cve_ids TEXT[] NOT NULL DEFAULT '{}',
    state VARCHAR(20) NOT NULL DEFAULT 'draft'
                        CHECK (state IN ('draft', 'published', 'withdrawn')),
    source VARCHAR(20) NOT NULL
                        CHECK (source IN ('publisher', 'moderator', 'cve_rescan', 'review')),
    created_by TEXT NOT NULL,
    published_by TEXT,
    published_at TIMESTAMPTZ,
    withdrawn_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS plugin_advisory_listing_state_idx
    ON plugin_advisories(listing_id, state);
CREATE INDEX IF NOT EXISTS plugin_advisory_publisher_idx
    ON plugin_advisories(publisher_id);

-- Auto-approval rules: enabling one needs a second approver.
CREATE TABLE IF NOT EXISTS ecosystem_auto_approval_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT false,
    conditions JSONB NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL,
    approved_by TEXT,
    -- A proposed enable/widening awaiting a SECOND manager (never the proposer):
    -- {requestedBy, requestedAt, enabled, name, conditions}. Disabling applies at once.
    pending_change JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The single queue the Ecosystem console works from. digest is the image
-- digest pinned at submit (G25): approval publishes exactly it, or fails closed.
-- plugin_id has no FK for the same reason as source_plugin_id above.
CREATE TABLE IF NOT EXISTS plugin_publish_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    publisher_id UUID NOT NULL REFERENCES publishers(id),
    listing_id UUID REFERENCES plugin_listings(id),
    plugin_id UUID,
    version VARCHAR(50),
    digest VARCHAR(71)
                        CHECK (digest IS NULL OR digest ~ '^sha256:[0-9a-f]{64}$'),
    kind VARCHAR(20) NOT NULL
                        CHECK (kind IN ('new_listing', 'new_version', 'listing_update', 'yank', 'unpause',
                                        'transfer', 'claim', 'profile_change', 'advisory', 'verify',
                                        'moderation', 'submission')),
    security_fix_advisory_id UUID REFERENCES plugin_advisories(id),
    payload JSONB NOT NULL DEFAULT '{}',
    status VARCHAR(30) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'pending_second_approval', 'approved', 'rejected', 'withdrawn')),
    lane VARCHAR(10) NOT NULL DEFAULT 'standard'
                        CHECK (lane IN ('standard', 'security')),
    submitted_by TEXT NOT NULL,
    submitted_org_id VARCHAR(255),
    first_approved_by TEXT,
    decided_by TEXT,
    second_approved_by TEXT,
    reason TEXT,
    auto_rule_id UUID REFERENCES ecosystem_auto_approval_rules(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    decided_at TIMESTAMPTZ,
    -- Set once an approved request's execution returned; an approved row
    -- without it past a grace period died mid-execution and is handed back
    -- by the ecosystem maintenance job.
    executed_at TIMESTAMPTZ,
    -- Set when a nightly CVE remediation opened the request, for an Official
    -- fix's new listing version. The "Remediation fixes" rule admits only these.
    -- Provenance only, no FK: plugin_remediations is org-scoped.
    remediation_id UUID
);

CREATE INDEX IF NOT EXISTS plugin_publish_request_status_created_idx
    ON plugin_publish_requests(status, created_at);
CREATE INDEX IF NOT EXISTS plugin_publish_request_publisher_idx
    ON plugin_publish_requests(publisher_id, created_at);
-- At most ONE open request of a kind per (publisher, listing, version). A
-- new_listing has no listing_id yet, so the requested name (payload->>'name')
-- stands in for it; COALESCE because NULLs are DISTINCT in a unique index.
-- Advisory drafts are exempt: a listing can carry several at once.
-- Must match the drizzle `plugin_publish_request_open_unique` expression index.
CREATE UNIQUE INDEX IF NOT EXISTS plugin_publish_request_open_unique
    ON plugin_publish_requests (
        publisher_id,
        kind,
        coalesce(listing_id::text, payload->>'name', ''),
        coalesce(version, '')
    )
    WHERE status IN ('pending', 'pending_second_approval') AND kind <> 'advisory';

-- Names held back from handles/listings (Official/Verified reservations,
-- confusables). publisher_id = the publisher the name is reserved FOR, if any.
CREATE TABLE IF NOT EXISTS ecosystem_reserved_names (
    name VARCHAR(255) PRIMARY KEY,
    reason TEXT,
    publisher_id UUID REFERENCES publishers(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Instance-wide ecosystem knobs (flags, SLA, thresholds) — key/value.
CREATE TABLE IF NOT EXISTS ecosystem_settings (
    key VARCHAR(100) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Reviews. author_org_id feeds the integrity rules (no self-review, per-org
-- rate limit, verified use) and is NEVER exposed. GDPR user deletion anonymizes:
-- author_user_id and the body go NULL, the rating stays.
CREATE TABLE IF NOT EXISTS plugin_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    listing_id UUID NOT NULL REFERENCES plugin_listings(id) ON DELETE CASCADE,
    version VARCHAR(50),
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    title VARCHAR(120),
    body_md TEXT,
    body_html TEXT,
    author_user_id TEXT,
    author_org_id VARCHAR(255),
    -- The author's display name, snapshotted at write time: the ONLY author
    -- field ever shown (never the org, G15). NULL once anonymized.
    author_display_name VARCHAR(100),
    verified_use BOOLEAN NOT NULL DEFAULT false,
    status VARCHAR(10) NOT NULL DEFAULT 'published'
                        CHECK (status IN ('published', 'held', 'removed')),
    -- Why a held review is held (G16): reports, a burst on the listing, the
    -- link filter, a security report, or a moderator.
    hold_reason VARCHAR(20)
                        CHECK (hold_reason IN ('reports', 'burst', 'filter', 'security', 'moderator')),
    -- The moderator's hold / removal reason (a removal's is shown to the author).
    moderation_reason TEXT,
    helpful_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_review_listing_author_unique
    ON plugin_reviews(listing_id, author_user_id);
CREATE INDEX IF NOT EXISTS plugin_review_listing_status_created_idx
    ON plugin_reviews(listing_id, status, created_at);
-- Per-org daily review cap.
CREATE INDEX IF NOT EXISTS plugin_review_author_org_created_idx
    ON plugin_reviews(author_org_id, created_at);
-- Moderation queue (held reviews, newest activity first).
CREATE INDEX IF NOT EXISTS plugin_review_status_updated_idx
    ON plugin_reviews(status, updated_at);

-- One public publisher reply per review.
CREATE TABLE IF NOT EXISTS plugin_review_replies (
    review_id UUID PRIMARY KEY REFERENCES plugin_reviews(id) ON DELETE CASCADE,
    publisher_id UUID NOT NULL REFERENCES publishers(id),
    author_user_id TEXT,
    body_md TEXT NOT NULL,
    body_html TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plugin_review_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id UUID NOT NULL REFERENCES plugin_reviews(id) ON DELETE CASCADE,
    reporter_user_id TEXT NOT NULL,
    -- The reporter's account (root) org. Reports from the listing owner's own
    -- org never count toward the auto-hold.
    reporter_org_id TEXT NOT NULL,
    -- 'security' reports never post publicly: they hold the review and open a
    -- private advisory draft.
    category VARCHAR(20) NOT NULL DEFAULT 'abuse'
                        CHECK (category IN ('spam', 'abuse', 'off_topic', 'security')),
    reason TEXT,
    -- Set when a moderator releases or removes the review (the report is handled).
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_review_report_unique
    ON plugin_review_reports(review_id, reporter_user_id);
-- Open reports (the moderation queue's "reported" half).
CREATE INDEX IF NOT EXISTS plugin_review_report_open_idx
    ON plugin_review_reports(review_id) WHERE resolved_at IS NULL;

-- One "helpful" vote per user per review.
CREATE TABLE IF NOT EXISTS plugin_review_votes (
    review_id UUID NOT NULL REFERENCES plugin_reviews(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (review_id, user_id)
);

-- Edit history: the PRIOR content, appended on every review edit.
CREATE TABLE IF NOT EXISTS plugin_review_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id UUID NOT NULL REFERENCES plugin_reviews(id) ON DELETE CASCADE,
    version VARCHAR(50),
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    title VARCHAR(120),
    body_md TEXT,
    edited_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS plugin_review_history_review_idx
    ON plugin_review_history(review_id, edited_at);

-- Denormalized per-listing stats, recomputed by a job. active_org_count is
-- shown only when >= 5 (the public view enforces it).
CREATE TABLE IF NOT EXISTS plugin_stats (
    listing_id UUID PRIMARY KEY REFERENCES plugin_listings(id) ON DELETE CASCADE,
    rating_bayes DOUBLE PRECISION,
    rating_count INTEGER NOT NULL DEFAULT 0,
    dist JSONB NOT NULL DEFAULT '{}',
    recent_rating DOUBLE PRECISION,
    install_count INTEGER NOT NULL DEFAULT 0,
    active_org_count INTEGER NOT NULL DEFAULT 0,
    success_rate_30d DOUBLE PRECISION,
    health_score DOUBLE PRECISION,
    -- Per-component health scores + weights for the breakdown panel.
    health_breakdown JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Anonymous submissions. The email is kept hashed (rate limits, claim
-- matching) and encrypted (takedown notices only), and purged at
-- email_purge_after (90 days after a decision). Nothing here is ever listed.
CREATE TABLE IF NOT EXISTS plugin_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    status VARCHAR(30) NOT NULL DEFAULT 'pending_verification'
                        CHECK (status IN ('pending_verification', 'pending_review', 'publishing', 'gate_failed',
                                          'approved', 'rejected', 'expired', 'claimed')),
    email_hash VARCHAR(64),
    email_enc TEXT,
    verify_token_hash VARCHAR(64),
    verify_expires_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    -- sha256 of the status token (verify response + N1/N3/N4 emails only).
    status_token_hash VARCHAR(64),
    name VARCHAR(255) NOT NULL,
    version VARCHAR(50) NOT NULL,
    spec JSONB NOT NULL DEFAULT '{}',
    -- Accept-or-edit catalog values + provenance and the Dockerfile, as submitted.
    catalog JSONB NOT NULL DEFAULT '{"values": {}, "sources": {}}',
    dockerfile TEXT,
    artifact_key VARCHAR(1024),
    quarantine_image_ref VARCHAR(1024),
    gate_report JSONB,
    heuristics JSONB,
    listing_id UUID REFERENCES plugin_listings(id),
    decided_by TEXT,
    reason TEXT,
    client_ip_hash VARCHAR(64),
    expires_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    email_purge_after TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS plugin_submission_status_created_idx
    ON plugin_submissions(status, created_at);
-- Per-email / per-IP daily rate limits.
CREATE INDEX IF NOT EXISTS plugin_submission_email_created_idx
    ON plugin_submissions(email_hash, created_at);
CREATE INDEX IF NOT EXISTS plugin_submission_ip_created_idx
    ON plugin_submissions(client_ip_hash, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_submission_verify_token_unique
    ON plugin_submissions(verify_token_hash) WHERE verify_token_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS plugin_submission_status_token_unique
    ON plugin_submissions(status_token_hash) WHERE status_token_hash IS NOT NULL;

-- Zero-result search log (drives "what are people looking for"). No user data.
CREATE TABLE IF NOT EXISTS ecosystem_search_misses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    query VARCHAR(200) NOT NULL,
    category VARCHAR(50),
    -- Repeats of one (query, category) folded by the maintenance sweep.
    hits INTEGER NOT NULL DEFAULT 1 CHECK (hits >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS ecosystem_search_miss_created_idx
    ON ecosystem_search_misses(created_at);

-- Notification digest/batching queue. event is the N-number (N1..N29);
-- rows sharing a digest_key are coalesced into one email at deliver_after.
CREATE TABLE IF NOT EXISTS ecosystem_notification_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_user_id TEXT,
    recipient_org_id VARCHAR(255),
    event VARCHAR(8) NOT NULL CHECK (event ~ '^N([1-9][0-9]?)$'),
    digest_key VARCHAR(255),
    payload JSONB NOT NULL DEFAULT '{}',
    deliver_after TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The dispatcher's scan: undelivered rows that are due.
CREATE INDEX IF NOT EXISTS ecosystem_notification_due_idx
    ON ecosystem_notification_queue(deliver_after) WHERE delivered_at IS NULL;
CREATE INDEX IF NOT EXISTS ecosystem_notification_digest_idx
    ON ecosystem_notification_queue(digest_key) WHERE delivered_at IS NULL;

-- The superseded-version retention pass's record of each system-org plugin
-- version it is retiring (plugin service only). No org_id: system-org catalogue
-- housekeeping, never a tenant's data. No foreign keys: the plugins row it names
-- is purged on its own schedule, and this row outlives it so the pass still
-- knows the version's system/<name> image is waiting to be collected
-- (collected_at NULL). deprecated_at starts the notice period; yanked_at marks
-- the yank + soft-delete.
CREATE TABLE IF NOT EXISTS plugin_retirements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plugin_id UUID NOT NULL,
    plugin_name VARCHAR(255) NOT NULL,
    version VARCHAR(50) NOT NULL,
    image_digest VARCHAR(71) CONSTRAINT plugin_retirements_image_digest_check
                             CHECK (image_digest IS NULL OR image_digest ~ '^sha256:[0-9a-f]{64}$'),
    listing_version_id UUID,
    rule VARCHAR(64) NOT NULL,
    -- false: already deprecated before the pass took it (a reversal leaves it).
    deprecated_by_retention BOOLEAN NOT NULL DEFAULT true,
    deprecated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    yanked_at TIMESTAMPTZ,
    collected_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_retirement_plugin_unique
    ON plugin_retirements(plugin_id);
-- The collection pass's scan: yanked, not yet collected.
CREATE INDEX IF NOT EXISTS plugin_retirement_pending_collect_idx
    ON plugin_retirements(yanked_at) WHERE collected_at IS NULL;

-- ---------------------------------------------------------------------------
-- Org-scoped ecosystem tables
-- ---------------------------------------------------------------------------

-- Step manifest: which plugin each (pipeline, stage, action) runs,
-- recorded at synth. Event ingest joins on it to stamp pipeline_events.plugin_*.
-- plugin_publisher is NULL for an own-org plugin.
CREATE TABLE IF NOT EXISTS pipeline_step_manifests (
    pipeline_id UUID NOT NULL,
    org_id VARCHAR(255) NOT NULL,
    stage_name VARCHAR(255) NOT NULL,
    action_name VARCHAR(255) NOT NULL,
    plugin_publisher VARCHAR(39),
    -- The listing publisher's id (NULL for an own-org plugin): what cross-org stats join on.
    plugin_publisher_id UUID,
    plugin_name VARCHAR(255) NOT NULL,
    plugin_version VARCHAR(50) NOT NULL,
    image_digest VARCHAR(71),
    image_repository VARCHAR(512),
    -- The step's key as synth sends it in lookup `context`: joins the step's
    -- lookups and runtime checks to this deployed row.
    step_key VARCHAR(255),
    -- The BUILD-IMAGE row only (step_key 'build-image', stage '(toolchain)'):
    -- the toolchain release's pipeline-bootstrap half the pipeline runs on.
    -- plugin_version IS the release version. resolved_via is how synth chose
    -- it; previous_release_version / release_changed_at are the last release
    -- change between consecutive deploys (the run-history marker). NULL on
    -- every step row.
    resolved_via VARCHAR(20)
                    CONSTRAINT pipeline_step_manifests_resolved_via_check
                    CHECK (resolved_via IS NULL OR resolved_via IN ('pin', 'org-default', 'canary', 'default')),
    previous_release_version VARCHAR(50),
    release_changed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (pipeline_id, stage_name, action_name)
);

CREATE INDEX IF NOT EXISTS pipeline_step_manifest_org_idx
    ON pipeline_step_manifests(org_id);
-- public/* GC guard: "does any manifest still reference this digest?"
-- The outdated-plugin and vulnerability queries join manifests on
-- (name, version, digest); without this they full-scan every org's manifests.
CREATE INDEX IF NOT EXISTS pipeline_step_manifest_lookup_idx
    ON pipeline_step_manifests (plugin_name, plugin_version, image_digest);
CREATE INDEX IF NOT EXISTS pipeline_step_manifest_digest_idx
    ON pipeline_step_manifests(image_digest);
-- "Installing orgs" / verified-use lookups by plugin.
CREATE INDEX IF NOT EXISTS pipeline_step_manifest_plugin_idx
    ON pipeline_step_manifests(plugin_publisher, plugin_name);
CREATE INDEX IF NOT EXISTS pipeline_step_manifest_publisher_id_idx
    ON pipeline_step_manifests(plugin_publisher_id, plugin_name);

-- An org's install of a listing. Official listings are installed
-- implicitly (virtual, no row); a row here is an explicit install or override.
CREATE TABLE IF NOT EXISTS plugin_installs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    listing_id UUID NOT NULL REFERENCES plugin_listings(id) ON DELETE CASCADE,
    version_policy VARCHAR(10) NOT NULL DEFAULT 'minor'
                        CHECK (version_policy IN ('pinned', 'patch', 'minor', 'latest')),
    pinned_version VARCHAR(50),
    resolved_version VARCHAR(50),
    status VARCHAR(20) NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'pending_approval', 'denied')),
    installed_by TEXT NOT NULL,
    approved_by TEXT,
    decided_at TIMESTAMPTZ,
    -- A member's pending, approval-gated change of this install (upgrade /
    -- version policy): { version, versionPolicy, requestedBy, requestedAt, note }.
    pending_change JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT plugin_install_pinned_check
        CHECK (version_policy <> 'pinned' OR pinned_version IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_install_org_listing_unique
    ON plugin_installs(org_id, listing_id);
-- "Installing orgs" fan-out for N8/N13/N14/N21/N26.
CREATE INDEX IF NOT EXISTS plugin_install_listing_status_idx
    ON plugin_installs(listing_id, status);

-- Org consumption policy. One row per org; absent = the defaults below.
-- None of these safety controls is plan-gated.
CREATE TABLE IF NOT EXISTS plugin_install_policies (
    org_id VARCHAR(255) PRIMARY KEY,
    allowed_tiers TEXT[] NOT NULL DEFAULT '{official,verified}',
    require_approval_tiers TEXT[] NOT NULL DEFAULT '{community,unverified}',
    secrets_allowed_tiers TEXT[] NOT NULL DEFAULT '{official,verified}',
    block_on_advisory VARCHAR(10) NOT NULL DEFAULT 'critical'
                        CHECK (block_on_advisory IN ('critical', 'high', 'never')),
    official_installs VARCHAR(10) NOT NULL DEFAULT 'implicit'
                        CHECK (official_installs IN ('implicit', 'explicit')),
    -- What happens when this org defines a plugin NAME that overrides something
    -- it would otherwise resolve: a listing, or (for a team) its parent org's
    -- plugin of the same name. Defaults to 'warn' rather than 'deny' because
    -- shadowing is often deliberate; 'deny' is the opt-in that actually stops a
    -- team silently replacing the Official trivy for every pipeline naming it.
    shadowing VARCHAR(10) NOT NULL DEFAULT 'warn'
                        CHECK (shadowing IN ('allow', 'warn', 'deny')),
    blocked_listings JSONB NOT NULL DEFAULT '[]',   -- [{publisher, name}]
    -- Fixable High findings above this many raise a version's warning from
    -- `info` to `warning` (lookup, save, runtime check). Vulnerability state
    -- never refuses a pipeline; this only sets how loud it is. NULL = never
    -- louder than info. A team takes the lower of its own and its root's.
    warn_fixable_high INTEGER DEFAULT 0 CHECK (warn_fixable_high IS NULL OR warn_fixable_high >= 0),
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT plugin_install_policy_tiers_check CHECK (
        allowed_tiers <@ ARRAY['official', 'verified', 'community', 'unverified']::TEXT[]
        AND require_approval_tiers <@ ARRAY['official', 'verified', 'community', 'unverified']::TEXT[]
        AND secrets_allowed_tiers <@ ARRAY['official', 'verified', 'community', 'unverified']::TEXT[]
    )
);

-- Per-org plugin security notification settings (docs/plugin-publishing.md
-- "Scan gates"): who hears about a blocked build (N30) and a rescan finding
-- (N31), and where else they go. One row per org; absent = the defaults below.
-- webhook_secret and external_email_enc are encrypted with the org's key
-- (api-core secret-encryption) and never returned; the external address is used
-- only once confirmed (external_verify_token_hash = sha256 of the single-use
-- emailed token, cleared when it is consumed).
CREATE TABLE IF NOT EXISTS plugin_security_notification_prefs (
    org_id VARCHAR(255) PRIMARY KEY,
    recipient_mode VARCHAR(10) NOT NULL DEFAULT 'writers'
                        CHECK (recipient_mode IN ('writers', 'users')),
    target_users TEXT[] NOT NULL DEFAULT '{}',
    notify_rescan BOOLEAN NOT NULL DEFAULT true,
    -- Pipeline-owner notices: the org's pipeline writers (pipelines:write) hear
    -- about the versions their pipelines run — the N31 paragraph, N32 (a pipeline
    -- runs a version graded error or louder) and N33 (an acceptance lapsed).
    notify_pipeline_owners BOOLEAN NOT NULL DEFAULT true,
    digest_mode VARCHAR(10) NOT NULL DEFAULT 'immediate'
                        CHECK (digest_mode IN ('immediate', 'daily', 'weekly')),
    webhook_url VARCHAR(2048),
    webhook_secret TEXT,
    external_email_enc TEXT,
    external_email_hash VARCHAR(64),
    external_email_verified_at TIMESTAMPTZ,
    external_verify_token_hash VARCHAR(64),
    external_verify_expires_at TIMESTAMPTZ,
    updated_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_security_notification_prefs_verify_token_idx
    ON plugin_security_notification_prefs(external_verify_token_hash);

-- N21 idempotency: one delivery per (advisory, installing org), so a retried
-- fan-out never notifies an org twice. Org-scoped (hard-removed with the org).
CREATE TABLE IF NOT EXISTS plugin_advisory_deliveries (
    advisory_id UUID NOT NULL REFERENCES plugin_advisories(id) ON DELETE CASCADE,
    org_id VARCHAR(255) NOT NULL,
    delivered_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (advisory_id, org_id)
);

CREATE INDEX IF NOT EXISTS plugin_advisory_delivery_org_idx
    ON plugin_advisory_deliveries(org_id);

-- Gate-refused images from the SETUP catalog load (an upload with
-- setupLoad=true, honoured for the system org only), KEPT signed in the
-- registry for promotion instead of discarded: after a fix upstream or an
-- advisory-id waiver, POST /plugins/kept-setup-images/:id/promote re-runs the
-- CURRENT gates and saves the version without a rebuild. `build` is what the
-- build's success path needs to create the version row exactly as a passing
-- build would (the plugin record, the uploader's authority, the publish
-- request). One row per (org, name, version, digest); the rescan tick discards
-- rows past expires_at (PLUGIN_KEPT_SETUP_IMAGE_TTL_DAYS) with their image.
-- System org only, so not in the org cascade (the system org is never deleted).
CREATE TABLE IF NOT EXISTS plugin_kept_setup_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    plugin_name VARCHAR(255) NOT NULL,
    plugin_version VARCHAR(50) NOT NULL,
    image_digest VARCHAR(71) NOT NULL CONSTRAINT plugin_kept_setup_image_digest_check
                             CHECK (image_digest ~ '^sha256:[0-9a-f]{64}$'),
    image_source VARCHAR(10) NOT NULL CONSTRAINT plugin_kept_setup_image_source_check
                             CHECK (image_source IN ('built', 'uploaded')),
    refusal_code VARCHAR(64) NOT NULL,
    refusal_message TEXT NOT NULL,
    refusal_findings JSONB NOT NULL DEFAULT '[]',
    build JSONB NOT NULL,
    kept_by TEXT NOT NULL,
    kept_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_kept_setup_image_identity_idx
    ON plugin_kept_setup_images(org_id, plugin_name, plugin_version, image_digest);
CREATE INDEX IF NOT EXISTS plugin_kept_setup_image_expires_idx
    ON plugin_kept_setup_images(expires_at);

-- The vulnerability rescan's run history: one row per pass, written by the
-- plugin service's leader-locked scheduler (api/plugin queue/vuln-rescan.ts).
-- `slot_at` is the PLUGIN_RESCAN_SCHEDULE slot the pass ran for — a pass is due
-- when the latest slot is later than the newest row's — so N replicas still run
-- one pass per slot, a pass that crosses the next slot covers it, and the
-- history survives a Redis restart. `heartbeat_at` is refreshed while a pass
-- runs; a running row whose heartbeat stopped belonged to a pod that died, and
-- the next tick finishes it as `failed`. `retry_at` is a failed pass's backoff.
-- At most ONE running pass (the partial unique index): two pods racing the same
-- slot cannot both start. System org only (no org_id: a pass covers every org).
CREATE TABLE IF NOT EXISTS plugin_vuln_rescan_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slot_at TIMESTAMPTZ NOT NULL,
    trigger VARCHAR(10) NOT NULL CONSTRAINT plugin_vuln_rescan_runs_trigger_check
                        CHECK (trigger IN ('schedule', 'catch_up', 'manual')),
    requested_by TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ,
    outcome VARCHAR(10) NOT NULL DEFAULT 'running' CONSTRAINT plugin_vuln_rescan_runs_outcome_check
                        CHECK (outcome IN ('running', 'completed', 'failed', 'stale_db')),
    total INT,
    rescanned INT,
    failed_images INT,
    listed INT,
    new_critical_or_high INT,
    flagged INT,
    error TEXT,
    retry_at TIMESTAMPTZ,
    CONSTRAINT plugin_vuln_rescan_runs_finished_check CHECK ((outcome = 'running') = (finished_at IS NULL))
);

CREATE INDEX IF NOT EXISTS plugin_vuln_rescan_runs_started_idx
    ON plugin_vuln_rescan_runs(started_at);
CREATE UNIQUE INDEX IF NOT EXISTS plugin_vuln_rescan_runs_one_running_idx
    ON plugin_vuln_rescan_runs(outcome) WHERE outcome = 'running';

-- ============================================================================
-- Nightly plugin CVE remediation (docs/plugin-publishing.md "Scan gates")
-- ============================================================================
-- Vocabulary in api-core types/plugin-remediation.ts. Every table here is
-- OWN-ORG ONLY under RLS (no system-org read carve-out; see the RLS block).

-- One remediation of one flagged plugin version. At most one LIVE row per
-- (plugin_id, findings_hash), and one row per version still building or
-- awaiting approval. A failed / needs_owner / done row for the same hash keeps
-- the nightly pass from re-queueing it until the findings (or their fixed
-- versions) change; a retry inserts a new row (attempt + 1, retry_of).
-- plugin_id is SET NULL: purging the flagged version first deletes its rows
-- that never produced a fix (to_plugin_id IS NULL, audited); a row with a fix
-- version survives with plugin_id NULL (plugin_name / from_version keep it
-- readable, its diff lives under the fix version). to_plugin_id is SET NULL
-- too (deleting a fix version leaves the remediation).
CREATE TABLE IF NOT EXISTS plugin_remediations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    plugin_id UUID REFERENCES plugins(id) ON DELETE SET NULL,
    plugin_name VARCHAR(255) NOT NULL,
    from_version VARCHAR(50) NOT NULL,
    findings_hash VARCHAR(64) NOT NULL CONSTRAINT plugin_remediation_findings_hash_check
                        CHECK (findings_hash ~ '^[0-9a-f]{64}$'),
    stage VARCHAR(20) NOT NULL DEFAULT 'queued' CONSTRAINT plugin_remediation_stage_check
                        CHECK (stage IN ('queued', 'rebuild', 'libraries', 'awaiting_approval', 'published',
                                         'rolling_out', 'done', 'needs_owner', 'needs_review', 'failed')),
    outcome VARCHAR(20) CONSTRAINT plugin_remediation_outcome_check
                        CHECK (outcome IS NULL OR outcome IN ('cleared', 'partial', 'owner_request', 'rejected',
                                                              'cancelled', 'superseded', 'error')),
    to_version VARCHAR(50),
    to_plugin_id UUID REFERENCES plugins(id) ON DELETE SET NULL,
    version_bump VARCHAR(10) CONSTRAINT plugin_remediation_version_bump_check
                        CHECK (version_bump IS NULL OR version_bump IN ('patch', 'minor')),
    upgrade_level VARCHAR(10) CONSTRAINT plugin_remediation_upgrade_level_check
                        CHECK (upgrade_level IS NULL OR upgrade_level IN ('patch', 'minor', 'major')),
    publish_mode VARCHAR(10) CONSTRAINT plugin_remediation_publish_mode_check
                        CHECK (publish_mode IS NULL OR publish_mode IN ('propose', 'apply')),
    propose_reasons TEXT[] NOT NULL DEFAULT '{}',
    fix_methods TEXT[] NOT NULL DEFAULT '{}',
    -- Findings targeted, cleared and left (each left one with its reason).
    targeted JSONB NOT NULL DEFAULT '[]',
    cleared JSONB NOT NULL DEFAULT '[]',
    remaining JSONB NOT NULL DEFAULT '[]',
    -- plugin-sources keys: the patch diff, and (Official) the deploy/plugins export
    -- (a toolchain candidate: the deploy/toolchain/** spec patch).
    patch_key TEXT,
    export_key TEXT,
    -- plugin: a version's fix. toolchain: a managed toolchain RELEASE candidate
    -- (pipeline-bootstrap + cdk-synth), propose-only: never published without a
    -- system-org approval.
    kind VARCHAR(10) NOT NULL DEFAULT 'plugin' CONSTRAINT plugin_remediation_kind_check
                        CHECK (kind IN ('plugin', 'toolchain')),
    -- kind = toolchain: the verified candidate pair, its digests and spec change.
    toolchain_candidate JSONB,
    -- Stage 3 summary (waves, pipelines moved, rollbacks), from the pipeline service.
    rollout JSONB,
    publish_request_id UUID,
    owner_request_sent_at TIMESTAMPTZ,
    -- A short error CODE, never raw log text.
    error VARCHAR(64),
    attempt INTEGER NOT NULL DEFAULT 1 CONSTRAINT plugin_remediation_attempt_check CHECK (attempt >= 1),
    retry_of UUID,
    decided_by TEXT,
    decided_at TIMESTAMPTZ,
    decision_reason TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    published_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_remediation_live_unique
    ON plugin_remediations(plugin_id, findings_hash)
    WHERE stage IN ('queued', 'rebuild', 'libraries', 'awaiting_approval', 'published', 'rolling_out', 'needs_review');
CREATE UNIQUE INDEX IF NOT EXISTS plugin_remediation_active_version_unique
    ON plugin_remediations(plugin_id)
    WHERE stage IN ('queued', 'rebuild', 'libraries', 'awaiting_approval');
CREATE INDEX IF NOT EXISTS plugin_remediation_findings_idx
    ON plugin_remediations(plugin_id, findings_hash);
CREATE INDEX IF NOT EXISTS plugin_remediation_org_stage_idx
    ON plugin_remediations(org_id, stage, created_at DESC);
CREATE INDEX IF NOT EXISTS plugin_remediation_to_plugin_idx
    ON plugin_remediations(to_plugin_id) WHERE to_plugin_id IS NOT NULL;

-- A RustFS object / prefix (or registry image) a purge failed to delete. Never
-- blocks the purge: retried by the next purge sweep (as sysadmin), counted by
-- plugin_source_delete_failures_total and alerted on. Hard-purged with the org:
-- the org purge deletes the whole plugin-sources/<orgId>/ prefix before it acks.
CREATE TABLE IF NOT EXISTS plugin_source_orphans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    kind VARCHAR(10) NOT NULL CONSTRAINT plugin_source_orphan_kind_check
                        CHECK (kind IN ('object', 'prefix', 'image')),
    -- Bucket for object / prefix; the image repository for image.
    bucket VARCHAR(255) NOT NULL,
    -- Object key, key prefix, or image digest.
    target TEXT NOT NULL,
    plugin_id UUID,
    plugin_version VARCHAR(50),
    -- Who removed the version (an owner's purge), so a retried image discard
    -- audits the same originating user as the first attempt. NULL = the sweep.
    user_id VARCHAR(255),
    -- A short error code / S3 error name (never credentials or contents).
    last_error VARCHAR(255) NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    first_failed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS plugin_source_orphan_target_unique
    ON plugin_source_orphans(org_id, kind, bucket, target);
CREATE INDEX IF NOT EXISTS plugin_source_orphan_last_attempt_idx
    ON plugin_source_orphans(last_attempt_at);

-- An org's pluginRemediation settings (one row per org; absent = defaults).
-- rollout NULL = the default for the org kind (root: propose, team: inherit);
-- allow_pipeline_apply is read from the ROOT org's row only.
CREATE TABLE IF NOT EXISTS plugin_remediation_settings (
    org_id VARCHAR(255) PRIMARY KEY,
    mode VARCHAR(10) NOT NULL DEFAULT 'propose' CONSTRAINT plugin_remediation_settings_mode_check
                        CHECK (mode IN ('off', 'propose', 'apply')),
    library_upgrade_level VARCHAR(10) NOT NULL DEFAULT 'minor' CONSTRAINT plugin_remediation_settings_level_check
                        CHECK (library_upgrade_level IN ('patch', 'minor', 'major')),
    library_upgrade_level_by_type JSONB NOT NULL DEFAULT '{}',
    library_upgrade_level_by_plugin JSONB NOT NULL DEFAULT '{}',
    rollout VARCHAR(10) CONSTRAINT plugin_remediation_settings_rollout_check
                        CHECK (rollout IS NULL OR rollout IN ('inherit', 'off', 'propose', 'apply')),
    allow_pipeline_apply BOOLEAN NOT NULL DEFAULT true,
    updated_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Stage 3, per pipeline (owned by the PIPELINE service): the proposal, the wave
-- it moved in, and its rollback. remediation_id is provenance (no FK).
CREATE TABLE IF NOT EXISTS pipeline_remediation_upgrades (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    -- The root org the rollout start resolved for a team's row (NULL for a
    -- root org's own pipeline, or a row written before it was recorded).
    root_org_id VARCHAR(255),
    remediation_id UUID NOT NULL,
    pipeline_id UUID NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
    plugin_name VARCHAR(255) NOT NULL,
    plugin_publisher VARCHAR(64),
    from_version VARCHAR(50) NOT NULL,
    to_version VARCHAR(50) NOT NULL,
    mode VARCHAR(10) NOT NULL CONSTRAINT pipeline_remediation_upgrade_mode_check
                        CHECK (mode IN ('off', 'propose', 'apply')),
    state VARCHAR(30) NOT NULL CONSTRAINT pipeline_remediation_upgrade_state_check
                        CHECK (state IN ('proposed', 'change_requested', 'queued', 'moved', 'failed', 'rolled_back',
                                         'rollback_blocked', 'skipped_opt_out', 'skipped_runner', 'dismissed', 'superseded',
                                         'waiting_change_request', 'moved_pending_redeploy')),
    -- 0 = canary; NULL until it is put in a wave.
    wave INTEGER,
    moved_at TIMESTAMPTZ,
    run_request_id UUID,
    rolled_back_at TIMESTAMPTZ,
    rolled_back_to VARCHAR(50),
    error VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS pipeline_remediation_upgrade_unique
    ON pipeline_remediation_upgrades(remediation_id, pipeline_id);
CREATE INDEX IF NOT EXISTS pipeline_remediation_upgrade_pipeline_idx
    ON pipeline_remediation_upgrades(pipeline_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pipeline_remediation_upgrade_state_idx
    ON pipeline_remediation_upgrades(remediation_id, state);

DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['plugin_remediations', 'plugin_remediation_settings', 'pipeline_remediation_upgrades']
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS update_%s_modtime ON %I', t, t);
        EXECUTE format('CREATE TRIGGER update_%s_modtime BEFORE UPDATE ON %I '
                       'FOR EACH ROW EXECUTE PROCEDURE update_modified_column()', t, t);
    END LOOP;
END $$;

-- Automatic plugin version tidying, per org (docs/plugin-publishing.md
-- "Automatic tidying"; one row per org, absent = defaults). auto_tidy: off |
-- notify (warn only, the default) | on (warn, then deactivate, then retire).
-- stale_after_days: a version unused this long is stale (min 30). never_tidy:
-- plugin names tidying never touches. last_digest_at: the org's last tidy
-- digest (at most one a week).
CREATE TABLE IF NOT EXISTS plugin_retention_settings (
    org_id VARCHAR(255) PRIMARY KEY,
    auto_tidy VARCHAR(10) NOT NULL DEFAULT 'notify' CONSTRAINT plugin_retention_settings_auto_tidy_check
                        CHECK (auto_tidy IN ('off', 'notify', 'on')),
    stale_after_days INTEGER NOT NULL DEFAULT 90 CONSTRAINT plugin_retention_settings_stale_check
                        CHECK (stale_after_days >= 30),
    never_tidy JSONB NOT NULL DEFAULT '[]',
    last_digest_at TIMESTAMPTZ,
    updated_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS update_plugin_retention_settings_modtime ON plugin_retention_settings;
CREATE TRIGGER update_plugin_retention_settings_modtime BEFORE UPDATE ON plugin_retention_settings
    FOR EACH ROW EXECUTE PROCEDURE update_modified_column();

-- ============================================================================
-- Managed toolchain releases (docs/pipeline-manager.md, "The toolchain release")
-- ============================================================================
-- `pipeline-bootstrap@V` and `cdk-synth@V` are two plugin rows (system org)
-- sharing ONE release version `V`. These tables hold what the plugin rows don't:
-- which releases exist, which one is THE platform default, the canary cohort,
-- each org's override, and the history of every change. Managed plugin rows
-- never use `plugins.is_default`; the platform default lives here.
--
-- RLS is DEDICATED per table (see the RLS block): the first four are
-- system-org only — the generic loop's system-org READ carve-out would expose
-- them to every org, and three have no owner `org_id`. Resolution reads them
-- elevated (`runWithTenantContext({ isSuperAdmin: true })`), the way
-- `versionReferences` does; customers reach them only through the routes.
--
-- Release versions are plain X.Y.Z: a managed name refuses prerelease uploads
-- (PLUGIN_MANAGED_PRERELEASE), so a `-dev.N` can never become a release.

-- One row per release. Both plugin rows share `release_version`.
CREATE TABLE IF NOT EXISTS toolchain_release (
    release_version VARCHAR(50) PRIMARY KEY
                    CONSTRAINT toolchain_release_version_check
                    CHECK (release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
    release_notes TEXT,
    -- The `pipeline-manager pipeline deploy-job` protocol the release's
    -- cdk-synth image ships (recorded from that half's upload metadata). NULL:
    -- no deploy job — the release can't deploy a pipeline through a runner.
    deploy_job_protocol INT
                        CONSTRAINT toolchain_release_deploy_job_protocol_check
                        CHECK (deploy_job_protocol IS NULL OR deploy_job_protocol >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by TEXT NOT NULL
);

-- THE platform default: at most one row, ever (the PK can only hold TRUE).
-- Set once at install (`kind: 'initial'`); from then on there is always a
-- default. A release that is the default can't be deleted (ON DELETE RESTRICT).
CREATE TABLE IF NOT EXISTS toolchain_platform_default (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE
              CONSTRAINT toolchain_platform_default_singleton_check CHECK (singleton),
    release_version VARCHAR(50) NOT NULL
                    REFERENCES toolchain_release(release_version) ON DELETE RESTRICT,
    set_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    set_by TEXT NOT NULL
);

-- Every platform-default change. No FK on the versions: history outlives a
-- deleted release.
CREATE TABLE IF NOT EXISTS toolchain_default_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    release_version VARCHAR(50) NOT NULL,
    previous_release_version VARCHAR(50),
    set_by TEXT NOT NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason TEXT,
    kind VARCHAR(16) NOT NULL
         CONSTRAINT toolchain_default_history_kind_check
         CHECK (kind IN ('set', 'initial', 'restore'))
);

CREATE INDEX IF NOT EXISTS toolchain_default_history_set_at_idx
    ON toolchain_default_history(set_at DESC);

-- Canary membership: ONE release per org. `org_id` is a MEMBER (the org the
-- canary applies to), not an owner — the rows are written by the system org.
CREATE TABLE IF NOT EXISTS toolchain_rollout (
    org_id VARCHAR(255) PRIMARY KEY,
    release_version VARCHAR(50) NOT NULL
                    REFERENCES toolchain_release(release_version) ON DELETE RESTRICT,
    added_by TEXT NOT NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS toolchain_rollout_release_idx
    ON toolchain_rollout(release_version);

-- An org's own override of the platform default (one per org). Inheritance to
-- teams is resolved in `resolveManagedToolchain` with elevated reads, not here.
CREATE TABLE IF NOT EXISTS org_toolchain_default (
    org_id VARCHAR(255) PRIMARY KEY,
    release_version VARCHAR(50) NOT NULL
                    REFERENCES toolchain_release(release_version) ON DELETE RESTRICT,
    set_by TEXT NOT NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason TEXT
);

CREATE INDEX IF NOT EXISTS org_toolchain_default_release_idx
    ON org_toolchain_default(release_version);

-- That org's changes. `release_version` is NULL when the override was cleared
-- (back to the platform default). No FK: history outlives a deleted release.
CREATE TABLE IF NOT EXISTS org_toolchain_default_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id VARCHAR(255) NOT NULL,
    release_version VARCHAR(50),
    set_by TEXT NOT NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reason TEXT
);

CREATE INDEX IF NOT EXISTS org_toolchain_default_history_org_idx
    ON org_toolchain_default_history(org_id, set_at DESC);

-- updated_at maintenance
DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'publishers', 'plugin_listings', 'plugin_advisories', 'ecosystem_auto_approval_rules',
        'ecosystem_settings', 'plugin_reviews', 'plugin_review_replies',
        'plugin_stats', 'plugin_submissions', 'pipeline_step_manifests', 'plugin_installs',
        'plugin_install_policies', 'plugin_security_notification_prefs'
    ]
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS update_%s_modtime ON %I', t, t);
        EXECUTE format('CREATE TRIGGER update_%s_modtime BEFORE UPDATE ON %I '
                       'FOR EACH ROW EXECUTE PROCEDURE update_modified_column()', t, t);
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Ecosystem seed rows
-- ---------------------------------------------------------------------------
-- The Official catalog publisher (tier official, owned by the system org
-- 000000000000000000000001, the same literal the RLS policies use) and the
-- platform-owned `community` publisher anonymous submissions land under (
-- no owner org). The plugin service re-asserts the Official row at boot, so a
-- non-default SYSTEM_ORG_ID is corrected there. Existing rows are never touched.
INSERT INTO publishers (handle, owner_org_id, display_name, description, tier, verified_at)
VALUES ('pipeline-builder', '000000000000000000000001', 'Pipeline Builder',
        'The Official plugin catalog, maintained with the platform.', 'official', CURRENT_TIMESTAMP)
ON CONFLICT (handle) DO NOTHING;
INSERT INTO publishers (handle, owner_org_id, display_name, description, tier)
VALUES ('community', NULL, 'Community', 'Anonymous public submissions, reviewed by the system org.', 'unverified')
ON CONFLICT (handle) DO NOTHING;

-- The two seeded auto-approval rules. Fixed ids so the service
-- can recognise them; enabled from the start (a seed is not a manager's
-- decision, so it needs no second approver). Every rule ALSO passes the fixed
-- safety checks in the plugin service: signed, SBOM attested and scanned, no
-- new critical/high vulnerabilities, no new secrets / egress hosts / required
-- inputs, no non-root -> root change, digest pinned at submit.
INSERT INTO ecosystem_auto_approval_rules (id, name, enabled, conditions, created_by, approved_by)
VALUES
    ('00000000-0000-4000-8000-00000000a001', 'Verified updates', true,
     '{"seeded": "verified_updates", "requestKinds": ["new_version", "listing_update"], "publisherTiers": ["verified"], "bumps": ["patch", "minor"], "textOnlyListingUpdates": true}',
     'system', 'system'),
    ('00000000-0000-4000-8000-00000000a002', 'Official catalog', true,
     '{"seeded": "official_catalog", "requestKinds": ["new_version", "listing_update"], "publisherTiers": ["official"], "bumps": ["patch", "minor"], "submitterServiceAccount": "official-catalog-loader", "textOnlyListingUpdates": true, "maxPerListingPerDay": 1, "maxPerDay": 50, "instanceFlag": "OFFICIAL_AUTO_APPROVAL_ENABLED"}',
     'system', 'system'),
    -- Official fixes from nightly CVE remediation: a new_version request with
    -- remediation_id set, submitted by the plugin-remediation service account
    -- of the system org, still subject to every fixed safety check (signed,
    -- scanned, no new critical/high, no new secrets / egress / inputs).
    ('00000000-0000-4000-8000-00000000a003', 'Remediation fixes', true,
     '{"seeded": "remediation_fixes", "requestKinds": ["new_version"], "publisherTiers": ["official"], "bumps": ["patch", "minor"], "submitterServiceAccount": "plugin-remediation", "remediationOnly": true}',
     'system', 'system')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Public read path
-- ---------------------------------------------------------------------------
-- The anonymous directory API connects as ecosystem_public_reader (created in
-- "Ecosystem public reader role" at the end of this file), which holds SELECT on
-- these two views and NOTHING else. The views are owned by the bootstrap role
-- and are NOT security_invoker, so they read the base tables with the owner's
-- rights; the reader never touches a base table. security_barrier stops a
-- caller-supplied (leaky) function in a WHERE clause from being evaluated
-- before the view's own row filter. Column lists are explicit (never SELECT *):
-- no org ids, no user ids, no env values / build args / commands / Dockerfile.

CREATE OR REPLACE VIEW public_listings WITH (security_barrier = true) AS
SELECT
    l.id,
    p.handle AS publisher_handle,
    p.display_name AS publisher_display_name,
    p.tier AS publisher_tier,
    p.verified_at AS publisher_verified_at,
    l.name,
    l.category,
    l.summary,
    l.description,
    l.readme_html,
    l.license,
    l.homepage_url,
    l.source_url,
    l.icon,
    l.uploaded_icon,
    l.keywords,
    l.featured,
    l.latest_version,
    l.paused_at,
    l.search_vector,
    l.created_at,
    l.updated_at,
    s.rating_bayes,
    COALESCE(s.rating_count, 0) AS rating_count,
    s.dist AS rating_dist,
    s.recent_rating,
    COALESCE(s.install_count, 0) AS install_count,
    CASE WHEN s.active_org_count >= 5 THEN s.active_org_count END AS active_org_count,
    s.success_rate_30d,
    s.health_score,
    -- 'listed' or 'unmaintained' (still public, shown with a banner).
    l.state,
    s.health_breakdown
FROM plugin_listings l
JOIN publishers p ON p.id = l.publisher_id
LEFT JOIN plugin_stats s ON s.listing_id = l.id
WHERE l.state IN ('listed', 'unmaintained')
  AND l.paused_at IS NULL
  AND p.suspended_at IS NULL;

CREATE OR REPLACE VIEW public_listed_versions WITH (security_barrier = true) AS
SELECT
    v.id,
    v.listing_id,
    p.handle AS publisher_handle,
    l.name,
    v.version,
    v.image_digest,
    v.image_repository,
    v.breaking,
    v.deprecated_at,
    v.changelog,
    v.vuln_critical,
    v.vuln_high,
    v.scanned_at,
    v.published_at,
    -- Public subset of the frozen spec only.
    v.spec_snapshot->>'pluginType' AS plugin_type,
    v.spec_snapshot->>'computeType' AS compute_type,
    v.spec_snapshot->'secrets' AS secrets,
    v.spec_snapshot->'requiredMetadata' AS required_metadata,
    v.spec_snapshot->'requiredVars' AS required_vars,
    v.spec_snapshot->'networkEgress' AS network_egress,
    (v.spec_snapshot->>'runAsRoot')::boolean AS run_as_root,
    v.spec_snapshot->>'license' AS license,
    v.spec_snapshot->>'readmeHtml' AS readme_html,
    -- Yanked versions stay VISIBLE (marked) so the directory can show them, but
    -- the yank reason is not public. Nothing resolves through this view.
    (v.yanked_at IS NOT NULL) AS yanked,
    v.deprecation_message,
    v.spec_snapshot->>'imageSource' AS image_source,
    v.base_image_created_at,
    -- Appended (CREATE OR REPLACE VIEW only adds columns at the end).
    v.vuln_critical_fixable,
    v.vuln_high_fixable,
    v.scan_flagged_at,
    -- Set when the GC deleted this version's public/* image. The directory must
    -- stop advertising a signed image and an SBOM download that cannot be
    -- served, and it had no way to know: `signed` was derived from digest
    -- PRESENCE alone, which outlives the image.
    (v.image_collected_at IS NOT NULL) AS image_collected
FROM plugin_listing_versions v
JOIN plugin_listings l ON l.id = v.listing_id
JOIN publishers p ON p.id = l.publisher_id
WHERE l.state IN ('listed', 'unmaintained')
  AND l.paused_at IS NULL
  AND p.suspended_at IS NULL
  AND v.paused_at IS NULL;

-- Published advisories on listed listings (W8), public columns only: no
-- publisher/org ids, no author, no draft or withdrawn rows.
CREATE OR REPLACE VIEW public_advisories WITH (security_barrier = true) AS
SELECT
    a.id,
    a.listing_id,
    p.handle AS publisher_handle,
    l.name,
    a.severity,
    a.summary,
    a.details_html,
    a.cve_ids,
    a.affected_range,
    a.fixed_version,
    a.published_at
FROM plugin_advisories a
JOIN plugin_listings l ON l.id = a.listing_id
JOIN publishers p ON p.id = l.publisher_id
WHERE a.state = 'published'
  AND l.state IN ('listed', 'unmaintained')
  AND l.paused_at IS NULL
  AND p.suspended_at IS NULL;

-- Published reviews of public listings (W4), public columns only: the author's
-- display name (never the user or org id, G15), the verified-use badge, and the
-- publisher's reply. Held and removed reviews never appear.
CREATE OR REPLACE VIEW public_reviews WITH (security_barrier = true) AS
SELECT
    r.id,
    r.listing_id,
    p.handle AS publisher_handle,
    l.name,
    r.version,
    r.rating,
    r.title,
    r.body_html,
    r.author_display_name,
    r.verified_use,
    r.helpful_count,
    EXISTS (SELECT 1 FROM plugin_review_history h WHERE h.review_id = r.id) AS edited,
    r.created_at,
    r.updated_at,
    p.display_name AS publisher_display_name,
    rr.body_html AS reply_body_html,
    rr.created_at AS reply_created_at,
    rr.updated_at AS reply_updated_at
FROM plugin_reviews r
JOIN plugin_listings l ON l.id = r.listing_id
JOIN publishers p ON p.id = l.publisher_id
LEFT JOIN plugin_review_replies rr ON rr.review_id = r.id
WHERE r.status = 'published'
  AND l.state IN ('listed', 'unmaintained')
  AND l.paused_at IS NULL
  AND p.suspended_at IS NULL;

-- ============================================================================
-- Soft-delete retention: purge_after deadline + tombstone-only purge index
-- ============================================================================
-- Stamped alongside deleted_at when a row is soft-deleted; the per-service
-- retention sweep (createSoftDeletePurgeScheduler) hard-deletes tombstones once
-- purge_after has passed. Declared here (rather than inline in each CREATE
-- TABLE) so the whole soft-delete retention surface reads as one block. Each
-- partial index (WHERE deleted_at IS NOT NULL) covers only tombstones, so the
-- sweep's `deleted_at IS NOT NULL AND purge_after < now` scan never touches
-- live rows. Index names match the Drizzle schema (packages/pipeline-data).

ALTER TABLE plugins                ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE pipelines              ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE pipeline_templates     ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE dashboards             ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE org_alert_destinations ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE org_alert_rules        ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE compliance_policies    ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE compliance_rules       ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE compliance_scan_schedules ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE messages               ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS plugin_purge_idx                ON plugins(purge_after)                WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS pipeline_purge_idx              ON pipelines(purge_after)              WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS pipeline_template_purge_idx     ON pipeline_templates(purge_after)     WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS dashboard_purge_idx             ON dashboards(purge_after)             WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS org_alert_destination_purge_idx ON org_alert_destinations(purge_after) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS org_alert_rule_purge_idx        ON org_alert_rules(purge_after)        WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS compliance_policy_purge_idx     ON compliance_policies(purge_after)    WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS compliance_rule_purge_idx       ON compliance_rules(purge_after)       WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS compliance_scan_schedule_purge_idx ON compliance_scan_schedules(purge_after) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_purge_idx               ON messages(purge_after)               WHERE deleted_at IS NOT NULL;

-- ============================================================================
-- ROW-LEVEL SECURITY (multi-tenancy defense-in-depth)
-- ============================================================================
--
-- RLS is enabled on every user-data table so that any future query that
-- forgets `WHERE org_id = $1` in application code fails closed instead of
-- leaking cross-tenant data. Today the app filters by org_id at the
-- application layer; this block is the second line of defense.
--
-- Enforcement model:
-- - All tables are owned by the bootstrap superuser that runs this script.
--   Services connect as the separate DB_USER application role (created at
--   the top of this file: NOSUPERUSER, NOBYPASSRLS, not an owner), so every
--   policy below applies to every service query.
-- - `FORCE ROW LEVEL SECURITY` (set on every table below) additionally
--   subjects the OWNER to the policies. It is defense-in-depth only: the
--   bootstrap role is a superuser, and superusers bypass RLS regardless.
-- - Policies use a session GUC `app.org_id` (set per-request by the
--   application layer) to scope visible rows. The `app.is_sysadmin` GUC
--   (set to 'true' for sysadmin requests) allows cross-org reads.
-- - Every query path must run inside a transaction that does
--   `SET LOCAL app.org_id = $1` (and `app.is_sysadmin = 'true'` for
--   sysadmin requests) — `withTenantTx` in packages/pipeline-data.
--
-- Helper functions for policy expressions

CREATE OR REPLACE FUNCTION current_org_id()
RETURNS VARCHAR AS $$
BEGIN
    -- `true` second arg = return NULL if the GUC is unset, rather than error.
    -- Means policies behave as "block" (NULL = won't match any org_id) when
    -- the request didn't set the context, which is the right fail-closed
    -- default once FORCE is on.
    RETURN current_setting('app.org_id', true);
END;
$$ LANGUAGE plpgsql STABLE;

CREATE OR REPLACE FUNCTION current_is_sysadmin()
RETURNS BOOLEAN AS $$
BEGIN
    RETURN COALESCE(current_setting('app.is_sysadmin', true), 'false') = 'true';
END;
$$ LANGUAGE plpgsql STABLE;

-- Policies are split by COMMAND. A single `FOR ALL` policy applies its USING
-- clause to UPDATE and DELETE too, so every read carve-out (system-org content,
-- a message's recipient, a broadcast) silently became a WRITE carve-out: any
-- org could DELETE the system org's rows, or a message addressed to it. Reads
-- keep their carve-outs (FOR SELECT); INSERT / UPDATE / DELETE are own-org only.
--
-- `pb_reset_policies(t)` drops every policy on a table before it is re-created,
-- so re-running this script is idempotent and a renamed policy can never linger
-- beside its replacement (permissive policies OR together — a stale one would
-- re-open whatever the new set closes). Dropped again at the end of this block.
CREATE OR REPLACE FUNCTION pb_reset_policies(tbl TEXT) RETURNS VOID AS $$
DECLARE
    p TEXT;
BEGIN
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl LOOP
        EXECUTE format('DROP POLICY %I ON %I', p, tbl);
    END LOOP;
END;
$$ LANGUAGE plpgsql;

-- Org-scoped policies for every user-data table that carries an `org_id`
-- column directly. Reads allowed when
-- - caller is sysadmin (`app.is_sysadmin = 'true'`), OR
-- - row's `org_id` matches `app.org_id`, OR
-- - row's `org_id` is the system org (the system-org content visibility rule
--   mirrored from the app-layer convention keeps shared defaults visible to
--   every authenticated org).
-- Writes (INSERT / UPDATE / DELETE) allowed only for sysadmin or the row's own
-- org, on both the old row (USING) and the new one (WITH CHECK).
DO $$
DECLARE
    t TEXT;
BEGIN
    FOR t IN
        SELECT unnest(ARRAY[
            -- NOTE: `messages`, `message_attachments`, `dashboard_panels` and
            -- `pipeline_templates` are intentionally ABSENT here — they get
            -- dedicated policies below (recipient carve-out, parent-join scope,
            -- and the public-only system catalog respectively).
            'plugins', 'pipelines',
            'pipeline_registry', 'pipeline_events',
            'deployment_outcomes', 'ingest_health', 'incidents', 'dora_settings',
            'dashboards', 'org_alert_destinations', 'org_alert_rules', 'alert_destination_status',
            'compliance_policies', 'compliance_rules', 'compliance_rule_history',
            'compliance_audit_log', 'compliance_exemptions', 'compliance_rule_subscriptions',
            'compliance_scans', 'compliance_scan_schedules',
            'compliance_notification_preferences', 'compliance_notification_log',
            'compliance_entitlement_watermark',
            -- Stakeholder reports (scheduled manager-facing reports).
            'report_definitions', 'report_runs', 'report_share_links', 'report_recipients',
            -- Reporting analytics layer. All four are org-scoped and DERIVED, and
            -- they are exactly what a cross-tenant read would be most valuable to
            -- an attacker: another org's deploy cadence, failure mix and known
            -- plugin vulnerabilities.
            'dora_deployments', 'execution_daily_rollups',
            'pipeline_plugin_resolution', 'plugin_vuln_exposure',
            'pipeline_step_lookups', 'pipeline_security_reports',
            -- Plugin ecosystem, org-scoped half (the global half is below).
            'pipeline_step_manifests', 'plugin_installs', 'plugin_install_policies',
            'plugin_advisory_deliveries', 'plugin_security_notification_prefs',
            'plugin_kept_setup_images',
            -- Support cases. Org-scoped on the TENANT org: a case's `org_id` is
            -- never the system org, so the system-org read carve-out in the
            -- generic policy matches nothing here, and staff reach every
            -- tenant's cases through `current_is_sysadmin()` instead.
            -- `support_case_notes` is deliberately NOT in this list — see below.
            'support_cases', 'support_case_counters', 'support_contacts'
        ])
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        PERFORM pb_reset_policies(t);
        EXECUTE format(
            'CREATE POLICY rls_org_read ON %I FOR SELECT '
            'USING (current_is_sysadmin() OR org_id = current_org_id() OR org_id = ''000000000000000000000001'')',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_org_insert ON %I FOR INSERT '
            'WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_org_update ON %I FOR UPDATE '
            'USING (current_is_sysadmin() OR org_id = current_org_id()) '
            'WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_org_delete ON %I FOR DELETE '
            'USING (current_is_sysadmin() OR org_id = current_org_id())',
            t
        );
    END LOOP;
END $$;

-- Runners, their run requests, signing keys, key settings and the org's default
-- connector: OWN ORG ONLY,
-- with NO system-org read carve-out. A runner row carries its org's Function URL
-- and a key row its encrypted private key (secrets), so the generic policy's
-- "everyone reads the system org's rows" rule must not apply. Inherited (team)
-- runners and an ancestor's keys are read by the pipeline service under
-- sysadmin scope with explicit ancestor org ids, never through this policy.
DO $$
DECLARE
    t TEXT;
BEGIN
    FOR t IN SELECT unnest(ARRAY['pipeline_runners', 'pipeline_run_requests', 'pipeline_runner_deploys', 'pipeline_runner_signing_keys', 'pipeline_runner_key_settings', 'pipeline_runner_defaults'])
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        PERFORM pb_reset_policies(t);
        EXECUTE format('CREATE POLICY rls_own_org_read ON %I FOR SELECT USING (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_insert ON %I FOR INSERT WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_update ON %I FOR UPDATE USING (current_is_sysadmin() OR org_id = current_org_id()) WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_delete ON %I FOR DELETE USING (current_is_sysadmin() OR org_id = current_org_id())', t);
    END LOOP;
END $$;

-- Nightly plugin CVE remediation: OWN ORG ONLY, no system-org read carve-out.
-- A remediation names a version's findings and its patch (the owning org's
-- business, the system org's Official ones included). A team reads its root's
-- settings, and the purge sweep retries orphans, under sysadmin scope with
-- explicit org ids, never through this policy.
DO $$
DECLARE
    t TEXT;
BEGIN
    FOR t IN SELECT unnest(ARRAY['plugin_remediations', 'plugin_source_orphans', 'plugin_remediation_settings', 'pipeline_remediation_upgrades'])
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        PERFORM pb_reset_policies(t);
        EXECUTE format('CREATE POLICY rls_own_org_read ON %I FOR SELECT USING (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_insert ON %I FOR INSERT WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_update ON %I FOR UPDATE USING (current_is_sysadmin() OR org_id = current_org_id()) WITH CHECK (current_is_sysadmin() OR org_id = current_org_id())', t);
        EXECUTE format('CREATE POLICY rls_own_org_delete ON %I FOR DELETE USING (current_is_sysadmin() OR org_id = current_org_id())', t);
    END LOOP;
END $$;

-- Automatic plugin version tidying settings: OWN ORG ONLY, like the
-- remediation settings (the daily tidy job reads every org's under sysadmin scope).
ALTER TABLE plugin_retention_settings ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('plugin_retention_settings');
CREATE POLICY rls_own_org_read ON plugin_retention_settings FOR SELECT USING (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_own_org_insert ON plugin_retention_settings FOR INSERT WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_own_org_update ON plugin_retention_settings FOR UPDATE USING (current_is_sysadmin() OR org_id = current_org_id()) WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_own_org_delete ON plugin_retention_settings FOR DELETE USING (current_is_sysadmin() OR org_id = current_org_id());

-- `pipeline_templates` rides the three-rung visibility ladder: another org's
-- template is only ever visible at the `public` rung, so the system-org read
-- carve-out is limited to the system org's PUBLIC templates (the golden-path
-- catalog) rather than every system row. A team reading its parent's public
-- templates goes through the sysadmin-scoped widened read (CrudService.runRead),
-- as for every catalog entity. Writes are own-org only.
ALTER TABLE pipeline_templates ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('pipeline_templates');
CREATE POLICY rls_org_read ON pipeline_templates FOR SELECT
    USING (
        current_is_sysadmin()
        OR org_id = current_org_id()
        OR (org_id = '000000000000000000000001' AND visibility = 'public')
    );
CREATE POLICY rls_org_insert ON pipeline_templates FOR INSERT
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_update ON pipeline_templates FOR UPDATE
    USING (current_is_sysadmin() OR org_id = current_org_id())
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_delete ON pipeline_templates FOR DELETE
    USING (current_is_sysadmin() OR org_id = current_org_id());

-- `support_case_notes` holds STAFF-ONLY notes, so it is excluded from the
-- org-scoped loop above and gets a sysadmin-only policy set instead.
--
-- WHY IT CANNOT RIDE THE GENERIC POLICY. The note row carries a denormalised
-- `org_id` (the tenant the case belongs to) so a note can never be served
-- without its tenant scope. But the generic read policy is `org_id =
-- current_org_id()`, which would therefore let the TENANT read its own case's
-- internal notes — defeating the whole reason notes live in their own table
-- rather than behind a flag on `messages`. The table protects against
-- application code forgetting a predicate; this policy is what protects against
-- the database cheerfully allowing it.
--
-- No insert/update/delete carve-out for tenants either: a note is written by
-- staff, about a tenant, and the tenant is not a party to it.
ALTER TABLE support_case_notes ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('support_case_notes');
CREATE POLICY rls_staff_read ON support_case_notes FOR SELECT
    USING (current_is_sysadmin());
CREATE POLICY rls_staff_insert ON support_case_notes FOR INSERT
    WITH CHECK (current_is_sysadmin());
CREATE POLICY rls_staff_update ON support_case_notes FOR UPDATE
    USING (current_is_sysadmin())
    WITH CHECK (current_is_sysadmin());
CREATE POLICY rls_staff_delete ON support_case_notes FOR DELETE
    USING (current_is_sysadmin());

-- Messaging tables carry BOTH a sender (`org_id`) and a recipient
-- (`recipient_org_id`), so the generic sender-only scope above would block a
-- recipient org from reading a message addressed TO it whenever the sender is
-- neither the reader nor the system org (i.e. org<->org, same-account
-- messaging). The READ policy adds the RECIPIENT carve-out (and the '*'
-- broadcast-announcement carve-out). Per-user targeting (`recipient_user_id`)
-- is deliberately NOT enforced here — RLS is org-grained (there is no per-user
-- session GUC); the app-layer `buildMessageConditions` narrows a
-- recipient-visible row down to the specific target user.
--
-- Writes: the SENDER org owns the row (insert / update / delete). A RECIPIENT
-- org may UPDATE a message addressed to it — that is how read receipts
-- (`read_by`) are stamped — but only the columns the guard trigger below
-- allows: nothing a recipient can do changes who sent it, to whom, or what it
-- says. A recipient can never DELETE the row.
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('messages');
CREATE POLICY rls_org_read ON messages FOR SELECT
    USING (
        current_is_sysadmin()
        OR org_id = current_org_id()
        OR org_id = '000000000000000000000001'
        OR recipient_org_id = current_org_id()
        OR recipient_org_id = '*'
    );
CREATE POLICY rls_org_insert ON messages FOR INSERT
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_update ON messages FOR UPDATE
    USING (current_is_sysadmin() OR org_id = current_org_id())
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
-- The participant leg: the recipient org (or anyone, for a '*' broadcast).
-- WITH CHECK keeps the new row addressed to the caller; the trigger below pins
-- every other column.
CREATE POLICY rls_recipient_update ON messages FOR UPDATE
    USING (recipient_org_id = current_org_id() OR recipient_org_id = '*')
    WITH CHECK (recipient_org_id = current_org_id() OR recipient_org_id = '*');
CREATE POLICY rls_org_delete ON messages FOR DELETE
    USING (current_is_sysadmin() OR org_id = current_org_id());

-- Column guard for the participant UPDATE leg. When the caller is neither a
-- sysadmin nor the sender org, the update may only:
--   * stamp read state (`read_by`, `updated_at`, `updated_by`), or
--   * soft-delete the row as part of deleting a thread whose ROOT the caller's
--     org owns (`is_active`, `deleted_at`, `deleted_by`, `purge_after`,
--     `delete_batch_id` — the
--     sender of a conversation removes the whole thread, replies included), or
--   * undo exactly that (`is_active`, `deleted_at`, `deleted_by`, `purge_after`,
--     `delete_batch_id` — restoring the root restores the batch it deleted).
-- Anything else — content, subject, sender, recipient, targeting, priority — is
-- refused with an error rather than silently applied.
CREATE OR REPLACE FUNCTION messages_participant_update_guard() RETURNS TRIGGER AS $$
BEGIN
    IF current_is_sysadmin() OR OLD.org_id = current_org_id() THEN
        RETURN NEW;
    END IF;
    -- `hidden_by` is per-participant inbox state, exactly like `read_by`: a
    -- recipient hiding (or unhiding) a received conversation stamps it.
    IF (to_jsonb(NEW) - ARRAY['read_by', 'hidden_by', 'updated_at', 'updated_by'])
         = (to_jsonb(OLD) - ARRAY['read_by', 'hidden_by', 'updated_at', 'updated_by']) THEN
        RETURN NEW;
    END IF;
    IF NEW.thread_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM messages r WHERE r.id = NEW.thread_id AND r.org_id = current_org_id())
       AND (to_jsonb(NEW) - ARRAY['read_by', 'updated_at', 'updated_by', 'is_active', 'deleted_at', 'deleted_by', 'purge_after', 'delete_batch_id'])
         = (to_jsonb(OLD) - ARRAY['read_by', 'updated_at', 'updated_by', 'is_active', 'deleted_at', 'deleted_by', 'purge_after', 'delete_batch_id'])
    THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'messages: a participant may only update read state on a message it did not send'
        USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS messages_participant_update_guard ON messages;
CREATE TRIGGER messages_participant_update_guard
    BEFORE UPDATE ON messages
    FOR EACH ROW EXECUTE FUNCTION messages_participant_update_guard();

-- `message_attachments` follows its parent message's visibility. The uploader
-- org (`org_id`) always sees its own rows — including still-PENDING uploads,
-- whose `message_id` is NULL, for which the EXISTS below is false. A recipient
-- sees an attachment IFF it can see the linked message (recipient org, or a '*'
-- broadcast). The subquery is itself filtered by `messages`' policy above, so it
-- can only confirm a message the caller is already permitted to read. Writes
-- are the uploader org's only.
ALTER TABLE message_attachments ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('message_attachments');
CREATE POLICY rls_org_read ON message_attachments FOR SELECT
    USING (
        current_is_sysadmin()
        OR org_id = current_org_id()
        OR org_id = '000000000000000000000001'
        OR EXISTS (
            SELECT 1 FROM messages m
            WHERE m.id = message_attachments.message_id
              AND (m.recipient_org_id = current_org_id() OR m.recipient_org_id = '*')
        )
    );
CREATE POLICY rls_org_insert ON message_attachments FOR INSERT
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_update ON message_attachments FOR UPDATE
    USING (current_is_sysadmin() OR org_id = current_org_id())
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_delete ON message_attachments FOR DELETE
    USING (current_is_sysadmin() OR org_id = current_org_id());

-- `dashboard_panels` doesn't have an `org_id` column — it inherits scoping
-- from its parent `dashboards` row. Policy joins through the FK. Reads see the
-- system org's panels; writes only the caller's own dashboards' panels.
ALTER TABLE dashboard_panels ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('dashboard_panels');
CREATE POLICY rls_org_read ON dashboard_panels FOR SELECT
    USING (
        current_is_sysadmin()
        OR EXISTS (
            SELECT 1 FROM dashboards d
            WHERE d.id = dashboard_panels.dashboard_id
              AND (d.org_id = current_org_id() OR d.org_id = '000000000000000000000001')
        )
    );
CREATE POLICY rls_org_insert ON dashboard_panels FOR INSERT
    WITH CHECK (
        current_is_sysadmin()
        OR EXISTS (SELECT 1 FROM dashboards d WHERE d.id = dashboard_panels.dashboard_id AND d.org_id = current_org_id())
    );
CREATE POLICY rls_org_update ON dashboard_panels FOR UPDATE
    USING (
        current_is_sysadmin()
        OR EXISTS (SELECT 1 FROM dashboards d WHERE d.id = dashboard_panels.dashboard_id AND d.org_id = current_org_id())
    )
    WITH CHECK (
        current_is_sysadmin()
        OR EXISTS (SELECT 1 FROM dashboards d WHERE d.id = dashboard_panels.dashboard_id AND d.org_id = current_org_id())
    );
CREATE POLICY rls_org_delete ON dashboard_panels FOR DELETE
    USING (
        current_is_sysadmin()
        OR EXISTS (SELECT 1 FROM dashboards d WHERE d.id = dashboard_panels.dashboard_id AND d.org_id = current_org_id())
    );

-- Managed toolchain tables. DEDICATED policies, not the generic loop: its
-- system-org read carve-out would show every org the platform's release state
-- (and its canary cohort, which names other orgs), and three of the tables have
-- no owner `org_id` at all.
--
-- "System org" here means the sysadmin scope OR the system org's own scope:
-- the toolchain console is gated by a permission held by system-org Roles, not
-- by the superadmin flag, so a system-org request without the flag must still
-- reach these rows. Resolution reads them elevated (isSuperAdmin: true).
--
-- The first four (and the vulnerability rescan's run history, plugin_vuln_rescan_runs)
-- are system-org only, reads AND writes: a customer org sees
-- zero rows and can write none (`toolchain_rollout.org_id` names a MEMBER, so
-- it grants that org nothing).
DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'toolchain_release', 'toolchain_platform_default',
        'toolchain_default_history', 'toolchain_rollout',
        -- The vulnerability rescan's run history: a pass covers every org.
        'plugin_vuln_rescan_runs'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        PERFORM pb_reset_policies(t);
        EXECUTE format(
            'CREATE POLICY rls_system_read ON %I FOR SELECT '
            'USING (current_is_sysadmin() OR current_org_id() = ''000000000000000000000001'')',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_system_insert ON %I FOR INSERT '
            'WITH CHECK (current_is_sysadmin() OR current_org_id() = ''000000000000000000000001'')',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_system_update ON %I FOR UPDATE '
            'USING (current_is_sysadmin() OR current_org_id() = ''000000000000000000000001'') '
            'WITH CHECK (current_is_sysadmin() OR current_org_id() = ''000000000000000000000001'')',
            t
        );
        EXECUTE format(
            'CREATE POLICY rls_system_delete ON %I FOR DELETE '
            'USING (current_is_sysadmin() OR current_org_id() = ''000000000000000000000001'')',
            t
        );
    END LOOP;
END $$;

-- The runner platform switches (the pause toggle): system org only, reads AND
-- writes. Every reader is the pipeline service under sysadmin scope.
ALTER TABLE pipeline_runner_platform_settings ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('pipeline_runner_platform_settings');
CREATE POLICY rls_system_read ON pipeline_runner_platform_settings FOR SELECT
    USING (current_is_sysadmin() OR current_org_id() = '000000000000000000000001');
CREATE POLICY rls_system_insert ON pipeline_runner_platform_settings FOR INSERT
    WITH CHECK (current_is_sysadmin() OR current_org_id() = '000000000000000000000001');
CREATE POLICY rls_system_update ON pipeline_runner_platform_settings FOR UPDATE
    USING (current_is_sysadmin() OR current_org_id() = '000000000000000000000001')
    WITH CHECK (current_is_sysadmin() OR current_org_id() = '000000000000000000000001');
CREATE POLICY rls_system_delete ON pipeline_runner_platform_settings FOR DELETE
    USING (current_is_sysadmin() OR current_org_id() = '000000000000000000000001');

-- An org's toolchain override: the org reads and writes ITS OWN row; the system
-- org reads every org's (the console's overrides view, recovery). Unlike the
-- generic loop there is NO "system row visible to everyone" carve-out — the
-- system org's own override is its business — and the system org gets no write
-- carve-out: it sets an org's override only as sysadmin.
ALTER TABLE org_toolchain_default ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('org_toolchain_default');
CREATE POLICY rls_org_read ON org_toolchain_default FOR SELECT
    USING (
        current_is_sysadmin()
        OR org_id = current_org_id()
        OR current_org_id() = '000000000000000000000001'
    );
CREATE POLICY rls_org_insert ON org_toolchain_default FOR INSERT
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_update ON org_toolchain_default FOR UPDATE
    USING (current_is_sysadmin() OR org_id = current_org_id())
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_org_delete ON org_toolchain_default FOR DELETE
    USING (current_is_sysadmin() OR org_id = current_org_id());

-- Its history is APPEND-ONLY for the org: it reads and inserts its own rows,
-- and never rewrites or deletes one. The system org reads all. Only sysadmin
-- may update/delete (the org-purge cascade).
ALTER TABLE org_toolchain_default_history ENABLE ROW LEVEL SECURITY;
SELECT pb_reset_policies('org_toolchain_default_history');
CREATE POLICY rls_org_read ON org_toolchain_default_history FOR SELECT
    USING (
        current_is_sysadmin()
        OR org_id = current_org_id()
        OR current_org_id() = '000000000000000000000001'
    );
CREATE POLICY rls_org_insert ON org_toolchain_default_history FOR INSERT
    WITH CHECK (current_is_sysadmin() OR org_id = current_org_id());
CREATE POLICY rls_staff_update ON org_toolchain_default_history FOR UPDATE
    USING (current_is_sysadmin())
    WITH CHECK (current_is_sysadmin());
CREATE POLICY rls_staff_delete ON org_toolchain_default_history FOR DELETE
    USING (current_is_sysadmin());

-- Low-write tables. These have a single tight write path (DashboardService +
-- dashboard-seeder running as sysadmin, plus org-alerting CRUD which already
-- routes through withTenantTx). Any code path that forgot to set tenant context
-- hard-fails here in CI / dev.
ALTER TABLE dashboards FORCE ROW LEVEL SECURITY;
ALTER TABLE dashboard_panels FORCE ROW LEVEL SECURITY;
ALTER TABLE org_alert_destinations FORCE ROW LEVEL SECURITY;
ALTER TABLE org_alert_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE alert_destination_status FORCE ROW LEVEL SECURITY;

-- Mid-volume tables: messages + pipeline_registry + compliance_*. All
-- readers/writers route through service-layer withTenantTx (CrudService base +
-- message-service + pipeline-registry-service + compliance-rule-service +
-- scan-executor/scheduler). Background scanners and the scheduler establish
-- sysadmin scope before touching any of these.
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
ALTER TABLE message_attachments FORCE ROW LEVEL SECURITY;
-- Support cases ride the messaging family: the case record is the workflow half
-- of a `messages` thread and every reader/writer goes through the same
-- service-layer `withTenantTx`. FORCE matters more here than for most tables,
-- because the staff queue is the one query with NO org predicate — it is served
-- under sysadmin scope deliberately, so a path that forgot to establish scope
-- at all must hard-fail rather than quietly return every tenant's cases.
-- `support_case_notes` is staff-only (sysadmin policies, not org-scoped) and is
-- forced for the same reason.
ALTER TABLE support_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE support_case_counters FORCE ROW LEVEL SECURITY;
ALTER TABLE support_contacts FORCE ROW LEVEL SECURITY;
ALTER TABLE support_case_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_registry FORCE ROW LEVEL SECURITY;
-- Cross-account runners (their Function URLs are org secrets) and their run
-- requests: every reader/writer is the pipeline service's runner store, which
-- runs under an explicit (sysadmin) tenant scope.
ALTER TABLE pipeline_runners FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_run_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_runner_deploys FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_runner_signing_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_runner_key_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_runner_defaults FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_runner_platform_settings FORCE ROW LEVEL SECURITY;
-- Pipeline templates route through CrudService (withTenantTx) like pipelines;
-- the entitlement watermark is written only by the billing sync under sysadmin.
ALTER TABLE pipeline_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE compliance_entitlement_watermark FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
    t TEXT;
BEGIN
    FOR t IN
        SELECT unnest(ARRAY[
            'compliance_policies', 'compliance_rules', 'compliance_rule_history',
            'compliance_audit_log', 'compliance_exemptions', 'compliance_rule_subscriptions',
            'compliance_scans', 'compliance_scan_schedules',
            'compliance_notification_preferences', 'compliance_notification_log'
        ])
    LOOP
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    END LOOP;
END $$;

-- Hot-path tables: they sit on the request critical path (every plugin/pipeline
-- read + every CodePipeline event ingest). Writers:
--   * `plugins` + `pipelines`: routed through CrudService (withTenantTx on every
--     method); the few non-CRUD specialty paths (plugin-service deployVersion +
--     pipeline-service createAsDefault) also wrap in withTenantTx. JWT-peek
--     middleware populates the per-request org context.
--   * `pipeline_events`:
--     1. EventBridge / Lambda → POST /reports/events → ingestEvents() runs
--        under runWithTenantContext({isSysAdmin:true}) because a batch can
--        span multiple orgs (resolved from pipeline_registry per event).
--     2. Plugin build worker → recordBuildEvent() runs inside the worker
--        handler's runWithTenantContext({orgId}) scope.
ALTER TABLE plugins FORCE ROW LEVEL SECURITY;
ALTER TABLE pipelines FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_events FORCE ROW LEVEL SECURITY;
ALTER TABLE deployment_outcomes FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_health FORCE ROW LEVEL SECURITY;
ALTER TABLE incidents FORCE ROW LEVEL SECURITY;
ALTER TABLE dora_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE report_definitions FORCE ROW LEVEL SECURITY;
ALTER TABLE report_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE report_share_links FORCE ROW LEVEL SECURITY;
ALTER TABLE report_recipients FORCE ROW LEVEL SECURITY;
ALTER TABLE dora_deployments FORCE ROW LEVEL SECURITY;
ALTER TABLE execution_daily_rollups FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_plugin_resolution FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_vuln_exposure FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_step_lookups FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_security_reports FORCE ROW LEVEL SECURITY;

-- Plugin ecosystem, org-scoped half: synth (step manifests), the install and
-- consumption-policy routes, and the advisory fan-out all run under
-- withTenantTx; the fan-out and ingest join run as sysadmin (cross-org).
ALTER TABLE pipeline_step_manifests FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_installs FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_install_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_advisory_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_security_notification_prefs FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_kept_setup_images FORCE ROW LEVEL SECURITY;

-- Nightly plugin CVE remediation (own-org policies above).
ALTER TABLE plugin_remediations FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_source_orphans FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_remediation_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE pipeline_remediation_upgrades FORCE ROW LEVEL SECURITY;
-- Automatic plugin version tidying settings (own-org policies above).
ALTER TABLE plugin_retention_settings FORCE ROW LEVEL SECURITY;

-- Managed toolchain tables (dedicated policies above). Written only by the
-- toolchain console / org-default routes under withTenantTx and read by the
-- resolver as sysadmin, so a path with no tenant scope must hard-fail.
ALTER TABLE toolchain_release FORCE ROW LEVEL SECURITY;
ALTER TABLE toolchain_platform_default FORCE ROW LEVEL SECURITY;
ALTER TABLE toolchain_default_history FORCE ROW LEVEL SECURITY;
ALTER TABLE toolchain_rollout FORCE ROW LEVEL SECURITY;
ALTER TABLE plugin_vuln_rescan_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE org_toolchain_default FORCE ROW LEVEL SECURITY;
ALTER TABLE org_toolchain_default_history FORCE ROW LEVEL SECURITY;

-- Plugin ecosystem, GLOBAL half. These tables have no org_id: the directory is
-- instance-wide, and who may write what (system-org approval, publisher
-- managers, review authors) is enforced in the service layer, not by tenant
-- scope. RLS is still ENABLED on them, with one permissive policy naming ONLY
-- the application role (DB_USER), so:
--   * the services read/write them freely, with or without tenant context;
--   * any OTHER non-owner role — ecosystem_public_reader in particular, even if
--     a stray GRANT ever reached it — sees zero rows. The public directory
--     reads them only through the public_* views (owner rights).
-- They are deliberately NOT FORCEd: the public_* views read them as the owner,
-- and FORCE would subject the owner to a policy that doesn't name it (the
-- bootstrap superuser bypasses RLS anyway; a non-superuser owner would not).
DO $$
DECLARE
    app_user TEXT := current_setting('pb.app_user');
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'publishers', 'plugin_listings', 'plugin_listing_versions', 'plugin_publish_requests',
        'ecosystem_auto_approval_rules', 'ecosystem_reserved_names', 'ecosystem_settings',
        'plugin_reviews', 'plugin_review_replies', 'plugin_review_reports',
        'plugin_review_votes', 'plugin_review_history', 'plugin_stats', 'plugin_advisories',
        'plugin_submissions', 'ecosystem_search_misses', 'ecosystem_notification_queue',
        'plugin_retirements'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        PERFORM pb_reset_policies(t);
        EXECUTE format(
            'CREATE POLICY rls_ecosystem_app ON %I AS PERMISSIVE FOR ALL TO %I '
            'USING (true) WITH CHECK (true)',
            t, app_user
        );
    END LOOP;
END $$;

-- Install-time helper only; the application role must not keep it.
DROP FUNCTION pb_reset_policies(TEXT);

-- Audit data lives in MongoDB (`audit_events`), not in Postgres.

\echo ''
\echo '=== RLS POLICIES INSTALLED ==='
\echo 'FORCE + org scope (SELECT carve-outs; own-org INSERT/UPDATE/DELETE) on every tenant table (66/66):'
\echo ' - dashboards, dashboard_panels, org_alert_destinations, org_alert_rules, alert_destination_status'
\echo ' - messages (+ recipient read-state update), message_attachments, pipeline_registry'
\echo ' - pipeline_runners, pipeline_run_requests, pipeline_runner_deploys, pipeline_runner_signing_keys, pipeline_runner_key_settings, pipeline_runner_defaults (own org only, no system-org read)'
\echo ' - pipeline_runner_platform_settings (system org only)'
\echo ' - pipeline_templates, all compliance_* tables incl. compliance_entitlement_watermark'
\echo ' - plugins, pipelines, pipeline_events, DORA tables (hot path)'
\echo ' - pipeline_step_manifests, plugin_installs, plugin_install_policies, plugin_advisory_deliveries,'
\echo '   plugin_security_notification_prefs, plugin_kept_setup_images'
\echo ' - plugin_remediations, plugin_source_orphans, plugin_remediation_settings, pipeline_remediation_upgrades (own org only)'
\echo ' - plugin_retention_settings (own org only)'
\echo ' - toolchain_release, toolchain_platform_default, toolchain_default_history, toolchain_rollout (system org only),'
\echo '   org_toolchain_default, org_toolchain_default_history (own org; system org reads all)'
\echo 'App-role-only policy (no FORCE) on the 18 ecosystem-global tables'

-- ============================================================================
-- Application role grants
-- ============================================================================
-- DML only: no CREATE on the schema, no TRUNCATE/REFERENCES/TRIGGER, no
-- ownership — so the role can neither bypass RLS nor alter the schema. Schema
-- changes ship in this file (run as the bootstrap superuser). The DEFAULT
-- PRIVILEGES cover objects the bootstrap role creates later (manual DDL), so a
-- new table is usable by the services without a hand-written GRANT.
DO $$
DECLARE
    app_user TEXT := current_setting('pb.app_user');
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), app_user);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', app_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', app_user);
    EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', app_user);
    EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', app_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', current_user, app_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', current_user, app_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %I', current_user, app_user);
END $$;

\echo ''
\echo '=== APPLICATION ROLE ==='
SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
FROM pg_roles
WHERE rolname = current_setting('pb.app_user');

-- ============================================================================
-- Ecosystem public reader role (anonymous plugin directory)
-- ============================================================================
-- The public directory API connects as ecosystem_public_reader. It may read the
-- two public_* views and nothing else: no base-table grant, no DML, no
-- sequences, and it is never named in ALTER DEFAULT PRIVILEGES (so tables
-- created later don't reach it either). The ecosystem-global tables' RLS policy
-- names only the app role, so even a stray base-table GRANT would return zero
-- rows to it; the org-scoped tables fail closed for it (no app.org_id).
--
-- The password comes from ECOSYSTEM_PUBLIC_READER_PASSWORD (read with \getenv,
-- like DB_PASSWORD above). The role is OPTIONAL: when the variable is unset,
-- creation is skipped with a NOTICE and the public directory stays off. An
-- existing role is still (re)locked to the view-only grants below.
\getenv pb_reader_password ECOSYSTEM_PUBLIC_READER_PASSWORD
\if :{?pb_reader_password}
\else
\set pb_reader_password ''
\endif
SELECT set_config('pb.reader_password', :'pb_reader_password', false) AS pb_reader_password_set \gset
\unset pb_reader_password
\unset pb_reader_password_set

DO $$
DECLARE
    reader_password TEXT := current_setting('pb.reader_password');
BEGIN
    IF current_setting('pb.app_user') = 'ecosystem_public_reader' THEN
        RAISE EXCEPTION 'postgres-init: DB_USER must not be ecosystem_public_reader (the view-only public directory role)';
    END IF;
    IF reader_password = '' THEN
        RAISE NOTICE 'postgres-init: ECOSYSTEM_PUBLIC_READER_PASSWORD is unset; not creating/updating ecosystem_public_reader (public plugin directory disabled)';
    ELSIF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ecosystem_public_reader') THEN
        EXECUTE format('ALTER ROLE ecosystem_public_reader WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD %L', reader_password);
    ELSE
        EXECUTE format('CREATE ROLE ecosystem_public_reader WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD %L', reader_password);
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ecosystem_public_reader') THEN
        -- Start from nothing on every run, then grant exactly the views.
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ecosystem_public_reader;
        REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ecosystem_public_reader;
        EXECUTE format('GRANT CONNECT ON DATABASE %I TO ecosystem_public_reader', current_database());
        GRANT USAGE ON SCHEMA public TO ecosystem_public_reader;
        GRANT SELECT ON public_listings, public_listed_versions, public_advisories, public_reviews TO ecosystem_public_reader;
    END IF;
END $$;
SELECT set_config('pb.reader_password', '', false) AS pb_reader_password_cleared \gset

-- ============================================================================
-- Console statement logging (pgAdmin / psql, not the application)
-- ============================================================================
-- WHO THIS CATCHES. The application connects as DB_USER, which this file
-- creates NOSUPERUSER NOBYPASSRLS and refuses to create at all if it names a
-- superuser. pgAdmin's usefulness is the opposite: it is reached as the
-- BOOTSTRAP SUPERUSER, which is what lets an operator read across tenants. So
-- the two identities are already separate, and `log_statement` set on this role
-- alone records console writes while the application's traffic stays unlogged.
--
-- WHY NOT GLOBALLY. `log_statement = 'mod'` in postgresql.conf would log every
-- INSERT/UPDATE/DELETE the platform itself performs, with customer data in the
-- parameters, into Loki for its full retention. Per-role keeps the volume and
-- the data exposure to the handful of statements a human actually ran.
--
-- WHY 'mod' AND NOT 'ddl'. The realistic console risk is editing or deleting
-- rows, which is DML and invisible to 'ddl'. 'mod' covers DML + DDL.
--
-- WHAT IT STILL DOES NOT COVER: SELECT. `log_statement` has no value that
-- includes reads without including everything; read auditing needs the pgaudit
-- extension, which this image does not carry.
--
-- Paired with `log_connections=on` in the server args, which answers "who
-- connected, from where" — the question that makes these statements attributable.
DO $$
BEGIN
    -- `current_user` is the bootstrap superuser running this file, whatever it
    -- was named (POSTGRES_USER). Hard-coding `postgres` would silently no-op on
    -- a deployment that renamed it.
    EXECUTE format('ALTER ROLE %I SET log_statement = %L', current_user, 'mod');
    RAISE NOTICE 'postgres-init: log_statement=mod set on %, so console (pgAdmin/psql) writes are logged; the application role is unaffected', current_user;
END $$;

\echo ''
\echo '=== SCHEMA UPDATE COMPLETE ==='
