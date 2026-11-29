#!/usr/bin/env node
// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { errorMessage } from '@pipeline-builder/api-core';
import { program } from 'commander';
import { auditStacks } from './commands/audit-stacks.js';
import { auditTokens } from './commands/audit-tokens.js';
import { bootstrap } from './commands/bootstrap.js';
import { createPat } from './commands/create-pat.js';
import { createPipeline } from './commands/create-pipeline.js';
import { deployJobCommand } from './commands/deploy-job.js';
import { deploy } from './commands/deploy.js';
import { getPipeline } from './commands/get-pipeline.js';
import { getPlugin } from './commands/get-plugin.js';
import { instantiateTemplate } from './commands/instantiate-template.js';
import { listPipelines } from './commands/list-pipelines.js';
import { listPlugins } from './commands/list-plugins.js';
import { login } from './commands/login.js';
import { logout } from './commands/logout.js';
import { newPlugin } from './commands/new-plugin.js';
import { orgExport } from './commands/org-export.js';
import { runPipeline, stopPipeline } from './commands/pipeline-execution.js';
import { deletePipeline, deregisterPipeline } from './commands/pipeline-remove.js';
import { deprecatePlugin, yankPlugin } from './commands/plugin-lifecycle.js';
import { provision } from './commands/provision.js';
import { publishPlugin } from './commands/publish-plugin.js';
import { redriveEvents } from './commands/redrive-events.js';
import { register } from './commands/register.js';
import { report } from './commands/report.js';
import { runnerSigningKey } from './commands/runner-signing-key.js';
import { securityReport } from './commands/security-report.js';
import { setupEvents } from './commands/setup-events.js';
import { setupRunner } from './commands/setup-runner.js';
import { status } from './commands/status.js';
import { storeGithubToken } from './commands/store-github-token.js';
import { storeToken } from './commands/store-token.js';
import { synth } from './commands/synth.js';
import { testPlugin } from './commands/test-plugin.js';
import { toolchain } from './commands/toolchain.js';
import { registerUpgradeOption } from './commands/upgrade.js';
import { uploadPlugin } from './commands/upload-plugin.js';
import { validatePlugin } from './commands/validate-plugin.js';
import { validateTemplatesCommand } from './commands/validate-templates.js';
import { verifyPlugins } from './commands/verify-plugins.js';
import { version } from './commands/version.js';
import {
  APP_NAME,
  APP_DESCRIPTION,
  APP_VERSION,
  ENV_VARS,
  isDebugMode,
  generateExecutionId,
  meetsNodeVersionFloor,
  NODE_VERSION_FLOOR,
} from './config/cli.constants.js';
import { banner, miniBanner } from './utils/banner.js';
import { refreshStoredSession } from './utils/command-utils.js';
import { getApiConfig } from './utils/config-loader.js';
import { isSessionUsable, loadSession } from './utils/credential-store.js';
import { ERROR_CODES, handleError } from './utils/error-handler.js';
import { printInfo, printError, printWarning, printDebug, printSection } from './utils/output-utils.js';
import { preflightCommandTools } from './utils/preflight.js';
import { scheduleUpdateNotice } from './utils/update-notice.js';

/**
 * CLI initialization options
 */
interface CliOptions {
  /**
   * Show banner on startup
   * @default true
   */
  showBanner?: boolean;

  /**
   * Minimal banner (no ASCII art)
   * @default false
   */
  minimalBanner?: boolean;

  /**
   * Debug mode
   * @default false
   */
  debug?: boolean;

  /**
   * Verbose output
   * @default false
   */
  verbose?: boolean;

  /**
   * Quiet mode (minimal output)
   * @default false
   */
  quiet?: boolean;

  /**
   * No color output
   * @default false
   */
  noColor?: boolean;
  /**
   * `--upgrade` / `--upgrade-check`: talks only to the npm registry, never to
   * the platform, so it must work signed out and without the sign-in warning.
   */
  selfUpdate?: boolean;
}

/** Whether argv asks for a self-update (`--upgrade` / `--upgrade-check`, with or without a version). */
export function isSelfUpdate(argv: string[]): boolean {
  return argv.some((a) => a === '--upgrade' || a === '--upgrade-check' || a.startsWith('--upgrade=') || a.startsWith('--upgrade-check='));
}

