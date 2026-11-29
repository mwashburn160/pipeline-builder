// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import crypto from 'crypto';
import { promises as dns } from 'dns';
import { createLogger, SYSTEM_ACTOR_ID, SYSTEM_ORG_ID, TIER_FEATURES, type PlanTier } from '@pipeline-builder/api-core';
import { ADMIN_ORG_ROLES } from '@pipeline-builder/api-core/wire-vocabulary';
import { Types, isValidObjectId, type ClientSession, type QueryFilter } from 'mongoose';
import { DOMAIN_TAKEN, DOMAIN_NOT_FOUND, DOMAIN_NOT_VERIFIED, DOMAIN_VERIFY_FAILED, DOMAIN_NOT_ENTITLED, DOMAIN_LIMIT, DOMAIN_PUBLIC, DOMAIN_SHARE_NOT_ROOT, DOMAIN_SHARE_UNVERIFIED, JOIN_NOT_ELIGIBLE, JOIN_SEAT_LIMIT, JOIN_REQUEST_NOT_FOUND, JOIN_REQUESTER_GONE, JOIN_ALREADY_DECIDED } from './org-domain-errors.js';
import { ensureBaselineRole } from './roles-service.js';
import type { DomainJoinMode } from '../constants/vocabulary.js';
import { resolveOrgLineage } from '../helpers/org-hierarchy.js';
import { toOrgId } from '../helpers/org-id.js';
import { withSeatGuard } from '../helpers/seats.js';
import { emailDomain } from '../helpers/sso-enforcement.js';
import { OrgDomain, JoinRequest, Organization, RoleAssignment, UserOrganization, User, type JoinRequestData, type OrgDomainDocument } from '../models/index.js';
import { withMongoTransaction } from '../utils/mongo-tx.js';
import { escapeRegex } from '../utils/regex.js';

const logger = createLogger('org-domain-service');

/** Internal control-flow only (auto-join hit an admin-revoked membership → the
 *  caller downgrades to a request). Never mapped to an HTTP status. */
const JOIN_MEMBERSHIP_REVOKED = 'JOIN_MEMBERSHIP_REVOKED';

/** Max domains an org may register (abuse / squatting bound). */
const MAX_DOMAINS_PER_ORG = 20;

/** A pending join request nobody acts on for this long is removed (the person may ask again). */
export const JOIN_REQUEST_PENDING_TTL_MS = 30 * 86_400_000;
/** Bound on the ownership DNS lookup so a slow/hostile resolver can't hang the request. */
const DNS_TIMEOUT_MS = 4000;
/** Well-known consumer/freemail domains that must never be usable for domain-join
 *  (a shared mailbox provider isn't an "org"). Defense-in-depth beyond DNS proof. */
const FREEMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me',
  'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'pm.me',
]);

/** DNS TXT record the admin publishes to prove domain ownership. Exported so the
 *  controller's admin-facing "publish this record" instructions can't drift from
 *  what verification actually checks. */
export const VERIFY_RECORD_HOST = (domain: string) => `_pipeline-builder-verify.${domain}`;
export const VERIFY_RECORD_VALUE = (token: string) => `pb-verify=${token}`;

/** Entitled to offer domain-based join wherever `sso` is a TIER feature, which
 *  is what this is meant to mirror. Derived from `TIER_FEATURES` rather than a
 *  copied tier list: the hardcoded `['team','enterprise','unlimited']` here was
 *  byte-identical to that list at the time and so silently excluded `business`
 *  when that tier was added — a paying Business account could not register the
 *  domain its own SSO requires. Pooled at the account root like every other
 *  entitlement. */
async function isDomainJoinEntitled(orgId: string): Promise<boolean> {
  const { rootOrgId } = await resolveOrgLineage(orgId);
  const root = await Organization.findById(toOrgId(rootOrgId)).select('tier deletedAt').lean();
  if (!root || (root as { deletedAt?: Date | null }).deletedAt) return false;
  const tier = (root as { tier: PlanTier }).tier;
  return (TIER_FEATURES[tier] ?? []).includes('sso');
}

export interface DiscoverableOrg {
  orgId: string;
  orgName: string;
  autoJoin: DomainJoinMode;
}

