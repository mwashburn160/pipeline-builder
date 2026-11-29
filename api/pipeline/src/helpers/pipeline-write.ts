// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Write-path steps shared by single and bulk pipeline create/update, so the two
 * entry points can't drift in what they validate or persist (bulk once dropped
 * the catalog metadata that single create/update apply).
 */

import {
  actorId,
  CODEPIPELINE_NAME_MAX_LENGTH,
  createComplianceClient,
  ErrorCode,
  errorMessage,
  isSystemAdmin,
  maxProjectLength,
  pickDefined,
  pipelineNameError,
  projectNameError,
  pickRuleAttributes,
  pipelineSourceProblem,
  resolveVisibility,
  userHasPermission,
  type PipelineCreateSchema,
  type PipelineUpdateSchema,
  type ComplianceViolation,
  recordAudit,
  toolchainReleasePin,
  withProposalProvenance,
} from '@pipeline-builder/api-core';
import { deployedPipelineNames, replaceNonAlphanumeric, resolvePipelineProps } from '@pipeline-builder/pipeline-core';
import type { Request } from 'express';
import type { z } from 'zod';
import { organizationMismatch, pipelineOrganizationOf } from './pipeline-organization.js';
import { validatePipelineTemplates } from './pipeline-template-validator.js';
import { formatContractViolations, recordPipelineResolution, type UnresolvedPluginStep } from './plugin-contract-check.js';
import { checkPipelinePlugins, type PluginWarning } from './plugin-save-check.js';
import { electionRefusal } from './remediation-settings.js';
import { checkToolchainPin } from './toolchain-pin-check.js';
import { pipelineRegistryService } from '../services/pipeline-registry-service.js';
import { pipelineService, type Pipeline, type PipelineInsert } from '../services/pipeline-service.js';

export type PipelineCreateBody = z.infer<typeof PipelineCreateSchema>;
export type PipelineUpdateBody = z.infer<typeof PipelineUpdateSchema>;

const complianceClient = createComplianceClient();