/**
 * Check environment and display warnings
 */
function checkEnvironment({ signInRelevant = true }: { signInRelevant?: boolean } = {}): void {
  const warnings: string[] = [];

  // Not signed in AT ALL: neither an explicit token nor a stored browser
  // sign-in. Either alone is enough, so the warning only fires when both are
  // missing — otherwise `auth login` users would be nagged on every command.
  if (signInRelevant && !process.env[ENV_VARS.PLATFORM_TOKEN] && !loadSession(getApiConfig().api.baseUrl)) {
    warnings.push('Not signed in (no PLATFORM_TOKEN, no stored session)');
    warnings.push('Run "pipeline-manager auth login" — API operations will fail until you do');
  }

  // Check Node version
  const nodeVersion = process.version;
  if (!meetsNodeVersionFloor(nodeVersion)) {
    warnings.push(`Node.js ${nodeVersion} detected - version ${NODE_VERSION_FLOOR}+ required (see package.json engines)`);
  }

  // Display warnings
  if (warnings.length > 0) {
    printSection('Environment Warnings');
    warnings.forEach(warning => {
      printWarning(warning);
    });
    console.log('');
  }
}

/**
 * Display startup information
 */
function displayStartupInfo(options: CliOptions): void {
  if (options.quiet) return;

  const executionId = generateExecutionId();

  if (options.debug || options.verbose) {
    printDebug('CLI Configuration', {
      name: APP_NAME,
      version: APP_VERSION,
      executionId,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cwd: process.cwd(),
      env: {
        debug: process.env.DEBUG,
        // Keyed `credential`, not `token`: the log redactor masks token-named keys.
        credential: process.env[ENV_VARS.PLATFORM_TOKEN] ? 'PLATFORM_TOKEN set' : 'PLATFORM_TOKEN not set',
        url: process.env[ENV_VARS.PLATFORM_BASE_URL] || 'default',
      },
    });
  } else {
    printDebug('Starting CLI', {
      version: APP_VERSION,
      executionId,
    });
  }
}

/** Top-level `--help` epilogue: command groups, auth, env vars, examples, exit codes. */
const HELP_TEXT = `
Command groups:
  auth      Authenticate and manage credentials (login, logout, pat)
  pipeline  Create, inspect, and deploy pipelines (create, list, get, register, deregister, delete, synth, deploy, run, stop)
  plugin    Author, validate, and publish plugins (new, validate, test, publish, upload, get, list, deprecate, yank, verify)
  template  Instantiate golden-path pipeline templates and validate {{ ... }} syntax (instantiate, validate)
  infra     Set up and operate platform infrastructure (bootstrap, setup-events, redrive-events, setup-runner, store-token, provision)
  runner    Your organization's pipeline runners (signing-key status, generate, rotate, finish)
  audit     Operator audits, cron-friendly (tokens, stacks)
  org       Organization data operations (export)
  security-report  Upload SARIF / trivy / grype reports produced inside a pipeline (upload)
  report    Stakeholder reports (list, create, run, publish, link, pdf, transfer)
  toolchain The pipeline toolchain release (export)
  status / version / completions

Authentication:
  Run '${APP_NAME} auth login' once per platform — it signs you in through your
  browser (no password on the command line) and stores the session under
  ~/.pipeline-manager/credentials.json. For CI, create an access key with
  '${APP_NAME} auth pat' and export it as ${ENV_VARS.PLATFORM_TOKEN}, which always wins.

Environment Variables:
  ${ENV_VARS.PLATFORM_TOKEN} Access key or token (overrides the stored session)
  ${ENV_VARS.PLATFORM_BASE_URL} API base URL (optional)
  ${ENV_VARS.CLI_CONFIG_PATH} Config file path (optional)
  ${ENV_VARS.PLATFORM_TLS_VERIFY} Disable SSL verification if 'false' (refused in production)
  PLATFORM_CA_BUNDLE  PEM of a private CA to trust for the platform (verified, not skipped)
  ${ENV_VARS.DEBUG} Enable debug mode if 'true'

Examples:
  $ ${APP_NAME} version
  $ ${APP_NAME} --upgrade            (--upgrade <version> for a specific one, --upgrade-check to only look)
  $ ${APP_NAME} auth login
  $ ${APP_NAME} pipeline list --project my-app
  $ ${APP_NAME} pipeline get --id pipe-123 --format json
  $ ${APP_NAME} pipeline create -f props.json --deploy --profile production
  $ ${APP_NAME} template instantiate -n react-javascript -p react -o acme --input orgId=<uuid> --output props.json
  $ ${APP_NAME} plugin upload --file plugin.zip
  $ ${APP_NAME} infra store-token --expires-days 30 --region us-east-1
  $ ${APP_NAME} infra bootstrap --account 123456789012 --region us-east-1
  $ ${APP_NAME} pipeline deploy --id pipe-123 --profile production

Exit codes (0 = success; failures use a standard code by error type):
  1 general · 2 validation · 3 api-request · 4 auth · 5 forbidden
  6 not-found · 7 network · 8 config · 9 file-system · 10 timeout

Run '${APP_NAME} <group> --help' to see a group's subcommands.
`;

