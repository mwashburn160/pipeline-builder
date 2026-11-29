// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LookupWarning } from '@pipeline-builder/pipeline-core';
import { Command } from 'commander';
import { type Pipeline, type PlatformDeployConfig } from '../types/index.js';
import { auditLog } from '../utils/audit-log.js';
import { printCommandHeader, printSslWarning, createAuthenticatedClientAsync, withProfileOption, withRegionOption, withSslOptions } from '../utils/command-utils.js';
import { runDeploy } from '../utils/deploy-runner.js';
import { ERROR_CODES, handleError } from '../utils/error-handler.js';
import { checkLocalSpecIdentity, type SpecPipeline } from '../utils/local-spec-identity.js';
import { printInfo, printKeyValue, printSuccess, printWarning } from '../utils/output-utils.js';
import { fetchPipelineProps, printResolvedOrExit } from '../utils/pipeline-config.js';
import { printLookupWarningSummary } from '../utils/plugin-resolver.js';
import { resolveRegistrationClient } from '../utils/registration-client.js';
import { liftRemediationUpgrades, REMEDIATION_UPGRADES_OPTION_HELP, resolveRemediationUpgrades } from '../utils/remediation-upgrades.js';
import { setPipelineId } from '../utils/request-context.js';
import { relaxTlsForCli } from '../utils/tls.js';
import { applyToolchainFile, toolchainFileRequired } from '../utils/toolchain.js';

/**
 * Registers the `deploy` command with the CLI program.
 *
 * Fetches pipeline properties by ID from the platform API, then
 * runs `cdk deploy` to provision the pipeline infrastructure in AWS.
 * For synthesis only, use `pipeline-manager pipeline synth`.
 *
 * Requires service credentials to be pre-stored in AWS Secrets Manager.
 * Create them first with: `pipeline-manager infra store-token`
 *
 * @param program - The root Commander program instance to attach the command to.
 */
