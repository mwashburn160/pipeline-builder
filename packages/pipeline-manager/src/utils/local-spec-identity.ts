// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A pipeline's IDENTITY in an exported spec, and the check `pipeline deploy
 * --local-spec` makes against it.
 *
 * A pipeline runner operates a pipeline by the names the platform derives from
 * its record (`<identity>-<project>-pipeline`, its stack) and by its
 * `pb.pipeline-id` tag. A local spec whose project or organization was edited
 * deploys under OTHER names — a second CodePipeline and stack the platform's
 * record, and so every runner, does not know. So `pipeline get --output` writes
 * an `identity` block (the id and the names at export time) and a local-spec
 * deploy refuses a spec whose names no longer match it, unless the operator
 * passes `--allow-identity-change` on purpose.
 */

import { deployedPipelineNames } from '@pipeline-builder/pipeline-core';

/** The identity block an exported pipeline spec carries. */
export interface PipelineExportIdentity {
  pipelineId: string;
  pipelineName: string;
  stackName: string;
}

/** The pipeline fields an export / a local spec names its pipeline from. */
export interface SpecPipeline {
  id?: string;
  pipelineName?: string | null;
  project?: string;
  organization?: string;
  props?: Record<string, unknown> | null;
  identity?: unknown;
}

/** The command that writes a spec with an identity block. */
export const EXPORT_SPEC_COMMAND = 'pipeline-manager pipeline get --id <pipeline-id> --output pipeline.json';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The names `pipeline`'s synth deploys as (the one derivation every registry writer uses). */
function namesOf(pipeline: SpecPipeline): { pipelineName: string; stackName: string } {
  return deployedPipelineNames({
    pipelineName: pipeline.pipelineName ?? undefined,
    project: str(pipeline.project),
    organization: str(pipeline.organization),
    props: pipeline.props ?? {},
  });
}

/** The identity block for an export of `pipeline` (needs its id). */
export function pipelineExportIdentity(pipeline: SpecPipeline & { id: string }): PipelineExportIdentity {
  return { pipelineId: pipeline.id, ...namesOf(pipeline) };
}

function parseIdentity(raw: unknown): PipelineExportIdentity | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!str(r.pipelineId) || !str(r.pipelineName) || !str(r.stackName)) return undefined;
  return { pipelineId: str(r.pipelineId), pipelineName: str(r.pipelineName), stackName: str(r.stackName) };
}

const RUNNERS_CANNOT = 'Pipeline runners will not be able to operate it: they act on the names the platform derives from the pipeline\'s record.';

/**
 * Check a local spec against its recorded identity. Returns the warnings to
 * print, or THROWS when the spec would deploy under names other than the
 * recorded ones (or has no identity block) and `allowIdentityChange` is false.
 */
export function checkLocalSpecIdentity(spec: SpecPipeline, allowIdentityChange: boolean): { warnings: string[] } {
  const identity = parseIdentity(spec.identity);
  if (!identity) {
    if (allowIdentityChange) {
      return { warnings: [`The local spec has no identity block, so it deploys under names nobody recorded. ${RUNNERS_CANNOT}`] };
    }
    throw new Error(
      'The local spec has no identity block (the pipeline id and the names it deploys as). Export the pipeline with '
      + `\`${EXPORT_SPEC_COMMAND}\` and deploy that, or pass --allow-identity-change to deploy a hand-written spec under its own names.`,
    );
  }

  const problems: string[] = [];
  if (spec.id && spec.id !== identity.pipelineId) {
    problems.push(`its pipeline id is ${spec.id}, but the identity block records ${identity.pipelineId}`);
  }
  const now = namesOf(spec);
  if (now.pipelineName !== identity.pipelineName) {
    problems.push(`it would deploy the CodePipeline ${now.pipelineName}, not ${identity.pipelineName}`);
  }
  if (now.stackName !== identity.stackName) {
    problems.push(`it would deploy the stack ${now.stackName}, not ${identity.stackName}`);
  }
  if (problems.length === 0) return { warnings: [] };

  const detail = `The local spec's identity was edited: ${problems.join('; ')}.`;
  if (allowIdentityChange) return { warnings: [`${detail} ${RUNNERS_CANNOT}`] };
  throw new Error(
    `${detail} A pipeline deployed under other names is a second pipeline and stack the platform does not know. `
    + 'Change the project or organization on the platform (create a new pipeline), or pass --allow-identity-change to deploy it anyway.',
  );
}
