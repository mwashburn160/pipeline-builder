// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Command } from 'commander';
import pico from 'picocolors';
import { runGetEntity } from './entity-get.js';
import { type Pipeline } from '../types/index.js';
import { withSslOptions } from '../utils/command-utils.js';
import { pipelineExportIdentity } from '../utils/local-spec-identity.js';

const { bold, green } = pico;

/**
 * Registers the `get-pipeline` command with the CLI program.
 *
 * @example
 * ```bash
 * pipeline-manager pipeline get --id <pipeline-id>
 * pipeline-manager pipeline get --id <pipeline-id> --format json
 * pipeline-manager pipeline get --id <pipeline-id> --output pipeline.json
 * ```
 *
 * The output carries an `identity` block — `{ pipelineId, pipelineName,
 * stackName }`, the names the pipeline deploys as at export time — which
 * `pipeline deploy --local-spec` checks the spec against.
 */
export function getPipeline(program: Command): void {
  withSslOptions(
    program
      .command('get')
      .description('Get a single pipeline by ID')
      .requiredOption('-i, --id <id>', 'Pipeline ID')
      .option('-f, --format <format>', 'Output format (json, yaml, table)', 'json')
      .option('-o, --output <file>', 'Save output to file'),
  )
    .option('--show-props', 'Show full pipeline properties in table format', false)
    .action((options) => runGetEntity<Pipeline>(program, options, {
      label: 'Pipeline',
      responseKey: 'pipeline',
      urlFor: (client, id) => `${client.getConfig().api.pipelineUrl}/${id}`,
      summary: (pipeline) => ({
        'Pipeline ID': green(bold(pipeline.id)),
        'Project': pipeline.project,
        'Organization': pipeline.organization,
        'Name': pipeline.pipelineName || '(not set)',
        'Visibility': pipeline.visibility || 'org',
        'Default': pipeline.isDefault ? 'Yes' : 'No',
        'Active': pipeline.isActive ? 'Yes' : 'No',
        'Created At': pipeline.createdAt || '(not available)',
        'Updated At': pipeline.updatedAt || '(not available)',
      }),
      extra: (options, pipeline) =>
        options.showProps && options.format === 'table' && pipeline.props && Object.keys(pipeline.props).length > 0
          ? { infoLabel: 'Pipeline Properties', payload: pipeline.props }
          : null,
      exported: (pipeline) => ({ ...pipeline, identity: pipelineExportIdentity(pipeline) }),
      commandName: 'get-pipeline',
      idContextKey: 'pipelineId',
    }));
}
