// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin-ecosystem notification contract (docs/plugin-publishing.md),
 * shared by the sender (the plugin service's enqueue API and digest
 * dispatcher) and the relay (platform `POST /internal/notify-email`).
 *
 * Recipients travel as RULES, never as lists: platform resolves each
 * {@link EcosystemRecipientSpec} against its user/Role directory AT SEND TIME,
 * so a digest that flushes tomorrow reaches tomorrow's moderators, the plugin
 * service never handles an email address or a membership list, and a publisher
 * can never learn who installed their plugin (the relay mails each recipient
 * individually — no shared To: line).
 */

import type { Permission } from './permissions.js';

/** A delivery channel. In-app is the source of truth; email is the courtesy copy. */
export type EcosystemNotificationChannel = 'in_app' | 'email';

/**
 * Per-user EMAIL opt-out keys (in-app is never optional), each mapped to the
 * field it is stored under in the user's per-org `notifications.ecosystem`
 * preferences (platform `UserPreferences`).
 */
export const ECOSYSTEM_EMAIL_PREFERENCE_FIELDS = {
  'ecosystem.reviews.email': 'reviewsEmail',
  'ecosystem.upgrades.email': 'upgradesEmail',
  'ecosystem.installs.email': 'installsEmail',
  'ecosystem.moderationDigest.email': 'moderationDigestEmail',
} as const;

/** A per-user EMAIL opt-out key. */
export type EcosystemEmailPreference = keyof typeof ECOSYSTEM_EMAIL_PREFERENCE_FIELDS;

/** Stored field names of the ecosystem email preferences (all default `true`). */
export type EcosystemEmailPreferenceField = (typeof ECOSYSTEM_EMAIL_PREFERENCE_FIELDS)[EcosystemEmailPreference];

/** Every stored ecosystem email-preference field. */
export const ECOSYSTEM_EMAIL_PREFERENCE_FIELD_NAMES: readonly EcosystemEmailPreferenceField[] =
  Object.values(ECOSYSTEM_EMAIL_PREFERENCE_FIELDS);

/** How often a batched email is flushed, with the digest subject's label. */
const DIGEST_CADENCE_LABEL = { hourly: 'Hourly', daily: 'Daily', weekly: 'Weekly' } as const;
export type EcosystemDigestCadence = keyof typeof DIGEST_CADENCE_LABEL;

/** One event's delivery rules. */
export interface EcosystemEventSpec {
  /** One-line description (docs, logs). */
  description: string;
  /** Channels the event is delivered on. */
  channels: readonly EcosystemNotificationChannel[];
  /**
   * Email opt-out key, or `null` when the email is TRANSACTIONAL / security
   * (N1, N3–N5, N7–N10, N18–N23, N25, N28–N34, N36–N41 can't be turned off).
   */
  preference: EcosystemEmailPreference | null;
  /** When the email is batched rather than immediate, its cadence. */
  digest?: EcosystemDigestCadence;
  /** Allowed to address a raw email: the anonymous SUBMITTER (the
   *  transactional submission notices) and an org's VERIFIED external
   *  security address (the plugin security notices N30–N33, N36–N39, N41). */
  allowsAddress?: boolean;
}

