// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * "Your plan couldn't be set up" notice.
 *
 * When billing refuses the plan chosen at signup for a reason no retry can
 * change (services/billing-provision.ts), the org keeps working on the free
 * developer tier — and without this, nobody would know: the customer picked a
 * paid plan and simply doesn't have it. So the org's owners and admins are told,
 * in-app and by email, and Usage & billing shows them a "choose a plan" prompt
 * (Organization.billingSetupRefusedAt) until a subscription exists.
 *
 * Sent once per refusal: a refusal clears the pending marker, so it is never
 * retried and never re-notified. Fire-and-forget: a notification failure never
 * changes the provisioning outcome.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { ADMIN_ORG_ROLES } from '@pipeline-builder/api-core/wire-vocabulary';
import { toOrgId } from './org-id.js';
import { Organization, User, UserOrganization } from '../models/index.js';

const logger = createLogger('billing-setup-notice');

/**
 * Tell an org's owners/admins that the plan chosen at signup was not set up.
 * Never throws; returns whether a notice was sent (false when the org has no
 * active admin, or delivery failed).
 */
export async function notifyBillingSetupRefused(orgId: string, { planId, reason }: { planId: string; reason: string }): Promise<boolean> {
  try {
    const [org, admins] = await Promise.all([
      Organization.findById(toOrgId(orgId)).select('name').lean(),
      UserOrganization.find({ organizationId: toOrgId(orgId), isActive: true, role: { $in: [...ADMIN_ORG_ROLES] } })
        .select('userId').lean(),
    ]);
    if (!org || admins.length === 0) return false;
    const orgName = (org as { name: string }).name;

    const subject = `Your plan couldn't be set up for ${orgName}`;
    const content = `${orgName} signed up for the ${planId} plan, but billing could not set it up (${reason}). `
      + `${orgName} is on the free developer tier until a plan is chosen.\n\n`
      + 'Open Usage & billing and choose a plan to subscribe.';

    const users = await User.find({ _id: { $in: admins.map((a) => a.userId) } }).select('email').lean();
    const emails = users.map((u) => (u as { email: string }).email).filter(Boolean);

    const { emailService } = await import('../utils/email.js');
    const { sendInAppNotification } = await import('./in-app-notify.js');
    await Promise.all([
      emails.length > 0 ? emailService.send({ to: emails, subject, text: content }) : Promise.resolve(true),
      // Targeted per admin, not org-wide: only someone who can choose a plan needs it.
      ...admins.map((a) => sendInAppNotification({
        recipientOrgId: orgId,
        recipientUserId: String((a as { userId: unknown }).userId),
        subject,
        content,
      })),
    ]);
    logger.info('Notified admins that the signup plan could not be set up', { orgId, planId, reason, admins: admins.length });
    return true;
  } catch (err) {
    logger.warn('Billing-setup-refused notification failed (best-effort)', { orgId, planId, error: errorMessage(err) });
    return false;
  }
}