/**
 * A discoverable org annotated with where THIS user already stands with it.
 *
 * Without these two fields the join flow is write-only: a user who filed a
 * request (`status: 'requested'`) had nowhere to see what became of it, and a
 * user whose request was approved was still offered a "Request access" button
 * for an org they had already joined. `requestStatus` is absent when the user
 * has never asked.
 */
export interface DiscoverableOrgForUser extends DiscoverableOrg {
  /** The caller's outstanding/decided request against this org, if any. An
   *  'approved' request is only visible here until the membership lands — after
   *  that `isMember` is what matters. */
  requestStatus?: 'pending' | 'approved' | 'denied';
  /** The caller is already an active member (so nothing is left to do). */
  isMember?: boolean;
}

class OrgDomainService {
  /** Whether the org's account tier may use domain-based join. Exposed so the
   *  controller can 403 the admin write paths before doing work. */
  isEntitled(orgId: string): Promise<boolean> {
    return isDomainJoinEntitled(orgId);
  }

  /**
   * Register a domain for an org (unverified) + mint a DNS verification token.
   * Gated on entitlement (so non-paying tiers can't squat), a per-org cap, and a
   * freemail denylist. Uniqueness is enforced only among VERIFIED domains: many
   * orgs may hold an unverified claim, but a domain another org has already
   * VERIFIED is a hard conflict (`DOMAIN_TAKEN`).
   */
  async addDomain(orgId: string, rawDomain: string, userId: string): Promise<OrgDomainDocument> {
    const domain = rawDomain.trim().toLowerCase();
    if (FREEMAIL_DOMAINS.has(domain)) throw new Error(DOMAIN_PUBLIC);
    // Entitlement at registration time (not just at setDomainMode) so a free-tier
    // account can't register domains purely to block other tenants.
    if (!(await isDomainJoinEntitled(orgId))) throw new Error(DOMAIN_NOT_ENTITLED);

    // Same-org idempotency.
    const mine = await OrgDomain.findOne({ organizationId: orgId, domain });
    if (mine) return mine;

    // Another org has already VERIFIED (proven ownership of) this domain.
    const verifiedElsewhere = await OrgDomain.findOne({ domain, verified: true });
    if (verifiedElsewhere) throw new Error(DOMAIN_TAKEN);

    const count = await OrgDomain.countDocuments({ organizationId: orgId });
    if (count >= MAX_DOMAINS_PER_ORG) throw new Error(DOMAIN_LIMIT);

    const verificationToken = crypto.randomBytes(16).toString('hex');
    try {
      return await OrgDomain.create({ organizationId: orgId, domain, verificationToken, autoJoin: 'off', createdBy: userId });
    } catch (err) {
      // Concurrent add of the same (orgId, domain) races past the `mine` check and
      // hits the unique index — return the row the winner created (idempotent).
      if ((err as { code?: number }).code === 11000) {
        const existing = await OrgDomain.findOne({ organizationId: orgId, domain });
        if (existing) return existing;
      }
      throw err;
    }
  }

  listDomains(orgId: string): Promise<OrgDomainDocument[]> {
    return OrgDomain.find({ organizationId: orgId }).sort({ createdAt: -1 });
  }

