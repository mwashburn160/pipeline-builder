// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createLogger, errorMessage, type NotificationMessage } from '@pipeline-builder/api-core';
import { isBatchedDigestMode } from './compliance-vocabulary.js';
import {
  getNotificationChannel,
  type ChannelTarget,
} from './notification-channels.js';
import { config } from '../config.js';
import type { Violation } from '../engine/rule-engine.js';
import {
  getNotificationPreference,
  recordNotificationLog,
  recordPendingDigest,
  type ComplianceNotificationPreference,
} from '../services/notification-service.js';

const logger = createLogger('compliance-notifier');

/** Per-channel delivery timeout. Tight on purpose — a slow webhook receiver
 *  shouldn't hold up the (fire-and-forget) notification. */
const DELIVERY_TIMEOUT_MS = config.notifyTimeoutMs;

/**
 * The two compliance notification kinds and everything that differs between
 * them — priority, copy, the payload event and the key the items ride under.
 * Keyed so the builder below has one shape and a third kind is one entry.
 */
const NOTIFICATION_KINDS = {
  block: {
    priority: 'high',
    event: 'compliance.block',
    itemsKey: 'violations',
    subject: (target: string, entityName: string) => `Compliance violation: ${target} "${entityName}" blocked`,
    lead: (target: string) => `A ${target} operation was blocked by compliance rules.`,
    itemsHeading: 'Violations',
  },
  warning: {
    priority: 'normal',
    event: 'compliance.warning',
    itemsKey: 'warnings',
    subject: (target: string, entityName: string) => `Compliance warnings: ${target} "${entityName}"`,
    lead: (target: string) => `A ${target} operation raised compliance warnings (not blocked).`,
    itemsHeading: 'Warnings',
  },
} as const satisfies Record<string, {
  priority: NotificationMessage['priority'];
  event: string;
  itemsKey: string;
  subject: (target: string, entityName: string) => string;
  lead: (target: string) => string;
  itemsHeading: string;
}>;

type NotificationKind = keyof typeof NOTIFICATION_KINDS;

/** Build the in-app/webhook/email notification for a compliance result. */
function buildNotification(
  kind: NotificationKind,
  orgId: string,
  target: string,
  entityName: string,
  violations: Violation[],
): NotificationMessage {
  const k = NOTIFICATION_KINDS[kind];
  const summary = violations
    .map((v) => `- ${v.ruleName}: ${v.message} (${v.severity})`)
    .join('\n');
  return {
    recipientOrgId: orgId,
    messageType: 'conversation',
    priority: k.priority,
    subject: k.subject(target, entityName),
    body: `${k.lead(target)}\n\n**Entity:** ${entityName}\n**${k.itemsHeading}:**\n${summary}`,
    payload: {
      event: k.event,
      orgId,
      target,
      entityName,
      [k.itemsKey]: violations.map((v) => ({ ruleId: v.ruleId, ruleName: v.ruleName, message: v.message, severity: v.severity })),
    },
  };
}

/** Deliver on one channel with a bounded timeout, then append to the audit log.
 *  Never throws. */
async function dispatch(
  orgId: string,
  channelName: 'in-app' | 'webhook' | 'email',
  target: ChannelTarget,
  notification: NotificationMessage,
): Promise<boolean> {
  const channel = getNotificationChannel(channelName);
  if (!channel) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS);
  let result;
  try {
    result = await channel.deliver(notification, target, controller.signal);
  } catch (err) {
    result = { ok: false, error: errorMessage(err) };
  } finally {
    clearTimeout(timer);
  }

  await recordNotificationLog({
    orgId,
    channel: channelName,
    status: result.ok ? 'sent' : 'failed',
    // The shared `NotificationMessage.payload` is `unknown` (platform forwards a
    // raw Alertmanager body through the same field); compliance always builds an
    // object, and the log column is jsonb — narrow rather than cast blindly.
    payload: (notification.payload && typeof notification.payload === 'object'
      ? notification.payload
      : {}) as Record<string, unknown>,
    webhookResponseCode: result.code,
    webhookError: result.error,
  });
  return result.ok;
}

