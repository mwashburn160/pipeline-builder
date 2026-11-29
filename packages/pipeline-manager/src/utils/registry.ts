// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { deployedPipelineNames, parsePlatformBaseUrl, STEP_MANIFEST_FILE, type StepManifestEntry } from '@pipeline-builder/pipeline-core';
import { resolveAwsRegion } from './aws-env.js';
import { printInfo } from './output-utils.js';

/**
 * Helpers for registering a deployed pipeline ARN with the platform.
 *
 * The registry table maps deployed CodePipeline ARNs back to pipeline records
 * and orgs. It's how the dashboard's "Deployed pipelines" panel and the event
 * reporting Lambda resolve incoming events to a pipeline definition.
 *
 * Two failure modes are handled here:
 *
 *   1. Platform unreachable at deploy time. The CDK stack lands in AWS but the
 *      registry POST fails. Without retry the deploy command would have to
 *      re-run cdk-deploy (slow, sometimes blocked by stack state) just to
 *      record the ARN. Instead, we write a pending intent to a local file;
 *      `pipeline-manager pipeline register` drains them.
 *
 *   2. User explicitly invokes `pipeline-manager pipeline register --id <pipelineId>`
 *      after a successful deploy that didn't register. Same path: rebuilds
 *      the ARN from STS, POSTs to the platform.
 *
 * Pending intents store ONLY the registration payload — never tokens or URLs.
 * Auth is supplied by whichever command drains the intent (deploy or register),
 * so a stale intent file is never an authentication risk.
 */

/**
 * Platform-sourced registry pull target for the CDK synth, derived from the
 * platform base URL the CLI deploys against (the same host that serves the
 * registry `/v2/` data path via nginx). Reuses pipeline-core's
 * `parsePlatformBaseUrl` so host/port parsing stays identical on both sides.
 * Returns `undefined` for an unparseable/absent URL. (Only the pull host/port
 * are returned — `registry.http` describes the in-cluster push hop, which the
 * synth never reads, so deriving it from the public URL would be misleading.)
 */
export function registryOverrideFromBaseUrl(
  baseUrl: string | undefined,
): { pullHost: string; pullPort: number } | undefined {
  const parsed = parsePlatformBaseUrl(baseUrl);
  return parsed ? { pullHost: parsed.host, pullPort: parsed.port } : undefined;
}

/**
 * Bake the platform-derived registry pull target into the synth props
 * (`BuilderProps.registry`) so the CodeBuild image URIs use a host AWS CodeBuild
 * can resolve — not the in-cluster `registry:5000` default. Shared by the
 * `deploy` and `synth` commands.
 *
 * An explicit `IMAGE_REGISTRY_PULL_HOST` in the synth env takes precedence, so
 * this is a no-op when it is set (the synth's `loadRegistryConfig` already
 * honors it). Also a no-op for an unparseable/absent base URL.
 */
export function bakePlatformRegistry(props: Record<string, unknown>, baseUrl: string | undefined): void {
  if (process.env.IMAGE_REGISTRY_PULL_HOST) return; // explicit env wins
  const override = registryOverrideFromBaseUrl(baseUrl);
  if (!override) return;
  props.registry = override;
  printInfo('Registry pull target', { host: override.pullHost, port: override.pullPort });
}

/** Shape of the body POSTed to /api/pipelines/registry. */
export interface RegistryPayload {
  pipelineId: string;
  region: string;
  /**
   * The CodePipeline and CloudFormation stack names ACTUALLY deployed — read
   * from the cloud assembly the deploy used when there is one, else the
   * derivation the synth applies. The platform compares them with the names
   * its record derives and reports a difference (`identityMismatch`): a
   * pipeline deployed under other names is one pipeline runners cannot operate.
   * Project and organization are not sent: the platform reads its own record.
   */
  pipelineName: string;
  stackName: string;
  /**
   * Which plugin each CodePipeline action runs, as the synth recorded it.
   * Present only on a registration that follows a deploy; the platform then
   * replaces the pipeline's step manifest with it. Absent (a manual `pipeline
   * register`) leaves the stored manifest untouched.
   */
  steps?: StepManifestEntry[];
  /**
   * The pipeline runner to link it through (`pipeline register --runner`): the
   * platform's link probe asks only that runner. Absent: every eligible runner.
   */
  runnerId?: string;
}

/** Pipeline fields needed to construct a RegistryPayload. */
export interface PipelineForRegistry {
  id: string;
  pipelineName?: string;
  project: string;
  organization: string;
  /**
   * The synth props (`pipeline.props`). The synth app names the CodePipeline
   * and the stack from THESE raw values, while the record's `project` /
   * `organization` are stored sanitized (`spring-boot` -> `spring_boot`), so
   * the registry names are derived from them whenever they are present.
   */
  props?: Record<string, unknown>;
}

/**
 * The CodePipeline and CloudFormation stack names the synth app deploys for
 * `pipeline` — pipeline-core's `deployedPipelineNames`, the one derivation every
 * registry writer (this CLI, the pipeline service's first-event registration) uses.
 */
export function deployedNames(pipeline: PipelineForRegistry): { pipelineName: string; stackName: string } {
  return deployedPipelineNames(pipeline);
}

/** The names a cloud assembly deploys. A field is absent when the assembly does not state it literally. */
export interface AssemblyNames {
  stackName?: string;
  pipelineName?: string;
}

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

/**
 * The stack and CodePipeline names a synthesized cloud assembly (`cdk.out`)
 * deploys: the top-level CloudFormation stack artifact holding an
 * `AWS::CodePipeline::Pipeline` (its manifest `stackName`, else its artifact
 * id) and that resource's literal `Name`. Undefined when there is no readable
 * assembly or not exactly one such stack — the caller then falls back to the
 * derivation. A `Name` that is a CloudFormation token is left out.
 */
