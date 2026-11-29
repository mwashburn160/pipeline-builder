// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Same-origin relay for browser error reports (served publicly at
 * `/client-errors` via the rewrite in next.config.js). Forwards to the runtime
 * `ERROR_REPORT_URL` collector; a no-op when that env is unset. See
 * `src/lib/error-report-relay.ts` for why this isn't a direct browser beacon.
 *
 * It is also the app CSP's report endpoint (`report-uri` / `report-to`, see
 * `src/lib/csp.ts`): a violation report arrives as `application/csp-report` or
 * `application/reports+json` (bodies Next leaves as raw text) and is relayed as
 * a `CSPViolation` error through the same sanitizer and rate limit.
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import {
  createRelayLimiter, cspReportsToClientErrors, relayClientError, CSP_REPORT_CONTENT_TYPES, REPORTING_STATE_HEADER,
} from '@/lib/error-report-relay';
import { serverConfig } from '@/lib/server-config';

export const config = {
  api: { bodyParser: { sizeLimit: '64kb' } },
};

const allow = createRelayLimiter();

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).end();
    return;
  }
  const endpoint = serverConfig.errorReportUrl;
  res.setHeader(REPORTING_STATE_HEADER, endpoint ? 'on' : 'off');
  // Always 204: the reporter is fire-and-forget, and the outcome (dropped,
  // rate-limited, collector down) is not the browser's to act on.
  const [mediaType = ''] = (req.headers['content-type'] ?? '').split(';');
  const type = mediaType.trim().toLowerCase();
  const reports: unknown[] = (CSP_REPORT_CONTENT_TYPES as readonly string[]).includes(type)
    ? cspReportsToClientErrors(req.body)
    : [req.body];
  for (const report of reports) await relayClientError(report, { endpoint, allow });
  res.status(204).end();
}