/** Fan a notification out to every channel the org has enabled: in-app always,
 *  webhook when a URL is configured, email when opted in. Sends now — used both
 *  for immediate delivery and by the digest scheduler when flushing. */
export async function dispatchImmediate(
  orgId: string,
  preference: ComplianceNotificationPreference | null,
  notification: NotificationMessage,
): Promise<boolean> {
  // Returns whether EVERY enabled channel delivered. The digest scheduler marks a
  // batch `sent` only when this is true: a PARTIAL success (e.g. in-app ok but a
  // flaky email path fails) leaves the digest pending so the failed channel's
  // content isn't permanently lost — earlier this returned "any channel", so one
  // success flipped the batch to `sent` and dropped the rest. Trade-off: a retry
  // re-delivers an already-succeeded channel (a duplicate digest message), which
  // is acceptable versus silently losing a channel. Each `dispatch` is awaited
  // BEFORE the `&&` so every enabled channel is always attempted (no short-circuit
  // skips a delivery). in-app is the always-on primary.
  let allDelivered = await dispatch(orgId, 'in-app', {}, notification);

  if (preference?.webhookUrl) {
    allDelivered = (await dispatch(orgId, 'webhook', { value: preference.webhookUrl, secret: preference.webhookSecret ?? undefined }, notification)) && allDelivered;
  }

  if (preference?.emailEnabled) {
    allDelivered = (await dispatch(orgId, 'email', { targetUsers: preference.targetUsers ?? null }, notification)) && allDelivered;
  }
  return allDelivered;
}

/** Route a notification: park it for the digest scheduler when the org runs a
 *  daily/weekly digest, otherwise deliver immediately. */
async function deliverToEnabledChannels(
  orgId: string,
  preference: ComplianceNotificationPreference | null,
  notification: NotificationMessage,
): Promise<void> {
  if (isBatchedDigestMode(preference?.digestMode)) {
    await recordPendingDigest(orgId, notification);
    return;
  }
  await dispatchImmediate(orgId, preference, notification);
}

/**
 * Shared block/warning path: drop suppressed items, read the org preference,
 * apply the per-kind severity gate, then fan out (or park for digest). Fire-and-
 * forget: errors are logged, never thrown.
 */
async function notify(
  kind: NotificationKind,
  orgId: string,
  target: string,
  entityName: string,
  items: Violation[],
  shouldNotify: (preference: ComplianceNotificationPreference | null) => boolean,
): Promise<void> {
  try {
    const notifiable = items.filter((v) => !v.suppressNotification);
    if (notifiable.length === 0) return;

    const preference = await getNotificationPreference(orgId);
    if (!shouldNotify(preference)) return;

    await deliverToEnabledChannels(orgId, preference, buildNotification(kind, orgId, target, entityName, notifiable));
  } catch (err) {
    logger.warn(`Failed to send compliance ${kind} notification`, { orgId, target, entityName, error: errorMessage(err) });
  }
}

/**
 * Notify an org that a compliance BLOCK occurred. Honours `notifyOnBlock`
 * (absent preference row → column default of on), delivers to every enabled
 * channel, and logs each attempt.
 */
export async function notifyComplianceBlock(
  orgId: string,
  target: string,
  entityName: string,
  violations: Violation[],
): Promise<void> {
  // Blocks notify by default — only an explicit notifyOnBlock=false opts out.
  return notify('block', orgId, target, entityName, violations, (p) => !p || p.notifyOnBlock);
}

/**
 * Notify an org about non-blocking compliance WARNINGS. Opt-in: only delivered
 * when the org's preference has `notifyOnWarning` set (absent row → off, so
 * default behaviour is unchanged).
 */
export async function notifyComplianceWarnings(
  orgId: string,
  target: string,
  entityName: string,
  warnings: Violation[],
): Promise<void> {
  // Warnings are opt-in — only delivered when notifyOnWarning is explicitly on.
  return notify('warning', orgId, target, entityName, warnings, (p) => !!p?.notifyOnWarning);
}