/**
 * Task namespaces — commands are grouped by the job the user is doing, not by
 * implementation. Each parent is a subcommand container; the leaf verb lives in
 * the command file (e.g. `.command('list')`), so `pipeline list` reads as a task.
 */
function registerTaskNamespaces(): void {
  printDebug('Registering task namespaces');

  // auth — authenticate and manage credentials
  const auth = program.command('auth').description('Authenticate and manage credentials');
  login(auth); // auth login — browser (device-authorization) sign-in, stored locally
  logout(auth); // auth logout — revoke the stored session on the platform and delete it locally
  createPat(auth); // auth pat — create a named access key (device sign-in + browser step-up)

  // pipeline — create, inspect, and deploy pipelines
  const pipeline = program.command('pipeline').description('Create, inspect, and deploy pipelines');
  createPipeline(pipeline); // pipeline create
  listPipelines(pipeline); // pipeline list
  getPipeline(pipeline); // pipeline get
  register(pipeline); // pipeline register — re-register a deployed ARN + drain pending intents
  deregisterPipeline(pipeline); // pipeline deregister — remove a registry row (audit stacks' missing-stack fix)
  deletePipeline(pipeline); // pipeline delete — delete a pipeline configuration
  synth(pipeline); // pipeline synth — CDK synthesis from pipeline config
  deploy(pipeline); // pipeline deploy — CDK deploy (--app prints boilerplate path)
  deployJobCommand(pipeline); // pipeline deploy-job — hidden: the runner's deploy CodeBuild job (setup-runner --enable-deploy)
  runPipeline(pipeline); // pipeline run — start with your own AWS credentials (tag-checked)
  stopPipeline(pipeline); // pipeline stop — stop an execution with your own AWS credentials

  // plugin — author, validate, and publish plugins
  const plugin = program.command('plugin').description('Author, validate, and publish plugins');
  newPlugin(plugin); // plugin new — scaffold a local plugin directory
  validatePlugin(plugin); // plugin validate — the server's schemas + the catalog-metadata report
  testPlugin(plugin); // plugin test — run install + build commands locally in the image
  publishPlugin(plugin); // plugin publish — pre-flight, scan preview, accept-or-edit, publish request
  uploadPlugin(plugin); // plugin upload — upload and deploy
  getPlugin(plugin); // plugin get
  listPlugins(plugin); // plugin list
  deprecatePlugin(plugin); // plugin deprecate — deprecate (or --undo) a version
  yankPlugin(plugin); // plugin yank — stop a version resolving for new synths
  verifyPlugins(plugin); // plugin verify — run-time check of a pipeline's pinned plugin images

  // template — instantiate golden-path pipeline templates, validate {{ ... }} syntax
  const template = program.command('template').description('Instantiate pipeline templates and validate {{ ... }} template syntax');
  instantiateTemplate(template); // template instantiate — render a template into pipeline props
  validateTemplatesCommand(template); // template validate

  // infra — set up and operate platform infrastructure
  const infra = program.command('infra').description('Set up and operate platform infrastructure');
  bootstrap(infra); // infra bootstrap — CDK toolkit stack
  setupEvents(infra); // infra setup-events — EventBridge event ingestion
  redriveEvents(infra); // infra redrive-events — manual DLQ → queue redrive fallback
  setupRunner(infra); // infra setup-runner — cross-account pipeline runner (signed pushes to its Function URL)
  storeToken(infra); // infra store-token — service-account key in Secrets Manager for CDK
  storeGithubToken(infra); // infra store-github-token — the org's GitHub token as pipeline-builder/<orgId>/github-token
  provision(infra); // infra provision — AI-assisted deploy/teardown of the platform

  // runner — the org's pipeline runners (install one with infra setup-runner: one per AWS account per org)
  const runner = program.command('runner').description('Your organization\'s pipeline runners (install one per AWS account with infra setup-runner)');
  runnerSigningKey(runner); // runner signing-key — status / generate / rotate / finish of the org's runner signing key

  // audit — operator audits (cron-friendly: exit 1 on findings)
  const audit = program.command('audit').description('Operator audits (cron-friendly: exit 1 on findings)');
  auditTokens(audit); // audit tokens — expiring platform tokens in Secrets Manager
  auditStacks(audit); // audit stacks — CFN stacks vs pipeline_registry drift

  // toolchain — the pipeline toolchain release (pipeline-bootstrap + cdk-synth)
  toolchain(program); // toolchain export — the resolved release as JSON, for deploy --local-spec

  // org — organization data operations
  const org = program.command('org').description('Organization data operations');
  orgExport(org); // org export — GDPR portability export

  // report — the stakeholder-report add-on. Registered as its OWN namespace rather than
  // under `org`, because its verbs are a lead's workflow (compose, publish, share), not an
  // organization-data operation. The two jobs the dashboard is the wrong shape for are
  // backfilling a run of past periods and driving a publish from another scheduler.
  report(program);

  // security-report — upload SARIF / trivy / grype reports produced inside a pipeline
  securityReport(program);
}

