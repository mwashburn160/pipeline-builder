// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Sending an impersonation CHALLENGE — asking someone to approve a session.
 *
 * Reached when the target org's effective policy is `consent`: the request waits
 * `pending` until the named approver (or an org admin) decides.
 */

import { createLogger } from '@pipeline-builder/api-core';
import { ADMIN_ORG_ROLES } from '@pipeline-builder/api-core/wire-vocabulary';
import { sendInAppNotificationConfirmed } from './in-app-notify.js';
import { describeDuration, IMPERSONATION_REQUEST_TTL_MS, IMPERSONATION_SESSION_TTL_MS } from '../constants/impersonation.js';
import type { ImpersonationApproverMode } from '../constants/vocabulary.js';
import { User, UserOrganization } from '../models/index.js';
import { CHALLENGE_SELF_APPROVAL_FORBIDDEN } from '../services/impersonation-errors.js';

const logger = createLogger('impersonation-challenge');

/**
 * Where a person acts on a request. Without this the challenge is plain text with
 * nothing to click — the recipient learns someone wants in and has no way to answer.
 */
export const ACCESS_REQUESTS_PATH = '/dashboard/inbox?tab=access-requests';


/**
 * Decide where a challenge may go.
 *
 * When an org forbids self-approval, a `user`-routed request is REFUSED — it is
 * not quietly rerouted to the admins. The requester chose a recipient
 * deliberately; widening that silently would send an access request to people
 * who never expected it and hide from the requester that their choice was
 * overridden. They can re-request with `org_admin` explicitly.
 */
export function resolveChallengeRoute(
  requested: ImpersonationApproverMode | undefined,
  allowSelfApproval: boolean,
): { ok: true; mode: ImpersonationApproverMode } | { ok: false; code: string } {
  const mode = requested ?? 'user';
  if (mode === 'user' && !allowSelfApproval) return { ok: false, code: CHALLENGE_SELF_APPROVAL_FORBIDDEN };
  return { ok: true, mode };
}

export interface ChallengeDelivery {
  /** How many recipients the challenge was addressed to. */
  attempted: number;
  /** How many actually received it. Zero means nobody can answer. */
  delivered: number;
}

/**
 * Send the challenge and report how many recipients actually received it.
 *
 * The caller MUST treat `delivered === 0` as undeliverable rather than leaving
 * the request `pending`. Delivery is in-app only, so a failed message has no
 * fallback — and a pending request nobody can see would sit until it expires and
 * then expire, reading to the operator exactly like a refusal.
 */
export async function sendImpersonationChallenge(input: {
  mode: ImpersonationApproverMode;
  orgId: string;
  targetUserId: string;
  requesterId: string;
  reason?: string;
}): Promise<ChallengeDelivery> {
  const recipients = input.mode === 'user'
    ? [input.targetUserId]
    : (await UserOrganization.find({
      organizationId: input.orgId,
      isActive: true,
      role: { $in: [...ADMIN_ORG_ROLES] },
    }).select('userId').lean()).map((a) => String((a as { userId: unknown }).userId))
      // The subject is never asked to approve access to their own account on the
      // admin route — the decide endpoint refuses them there.
      .filter((id) => id !== input.targetUserId);

  if (recipients.length === 0) return { attempted: 0, delivered: 0 };

  const requester = await User.findById(input.requesterId).select('username email').lean();
  const requesterName = (requester as { username?: string; email?: string } | null)?.username
    ?? (requester as { email?: string } | null)?.email
    ?? 'A platform operator';

  // Everything the reader needs to make a real decision: who, why, what they
  // would see, that it is read-only, for how long, and that it can be stopped.
  // A dialog without these is a "click yes" box, which manufactures the
  // appearance of consent while delivering none.
  const subject = input.mode === 'user'
    ? 'Request to view your account'
    : 'Request to view a member\'s account';
  const reasonLine = input.reason ? `Reason given: "${input.reason}"\n\n` : 'No reason was given.\n\n';
  const content =
    `${requesterName} is asking to view ${input.mode === 'user' ? 'your account' : 'a member\'s account'} `
    + 'in this organization.\n\n'
    + reasonLine
    + `If approved, they will see what that account sees, for ${describeDuration(IMPERSONATION_SESSION_TTL_MS)}. It is view-only: `
    + 'no changes can be made. You can end the session at any time. '
    + `The request expires in ${describeDuration(IMPERSONATION_REQUEST_TTL_MS)} if nobody responds.\n\n`
    + `Approve or deny it: ${ACCESS_REQUESTS_PATH}`;

  const outcomes = await Promise.all(
    recipients.map((recipientUserId) =>
      sendInAppNotificationConfirmed({ recipientOrgId: input.orgId, recipientUserId, subject, content }),
    ),
  );
  const delivered = outcomes.filter(Boolean).length;

  if (delivered === 0) {
    logger.warn('Impersonation challenge reached nobody', {
      orgId: input.orgId, mode: input.mode, attempted: recipients.length,
    });
  }
  return { attempted: recipients.length, delivered };
}
