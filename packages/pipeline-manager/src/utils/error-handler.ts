// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { redactSensitive } from '@pipeline-builder/api-core';
import { isQuotaExceededBody } from '@pipeline-builder/pipeline-core';
import pico from 'picocolors';
import { isRemediationApplyRefused, REMEDIATION_APPLY_REFUSED_HINT } from './remediation-upgrades.js';
import { generateExecutionId } from '../config/cli.constants.js';
import {
  ERROR_CODES,
  type ErrorCode,
  type ErrorHandlerOptions,
  type AxiosErrorLike,
} from '../types/index.js';

const { bold, dim, red, yellow, cyan } = pico;

// Re-export for convenience
export { ERROR_CODES };
export type { ErrorCode };

/**
 * Format and handle errors with colored output: print the error (see
 * {@link reportError}), then exit with its standard code — or, with
 * `exit: false`, rethrow it.
 */
export function handleError(
  err: unknown,
  code: ErrorCode = ERROR_CODES.GENERAL,
  options: ErrorHandlerOptions = {},
): never {
  const resolvedCode = reportError(err, code, options);
  if (options.exit ?? true) {
    process.exitCode = resolvedCode;
    process.exit(resolvedCode);
  }
  throw err;
}

/**
 * Print an error the way {@link handleError} does and RETURN its standard exit
 * code, without exiting or throwing — for commands with their own exit-code
 * contract (the cron-friendly audits exit 2 on a scan failure). `handleError`
 * with `exit: false` rethrows, so a `process.exit(2)` after it never ran.
 */
export function reportError(
  err: unknown,
  code: ErrorCode = ERROR_CODES.GENERAL,
  options: Omit<ErrorHandlerOptions, 'exit'> = {},
): ErrorCode {
  const {
    debug = false,
    logToConsole = true,
    context,
    correlationId = generateExecutionId(),
  } = options;

  // Derive the canonical exit code from the ACTUAL error (see resolveExitCode),
  // falling back to the caller's `code` for anything unclassifiable. This is what
  // makes every command emit the SAME exit code for the same class of failure,
  // rather than a blanket API_REQUEST/GENERAL. Used for display, the suggestion,
  // and the process exit below.
  const resolvedCode = resolveExitCode(err, code);

  if (logToConsole) {
    const divider = '─'.repeat(process.stdout.columns || 80);
    const errorId = `ERR-${correlationId}`;

    console.error('\n' + red(bold('✗ ERROR')) + dim(` [${errorId}]`) + '\n');
    console.error(dim(divider));

    if (err instanceof Error) {
      console.error(red(bold('Message:')), err.message);

      if (err.name !== 'Error') {
        console.error(red('Type:'), err.name);
      }

      // Show Validation error details
      if (err instanceof ValidationError) {
        if (err.field) console.error(red('Field:'), err.field);
        if (err.value !== undefined) console.error(red('Value:'), sanitizeValue(err.value));
        if (err.rule) console.error(red('Rule:'), err.rule);
        if (err.expected) console.error(red('Expected:'), err.expected);
      }

      // Show Network error details
      if (err instanceof NetworkError) {
        if (err.url) console.error(red('URL:'), sanitizeUrl(err.url));
        if (err.timeout) console.error(red('Timeout:'), `${err.timeout}ms`);
        console.error(red('Request Made:'), err.requestMade ? 'Yes' : 'No');
        console.error(red('Response Received:'), err.responseReceived ? 'Yes' : 'No');
        if (err.cause) console.error(red('Caused by:'), err.cause.message);
      }

      // Show Axios error details
      if (isAxiosError(err)) {
        const status = err.response?.status;
        const url = err.config?.url;
        if (status) {
          console.error(red('Status:'), status);
          console.error(red('Status Text:'), getHttpStatusText(status));
        }
        if (url) console.error(red('URL:'), sanitizeUrl(url));
        if (err.response?.data) {
          console.error(red('Response:'));
          console.error(dim(sanitizeErrorData(err.response.data)));
        }
      }

      // Show CDK/execSync error details (stderr captured from child process)
      if ('stderr' in err && err.stderr) {
        const stderr = (err.stderr as Buffer | string).toString().trim();
        if (stderr) {
          console.error(red('CDK Output:'));
          console.error(dim(stderr));
        }
      }

      console.error(red('Code:'), getErrorCodeName(resolvedCode));
      console.error(dim('Error ID:'), dim(errorId));

      if (context && Object.keys(context).length > 0) {
        console.error('');
        console.error(red('Context:'));
        Object.entries(context).forEach(([key, value]) => {
          console.error(`  ${cyan(key)}:`, dim(sanitizeValue(value)));
        });
      }

      if (debug && err.stack) {
        console.error('');
        console.error(dim('Stack trace:'));
        console.error(dim(sanitizeStackTrace(err.stack)));
      }
    } else {
      console.error(red('Error:'), String(err));
      console.error(red('Code:'), getErrorCodeName(resolvedCode));
      console.error(dim('Error ID:'), dim(errorId));
    }

    console.error(dim(divider));

    if (!debug) {
      console.error(yellow('💡 Tip:'), dim('Run with --debug flag to see full stack trace'));
    }

    const suggestion = getErrorSuggestion(err, resolvedCode);
    if (suggestion) {
      console.error(yellow('💡 Suggestion:'), dim(suggestion));
    }

    console.error('');
  }

  return resolvedCode;
}