/** Print shell completions for `shell` (bash, zsh or fish). */
function printCompletions(shell: string): void {
  // Walk commander's registered tree so completions never drift from the actual
  // surface. `topLevel` is the first-word set (namespaces + meta commands);
  // `subs` maps each namespace to its leaf verbs for second-word completion.
  const topLevel = program.commands.map(c => c.name()).sort();
  const subs: Record<string, string[]> = {};
  for (const c of program.commands) {
    if (c.commands.length > 0) subs[c.name()] = c.commands.map(s => s.name()).sort();
  }
  const topLevelStr = topLevel.join(' ');
  switch (shell) {
    case 'bash': {
      // Two-level: complete the group at word 1, its subcommands at word 2.
      const cases = Object.entries(subs)
        .map(([ns, leaves]) => `      ${ns}) COMPREPLY=($(compgen -W "${leaves.join(' ')}" -- "\${cur}"));;`)
        .join('\n');
      console.log(`# pipeline-manager bash completions
_pipeline_manager_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  if [ "\${COMP_CWORD}" -eq 1 ]; then
COMPREPLY=($(compgen -W "${topLevelStr}" -- "\${cur}"))
return
  fi
  case "\${COMP_WORDS[1]}" in
${cases}
  esac
}
complete -F _pipeline_manager_completions pipeline-manager`);
      break;
    }
    case 'zsh': {
      const cases = Object.entries(subs)
        .map(([ns, leaves]) => `        ${ns}) _values 'subcommand' ${leaves.join(' ')};;`)
        .join('\n');
      console.log(`# pipeline-manager zsh completions
_pipeline_manager() {
  if (( CURRENT == 2 )); then
_values 'command' ${topLevel.join(' ')}
return
  fi
  case "\${words[2]}" in
${cases}
  esac
}
compdef _pipeline_manager pipeline-manager`);
      break;
    }
    case 'fish': {
      const lines = [
        `complete -c pipeline-manager -n '__fish_use_subcommand' -a '${topLevelStr}'`,
        ...Object.entries(subs).map(([ns, leaves]) =>
          `complete -c pipeline-manager -n '__fish_seen_subcommand_from ${ns}' -a '${leaves.join(' ')}'`),
      ];
      console.log(`# pipeline-manager fish completions\n${lines.join('\n')}`);
      break;
    }
    default:
      console.error(`Unknown shell: ${shell}. Use bash, zsh, or fish.`);
      process.exit(1);
  }
}

/**
 * Register all CLI commands
 */