export async function readDeployedNames(outputDir: string): Promise<AssemblyNames | undefined> {
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = asRecord(JSON.parse(await fs.readFile(join(outputDir, 'manifest.json'), 'utf8')));
  } catch {
    return undefined;
  }
  const found: AssemblyNames[] = [];
  for (const [id, raw] of Object.entries(asRecord(manifest?.artifacts) ?? {})) {
    const artifact = asRecord(raw);
    if (artifact?.type !== 'aws:cloudformation:stack') continue;
    const properties = asRecord(artifact.properties) ?? {};
    if (typeof properties.templateFile !== 'string') continue;
    let template: Record<string, unknown> | undefined;
    try {
      template = asRecord(JSON.parse(await fs.readFile(join(outputDir, properties.templateFile), 'utf8')));
    } catch {
      continue;
    }
    const pipeline = Object.values(asRecord(template?.Resources) ?? {})
      .map(asRecord)
      .find((r) => r?.Type === 'AWS::CodePipeline::Pipeline');
    if (!pipeline) continue;
    const name = asRecord(pipeline.Properties)?.Name;
    found.push({
      stackName: typeof properties.stackName === 'string' && properties.stackName ? properties.stackName : id,
      ...(typeof name === 'string' && name ? { pipelineName: name } : {}),
    });
  }
  return found.length === 1 ? found[0] : undefined;
}

/** Where pending registration intents are persisted between CLI invocations. */
const PENDING_INTENTS_DIR = join(homedir(), '.pipeline-manager', 'pending-registrations');

/**
 * Build a RegistryPayload for a deployed pipeline. No AWS calls and no
 * ARN/account: the events Lambda attributes events via the pipeline's
 * `pb.pipeline-id` tag (= pipelineId). The names are the ones ACTUALLY
 * deployed — from the cloud assembly in `outputDir` when given and readable,
 * each missing one from the derivation the synth applies to the pipeline's props.
 */
export async function buildRegistryPayload(
  pipeline: PipelineForRegistry,
  regionOverride?: string,
  outputDir?: string,
): Promise<RegistryPayload> {
  const region = resolveAwsRegion(regionOverride);
  const derived = deployedNames(pipeline);
  const actual = outputDir ? await readDeployedNames(outputDir) : undefined;

  return {
    pipelineId: pipeline.id,
    region,
    pipelineName: actual?.pipelineName ?? derived.pipelineName,
    stackName: actual?.stackName ?? derived.stackName,
  };
}

/** The names the platform's record derives vs. the names a registration reported deployed. */
interface IdentityMismatch {
  expected?: { pipelineName?: string; stackName?: string };
  actual?: { pipelineName?: string; stackName?: string };
}

/**
 * The warning to print when a registration's response carries
 * `identityMismatch` (the deployed names differ from the ones the platform's
 * record derives), or undefined when they agree.
 */
export function identityMismatchWarning(response: unknown): string | undefined {
  const data = asRecord(asRecord(response)?.data) ?? asRecord(response);
  const mismatch = asRecord(data?.identityMismatch) as IdentityMismatch | undefined;
  if (!mismatch) return undefined;
  const fmt = (n?: { pipelineName?: string; stackName?: string }) => `${n?.pipelineName ?? '?'} (stack ${n?.stackName ?? '?'})`;
  return `Deployed as ${fmt(mismatch.actual)}, expected ${fmt(mismatch.expected)}: pipeline runners can't operate it. `
    + 'Recreate it under your org\'s identity, or deploy it again from the platform.';
}

/**
 * Read the step manifest the synth app wrote into the cloud assembly
 * (`<output>/pb-step-manifest.json`). Returns undefined when there is none or
 * it is unreadable — registration then proceeds without it and the platform
 * keeps the previous manifest, so a telemetry gap never blocks a deploy.
 */
export async function readStepManifest(outputDir: string): Promise<StepManifestEntry[] | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(join(outputDir, STEP_MANIFEST_FILE), 'utf8'));
    return Array.isArray(parsed) ? parsed as StepManifestEntry[] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Persist a registration intent for later retry.
 *
 * Intent files are keyed by pipelineId so re-running deploy on the same
 * pipeline overwrites rather than accumulates. We deliberately store the
 * payload plain (not the full pipeline doc, not auth) so a stale file is
 * safe to leave around indefinitely.
 */
export async function writePendingIntent(payload: RegistryPayload): Promise<string> {
  await fs.mkdir(PENDING_INTENTS_DIR, { recursive: true });
  const path = join(PENDING_INTENTS_DIR, `${payload.pipelineId}.json`);
  await fs.writeFile(path, JSON.stringify(payload, null, 2), 'utf8');
  return path;
}

/** Remove a pending intent after a successful drain. */
export async function clearPendingIntent(pipelineId: string): Promise<void> {
  const path = join(PENDING_INTENTS_DIR, `${pipelineId}.json`);
  try {
    await fs.unlink(path);
  } catch (err) {
    // ENOENT is fine — already cleared. Anything else is a real problem.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Read all pending intents currently on disk. Empty array if dir doesn't exist. */
export async function readPendingIntents(): Promise<RegistryPayload[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(PENDING_INTENTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }

  const intents: RegistryPayload[] = [];
  for (const file of entries) {
    if (!file.endsWith('.json')) continue;
    try {
      const text = await fs.readFile(join(PENDING_INTENTS_DIR, file), 'utf8');
      intents.push(JSON.parse(text) as RegistryPayload);
    } catch {
      // Skip unreadable / malformed files — they'll need manual cleanup but
      // shouldn't block valid intents from draining.
    }
  }
  return intents;
}