  /**
   * Resolve the ownership TXT record for `domain` with a bounded timeout and
   * report whether it contains `pb-verify=<token>`. Returns `true` on match,
   * `false` when the lookup SUCCEEDS but the record is absent/changed, and
   * `null` on a DNS error (transient — the caller decides). Clears the race
   * timer so it can't accumulate across the sweep's many sequential checks.
   */
  private async checkDnsToken(domain: string, token: string): Promise<boolean | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const records = await Promise.race([
        dns.resolveTxt(VERIFY_RECORD_HOST(domain)),
        new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('DNS_TIMEOUT')), DNS_TIMEOUT_MS); }),
      ]);
      const want = VERIFY_RECORD_VALUE(token);
      return records.some((chunks) => chunks.join('').trim() === want);
    } catch (err) {
      logger.info('Domain TXT lookup failed', { domain, error: String(err) });
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Confirm domain ownership by resolving the DNS TXT record. On success marks
   *  the domain verified (retaining the token for the re-verify sweep). */
  async verifyDomain(orgId: string, domainId: string): Promise<OrgDomainDocument> {
    if (!isValidObjectId(domainId)) throw new Error(DOMAIN_NOT_FOUND);
    const doc = await OrgDomain.findOne({ _id: domainId, organizationId: orgId });
    if (!doc) throw new Error(DOMAIN_NOT_FOUND);
    if (doc.verified) return doc;

    // Re-check no other org has verified it since registration (race with a
    // concurrent verify) — the partial-unique index is the hard backstop.
    const verifiedElsewhere = await OrgDomain.findOne({ domain: doc.domain, verified: true, organizationId: { $ne: orgId } });
    if (verifiedElsewhere) throw new Error(DOMAIN_TAKEN);

    // Both a DNS error (null) and a genuine no-match (false) fail verification.
    if (!(await this.checkDnsToken(doc.domain, doc.verificationToken))) throw new Error(DOMAIN_VERIFY_FAILED);

    doc.verified = true;
    doc.verifiedAt = new Date();
    try {
      await doc.save();
    } catch (err) {
      // Lost a concurrent verify race for the same domain (partial-unique index) —
      // surface as a clean 409 rather than a raw 500.
      if ((err as { code?: number }).code === 11000) throw new Error(DOMAIN_TAKEN);
      throw err;
    }
    // Evict every other org's now-losing UNVERIFIED claim on this domain (first
    // to verify wins) so their dashboards don't imply a pending claim they can't win.
    await OrgDomain.deleteMany({ domain: doc.domain, verified: false, organizationId: { $ne: orgId } });
    return doc;
  }

  /**
   * Periodic sweep: re-check verified domains whose last verification is older
   * than `staleMs`. Only un-verifies on a DEFINITIVE failure — the TXT lookup
   * SUCCEEDS but the token record is gone/changed (owner removed it / domain
   * transferred). A DNS error (network/timeout) is treated as transient and
   * skipped, so a blip never disables a legitimate org's join. Un-verifying
   * disables discovery (findDiscoverable requires `verified:true`), forces
   * `off`, and frees the domain for re-registration. Returns counts for logging.
   */
  async reverifyStaleDomains(staleMs: number, limit = 200): Promise<{ checked: number; unverified: number }> {
    const cutoff = new Date(Date.now() - staleMs);
    const stale = await OrgDomain.find({
      verified: true,
      $or: [{ verifiedAt: { $lt: cutoff } }, { verifiedAt: { $exists: false } }],
    }).limit(limit);

    let unverified = 0;
    for (const doc of stale) {
      const ok = await this.checkDnsToken(doc.domain, doc.verificationToken);
      if (ok === null) continue; // transient DNS failure — leave for the next sweep
      if (ok) {
        doc.verifiedAt = new Date(); // reset the clock
        await doc.save();
        continue;
      }
      // Definitive failure — the proof record is gone. Disable + free the domain.
      const previousMode = doc.autoJoin;
      doc.verified = false;
      doc.autoJoin = 'off';
      // A lost proof also withdraws team sharing: a later re-verification must
      // not silently restore teams' authority over the domain.
      doc.sharedWithTeams = false;
      await doc.save();
      const cancelled = await this.cancelPendingRequestsForDomain(String(doc.organizationId), doc.domain);
      unverified++;
      logger.warn('Domain re-verification failed — un-verified', { orgId: String(doc.organizationId), domain: doc.domain });
      // Nobody in the org did this — the sweep did, on the DNS evidence. Without
      // a row the org's join silently stops working and its pending requesters
      // vanish, with nothing on its own trail to say why.
      // Lazily imported (chain + config graph), like the email service below.
      const { recordAuditEvent } = await import('../helpers/audit.js');
      recordAuditEvent({
        action: 'org.domain.unverified',
        actorId: SYSTEM_ACTOR_ID,
        orgId: SYSTEM_ORG_ID,
        affectedOrgId: String(doc.organizationId),
        targetType: 'org-domain',
        targetId: String(doc._id),
        outcome: 'success',
        details: { domain: doc.domain, previousMode, cancelledJoinRequestIds: cancelled, reason: 'dns-proof-missing' },
      });
    }
    return { checked: stale.length, unverified };
  }

  /** Set the discovery mode. Any non-`off` mode requires the domain to be
   *  verified AND the account to be entitled. */
  async setDomainMode(orgId: string, domainId: string, mode: DomainJoinMode): Promise<OrgDomainDocument> {
    if (!isValidObjectId(domainId)) throw new Error(DOMAIN_NOT_FOUND);
    const doc = await OrgDomain.findOne({ _id: domainId, organizationId: orgId });
    if (!doc) throw new Error(DOMAIN_NOT_FOUND);
    if (mode !== 'off') {
      if (!doc.verified) throw new Error(DOMAIN_NOT_VERIFIED);
      if (!(await isDomainJoinEntitled(orgId))) throw new Error(DOMAIN_NOT_ENTITLED);
    }
    doc.autoJoin = mode;
    await doc.save();
    // Turning discovery off strands any pending requests from this domain — deny them.
    if (mode === 'off') await this.cancelPendingRequestsForDomain(orgId, doc.domain);
    return doc;
  }

  /**
   * Share (or stop sharing) a ROOT org's verified domain with the account's
   * teams. While shared, a team may vouch for the domain on its identity-trust
   * paths (its own SSO/SAML sign-in, SCIM, direct add) — see `ownsVerifiedDomain`.
   * Refused on a team (only the root owns the account's domains) and, when
   * turning sharing ON, on an unverified domain. Turning it off always succeeds.
   */
  async setDomainSharing(orgId: string, domainId: string, shared: boolean): Promise<OrgDomainDocument> {
    if (!isValidObjectId(domainId)) throw new Error(DOMAIN_NOT_FOUND);
    const doc = await OrgDomain.findOne({ _id: domainId, organizationId: orgId });
    if (!doc) throw new Error(DOMAIN_NOT_FOUND);
    if (shared) {
      const org = await Organization.findById(toOrgId(orgId)).select('parentOrgId').lean();
      if ((org as { parentOrgId?: unknown } | null)?.parentOrgId) throw new Error(DOMAIN_SHARE_NOT_ROOT);
      if (!doc.verified) throw new Error(DOMAIN_SHARE_UNVERIFIED);
    }
    doc.sharedWithTeams = shared;
    await doc.save();
    return doc;
  }

  async deleteDomain(orgId: string, domainId: string): Promise<boolean> {
    if (!isValidObjectId(domainId)) throw new Error(DOMAIN_NOT_FOUND);
    const doc = await OrgDomain.findOne({ _id: domainId, organizationId: orgId });
    if (!doc) throw new Error(DOMAIN_NOT_FOUND);
    await OrgDomain.deleteOne({ _id: domainId, organizationId: orgId });
    // Deny any pending requests that came from this now-removed domain.
    await this.cancelPendingRequestsForDomain(orgId, doc.domain);
    return true;
  }

  /** Email an org's active owners/admins that a domain-join request arrived.
   *  Fire-and-forget: never throws, never blocks the join. emailService is
   *  lazy-imported so its config/nodemailer deps stay out of the static graph. */
  async notifyAdminsOfRequest(orgId: string, requesterEmail: string): Promise<void> {
    try {
      const [org, admins] = await Promise.all([
        Organization.findById(toOrgId(orgId)).select('name').lean(),
        UserOrganization.find({ organizationId: orgId, isActive: true, role: { $in: [...ADMIN_ORG_ROLES] } }).select('userId').lean(),
      ]);
      if (!org || admins.length === 0) return;
      const users = await User.find({ _id: { $in: admins.map((a) => a.userId) } }).select('email').lean();
      const emails = users.map((u) => (u as { email: string }).email).filter(Boolean);
      const orgName = (org as { name: string }).name;
      const { emailService } = await import('../utils/email.js');
      await emailService.sendJoinRequestReceived(emails, orgName, requesterEmail);
      // In-app: one TARGETED message per admin (recipientUserId) — NOT an org-wide
      // message, which would broadcast the requester's email to every member.
      const { sendInAppNotification } = await import('../helpers/in-app-notify.js');
      await Promise.all(admins.map((a) => sendInAppNotification({
        recipientOrgId: orgId,
        recipientUserId: String((a as { userId: unknown }).userId),
        subject: `New request to join ${orgName}`,
        content: `${requesterEmail} has requested to join ${orgName}. Review it in Settings → Domain-based join.`,
      })));
    } catch (err) {
      logger.warn('Join-request admin notification failed', { orgId, error: String(err) });
    }
  }

  /** Notify the requester (email + in-app) of the approve/deny decision.
   *  Fire-and-forget. The in-app message lands in the requester's home org inbox
   *  targeted to them. */
  async notifyDecision(userId: string, userEmail: string, orgId: string, approved: boolean): Promise<void> {
    try {
      const org = await Organization.findById(toOrgId(orgId)).select('name').lean();
      if (!org) return;
      const orgName = (org as { name: string }).name;
      const { emailService } = await import('../utils/email.js');
      await emailService.sendJoinRequestDecision(userEmail, orgName, approved);
      // In-app: to the requester's home org, targeted to them.
      const requester = await User.findById(userId).select('lastActiveOrgId').lean();
      const homeOrg = (requester as { lastActiveOrgId?: string } | null)?.lastActiveOrgId;
      if (homeOrg) {
        const { sendInAppNotification } = await import('../helpers/in-app-notify.js');
        await sendInAppNotification({
          recipientOrgId: homeOrg,
          recipientUserId: userId,
          subject: approved ? `You’ve been added to ${orgName}` : `Your request to join ${orgName} was declined`,
          content: approved
            ? `Your request to join ${orgName} was approved — switch to it from the org menu.`
            : `Your request to join ${orgName} was declined.`,
        });
      }
    } catch (err) {
      logger.warn('Join-decision notification failed', { orgId, error: String(err) });
    }
  }

  /** Clear pending join requests for `orgId` whose email is on `domain` — used
   *  when the domain is removed / set `off` / auto-un-verified so they can't be
   *  approved after discovery is disabled. DELETES them (rather than marking
   *  `denied`) so a SYSTEM-initiated cancellation is NOT sticky: if the domain
   *  is re-enabled the user can request again. `denied` is reserved for an
   *  explicit admin rejection in `decideJoinRequest`, which IS sticky. */
  private async cancelPendingRequestsForDomain(orgId: string, domain: string): Promise<string[]> {
    const suffix = new RegExp(`@${escapeRegex(domain)}$`, 'i');
    const filter: QueryFilter<JoinRequestData> = { organizationId: orgId, status: 'pending', email: suffix };
    // Ids first, so a caller can say WHICH requests went (the audit row).
    const ids = (await JoinRequest.find(filter).select('_id').lean()).map((r) => String(r._id));
    await JoinRequest.deleteMany(filter);
    return ids;
  }

  /**
   * Orgs a signing-up user could join based on their VERIFIED email domain.
   * Only verified, non-`off`, entitled domains are returned — an unverified or
   * off-mode domain never surfaces, so this can't be used to enumerate tenants.
   * Caller must have already confirmed the user's email is provider-verified.
   */
  async findDiscoverableOrgsByEmail(email: string): Promise<DiscoverableOrg[]> {
    const domain = emailDomain(email);
    if (!domain) return [];
    const domains = await OrgDomain.find({ domain, verified: true, autoJoin: { $ne: 'off' } }).lean();
    if (domains.length === 0) return [];

    // Batch the candidate-org lookups into one query (verified-domain uniqueness
    // usually bounds this to a single row, but don't rely on that) + memoize the
    // per-org entitlement so a repeated orgId doesn't re-run the lineage lookup.
    const orgs = await Organization.find({ _id: { $in: domains.map((d) => d.organizationId) } })
      .select('name deletedAt').lean();
    const orgById = new Map(orgs.map((o) => [String((o as { _id: unknown })._id), o as { name: string; deletedAt?: Date | null }]));
    const entitledById = new Map<string, boolean>();

    const out: DiscoverableOrg[] = [];
    for (const d of domains) {
      const orgId = String(d.organizationId);
      const org = orgById.get(orgId);
      if (!org || org.deletedAt) continue;
      let entitled = entitledById.get(orgId);
      if (entitled === undefined) { entitled = await isDomainJoinEntitled(orgId); entitledById.set(orgId, entitled); }
      if (!entitled) continue;
      out.push({ orgId, orgName: org.name, autoJoin: d.autoJoin });
    }
    return out;
  }

  /**
   * {@link findDiscoverableOrgsByEmail} annotated with the caller's own standing
   * against each org — whether they are already a member, and the state of any
   * join request they filed.
   *
   * The discovery read stays exactly as it is (it is the eligibility source of
   * truth, and `requestOrAutoJoin` re-runs it unannotated); this only adds the
   * caller-scoped context the UI needs to stop offering "Request access" for an
   * org whose request is already pending, approved or refused. Both extra reads
   * are keyed on the caller's OWN user id, so nothing about anyone else leaks.
   */
  async findDiscoverableOrgsForUser(user: { _id: Types.ObjectId; email: string }): Promise<DiscoverableOrgForUser[]> {
    const orgs = await this.findDiscoverableOrgsByEmail(user.email);
    if (orgs.length === 0) return [];
    const orgIds = orgs.map((o) => o.orgId);

    const [requests, memberships] = await Promise.all([
      JoinRequest.find({ userId: user._id, organizationId: { $in: orgIds } }).select('organizationId status').lean(),
      // `organizationId` is stored as an ObjectId, so match on the cast ids and
      // map back through the string spelling the discovery list uses.
      UserOrganization.find({ userId: user._id, organizationId: { $in: orgIds.map(toOrgId) }, isActive: true })
        .select('organizationId').lean(),
    ]);

    // Org ids reach this map from three stores with three spellings (a domain
    // row's string, a request's string, a membership's ObjectId), so key on one
    // canonical lowercase hex rather than trusting them to match.
    const statusByOrg = new Map(requests.map((r) => [String(r.organizationId).toLowerCase(), r.status as 'pending' | 'approved' | 'denied']));
    const memberOrgs = new Set(memberships.map((m) => String(m.organizationId).toLowerCase()));

    return orgs.map((o) => {
      const key = o.orgId.toLowerCase();
      const requestStatus = statusByOrg.get(key);
      return {
        ...o,
        ...(requestStatus ? { requestStatus } : {}),
        ...(memberOrgs.has(key) ? { isMember: true } : {}),
      };
    });
  }

  /**
   * Act on a user's choice to join `orgId` discovered by domain. Re-validates
   * eligibility server-side (never trust the client): the org must expose a
   * verified, entitled domain matching the user's verified email. For `auto`
   * mode the membership is created immediately (seat-checked); for `request`
   * mode a pending JoinRequest is upserted for admin approval.
   */
  async requestOrAutoJoin(
    user: { _id: Types.ObjectId; email: string },
    orgId: string,
  ): Promise<{ joined: boolean; status: 'joined' | 'requested' | 'already-member' | 'denied' }> {
    const eligible = (await this.findDiscoverableOrgsByEmail(user.email)).find((o) => o.orgId === orgId);
    if (!eligible) throw new Error(JOIN_NOT_ELIGIBLE);

    const already = await UserOrganization.findOne({ userId: user._id, organizationId: orgId, isActive: true }).lean();
    if (already) return { joined: false, status: 'already-member' };

    // A prior DENIAL is sticky — the user cannot self-reopen it (anti-spam / anti-
    // harassment). Surface the denied state rather than silently re-queuing.
    const prior = await JoinRequest.findOne({ organizationId: orgId, userId: user._id }).lean();
    if (prior && (prior as { status?: string }).status === 'denied') {
      return { joined: false, status: 'denied' };
    }

    if (eligible.autoJoin === 'auto') {
      try {
        await this.createMembership(orgId, user._id, { allowReactivate: false });
        return { joined: true, status: 'joined' };
      } catch (err) {
        // An admin had removed this user — never silently auto-reactivate; fall
        // back to a request so an admin re-approves the rejoin.
        if ((err as Error).message !== JOIN_MEMBERSHIP_REVOKED) throw err;
      }
    }

    // `request` mode (or an auto-join that fell back). `prior` is absent or
    // pending here (denied returned above), so this is idempotent.
    await JoinRequest.updateOne(
      { organizationId: orgId, userId: user._id },
      { $set: { email: user.email.toLowerCase(), status: 'pending' }, $unset: { decidedBy: '', decidedAt: '' } },
      { upsert: true },
    );
    void this.notifyAdminsOfRequest(orgId, user.email); // fire-and-forget
    return { joined: false, status: 'requested' };
  }

  /** One page of an org's join requests in `status`, newest first. `hasMore` says another page exists. */
  async listJoinRequests(
    orgId: string,
    status: 'pending' | 'approved' | 'denied' = 'pending',
    page: { limit: number; offset: number } = { limit: 100, offset: 0 },
  ) {
    const rows = await JoinRequest.find({ organizationId: orgId, status })
      .sort({ createdAt: -1, _id: -1 })
      .skip(page.offset)
      .limit(page.limit + 1)
      .lean();
    return { requests: rows.slice(0, page.limit), hasMore: rows.length > page.limit };
  }

  /**
   * Clear a DENIED request so the person may ask again. A denial is sticky for
   * the requester (anti-harassment) — this is the admin's way to lift it.
   * Returns the requester's user id. JOIN_REQUEST_NOT_FOUND unless the request
   * exists in this org AND is denied.
   */
  async resetDeniedJoinRequest(orgId: string, requestId: string): Promise<{ userId: string }> {
    if (!isValidObjectId(requestId)) throw new Error(JOIN_REQUEST_NOT_FOUND);
    const removed = await JoinRequest.findOneAndDelete({ _id: requestId, organizationId: orgId, status: 'denied' }).lean();
    if (!removed) throw new Error(JOIN_REQUEST_NOT_FOUND);
    return { userId: String(removed.userId) };
  }

  /** The requester withdraws their own PENDING request to `orgId`. JOIN_REQUEST_NOT_FOUND when there is none. */
  async withdrawJoinRequest(userId: Types.ObjectId | string, orgId: string): Promise<void> {
    if (!isValidObjectId(orgId)) throw new Error(JOIN_REQUEST_NOT_FOUND);
    const removed = await JoinRequest.findOneAndDelete({ organizationId: orgId, userId, status: 'pending' }).lean();
    if (!removed) throw new Error(JOIN_REQUEST_NOT_FOUND);
  }

  /**
   * Remove PENDING requests nobody has acted on for {@link JOIN_REQUEST_PENDING_TTL_MS}
   * (the requester may simply ask again), auditing each as `org.join.expire`
   * against its org. Returns how many were removed. Throws on a database
   * error, so the sweep that runs it records the failure.
   */
  async expireStaleJoinRequests(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - JOIN_REQUEST_PENDING_TTL_MS);
    const stale = await JoinRequest.find({ status: 'pending', updatedAt: { $lte: cutoff } })
      .select('_id organizationId userId email').limit(500).lean();
    if (stale.length === 0) return 0;
    const res = await JoinRequest.deleteMany({ _id: { $in: stale.map((r) => r._id) }, status: 'pending' });
    const { recordAuditEvent } = await import('../helpers/audit.js');
    for (const r of stale) {
      recordAuditEvent({
        action: 'org.join.expire',
        actorId: SYSTEM_ACTOR_ID,
        orgId: SYSTEM_ORG_ID,
        affectedOrgId: String(r.organizationId),
        targetType: 'user',
        targetId: String(r.userId),
        outcome: 'success',
        details: { email: r.email, reason: 'join-request-expiry' },
      });
    }
    return res.deletedCount ?? 0;
  }

  /** Approve (→ create membership) or deny a pending join request. */
  async decideJoinRequest(
    orgId: string,
    requestId: string,
    decision: 'approve' | 'deny',
    deciderId: string,
  ): Promise<{ userId: string; status: 'approved' | 'denied' }> {
    if (!isValidObjectId(requestId)) throw new Error(JOIN_REQUEST_NOT_FOUND);
    const reqDoc = await JoinRequest.findOne({ _id: requestId, organizationId: orgId }).lean();
    if (!reqDoc) throw new Error(JOIN_REQUEST_NOT_FOUND);
    if (reqDoc.status !== 'pending') throw new Error(JOIN_ALREADY_DECIDED);

    const status = decision === 'approve' ? 'approved' as const : 'denied' as const;
    const decided = { requestId: reqDoc._id as Types.ObjectId, status, deciderId };
    if (decision === 'approve') {
      // Re-validate at DECISION time — the domain may have been set `off`/deleted
      // or the tier downgraded since the request was filed, and the email must
      // still be on a discoverable domain for this org.
      const stillEligible = (await this.findDiscoverableOrgsByEmail(reqDoc.email)).some((o) => o.orgId === orgId);
      if (!stillEligible) throw new Error(JOIN_NOT_ELIGIBLE);
      // The decision commits WITH the membership (admin approved → reactivating
      // a prior membership is allowed; an already-active one is left alone).
      await this.createMembership(orgId, reqDoc.userId, { allowReactivate: true, decided, filedEmail: reqDoc.email });
    } else {
      await markDecided(decided);
    }
    void this.notifyDecision(String(reqDoc.userId), reqDoc.email, orgId, decision === 'approve'); // fire-and-forget
    return { userId: String(reqDoc.userId), status };
  }

  /**
   * Create (or admin-reactivate) a seat-checked `member` membership + baseline
   * Member Role in one tx. Mirrors the add-member seat pattern: skip the check
   * for a user who already holds a seat in the account, else reserve-then-recheck
   * (pre + post-write) so concurrent joins can't race past the seat cap.
   *
   * `allowReactivate: false` (auto-join) THROWS `JOIN_MEMBERSHIP_REVOKED` when a
   * DEACTIVATED membership exists (an admin removed the user) so the caller can
   * downgrade to a request; `true` (admin approval) resets it to a clean member.
   */
  private async createMembership(
    orgId: string,
    userId: Types.ObjectId,
    opts: { allowReactivate: boolean; decided?: JoinDecision; filedEmail?: string },
  ): Promise<void> {
    await withMongoTransaction(async (session) => {
      // An admin approval: claim the request FIRST, conditionally on it still
      // being pending, so a concurrent deny (or second approve) and this
      // membership can never both land — the loser's write conflicts or matches
      // nothing, and is answered JOIN_ALREADY_DECIDED.
      if (opts.decided) await markDecided(opts.decided, session);
      // The account may have been deleted since the request was filed (account
      // deletion removes its join requests, but a decision can race it). Read in
      // the transaction so the membership is never created for a missing user.
      const requester = await User.findById(userId).select('email isEmailVerified').session(session).lean();
      if (!requester) throw new Error(JOIN_REQUESTER_GONE);
      // An approval admits the address the request was FILED with (what the
      // admin's queue shows, and what eligibility was re-checked against). A
      // requester who has since moved the account to another address — or whose
      // address is no longer verified — no longer proves the domain.
      if (opts.decided && opts.filedEmail !== undefined
        && (!requester.isEmailVerified || requester.email.toLowerCase() !== opts.filedEmail.toLowerCase())) {
        throw new Error(JOIN_NOT_ELIGIBLE);
      }
      await withSeatGuard({ userId, orgId, session, errorCode: JOIN_SEAT_LIMIT }, async () => {
        const existing = await UserOrganization.findOne({ userId, organizationId: orgId }).session(session);
        if (existing) {
          if (existing.isActive) return; // already an active member
          if (!opts.allowReactivate) throw new Error(JOIN_MEMBERSHIP_REVOKED);
          // Admin-approved reactivation: reset to a clean member and re-seed the
          // baseline Member role. Deactivation keeps the person's Role
          // assignments, and the coarse role is DERIVED from them, so the old
          // assignments are dropped first — otherwise the recompute inside
          // `ensureBaselineRole` would hand a former admin their Admin Role back
          // on an approval the admin made as "a member".
          existing.isActive = true;
          existing.role = 'member';
          await existing.save({ session });
          await RoleAssignment.deleteMany({ userId, organizationId: toOrgId(orgId) }, { session });
          await ensureBaselineRole(userId, toOrgId(orgId), session);
        } else {
          await UserOrganization.create([{ userId, organizationId: orgId, role: 'member' }], { session });
          await ensureBaselineRole(userId, toOrgId(orgId), session);
        }
      });
    });
  }
}

/** What a decision writes onto its join request. */
interface JoinDecision {
  requestId: Types.ObjectId;
  status: 'approved' | 'denied';
  deciderId: string;
}

/**
 * Record a decision on a join request — CONDITIONALLY on it still being
 * pending. Throws JOIN_ALREADY_DECIDED when another decision got there first.
 */
async function markDecided(d: JoinDecision, session?: ClientSession): Promise<void> {
  const res = await JoinRequest.updateOne(
    { _id: d.requestId, status: 'pending' },
    { $set: { status: d.status, decidedBy: new Types.ObjectId(d.deciderId), decidedAt: new Date() } },
    session ? { session } : {},
  );
  if (res.matchedCount === 0) throw new Error(JOIN_ALREADY_DECIDED);
}

export const orgDomainService = new OrgDomainService();