// --- Error classes (only those actually used) ---

/**
 * Validation error class
 */
export class ValidationError extends Error {
  constructor(
    message: string,
    public field?: string,
    public value?: unknown,
    public rule?: string,
    public expected?: string,
  ) {
    super(message);
    this.name = 'ValidationError';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * No usable credential (not signed in, no token, no stored key). Exits with the
 * AUTHENTICATION code — a plain Error here made a signed-out run exit 3
 * (API_REQUEST), which scripts read as a server failure.
 */
export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Network error class
 */
export class NetworkError extends Error {
  constructor(
    message: string,
    public url?: string,
    public cause?: Error,
    public timeout?: number,
    public requestMade: boolean = true,
    public responseReceived: boolean = false,
  ) {
    super(message);
    this.name = 'NetworkError';
    Error.captureStackTrace(this, this.constructor);
  }
}

// --- Private helpers ---

/**
 * Map the ACTUAL error to a canonical exit code so every command exits with the
 * SAME code for the same class of failure. The caller-supplied `fallback` (e.g.
 * API_REQUEST) is used only for errors this can't classify. Codes (src/types/error.ts):
 *
 *   1 GENERAL · 2 VALIDATION · 3 API_REQUEST · 4 AUTHENTICATION · 5 AUTHORIZATION
 *   6 NOT_FOUND · 7 NETWORK · 8 CONFIGURATION · 9 FILE_SYSTEM · 10 TIMEOUT
 *
 * Precedence: typed CLI errors → HTTP status → Node system error `code` → fallback.
 */
export function resolveExitCode(err: unknown, fallback: ErrorCode): ErrorCode {
  if (err instanceof ValidationError) return ERROR_CODES.VALIDATION;
  if (err instanceof AuthenticationError) return ERROR_CODES.AUTHENTICATION;
  if (err instanceof NetworkError) return err.timeout ? ERROR_CODES.TIMEOUT : ERROR_CODES.NETWORK;

  if (isAxiosError(err)) {
    const status = err.response?.status;
    if (status === 400 || status === 422) return ERROR_CODES.VALIDATION;
    if (status === 401) return ERROR_CODES.AUTHENTICATION;
    if (status === 403) return ERROR_CODES.AUTHORIZATION;
    if (status === 404) return ERROR_CODES.NOT_FOUND;
    if (status === 408 || status === 504) return ERROR_CODES.TIMEOUT;
    // CLIENT_UPGRADE_REQUIRED: this CLI is below the platform's minimum — a
    // local-install problem (fix: --upgrade), so scripts can tell it apart.
    if (status === 426) return ERROR_CODES.CONFIGURATION;
    if (status && status >= 500) return ERROR_CODES.API_REQUEST;
    // A request that got no HTTP response never reached the server (DNS / refused
    // / reset) — that's a network failure, not an API-response error.
    if (!err.response) return ERROR_CODES.NETWORK;
    return fallback;
  }

  // Node system errors (fs + sockets) carry a string `code`.
  const sysCode = (err as { code?: unknown } | null)?.code;
  if (typeof sysCode === 'string') {
    if (['ENOENT', 'EACCES', 'EISDIR', 'ENOTDIR', 'EEXIST', 'EPERM', 'ENOSPC', 'EMFILE'].includes(sysCode)) {
      return ERROR_CODES.FILE_SYSTEM;
    }
    if (sysCode === 'ETIMEDOUT') return ERROR_CODES.TIMEOUT;
    if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'EPIPE'].includes(sysCode)) {
      return ERROR_CODES.NETWORK;
    }
  }

  return fallback;
}