function registerCommands(): void {
  printDebug('Registering commands');

  // Configure program
  program
    .name(APP_NAME)
    .description(APP_DESCRIPTION)
    .version(APP_VERSION, '-v, --version', 'Show CLI version')
    .option('--debug', 'Enable debug output with stack traces', false)
    .option('--verbose', 'Show detailed information', false)
    .option('--quiet', 'Minimal output (errors only)', false)
    .option('--no-color', 'Disable colored output', false)
    .addHelpText('after', HELP_TEXT);

  // --upgrade [version]: self-update, handled like --version (listener + exit).
  registerUpgradeOption(program);

  // Fail-fast preflight: before ANY command's action runs, verify the local
  // tools that command needs. Commander skips this for --help/--version and for
  // help output, so those always work; API-only commands declare no requirements
  // and pass through untouched.
  program.hook('preAction', (_thisCommand, actionCommand) => preflightCommandTools(actionCommand));
  // Renew an EXPIRED stored `auth login` session before ANY command runs. Only the
  // async credential path used to refresh, so commands on the sync client
  // (`pipeline list`, …) exited "Not signed in" while `status` promised the
  // session would be "renewed on the next command". Commander chains a returned
  // promise before the action, so this completes first. Best-effort: a network
  // blip leaves the session as it was and the command reports what it finds.
  program.hook('preAction', async () => {
    if (process.env.PLATFORM_TOKEN) return;
    let baseUrl: string;
    try { baseUrl = getApiConfig().api.baseUrl; } catch { return; }
    const stored = loadSession(baseUrl);
    if (!stored || isSessionUsable(stored)) return;
    try {
      await refreshStoredSession(baseUrl, stored);
    } catch (err) {
      printDebug('Stored session renewal before the command failed', { error: errorMessage(err) });
    }
  });

  // Top-level meta commands (no namespace).
  version(program);
  status(program); // Show environment and connectivity status

  registerTaskNamespaces();

  // Shell completions
  printDebug('Registering completions command');
  program
    .command('completions')
    .description('Generate shell completions (bash, zsh, fish)')
    .argument('<shell>', 'Shell type: bash, zsh, or fish')
    .action((shell: string) => {
      printCompletions(shell);
    });

  printDebug('All commands registered successfully');
}

/**
 * Handle program errors
 */
function setupErrorHandlers(): void {
  // Handle uncaught exceptions
  process.on('uncaughtException', (error: Error) => {
    console.error(''); // Empty line
    printError('Uncaught exception', {
      error: error.message,
      name: error.name,
    });

    handleError(error, ERROR_CODES.GENERAL, {
      debug: isDebugMode(program.opts()),
      exit: true,
      context: {
        type: 'uncaughtException',
      },
    });
  });

  // Handle unhandled promise rejections
  process.on('unhandledRejection', (reason: unknown) => {
    console.error(''); // Empty line
    printError('Unhandled promise rejection', {
      reason: errorMessage(reason),
    });

    const error = reason instanceof Error ? reason: new Error(String(reason));

    handleError(error, ERROR_CODES.GENERAL, {
      debug: isDebugMode(program.opts()),
      exit: true,
      context: {
        type: 'unhandledRejection',
      },
    });
  });

  // Handle SIGINT (Ctrl+C)
  process.on('SIGINT', () => {
    console.log(''); // Empty line
    printWarning('Process interrupted by user (SIGINT)');
    console.log(''); // Empty line
    process.exit(130); // Standard exit code for SIGINT
  });

  // Handle SIGTERM
  process.on('SIGTERM', () => {
    console.log(''); // Empty line
    printWarning('Process terminated (SIGTERM)');
    console.log(''); // Empty line
    process.exit(143); // Standard exit code for SIGTERM
  });
}

/**
 * Initialize CLI with options
 *
 * @param options - CLI initialization options
 */