/** Why a write was refused before any quota or DB work. */
export interface PipelineWriteRejection {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** The pre-write verdict: a refusal, or none plus the plugin warnings the save carries. */
export type PipelineWriteCheck =
  | { rejection: PipelineWriteRejection; pluginWarnings?: undefined; unresolvedPlugins?: undefined }
  | { rejection: null; pluginWarnings: PluginWarning[]; unresolvedPlugins: UnresolvedPluginStep[] };

/**
 * Template validation (all errors in the body, batched) plus plugin contracts:
 * every plugin step's required metadata/vars present with the declared types —
 * refused here, not at synth. Contracts are only checked when `props` is
 * present (an update that doesn't touch props can't change what the steps get).
 *
 * A save that passes carries `pluginWarnings` (scan caveats, flagged-but-allowed
 * versions …) for its response; an empty list when `props` wasn't touched.
 * Pass `pipelineId` on an UPDATE of one pipeline so its active risk acceptances
 * downgrade the warnings they accepted (a create has no id yet).
 *
 * The toolchain release pin (`props.toolchain.release`) is checked first: a
 * managed `cdk-synth` step pinning its own version is refused, and a pin must
 * name an eligible release when it CHANGES against the stored pipeline (loaded
 * by `pipelineId` unless the caller passes `stored`). A create, or a bulk update
 * of a shared payload (no single stored row), compares against nothing.
 *
 * The SOURCE is checked last ({@link pipelineSourceRefusal}): a pipeline with no
 * `synth.source`, or a codestar one without a CodeConnections `connectionArn`,
 * is refused here rather than failing in the deploy job's synth. `POST
 * /pipelines/validate` passes `checkSource: false` and reports the source next to
 * the other problems instead of stopping at it.
 */
export async function validatePipelineWrite(
  body: PipelineCreateBody | PipelineUpdateBody,
  orgId: string,
  parentOrgId: string | undefined,
  pipelineId?: string,
  stored?: { props?: unknown } | null,
  opts: { checkSource?: boolean } = {},
): Promise<PipelineWriteCheck> {
  try {
    validatePipelineTemplates(body);
  } catch (err) {
    return { rejection: { status: 400, code: ErrorCode.TEMPLATE_VALIDATION_FAILED, message: errorMessage(err) } };
  }

  if (body.props === undefined) return { rejection: null, pluginWarnings: [], unresolvedPlugins: [] };
  // The stored row matters only when the new props pin a release (did it change?).
  const storedProps = stored !== undefined || !toolchainReleasePin(body.props)
    ? stored?.props
    : pipelineId ? (await pipelineService.findById(pipelineId, orgId))?.props : undefined;
  const pin = await checkToolchainPin(body.props, orgId, storedProps);
  if (pin) return { rejection: pin };
  const { refusals, warnings, unresolved } = await checkPipelinePlugins(body.props, orgId, parentOrgId, pipelineId);
  if (refusals.length > 0) {
    return {
      rejection: {
        status: 400,
        code: ErrorCode.TEMPLATE_CONTRACT_VIOLATION,
        message: formatContractViolations(refusals),
        details: { steps: refusals },
      },
    };
  }
  if (opts.checkSource !== false) {
    const source = pipelineSourceRefusal(body.props);
    if (source) return { rejection: source };
  }
  return { rejection: null, pluginWarnings: warnings, unresolvedPlugins: unresolved };
}

/** 400 PIPELINE_SOURCE_INVALID when `props.synth.source` cannot deploy (api-core `pipelineSourceProblem`), else null. */
export function pipelineSourceRefusal(props: unknown): PipelineWriteRejection | null {
  const synth = (props as { synth?: { source?: unknown } } | null | undefined)?.synth;
  const problem = pipelineSourceProblem(synth?.source);
  return problem
    ? { status: 400, code: ErrorCode.PIPELINE_SOURCE_INVALID, message: problem.message, details: { field: problem.field } }
    : null;
}

/** `{ pluginWarnings }` for a success response — omitted when there are none. */
export function pluginWarningsField(warnings: readonly PluginWarning[] | undefined): { pluginWarnings?: PluginWarning[] } {
  return warnings && warnings.length > 0 ? { pluginWarnings: [...warnings] } : {};
}

/** Normalized identity of a pipeline about to be created. */
export interface PreparedPipelineCreate {
  project: string;
  organization: string;
  pipelineName: string;
  visibility: ReturnType<typeof resolveVisibility>;
  /** The props as stored: the body's raw project, the org identity and any pipelineName copied in. */
  props: PipelineCreateBody['props'];
}

/** The CodePipeline + stack names a pipeline row deploys as (null when they cannot be derived). */
function namesOf(row: { pipelineName?: string | null; project: string; organization: string; props?: unknown }): { pipelineName: string; stackName: string } | null {
  try {
    return deployedPipelineNames({
      pipelineName: row.pipelineName ?? null,
      project: row.project,
      organization: row.organization,
      props: (row.props ?? null) as Record<string, unknown> | null,
    });
  } catch {
    return null;
  }
}

/** The resolved (`{{ … }}`-substituted) project of `props`, as the synth names the pipeline from it. */
function resolvedProject(props: Record<string, unknown>, fallback: string): string {
  try {
    const value = resolvePipelineProps(props).project;
    return typeof value === 'string' ? value : fallback;
  } catch {
    return fallback;
  }
}

/** 400 PIPELINE_NAME_INVALID for a project / pipeline name the derived AWS names cannot carry, or null. */
function nameRefusal(project: string, organization: string, pipelineName: string | undefined): PipelineWriteRejection | null {
  const projectError = projectNameError(project, organization);
  if (projectError) {
    return {
      status: 400,
      code: ErrorCode.PIPELINE_NAME_INVALID,
      message: projectError,
      details: { field: 'project', maxLength: Math.max(0, maxProjectLength(organization, project.trim() || undefined)) },
    };
  }
  if (pipelineName !== undefined) {
    const nameError = pipelineNameError(pipelineName);
    if (nameError) {
      return { status: 400, code: ErrorCode.PIPELINE_NAME_INVALID, message: nameError, details: { field: 'pipelineName', maxLength: CODEPIPELINE_NAME_MAX_LENGTH } };
    }
  }
  return null;
}

/** Why a pipeline's identity is frozen: it is registered (deployed), or a runner deploy of it is in flight. */
type IdentityLock = 'registered' | 'deploying';

/** 409 PIPELINE_IDENTITY_FROZEN: a registered (or deploying) pipeline's names would change. */
function frozenRefusal(
  lock: IdentityLock,
  current: { pipelineName: string; stackName: string },
  next: { pipelineName: string; stackName: string },
): PipelineWriteRejection {
  const state = lock === 'registered'
    ? `is deployed as CodePipeline "${current.pipelineName}" (stack "${current.stackName}")`
    : `is being deployed as CodePipeline "${current.pipelineName}" (stack "${current.stackName}") through a pipeline runner`;
  return {
    status: 409,
    code: ErrorCode.PIPELINE_IDENTITY_FROZEN,
    message: `This pipeline ${state}, so its `
      + `project, organization and pipeline name are fixed: this change would deploy it as "${next.pipelineName}" `
      + `(stack "${next.stackName}"), a NEW stack, and orphan the deployed one. Create a new pipeline instead.`,
    details: { current, next, lock },
  };
}

/**
 * Whether the pipeline's identity is frozen: it has a registry row (it was
 * deployed, or registered as deployed), or a runner deploy of it is in flight —
 * that job synthesizes the pipeline as it is when it runs and must register the
 * names the deploy was queued with, so a rename meanwhile orphans its stack.
 */
async function identityLock(pipelineId: string, orgId: string): Promise<IdentityLock | null> {
  if ((await pipelineRegistryService.findByPipelineId(pipelineId, orgId)) !== null) return 'registered';
  return (await pipelineRegistryService.deployInFlight(pipelineId, orgId)) ? 'deploying' : null;
}

/**
 * Resolve visibility and the pipeline's identity, and refuse a create whose
 * identity cannot stand. Runs BEFORE any quota is reserved, so a bad name
 * never burns a `pipelines` slot.
 *
 *  - The ORGANIZATION is the caller's org identity (platform's slug; a team's
 *    `<root>-<team>`, see `pipelineOrganizationOf`), set in the record and in
 *    props. A different one submitted (top-level or in props) is a 400
 *    PIPELINE_ORGANIZATION_MISMATCH; platform unreachable is a 503.
 *  - The PROJECT (its resolved value, for a `{{ … }}` one) and any explicit
 *    pipeline name must fit the derived AWS names: 400 PIPELINE_NAME_INVALID.
 *  - A project whose sanitized slot is held by a pipeline with a DIFFERENT raw
 *    project (`spring-boot` vs `spring_boot`) is a 409
 *    PIPELINE_PROJECT_COLLISION: the two would deploy different stacks from one
 *    slot.
 *  - An `?upsert=true` over a REGISTERED pipeline (or one a runner is
 *    deploying) that would change its derived names is a 409
 *    PIPELINE_IDENTITY_FROZEN.
 *
 * Unspecified visibility defaults to `org`, NOT `private`: a pipeline is a team
 * asset that deploys shared infrastructure, so creating one must not hide it
 * from the team. A personal draft stays available, but opt-in.
 */
export async function preparePipelineCreate(
  req: Request,
  body: PipelineCreateBody,
  orgId: string,
  opts: { upsert?: boolean } = {},
): Promise<PreparedPipelineCreate | { rejection: PipelineWriteRejection }> {
  const visibility = resolveVisibility(req, body.visibility, 'pipelines:publish', 'org');
  const organization = await pipelineOrganizationOf(orgId);
  const mismatch = organizationMismatch([body.organization, body.props.organization], organization, 'create');
  if (mismatch) return { rejection: mismatch };

  // The synth (pipeline-core PipelineConfiguration) names the stack and the
  // CodePipeline from the stored PROPS, so the identity goes into them (the
  // project raw, as the CLI's buildCreatePayload does): a record named
  // differently from its props would name a pipeline that is never deployed.
  const props = {
    ...body.props,
    project: body.project,
    organization,
    ...(body.pipelineName !== undefined ? { pipelineName: body.pipelineName } : {}),
  };
  const refusal = nameRefusal(resolvedProject(props, body.project), organization, props.pipelineName);
  if (refusal) return { rejection: refusal };

  const project = replaceNonAlphanumeric(body.project, '_').toLowerCase();
  // The identity is already a lowercase slug (or two joined by `-`): the slot
  // keeps it as is, so the record names the same organization its props do.
  const slotOrganization = organization.toLowerCase();
  if (!project.replace(/_/g, '')) {
    return { rejection: { status: 400, code: ErrorCode.PIPELINE_NAME_INVALID, message: 'Project must contain alphanumeric characters', details: { field: 'project' } } };
  }
  // The names the synth derives from these props, including the
  // disambiguating hash for a lossy derivation.
  const names = namesOf({ project: body.project, organization, props });
  if (!names) return { rejection: { status: 400, code: ErrorCode.PIPELINE_NAME_INVALID, message: 'The pipeline\'s names cannot be derived from its project and organization', details: { field: 'project' } } };

  const existing = await pipelineService.findOneBySlot(project, slotOrganization, orgId);
  if (existing) {
    const storedProject = (existing.props as unknown as Record<string, unknown> | null)?.project;
    const existingProject = typeof storedProject === 'string' ? storedProject : existing.project;
    if (existingProject.toLowerCase() !== body.project.toLowerCase()) {
      return {
        rejection: {
          status: 409,
          code: ErrorCode.PIPELINE_PROJECT_COLLISION,
          message: `Project "${body.project}" collides with this organization's existing project "${existingProject}": both map to `
            + `the slot "${project}", but they deploy different stacks. Use "${existingProject}" to change that pipeline, or pick a `
            + 'project name that differs in more than its punctuation.',
          details: { existingProject, slot: project, pipelineId: existing.id },
        },
      };
    }
    const lock = opts.upsert && !existing.deletedAt ? await identityLock(existing.id, orgId) : null;
    if (lock) {
      const current = namesOf(existing);
      if (current && (current.pipelineName !== names.pipelineName || current.stackName !== names.stackName)) {
        return { rejection: frozenRefusal(lock, current, names) };
      }
    }
  }

  return { project, organization: slotOrganization, pipelineName: names.pipelineName, visibility, props };
}

/**
 * Why an update may not touch the pipeline's identity, or null:
 *
 *  - props naming another organization: 400 PIPELINE_ORGANIZATION_MISMATCH
 *    (the organization is fixed at create);
 *  - props naming another project (other than by case): 400
 *    PIPELINE_PROJECT_IMMUTABLE (the project is the pipeline's slot);
 *  - a project / pipeline name the derived names cannot carry: 400
 *    PIPELINE_NAME_INVALID;
 *  - once the pipeline is REGISTERED (or while a runner deploys it), any change
 *    to its derived CodePipeline or stack name (a rename, a `{{ … }}` project resolving differently): 409
 *    PIPELINE_IDENTITY_FROZEN — a new stack would be deployed and the old one
 *    orphaned.
 *
 * `update` is the aligned column write (alignPipelineUpdateIdentity's `data`).
 * Props without an organization get the stored one (mutates `update.props`).
 */
export async function pipelineUpdateIdentityRefusal(
  existing: Pick<Pipeline, 'id' | 'project' | 'organization' | 'pipelineName' | 'props'>,
  update: Record<string, unknown>,
  orgId: string,
): Promise<PipelineWriteRejection | null> {
  const newProps = update.props as Record<string, unknown> | undefined;
  if (newProps === undefined && update.pipelineName === undefined) return null;
  const storedProps = (existing.props ?? {}) as unknown as Record<string, unknown>;
  const storedOrganization = typeof storedProps.organization === 'string' ? storedProps.organization : existing.organization;
  const storedProject = typeof storedProps.project === 'string' ? storedProps.project : existing.project;

  if (newProps !== undefined) {
    const mismatch = organizationMismatch([newProps.organization as string | undefined], storedOrganization, 'update');
    if (mismatch) return mismatch;
    newProps.organization = storedOrganization;
    const nextProject = typeof newProps.project === 'string' ? newProps.project : storedProject;
    if (nextProject.toLowerCase() !== storedProject.toLowerCase()) {
      return {
        status: 400,
        code: ErrorCode.PIPELINE_PROJECT_IMMUTABLE,
        message: `A pipeline's project is set when it is created: this one's is "${storedProject}", not "${nextProject}". `
          + 'Create a new pipeline for another project.',
        details: { expected: storedProject, submitted: nextProject },
      };
    }
  }

  const nextProps = newProps ?? { ...storedProps, ...(update.pipelineName !== undefined ? { pipelineName: update.pipelineName } : {}) };
  const refusal = nameRefusal(resolvedProject(nextProps, storedProject), storedOrganization, nextProps.pipelineName as string | undefined);
  if (refusal) return refusal;

  const lock = await identityLock(existing.id, orgId);
  if (!lock) return null;
  const current = namesOf(existing);
  const next = namesOf({ pipelineName: (update.pipelineName as string | undefined) ?? existing.pipelineName, project: existing.project, organization: existing.organization, props: nextProps });
  if (current && next && (current.pipelineName !== next.pipelineName || current.stackName !== next.stackName)) {
    return frozenRefusal(lock, current, next);
  }
  return null;
}

/**
 * An update's `pipelineName` and `props` made to agree, as on create: the synth
 * names the CodePipeline from `props.pipelineName`. The record's name is the
 * body's, else the new props', else the stored one; it is written into the
 * props (the new ones, or — a rename alone — the stored ones, `fromStored`:
 * a read-modify-write the caller must guard on the stored row's `updatedAt`).
 * An update touching neither is returned as is.
 */
export function alignPipelineUpdateIdentity(
  update: Record<string, unknown>,
  existing: { pipelineName: string | null; props: unknown },
): { data: Record<string, unknown>; fromStored: boolean } {
  const newProps = update.props as Record<string, unknown> | undefined;
  if (newProps === undefined && update.pipelineName === undefined) return { data: update, fromStored: false };
  const pipelineName = (update.pipelineName ?? newProps?.pipelineName ?? existing.pipelineName ?? undefined) as string | undefined;
  // No name anywhere: the synth derives the default, as it did before.
  if (pipelineName === undefined) return { data: update, fromStored: false };
  const props = { ...(newProps ?? (existing.props as Record<string, unknown> | null) ?? {}), pipelineName };
  return { data: { ...update, pipelineName, props }, fromStored: newProps === undefined };
}

/**
 * The plugin security fixes election on a CREATE (a definition's
 * `remediationUpgrades`, single or bulk): the update route's
 * rule against the slot's stored value — a NEW pipeline starts at `inherit`, an
 * `?upsert=true` overwrite at whatever the live row holds. Only a CHANGE is
 * checked (re-sending the stored `apply` after the org stopped allowing it is
 * not refused, as PUT does not); opting out is always allowed. Absent → null
 * without any read: the upsert keeps the stored value. Runs before any quota
 * is reserved.
 */
export async function createElectionRefusal(
  body: Pick<PipelineCreateBody, 'remediationUpgrades'>,
  prepared: Pick<PreparedPipelineCreate, 'project' | 'organization'>,
  orgId: string,
  parentOrgId: string | null | undefined,
): Promise<PipelineWriteRejection | null> {
  if (body.remediationUpgrades === undefined) return null;
  const existing = await pipelineService.findOneBySlot(prepared.project, prepared.organization, orgId);
  const before = existing && !existing.deletedAt ? (existing.remediationUpgrades ?? 'inherit') : 'inherit';
  if (body.remediationUpgrades === before) return null;
  const refusal = await electionRefusal(body.remediationUpgrades, orgId, parentOrgId);
  return refusal ? { status: 403, code: ErrorCode.PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED, message: refusal } : null;
}

/** Cap on the rule ids one blocked-write audit event carries. */
const MAX_AUDITED_RULE_IDS = 50;

/**
 * Audit `details` for a write compliance REFUSED: which rules blocked it, as
 * ids (deduped, capped) — never the violations' expected/actual values, which
 * echo config the event has no business storing.
 */
export function complianceBlockedDetails(violations: ReadonlyArray<Pick<ComplianceViolation, 'ruleId'>>): Record<string, unknown> {
  const ruleIds = [...new Set(violations.map((v) => v.ruleId).filter(Boolean))];
  return {
    blockedBy: 'compliance',
    ruleIds: ruleIds.slice(0, MAX_AUDITED_RULE_IDS),
    violationCount: violations.length,
  };
}

export type CreateOnePipelineOutcome =
  | { status: 'blocked'; violations: ComplianceViolation[] }
  | { status: 'unavailable'; error: string }
  | { status: 'saved'; pipeline: Pipeline; inserted: boolean };

/**
 * Compliance check (fail-closed) then the create-as-default upsert, then the
 * attributed audit event. Quota reservation/refund stays with the caller: a
 * `blocked`/`unavailable` outcome or a thrown save error means nothing was
 * created, and `inserted === false` means an existing default was updated in
 * place (no net-new pipeline) — which only happens when `ctx.upsert` is set,
 * since otherwise a taken slot throws a 409.
 *
 * Owner is ALWAYS the creator — a client-supplied `ownerId` is ignored so a
 * member can't create an entity "owned" by someone else (poisoning their My
 * Services / scorecard). Reassignment happens via update (admin-gated).
 */
export async function createOnePipeline(
  req: Request,
  body: PipelineCreateBody,
  prepared: PreparedPipelineCreate,
  ctx: { orgId: string; userId: string; serviceAuth: string; upsert?: boolean; auditDetails?: Record<string, unknown> },
): Promise<CreateOnePipelineOutcome> {
  const { orgId, userId, serviceAuth } = ctx;
  const { project, organization, pipelineName, visibility, props } = prepared;

  try {
    // The pipeline as it will be stored: the creator is always its owner.
    const verdict = await complianceClient.validatePipeline(orgId, pickRuleAttributes('pipeline', {
      project,
      organization,
      pipelineName,
      description: body.description ?? '',
      keywords: body.keywords ?? [],
      props,
      visibility,
      ownerId: actorId({ userId }),
      labels: body.labels,
    }), serviceAuth, undefined, pipelineName, 'create');
    if (verdict.blocked) {
      // A refused create is still an attempt a reviewer must see: no pipeline
      // exists, so the slot it would have taken rides in `details`.
      recordAudit({
        action: 'pipeline.create',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline',
        outcome: 'failure',
        details: withProposalProvenance(req.headers, {
          project,
          organization,
          pipelineName,
          ...ctx.auditDetails,
          ...complianceBlockedDetails(verdict.violations),
        }),
      });
      return { status: 'blocked', violations: verdict.violations };
    }
  } catch (err) {
    return { status: 'unavailable', error: errorMessage(err) };
  }

  const actor = actorId({ userId });
  const { pipeline, inserted, previousRemediationUpgrades } = await pipelineService.createAsDefaultReportInserted(
    {
      orgId,
      project,
      organization,
      pipelineName,
      description: body.description ?? '',
      keywords: body.keywords ?? [],
      props: props as unknown as PipelineInsert['props'],
      visibility,
      createdBy: actor,
      ownerId: actor,
      ownerType: 'user',
      // `--no-active` creates the pipeline paused. Omitted rather than defaulted
      // here so the service keeps ownership of the default (active).
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      ...(body.lifecycle !== undefined ? { lifecycle: body.lifecycle } : {}),
      ...(body.criticality !== undefined ? { criticality: body.criticality } : {}),
      ...(body.labels !== undefined ? { labels: body.labels } : {}),
      ...(body.links !== undefined ? { links: body.links } : {}),
      // The plugin security fixes election, only when the definition carries it
      // (checked by createElectionRefusal): absent, an upsert's conflict set has
      // no such key and the stored value (e.g. set in the dashboard) is kept.
      ...(body.remediationUpgrades !== undefined ? { remediationUpgrades: body.remediationUpgrades } : {}),
    },
    actor,
    project,
    organization,
    // A same-slot pipeline is updated in place only if the caller could PUT it
    // (visibility ladder); a tombstone must go through restore.
    { isSystemAdmin: isSystemAdmin(req), canPublish: userHasPermission(req, 'pipelines:publish') },
    // Overwriting a live same-slot pipeline is opt-in (`?upsert=true`); without it
    // the service throws a 409 naming the normalized slot and the id to PUT.
    { upsert: ctx.upsert === true },
  );

  // What the saved config resolves to (the report's declared side, and the
  // reference set a plugin version's removal guard reads). AWAITED, so a plugin
  // delete issued right after this save sees the references it dropped; never
  // throws — reporting must not fail a save.
  await recordPipelineResolution(pipeline.id, orgId, req.user?.parentOrganizationId, pipeline.props);

  // Emitted only after the write landed. `inserted === false` means an existing
  // default was UPDATED, so it is attributed as an update.
  recordAudit({
    action: inserted ? 'pipeline.create' : 'pipeline.update',
    actorId: actor,
    orgId,
    targetType: 'pipeline',
    targetId: pipeline.id,
    // The caller's details stay authoritative (`bulk: true` and friends);
    // `proposedBy: 'ask-agent'` is added only when the request carried the Ask
    // panel's provenance header, and is the only key provenance can write.
    details: withProposalProvenance(req.headers, {
      project: pipeline.project,
      organization: pipeline.organization,
      pipelineName: pipeline.pipelineName,
      visibility: pipeline.visibility,
      ...ctx.auditDetails,
    }),
  });

  // The election, audited as PUT does it — before / after, only on a change. A
  // new row started at the column default (`inherit`).
  if (body.remediationUpgrades !== undefined) {
    const before = inserted ? 'inherit' : (previousRemediationUpgrades ?? 'inherit');
    const after = pipeline.remediationUpgrades ?? body.remediationUpgrades;
    if (before !== after) {
      recordAudit({
        action: 'pipeline.remediation-upgrades.update',
        actorId: actor,
        orgId,
        targetType: 'pipeline',
        targetId: pipeline.id,
        details: { pipelineName: pipeline.pipelineName, before, after, ...ctx.auditDetails },
      });
    }
  }

  return { status: 'saved', pipeline, inserted };
}

/**
 * The scalar columns an update audit records before/after VALUES for. Config
 * and free-form blobs (`props`, `description`, `keywords`, `labels`, `links`)
 * are named in `fields` only — a value diff of those would copy whole configs
 * into the audit trail.
 */
const AUDITED_VALUE_FIELDS = [
  'pipelineName', 'visibility', 'isActive', 'isDefault', 'ownerId', 'ownerType', 'lifecycle', 'criticality',
] as const;

/**
 * `{ field: { from, to } }` for every audited scalar column whose value the
 * update actually changed — read from the rows before and after the write, so a
 * no-op assignment (same value) records nothing.
 */
export function auditedChanges(
  before: Partial<Record<string, unknown>>,
  after: Partial<Record<string, unknown>>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of AUDITED_VALUE_FIELDS) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (from !== to) changes[field] = { from, to };
  }
  return changes;
}

/**
 * Column writes for an update body: editable fields + catalog metadata, the
 * admin-only ownership reassignment, and the visibility ladder (`public` needs
 * `pipelines:publish`). `isDefault` is left to the caller — promotion takes the
 * locked `setDefault()` path.
 */
export function buildPipelineUpdateData(req: Request, body: PipelineUpdateBody): Record<string, unknown> {
  return {
    ...pickDefined({
      pipelineName: body.pipelineName,
      description: body.description,
      keywords: body.keywords,
      props: body.props,
      isActive: body.isActive,
      lifecycle: body.lifecycle,
      criticality: body.criticality,
      labels: body.labels,
      links: body.links,
    }),
    // A regular member must not be able to hand a resource to (or take it from)
    // another user/team.
    ...((req.user?.isAdmin === true || req.user?.isSuperAdmin === true)
      ? pickDefined({ ownerId: body.ownerId, ownerType: body.ownerType })
      : {}),
    ...(body.visibility !== undefined ? { visibility: resolveVisibility(req, body.visibility, 'pipelines:publish') } : {}),
  };
}
