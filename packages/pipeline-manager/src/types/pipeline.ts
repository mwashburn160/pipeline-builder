// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { PipelineRemediationElection } from '@pipeline-builder/api-core';

/**
 * Arbitrary key-value pipeline configuration properties
 * passed through to the CDK builder.
 */
export type PipelineProps = Record<string, unknown>;

/**
 * Pipeline sharing rung — the platform-wide three-rung ladder.
 * `private` is author-only, `org` is the whole owning org, `public` reaches the
 * org's teams (and, from the system org, every org).
 */
export type PipelineVisibility = 'private' | 'org' | 'public';

/**
 * Core pipeline fields required on every pipeline record.
 */
export interface PipelineBase {
  /**
   * Unique pipeline identifier
   */
  id: string;

  /**
   * Project name
   */
  project: string;

  /**
   * Organization name
   */
  organization: string;

  /**
   * Tenant identifier (from API response, used for per-org secret resolution)
   */
  orgId?: string;

  /**
   * Pipeline properties/configuration
   */
  props: PipelineProps;
}

/**
 * Optional metadata fields attached to a pipeline record.
 */
export interface PipelineMetadata {
  /**
   * Human-readable pipeline name
   */
  pipelineName?: string;

  /**
   * Sharing rung: 'private' | 'org' | 'public'.
   */
  visibility?: PipelineVisibility;

  /**
   * Whether this is the default pipeline
   */
  isDefault?: boolean;

  /**
   * Whether the pipeline is active
   */
  isActive?: boolean;

  /**
   * Pipeline creation timestamp
   */
  createdAt?: string;

  /**
   * Pipeline last update timestamp
   */
  updatedAt?: string;

  /**
   * User who created the pipeline
   */
  createdBy?: string;

  /**
   * User who last updated the pipeline
   */
  updatedBy?: string;
}

/**
 * Complete pipeline entity combining core fields and metadata.
 */
export interface Pipeline extends PipelineBase, PipelineMetadata {}

/**
 * Request payload for creating a new pipeline via the platform API.
 */
export interface CreatePipelineRequest {
  /**
   * Project name
   */
  project: string;

  /**
   * The organization identity — optional: the platform sets the caller's org
   * identity (its slug; a team's `<root-slug>-<team-slug>`) and refuses a
   * different value. Sent only when the definition file carries one.
   */
  organization?: string;

  /**
   * Pipeline properties/configuration
   */
  props: PipelineProps;

  /**
   * Human-readable pipeline name
   */
  pipelineName?: string;

  /**
   * Sharing rung (private|org|public)
   * @default 'org'
   */
  visibility?: PipelineVisibility;

  /**
   * Whether the pipeline is active
   * @default true
   */
  isActive?: boolean;

  /**
   * Plugin security fixes election (nightly plugin CVE remediation): a platform
   * setting, sent at the top level and never inside `props`. Omitted → a new
   * pipeline follows the organization and an upsert keeps the stored value.
   */
  remediationUpgrades?: PipelineRemediationElection;
}

/**
 * Response returned by single-pipeline API endpoints (get, create).
 */
export interface PipelineResponse {
  pipeline: Pipeline;
}