export function initializeCli(options: CliOptions = {}): void {
  const {
    showBanner = true,
    minimalBanner = false,
    debug = false,
    verbose = false,
    quiet = false,
    noColor = false,
    selfUpdate = false,
  } = options;

  // Handle color output
  if (noColor) {
    process.env.NO_COLOR = '1';
  }

  // Display banner
  if (showBanner && !quiet) {
    if (minimalBanner) {
      miniBanner();
    } else {
      banner({
        minimal: false,
        showDescription: true,
        showTimestamp: debug || verbose,
        showExecutionId: debug,
      });
    }
  }

  // Display startup info
  displayStartupInfo({ debug, verbose, quiet });

  // Check environment
  if (!quiet) {
    checkEnvironment({ signInRelevant: !selfUpdate });
  }

  // Setup error handlers
  setupErrorHandlers();

  // Register commands
  try {
    registerCommands();
    printDebug('CLI initialization complete');
  } catch (error) {
    printError('CLI initialization failed', {
      error: errorMessage(error),
    });

    handleError(error, ERROR_CODES.CONFIGURATION, {
      debug: debug || isDebugMode(),
      exit: true,
      context: {
        stage: 'initialization',
      },
    });
  }
}

/**
 * Parse command line arguments
 */
function parseArguments(): void {
  try {
    program.parse(process.argv);

    // Show help if no command provided
    const args = process.argv.slice(2);
    if (args.length === 0) {
      printInfo('No command specified - displaying help');
      console.log(''); // Empty line
      program.outputHelp();
      process.exit(0);
    }

    // Check if command exists
    const command = args[0];
    if (command && !command.startsWith('-')) {
      const commandExists = program.commands.some(cmd => cmd.name() === command);

      if (!commandExists) {
        console.log(''); // Empty line
        printError(`Unknown command: ${command}`);
        console.log(''); // Empty line
        printInfo('Available commands:');
        program.commands.forEach(cmd => {
          console.log(` • ${cmd.name()} - ${cmd.description()}`);
        });
        console.log(''); // Empty line
        process.exit(1);
      }
    }

    printDebug('Command line arguments parsed successfully');
  } catch (error) {
    handleError(error, ERROR_CODES.GENERAL, {
      debug: isDebugMode(program.opts()),
      exit: true,
      context: {
        stage: 'argument-parsing',
        argv: process.argv,
      },
    });
  }
}

/**
 * Main CLI entry point
 *
 * @param options - CLI initialization options
 *
 * @example
 * ```typescript
 * // Standard initialization
 * main();
 *
 * // Minimal mode
 * main({ minimalBanner: true, quiet: true });
 *
 * // Debug mode
 * main({ debug: true, verbose: true });
 * ```
 */
export function main(options: CliOptions = {}): void {
  try {
    // Initialize CLI
    initializeCli(options);

    // Parse arguments and execute command
    parseArguments();

    // If we reach here, command completed successfully
    printDebug('CLI execution completed successfully');
  } catch (error) {
    // Final catch-all error handler
    console.error(''); // Empty line
    printError('Fatal CLI error', {
      error: errorMessage(error),
    });

    handleError(error, ERROR_CODES.GENERAL, {
      debug: isDebugMode(options),
      exit: true,
      context: {
        stage: 'main',
        options,
      },
    });
  }
}

/**
 * Run CLI if executed directly. ESM has no `require.main`; compare the invoked
 * script to this module's path, resolving symlinks on both sides so the `bin`
 * symlink (node_modules/.bin/pipeline-manager → dist/cli.js) still matches.
 */
const invokedScript = process.argv[1];
const isMainModule = invokedScript !== undefined
  && realpathSync(invokedScript) === realpathSync(fileURLToPath(import.meta.url));
if (isMainModule) {
  // Parse CLI options from environment or command line
  const options: CliOptions = {
    debug: process.env.DEBUG === 'true',
    // `--token` prints a bare token for `$(…)` capture, so the banner and the
    // startup chrome must not reach stdout either. Scanned from argv like
    // `--quiet` is, because this runs BEFORE Commander parses. The runner's
    // `pipeline deploy-job` is machine-run (and `--protocol` prints a bare
    // number for a toolchain release to record): no chrome either.
    quiet: process.argv.includes('--quiet') || process.argv.includes('--token') || process.argv.includes('deploy-job'),
    verbose: process.argv.includes('--verbose'),
    noColor: process.argv.includes('--no-color') || process.env.NO_COLOR === '1',
    selfUpdate: isSelfUpdate(process.argv.slice(2)),
  };

  // Daily background check; prints "update available" to stderr on exit.
  scheduleUpdateNotice();
  main(options);
}