function getErrorCodeName(code: ErrorCode): string {
  const entry = Object.entries(ERROR_CODES).find(([_, value]) => value === code);
  return entry ? `${entry[0]} (${code})` : String(code);
}

function getHttpStatusText(status: number): string {
  const statusTexts: Record<number, string> = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    408: 'Request Timeout',
    409: 'Conflict',
    422: 'Unprocessable Entity',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
    504: 'Gateway Timeout',
  };
  return statusTexts[status] || 'Unknown';
}

function getErrorSuggestion(err: unknown, code: ErrorCode): string | null {
  if (code === ERROR_CODES.AUTHENTICATION) {
    return 'Sign in again with "pipeline-manager auth login", or check the PLATFORM_TOKEN access key';
  }
  if (code === ERROR_CODES.NETWORK) {
    return 'Check your internet connection and API endpoint URL';
  }
  if (code === ERROR_CODES.CONFIGURATION) {
    return 'Run "pipeline-manager version --check-config" to verify configuration';
  }
  if (code === ERROR_CODES.NOT_FOUND) {
    return 'Verify the resource ID exists and you have access to it';
  }
  if (err instanceof Error && err.message.includes('cdk')) {
    return 'Check the CDK output above for CloudFormation errors. Run with --debug for full details';
  }
  if (err instanceof ValidationError && err.field) {
    return `Check the value provided for "${err.field}"`;
  }
  if (isAxiosError(err)) {
    const status = err.response?.status;
    // Not a credential problem: the org does not let pipelines elect `apply`.
    if (status === 403 && isRemediationApplyRefused(err.response?.data)) return REMEDIATION_APPLY_REFUSED_HINT;
    if (status === 401 || status === 403) return 'Check your authentication token and permissions';
    // A quota refusal won't clear by waiting a moment: the message already names
    // the reset date and the upgrade link (api-client). Only a plain 429 is a
    // rate limit.
    if (status === 429 && isQuotaExceededBody(err.response?.data)) {
      return 'Retrying will not help until the quota resets — raise the limit at the upgrade link above';
    }
    if (status === 429) return 'Rate limit exceeded - wait a moment before retrying';
    if (status && status >= 500) return 'Server error - try again later or contact support';
  }
  return null;
}

/**
 * Render an API response body for the error report with every credential-shaped
 * key masked — at ANY depth and in any casing (api-core's shared
 * {@link redactSensitive} / SENSITIVE_KEY_PATTERN, the same rules the services'
 * logger applies). A shallow exact-key list missed `data.accessToken`.
 */
function sanitizeErrorData(data: unknown): string {
  if (typeof data === 'string') return data;
  if (typeof data === 'object' && data !== null) return JSON.stringify(redactSensitive(data), null, 2);
  return String(data);
}

/** Query parameters that carry a credential (matched case-insensitively). */
const SENSITIVE_QUERY_PARAMS = new Set(['token', 'key', 'secret', 'password', 'apikey', 'access_token']);

/**
 * A URL safe to print: credential query parameters masked and userinfo dropped.
 * Axios reports the request URL RELATIVE to the base URL, so a relative one is
 * parsed against a placeholder origin and printed relative again.
 */
function sanitizeUrl(url: string): string {
  const relative = !/^[a-z][a-z0-9+.-]*:\/\//i.test(url);
  let urlObj: URL;
  try {
    urlObj = new URL(url, 'http://relative.invalid');
  } catch {
    return url;
  }
  urlObj.username = '';
  urlObj.password = '';
  for (const param of [...urlObj.searchParams.keys()]) {
    if (SENSITIVE_QUERY_PARAMS.has(param.toLowerCase())) urlObj.searchParams.set(param, '[REDACTED]');
  }
  return relative ? `${urlObj.pathname}${urlObj.search}${urlObj.hash}` : urlObj.toString();
}

function sanitizeValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') {
    if (value.length > 20 && /^[A-Za-z0-9+/=_-]+$/.test(value)) {
      return `${value.substring(0, 8)}...[REDACTED]`;
    }
    return value.length > 100 ? value.substring(0, 97) + '...' : value;
  }
  if (typeof value === 'object') return sanitizeErrorData(value);
  const str = String(value);
  return str.length > 100 ? str.substring(0, 97) + '...' : str;
}

function sanitizeStackTrace(stack: string): string {
  return stack.split('\n').slice(0, 10).map(line => line.replace(/\/.*?\//g, '.../')).join('\n');
}

function isAxiosError(err: unknown): err is AxiosErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    'isAxiosError' in err &&
    (err as Record<string, unknown>).isAxiosError === true
  );
}