export function deploy(program: Command): void {
  withSslOptions(
    withRegionOption(
      withProfileOption(program
        .command('deploy')
        .description('Deploy pipeline by ID using AWS CDK, or --local-spec to deploy a local pipeline.json without the platform')
        .option('-i, --id <id>', 'Pipeline ID (fetches config from the platform)')
        .option('--local-spec <path>', 'Path to a local pipeline.json — deploys without contacting the platform (no auth, no compliance, no plugin lookup). Requires --toolchain-file')
        .option('--toolchain-file <path>', 'With --local-spec: the toolchain release to build on, as written by `pipeline-manager toolchain export`')
        .option('--allow-identity-change', 'With --local-spec: deploy a spec whose project/organization no longer match its exported identity block (or that has none) — pipeline runners will not be able to operate it', false)
        .option('--remediation-upgrades <election>', `With --id: set it on the pipeline before deploying. ${REMEDIATION_UPGRADES_OPTION_HELP}`))
        .option('--require-approval <approval>', 'Deploy approval level: never|any-change|broadening. Defaults to `broadening`: a deploy that widens IAM stops for confirmation. Pass `never` for unattended runs.', 'broadening')
        .option('--output <dir>', 'CDK output directory', 'cdk.out')
        .option('--store-tokens', 'Authenticate using token from AWS Secrets Manager (requires PLATFORM_SECRET_NAME env var)', false),
    ),
  )
    .option('--show-resolved', 'Print the resolved pipeline config (with {{ ... }} templates expanded) and exit without deploying', false)
    .action(async (options) => {
      const executionId = printCommandHeader('Pipeline Deploy');

      try {
        // Mutually exclusive input sources — validated INSIDE the try so failures route
        // through handleError (consistent exit code/format) like every other command.
        if (!options.id && !options.localSpec) {
          throw new Error('Either --id <pipeline-id> or --local-spec <path> is required');
        }
        if (options.id && options.localSpec) {
          throw new Error('--id and --local-spec are mutually exclusive');
        }
        if (options.allowIdentityChange && !options.localSpec) {
          throw new Error('--allow-identity-change applies to --local-spec only (with --id the platform record names the pipeline)');
        }
        if (options.toolchainFile && !options.localSpec) {
          throw new Error('--toolchain-file applies to --local-spec only (with --id the platform resolves the toolchain release)');
        }
        // Without the platform, the toolchain release can only come from a file
        // (there is never a fallback image). Refuse before reading anything else.
        if (options.localSpec && !options.toolchainFile) throw toolchainFileRequired();
        // The election is stored on the platform; a local spec has nowhere to keep it.
        if (options.localSpec && options.remediationUpgrades !== undefined) {
          throw new Error('--remediation-upgrades applies to --id only (a --local-spec deploy never contacts the platform, where the election is stored)');
        }
        // --show-resolved prints and exits; it must never write the pipeline.
        if ((options as { showResolved?: boolean }).showResolved && options.remediationUpgrades !== undefined) {
          throw new Error('--remediation-upgrades cannot be combined with --show-resolved (which only prints the resolved config and never changes the pipeline)');
        }
        // Validated client-side before any request.
        const remediationUpgrades = resolveRemediationUpgrades(options.remediationUpgrades, undefined);

        auditLog('deploy', { executionId, pipelineId: options.id, profile: options.profile });
        // Attributes this deploy's platform calls to the pipeline (usage ledger).
        setPipelineId(options.id);

        printInfo('Deployment parameters', {
          id: options.id,
          awsProfile: options.profile,
          outputDir: options.output,
          requireApproval: options.requireApproval,
          verifySsl: options.verifySsl,
        });

        // Security warning for SSL verification disabled
        printSslWarning(options.verifySsl);

        // Propagate to process.env so the CDK app (and through it every CodeBuild
        // step) inherits it, but refuse in production (see relaxTlsForCli) — the flag disables cert
        // validation for ALL outbound TLS, including the AWS SDK.
        relaxTlsForCli(options.verifySsl, printWarning);

        // Local-tool prerequisites (cdk) are verified up front by
        // the CLI's preAction hook, so by here they're guaranteed present.

        let pipeline: Pipeline;
        let propsWithIds: Record<string, unknown>;
        let pluginWarnings: readonly LookupWarning[] = [];
        // Remote-mode registry-post handles — null in --local-spec mode.
        let platformClient: Awaited<ReturnType<typeof createAuthenticatedClientAsync>> | undefined;
        let platformConfig: PlatformDeployConfig | undefined;

        if (options.localSpec) {
          // --local-spec: read pipeline.json from disk; no platform contact.
          // Compliance / quota / plugin-lookup features all require the platform —
          // this mode is for air-gapped or simple standalone CDK deployments.
          const absPath = path.resolve(options.localSpec);
          printInfo('Loading local pipeline spec', { path: absPath });
          if (!fs.existsSync(absPath)) {
            throw new Error(`Local spec file not found: ${absPath}`);
          }
          const raw = fs.readFileSync(absPath, 'utf-8');
          const parsed = JSON.parse(raw) as Partial<Pipeline> & { props?: Record<string, unknown> };
          if (!parsed.props) {
            throw new Error(`Local spec file is missing required 'props' field: ${absPath}`);
          }
          // The names this spec deploys as must still be the ones it was
          // exported with (`pipeline get --output` writes an identity block):
          // an edited project/organization is a second pipeline no runner knows.
          const identity = checkLocalSpecIdentity(parsed as SpecPipeline, options.allowIdentityChange === true);
          for (const warning of identity.warnings) printWarning(warning);
          pipeline = {
            id: parsed.id ?? 'local',
            project: parsed.project ?? 'local-project',
            organization: parsed.organization ?? 'local-org',
            orgId: parsed.orgId,
            isDefault: parsed.isDefault ?? false,
            isActive: parsed.isActive ?? true,
            props: parsed.props,
          } as Pipeline;
          printSuccess('Local spec loaded');
          printKeyValue({
            Source: absPath,
            Project: pipeline.project,
            Organization: pipeline.organization,
          });
          // A definition's `remediationUpgrades` is a platform setting, never a
          // synth prop: lifted out so the template is the same with or without it.
          pipeline.props = liftRemediationUpgrades(pipeline.props as Record<string, unknown>).props;
          propsWithIds = {
            ...pipeline.props,
            ...(pipeline.orgId && { orgId: pipeline.orgId }),
            pipelineId: pipeline.id,
          };
          // The toolchain release from `toolchain export`: the bootstrap image
          // and, for a managed cdk-synth, the synth plugin itself.
          const release = applyToolchainFile(propsWithIds, options.toolchainFile);
          printInfo('Toolchain release (from file)', { release, file: path.resolve(options.toolchainFile) });
        } else {
          // Remote path: fetch config from platform API. fetchPipelineProps does
          // the fetch + plugin pre-resolution + registry pull-host bake — shared
          // verbatim with `synth` so the two never drift.
          platformClient = await createAuthenticatedClientAsync(options);
          platformConfig = platformClient.getConfig() as PlatformDeployConfig;

          // --remediation-upgrades: the deploy applies the election first (PUT,
          // the dashboard's own rules: `apply` 403s when the org forbids it, and
          // that stops the deploy). Omitted → the stored value stands.
          if (remediationUpgrades !== undefined) {
            printInfo('Setting plugin security fixes election', { id: options.id, remediationUpgrades });
            await platformClient.put(`${platformConfig.api.pipelineUrl}/${encodeURIComponent(options.id)}`, { remediationUpgrades });
            printSuccess(`Plugin security fixes: ${remediationUpgrades}`);
          }

          printInfo('Fetching pipeline configuration', { id: options.id });
          const fetched = await fetchPipelineProps(platformClient, options.id);
          pipeline = fetched.pipeline;
          propsWithIds = fetched.propsWithIds;
          pluginWarnings = fetched.pluginWarnings;

          printSuccess('Pipeline configuration retrieved');
          printKeyValue({
            'ID': pipeline.id,
            'Project': pipeline.project,
            'Organization': pipeline.organization,
            'Is Default': pipeline.isDefault,
            'Is Active': pipeline.isActive,
          });
        }

        // --show-resolved: print resolved config and exit (no CDK deploy)
        if ((options as { showResolved?: boolean }).showResolved) {
          await printResolvedOrExit(propsWithIds);
          return;
        }

        // Steps 5–9 (encode props → cdk deploy → register ARN) are shared with
        // `pipeline create --deploy` via runDeploy so the two never drift.
        await runDeploy({
          pipeline,
          propsWithIds,
          profile: options.profile,
          region: options.region,
          requireApproval: options.requireApproval,
          output: options.output,
          debug: program.opts().debug,
          executionId,
          // The registry callback's credential: the operator's own, or — under
          // --store-tokens — the `pipeline-register` key, never the platform one.
          platformClient: platformClient && await resolveRegistrationClient({
            client: platformClient,
            storeTokens: options.storeTokens,
            orgId: pipeline.orgId,
            region: options.region,
            profile: options.profile,
          }),
          platformPipelineUrl: platformConfig?.api.pipelineUrl,
          platformBaseUrl: platformConfig?.api.baseUrl,
        });
        // Graded plugin warnings are reported, never enforced — summarize them
        // after the CDK output so they aren't lost above it.
        printLookupWarningSummary(pluginWarnings);

      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, {
          debug: program.opts().debug,
          exit: true,
          context: {
            command: 'deploy',
            executionId,
            pipelineId: options.id,
            verifySsl: options.verifySsl,
          },
        });
      }
    });
}