/** The notification event table, as data (keyed by event number). */
const EVENTS = {
  N1: { description: 'Anonymous submission received (magic link)', channels: ['email'], preference: null, allowsAddress: true },
  N2: { description: 'Submission verified, entered the moderation queue', channels: ['in_app', 'email'], preference: 'ecosystem.moderationDigest.email', digest: 'daily' },
  N3: { description: 'Submission failed automated gates', channels: ['email'], preference: null, allowsAddress: true },
  N4: { description: 'Submission approved or rejected', channels: ['email'], preference: null, allowsAddress: true },
  N5: { description: 'Submission claimed by an account', channels: ['in_app', 'email'], preference: null },
  N6: { description: 'Verified-publisher application submitted', channels: ['in_app', 'email'], preference: 'ecosystem.moderationDigest.email', digest: 'daily' },
  N7: { description: 'Verified application approved or rejected', channels: ['in_app', 'email'], preference: null },
  N8: { description: 'Moderation action on a listing (suspend, yank, takedown)', channels: ['in_app', 'email'], preference: null },
  N9: { description: 'Ownership transfer requested', channels: ['in_app', 'email'], preference: null },
  N10: { description: 'Ownership transfer accepted, declined, approved or rejected', channels: ['in_app', 'email'], preference: null },
  N11: { description: 'Install requested (policy requires approval)', channels: ['in_app', 'email'], preference: 'ecosystem.installs.email' },
  N12: { description: 'Install approved or denied', channels: ['in_app', 'email'], preference: 'ecosystem.installs.email' },
  N13: { description: 'New version available within an install\'s policy', channels: ['in_app', 'email'], preference: 'ecosystem.upgrades.email', digest: 'weekly' },
  N14: { description: 'Listing deprecated or unmaintained', channels: ['in_app', 'email'], preference: 'ecosystem.upgrades.email' },
  N15: { description: 'New or edited review on a listing', channels: ['in_app', 'email'], preference: 'ecosystem.reviews.email', digest: 'hourly' },
  N16: { description: 'Publisher replied to your review', channels: ['in_app', 'email'], preference: 'ecosystem.reviews.email' },
  N17: { description: 'Review held (reports, burst, filter)', channels: ['in_app', 'email'], preference: 'ecosystem.moderationDigest.email', digest: 'daily' },
  N18: { description: 'Your review was removed', channels: ['in_app', 'email'], preference: null },
  N19: { description: 'Review flagged as a security issue', channels: ['in_app', 'email'], preference: null },
  N20: { description: 'Advisory draft auto-created (CVE rescan)', channels: ['in_app', 'email'], preference: null },
  N21: { description: 'Advisory published or withdrawn', channels: ['in_app', 'email'], preference: null },
  N22: { description: 'Moderation SLA breach', channels: ['email'], preference: null },
  N23: { description: 'Added to or removed from the Ecosystem Manager role', channels: ['in_app', 'email'], preference: null },
  N24: { description: 'Publish request submitted', channels: ['in_app', 'email'], preference: 'ecosystem.moderationDigest.email', digest: 'daily' },
  N25: { description: 'Publish request approved or rejected', channels: ['in_app', 'email'], preference: null },
  N26: { description: 'Listing or version paused by its publisher', channels: ['in_app'], preference: 'ecosystem.upgrades.email' },
  N27: { description: 'Installed listing auto-updated within its range', channels: ['in_app', 'email'], preference: 'ecosystem.upgrades.email', digest: 'weekly' },
  N28: { description: 'A request needs a second approval', channels: ['in_app', 'email'], preference: null },
  N29: { description: 'Plan change affects publishing', channels: ['in_app', 'email'], preference: null },
  // Per-org plugin security notices (docs/plugin-publishing.md "Scan gates").
  // Recipients follow the org's plugin security notification settings; the org's
  // webhook (if any) is sent by the plugin service itself. N31's email honors
  // the org's digest setting (the sender batches it), N30 is always immediate.
  N30: { description: 'Plugin version blocked (unscanned or fixable Critical)', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N31: { description: 'Rescan found new Critical/High in a plugin version', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  // Pipeline-owner notices: a lookup / runtime check REFUSED a pipeline's plugin
  // version (deduplicated per pipeline + version per day), and a time-boxed risk
  // acceptance of a pipeline's findings LAPSED (the findings are live again).
  // Routed to the org's pipeline writers under the same security settings.
  N32: { description: 'Pipeline blocked by a plugin vulnerability policy', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N33: { description: 'Pipeline vulnerability risk acceptance lapsed', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  // Managed toolchain hygiene: an
  // org's toolchain default (to its `toolchain:manage` holders) or a pipeline's
  // pinned release (to the org's pipeline writers) was yanked or deprecated,
  // picked up a KEV or fixable Critical finding, or fell more than three
  // releases behind the platform default. Transactional: it says the org's
  // pipelines are building on something it should move off.
  N34: { description: 'Managed toolchain: a release you use was yanked, deprecated, found vulnerable or fell behind; the platform default moved; your org joined a canary; or a pipeline needs a re-deploy to recover', channels: ['in_app', 'email'], preference: null },
  // Superseded system plugin versions: the retention pass deprecated (notice
  // period started) or yanked old versions of Official plugins the org can
  // reach. ONE notice per org per pass, listing every affected version and the
  // version to move to — never one per version. The upgrade/deprecation opt-out
  // covers it, like N14 which it replaces for retention-driven changes.
  N35: { description: 'Superseded plugin versions are being retired (deprecated, then yanked)', channels: ['in_app', 'email'], preference: 'ecosystem.upgrades.email' },
  // Nightly plugin CVE remediation. N36–N39 follow the org's plugin security
  // notification settings (recipients, verified external address, digest —
  // the sender batches by digestMode like N31); N40 goes to a third-party
  // listing's publisher managers and, as a separate leg, its installers.
  N36: { description: 'A fixed plugin version was published by remediation (or is awaiting approval)', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N37: { description: 'A remediation rollout to pipelines finished or paused', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N38: { description: 'A pipeline was rolled back from a remediation fix version', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N39: { description: 'Remediation request: findings the platform could not fix, for the plugin owner', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
  N40: { description: 'Fix request sent to a listing\'s publisher (and its installers told)', channels: ['in_app', 'email'], preference: null },
  // Automatic plugin version tidying: ONE digest per org at most weekly,
  // listing only versions newly gone stale (their dates and a Keep link each),
  // to the org's plugin security recipients (verified external address
  // included). Nothing is sent to an org with nothing newly stale.
  N41: { description: 'Unused plugin versions went stale (automatic tidying warning, with a Keep link per version)', channels: ['in_app', 'email'], preference: null, allowsAddress: true },
} satisfies Record<string, EcosystemEventSpec>;

/** A notification event number. */
export type EcosystemNotificationEventId = keyof typeof EVENTS;

/** The notification event table, as data. */
export const ECOSYSTEM_NOTIFICATION_EVENTS: Readonly<Record<EcosystemNotificationEventId, EcosystemEventSpec>> = EVENTS;

/** `N1..N<last>` for the relay's 400, derived from the table so it never goes stale. */
const EVENT_RANGE_LABEL = (() => {
  const ids = Object.keys(EVENTS);
  return `${ids[0]}..${ids[ids.length - 1]}`;
})();

/** Whether `value` is a notification event number. */
export function isEcosystemNotificationEvent(value: unknown): value is EcosystemNotificationEventId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ECOSYSTEM_NOTIFICATION_EVENTS, value);
}

/** Org-local permissions an {@link EcosystemRecipientSpec} `org_permission` rule may name. */
const ORG_RECIPIENT_PERMISSIONS = ['publishers:manage', 'plugin_installs:manage', 'plugins:write', 'pipelines:write', 'toolchain:manage'] as const satisfies readonly Permission[];
export type EcosystemOrgRecipientPermission = (typeof ORG_RECIPIENT_PERMISSIONS)[number];
/** System-org permissions a `moderators` rule may name. */
const MODERATOR_PERMISSIONS = ['plugins:moderate', 'publishers:verify'] as const satisfies readonly Permission[];
export type EcosystemModeratorPermission = (typeof MODERATOR_PERMISSIONS)[number];

/**
 * A recipient RULE, resolved by platform at send time:
 *
 *  - `user` — one user (Requester, Review author, the affected user of N23).
 *    `orgId` picks the inbox; defaults to the user's last active org.
 *  - `org_permission` — active members of `orgId` holding `permission`
 *    (Publisher managers = `publishers:manage`, Org approvers =
 *    `plugin_installs:manage`, plugin writers = `plugins:write`, toolchain
 *    managers = `toolchain:manage`). With
 *    `inheritFromRoot`, a team with no holders falls back to its root org's
 *    holders; with none anywhere, the org's owners.
 *  - `org_members` — the named users, but only those who are ACTIVE members of
 *    `orgId` at send time (an org's chosen security recipients: a stale id, or
 *    someone who left, receives nothing).
 *  - `moderators` — the system org's holders of `permission` (the Ecosystem
 *    Manager role), minus anyone with a conflict of interest (members of
 *    `excludeMembersOfOrgId`, or the listed users); superadmins when empty.
 *  - `superadmins` — every platform superadmin.
 *  - `address` — a raw address; only the anonymous SUBMITTER notices (N1, N3,
 *    N4), whose recipient has no account, and an org's VERIFIED external
 *    security address on the plugin security notices (N30–N33).
 */
export type EcosystemRecipientSpec =
  | { kind: 'user'; userId: string; orgId?: string }
  | { kind: 'org_permission'; orgId: string; permission: EcosystemOrgRecipientPermission; inheritFromRoot?: boolean }
  | { kind: 'org_members'; orgId: string; userIds: string[] }
  | { kind: 'moderators'; permission: EcosystemModeratorPermission; excludeMembersOfOrgId?: string; excludeUserIds?: string[] }
  | { kind: 'superadmins' }
  | { kind: 'address'; email: string };

/** The body of an ecosystem send through platform's notify relay. */
export interface EcosystemNotifyRequest {
  event: EcosystemNotificationEventId;
  recipients: EcosystemRecipientSpec[];
  subject: string;
  /** Plain-text body (email body and in-app content). */
  text: string;
  /** Subset of the event's channels to deliver on (default: all of them). The
   *  digest dispatcher sends `['email']` because in-app went out at enqueue. */
  channels?: EcosystemNotificationChannel[];
  /** Deliver the email even to users who opted out — for an event whose
   *  normally-optional email is mandatory in this instance (N24 yank, advisory
   *  and security-fix requests). */
  mandatory?: boolean;
}

/** Hard caps, matching the message service's own limits. */
export const ECOSYSTEM_NOTIFY_SUBJECT_MAX = 500;
export const ECOSYSTEM_NOTIFY_TEXT_MAX = 10000;
/** Most recipient rules one relay request may carry; a fan-out sends in chunks of this size. */
export const MAX_RECIPIENT_RULES = 50;

/** At most this many users in one `org_members` rule. */
export const ECOSYSTEM_ORG_MEMBERS_MAX = 100;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function nonEmptyString(v: unknown, max = 255): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

function parseRecipient(raw: unknown, spec: EcosystemEventSpec): EcosystemRecipientSpec | string {
  if (!raw || typeof raw !== 'object') return 'each recipient must be an object';
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case 'user':
      if (!nonEmptyString(r.userId)) return 'user recipient needs userId';
      if (r.orgId !== undefined && !nonEmptyString(r.orgId)) return 'user recipient orgId must be a string';
      return { kind: 'user', userId: r.userId, ...(r.orgId ? { orgId: r.orgId as string } : {}) };
    case 'org_permission':
      if (!nonEmptyString(r.orgId)) return 'org_permission recipient needs orgId';
      if (typeof r.permission !== 'string' || !(ORG_RECIPIENT_PERMISSIONS as readonly string[]).includes(r.permission)) return 'org_permission recipient names an unsupported permission';
      return {
        kind: 'org_permission',
        orgId: r.orgId,
        permission: r.permission as EcosystemOrgRecipientPermission,
        ...(r.inheritFromRoot === true ? { inheritFromRoot: true } : {}),
      };
    case 'org_members': {
      if (!nonEmptyString(r.orgId)) return 'org_members recipient needs orgId';
      const users = r.userIds;
      if (!Array.isArray(users) || users.length === 0 || !users.every((u) => nonEmptyString(u))) return 'org_members recipient needs a non-empty userIds array';
      if (users.length > ECOSYSTEM_ORG_MEMBERS_MAX) return `org_members recipient names at most ${ECOSYSTEM_ORG_MEMBERS_MAX} users`;
      return { kind: 'org_members', orgId: r.orgId, userIds: [...new Set(users as string[])] };
    }
    case 'moderators': {
      if (typeof r.permission !== 'string' || !(MODERATOR_PERMISSIONS as readonly string[]).includes(r.permission)) return 'moderators recipient names an unsupported permission';
      if (r.excludeMembersOfOrgId !== undefined && !nonEmptyString(r.excludeMembersOfOrgId)) return 'excludeMembersOfOrgId must be a string';
      const exclude = r.excludeUserIds;
      if (exclude !== undefined && (!Array.isArray(exclude) || !exclude.every((u) => nonEmptyString(u)))) return 'excludeUserIds must be an array of ids';
      return {
        kind: 'moderators',
        permission: r.permission as EcosystemModeratorPermission,
        ...(r.excludeMembersOfOrgId ? { excludeMembersOfOrgId: r.excludeMembersOfOrgId as string } : {}),
        ...(exclude ? { excludeUserIds: exclude as string[] } : {}),
      };
    }
    case 'superadmins':
      return { kind: 'superadmins' };
    case 'address':
      if (!spec.allowsAddress) return 'address recipients are only allowed for anonymous-submission and plugin security notices';
      if (!nonEmptyString(r.email, 320) || !EMAIL_SHAPE.test(r.email)) return 'address recipient needs a valid email';
      return { kind: 'address', email: r.email.trim().toLowerCase() };
    default:
      return 'unknown recipient kind';
  }
}

/**
 * Validate an {@link EcosystemNotifyRequest}. Returns the normalized request,
 * or an error string (the relay's 400). Pure, so both the sender (fail at
 * enqueue, not at 09:00 tomorrow) and the relay use the same rules.
 */
export function parseEcosystemNotifyRequest(body: unknown): EcosystemNotifyRequest | string {
  if (!body || typeof body !== 'object') return 'body must be an object';
  const b = body as Record<string, unknown>;
  if (!isEcosystemNotificationEvent(b.event)) return `event must be one of ${EVENT_RANGE_LABEL}`;
  const spec = ECOSYSTEM_NOTIFICATION_EVENTS[b.event];
  if (!nonEmptyString(b.subject, ECOSYSTEM_NOTIFY_SUBJECT_MAX)) return `subject is required (max ${ECOSYSTEM_NOTIFY_SUBJECT_MAX})`;
  if (!nonEmptyString(b.text, ECOSYSTEM_NOTIFY_TEXT_MAX)) return `text is required (max ${ECOSYSTEM_NOTIFY_TEXT_MAX})`;
  if (!Array.isArray(b.recipients) || b.recipients.length === 0) return 'recipients must be a non-empty array';
  if (b.recipients.length > MAX_RECIPIENT_RULES) return `at most ${MAX_RECIPIENT_RULES} recipient rules`;
  const recipients: EcosystemRecipientSpec[] = [];
  for (const raw of b.recipients) {
    const parsed = parseRecipient(raw, spec);
    if (typeof parsed === 'string') return parsed;
    recipients.push(parsed);
  }
  let channels: EcosystemNotificationChannel[] | undefined;
  if (b.channels !== undefined) {
    if (!Array.isArray(b.channels) || b.channels.length === 0) return 'channels must be a non-empty array';
    const bad = b.channels.filter((c) => !spec.channels.includes(c as EcosystemNotificationChannel));
    if (bad.length > 0) return `event ${b.event} is not delivered on: ${bad.join(', ')}`;
    channels = [...new Set(b.channels as EcosystemNotificationChannel[])];
  }
  if (b.mandatory !== undefined && typeof b.mandatory !== 'boolean') return 'mandatory must be a boolean';
  return {
    event: b.event,
    recipients,
    subject: b.subject.trim(),
    text: b.text.trim(),
    ...(channels ? { channels } : {}),
    ...(b.mandatory === true ? { mandatory: true } : {}),
  };
}

/** The UTC hour digests flush at ("daily digest email (09:00 UTC)"). */
export const ECOSYSTEM_DIGEST_HOUR_UTC = 9;

/**
 * The next flush time for a digest cadence, strictly after `now`:
 * `hourly` → the next top of the hour; `daily` → the next 09:00 UTC;
 * `weekly` → the next Monday 09:00 UTC.
 */
export function nextEcosystemDigestTime(cadence: EcosystemDigestCadence, now: Date = new Date()): Date {
  const t = new Date(now.getTime());
  if (cadence === 'hourly') {
    t.setUTCMinutes(0, 0, 0);
    t.setUTCHours(t.getUTCHours() + 1);
    return t;
  }
  t.setUTCHours(ECOSYSTEM_DIGEST_HOUR_UTC, 0, 0, 0);
  if (t.getTime() <= now.getTime()) t.setUTCDate(t.getUTCDate() + 1);
  if (cadence === 'weekly') {
    // getUTCDay: 0 = Sunday … 1 = Monday.
    while (t.getUTCDay() !== 1) t.setUTCDate(t.getUTCDate() + 1);
  }
  return t;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** A rendered notice. */
export interface EcosystemNotificationContent {
  subject: string;
  text: string;
}

/**
 * N23 — someone was added to or removed from the system org's Ecosystem
 * Manager role. Sent to every superadmin and to the affected user;
 * transactional (no opt-out).
 */
export function renderEcosystemManagerChange(input: {
  /** The affected user's display name or email. */
  user: string;
  added: boolean;
  /** Who made the change (superadmins only can), when known. */
  actor?: string;
  /**
   * The Role actually granted. This notice fires for ANY Role carrying a
   * system-org-only permission — `ecosystemRoleName` returns whichever one it
   * is — so hard-coding "Ecosystem Manager" announced staffing **Console
   * Administrator** (a read/write shell over every tenant's rows) or **Support
   * Lead** (`impersonation:open`) as a plugin-moderation grant. The audit row
   * had the name all along; the message operators actually read did not.
   */
  role?: string;
}): EcosystemNotificationContent {
  const verb = input.added ? 'added to' : 'removed from';
  const by = input.actor ? ` by ${input.actor}` : '';
  const role = input.role ?? 'Ecosystem Manager';
  // The body describes what the ROLE does, so it can only speak for the one it
  // was written about. For any other, say what happened and leave the
  // capabilities to the Role itself rather than describing the wrong ones.
  const ecosystem = role === 'Ecosystem Manager';
  return {
    subject: `${input.user} was ${verb} the ${role} role`,
    text: input.added
      ? `${input.user} was ${verb} the ${role} role${by}.`
        + (ecosystem
          ? ' Ecosystem Managers decide publish requests, moderate submissions and reviews, verify publishers'
            + ' and publish advisories for the whole plugin ecosystem.'
          : ' It carries system-org-only permissions.')
        + ' The role works only from the system organization and requires a two-factor sign-in.'
      : `${input.user} was ${verb} the ${role} role${by}`
        + (ecosystem ? ' and can no longer manage or approve anything in the plugin ecosystem.' : '.'),
  };
}

/**
 * Coalesce several queued notices into one digest email: a count-bearing
 * subject and one line per item (each item's subject), oldest first.
 */
export function renderEcosystemDigest(
  event: EcosystemNotificationEventId,
  items: readonly EcosystemNotificationContent[],
): EcosystemNotificationContent {
  if (items.length === 1) return items[0]!;
  const spec = ECOSYSTEM_NOTIFICATION_EVENTS[event];
  const cadence = DIGEST_CADENCE_LABEL[spec.digest ?? 'daily'];
  return {
    subject: `${cadence} digest: ${items.length} × ${spec.description}`.slice(0, ECOSYSTEM_NOTIFY_SUBJECT_MAX),
    text: items.map((i) => `• ${i.subject}`).join('\n').slice(0, ECOSYSTEM_NOTIFY_TEXT_MAX),
  };
}
