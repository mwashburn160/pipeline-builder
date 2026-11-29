// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The report of `POST /pipelines/validate` — every create-time check, nothing
 * written — as the create modal's automatic Check reads it. Mirrors the
 * pipeline service's `createValidatePipelineRoutes` answer.
 */

/** Which check a problem or warning came from. */
type PipelineCheckStage = 'schema' | 'name' | 'source' | 'template' | 'contract' | 'plugin' | 'compliance' | 'quota';

/** One reason the create would be refused (a problem) or might misbehave (a warning). */
export interface PipelineCheckFinding {
  stage: PipelineCheckStage;
  message: string;
  details?: Record<string, unknown>;
}

/** Whether the (project, organization) slot already holds a pipeline. */
interface PipelineCheckSlot {
  taken: boolean;
  pipelineId?: string;
  pipelineName?: string;
  deleted?: boolean;
}

/** What the config will build, as a reviewer reads it (pipeline-core `StructurePreview`). */
interface PipelineCheckPreview {
  stages: Array<{ stageName: string; environment?: string; steps: Array<{ plugin: string; version: string; position: 'pre' | 'post' }> }>;
  plugins: string[];
  iam: { roleType: string; callerSupplied: boolean; roleRef?: string };
}

/** The whole report. Absent fields: the check stopped before reaching them (a schema or identity refusal). */
export interface PipelineValidationReport {
  valid: boolean;
  problems: PipelineCheckFinding[];
  warnings: PipelineCheckFinding[];
  normalized?: { project: string; organization: string; pipelineName: string; visibility: string };
  slot?: PipelineCheckSlot;
  preview?: PipelineCheckPreview;
}

/** The body the Check sends: the create body it previews. */
export interface PipelineCheckBody {
  project: string;
  props: Record<string, unknown>;
  description?: string;
  keywords?: string[];
  visibility?: string;
}
