// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createLogger } from '@pipeline-builder/api-core';
import type { InvitationEmailData } from './email.js';
import { config } from '../config/index.js';
import type { InvitationType } from '../constants/vocabulary.js';
import { oauthProviderLabel, type OAuthProviderName } from '../types/oauth-provider.js';

const logger = createLogger('email-templates');

interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

// ESM-safe module directory (the package is `type: module`; `__dirname` is
// not defined in ES modules).
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = join(MODULE_DIR, 'email-templates');

/** Placeholder keys that contain pre-rendered HTML and must NOT be escaped. */
const RAW_HTML_KEYS = new Set(['oauthHtml', 'body']);

/**
 * Escape HTML-significant characters to prevent XSS via user-supplied values
 * injected into email templates. Exported so ad-hoc HTML emails (e.g. the
 * domain-join notifications in `email.ts`) escape interpolated values too.
 */
export function htmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Load an HTML template from disk and substitute `{{var}}` placeholders.
 *
 * Templates are cached in production only — in dev each render re-reads the
 * file so template changes take effect without a restart.
 *
 * All values in `vars` are HTML-escaped before substitution. Pre-rendered
 * HTML fields (see {@link RAW_HTML_KEYS}) are whitelisted to bypass escaping.
 *
 * Unknown placeholders are replaced with an empty string so recipients never
 * see raw `{{key}}` syntax; in dev a warning is logged so the omission is
 * easy to spot.
 */
const templateCache = new Map<string, string>();
function loadTemplate(name: string): string {
  // Skip the cache in dev so template edits show up without a restart.
  if (process.env.NODE_ENV !== 'production') {
    return readFileSync(join(TEMPLATES_DIR, name), 'utf-8');
  }
  let tpl = templateCache.get(name);
  if (!tpl) {
    tpl = readFileSync(join(TEMPLATES_DIR, name), 'utf-8');
    templateCache.set(name, tpl);
  }
  return tpl;
}

function substitute(tpl: string, vars: Record<string, string>, templateName: string): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_match, key) => {
    const raw = vars[key];
    if (raw === undefined) {
      if (process.env.NODE_ENV !== 'production') {
        logger.warn('Missing template variable', { template: templateName, key });
      }
      return '';
    }
    return RAW_HTML_KEYS.has(key) ? raw : htmlEscape(raw);
  });
}

function renderTemplate(name: string, vars: Record<string, string>): string {
  const inner = substitute(loadTemplate(`${name}.html`), vars, name);
  const layout = loadTemplate('layout.html');
  // Layout's `{{body}}` is in RAW_HTML_KEYS, so the already-escaped inner
  // content is not double-escaped.
  return substitute(layout, { body: inner, title: vars.title ?? 'Notification' }, 'layout');
}

/**
 * Render a plain-text template (no HTML escaping, no layout wrapping).
 * Unknown placeholders are replaced with an empty string.
 */
function renderTextTemplate(name: string, vars: Record<string, string>): string {
  const tpl = loadTemplate(`${name}.txt`);
  return tpl.replace(/\{\{(\w+)\}\}/g, (_match, key) => {
    const raw = vars[key];
    if (raw === undefined) {
      if (process.env.NODE_ENV !== 'production') {
        logger.warn('Missing text template variable', { template: name, key });
      }
      return '';
    }
    return raw;
  });
}

// -----------------------------------------------------------------------------
// OAuth Helpers
// -----------------------------------------------------------------------------

function joinProviderLabels(providers: OAuthProviderName[]): string {
  return providers.map(oauthProviderLabel).join(', ');
}

/**
 * How each invitation type says it can be accepted, as DATA: the plain-text
 * line (given the provider list) and the HTML badge intro (`null` = no badges,
 * the email-and-password note instead). `satisfies` makes a new invitation type
 * without copy a compile error.
 */
const INVITATION_ACCEPT_COPY = {
  email: {
    text: (_providers: string) => 'You will need to create an account with email and password to accept this invitation.',
    htmlIntro: null,
  },
  oauth: {
    text: (providers: string) => `You can accept this invitation using your ${providers} account.`,
    htmlIntro: 'Accept this invitation using:',
  },
  any: {
    text: (providers: string) => `You can accept using email/password or sign in with ${providers}.`,
    htmlIntro: 'Or sign in with:',
  },
} as const satisfies Record<InvitationType, { text: (providers: string) => string; htmlIntro: string | null }>;

/** The invitation's accept copy, or undefined for a missing / unknown type. */
function acceptCopy(type: string | undefined) {
  return type !== undefined && Object.hasOwn(INVITATION_ACCEPT_COPY, type)
    ? INVITATION_ACCEPT_COPY[type as InvitationType]
    : undefined;
}

/** The providers an invitation offers — Google when it names none. */
function offeredProviders(data: InvitationEmailData): OAuthProviderName[] {
  return data.allowedOAuthProviders?.length ? data.allowedOAuthProviders : ['google'];
}

function buildOAuthText(data: InvitationEmailData): string {
  // A missing type reads as `any`: the text always says how to accept.
  const copy = acceptCopy(data.invitationType) ?? INVITATION_ACCEPT_COPY.any;
  return `\n${copy.text(joinProviderLabels(offeredProviders(data)))}\n`;
}

function buildOAuthHtml(data: InvitationEmailData): string {
  const copy = acceptCopy(data.invitationType);
  // A missing type gets no section in the HTML (the text still has its line).
  if (!copy) return '';
  if (copy.htmlIntro === null) {
    return `
        <div class="oauth-section">
          <p style="margin: 0; font-size: 14px; color: #6b7280;">
            <strong>Note:</strong> ${copy.text('')}
          </p>
        </div>
      `;
  }
  const providerBadges = offeredProviders(data)
    .map(p => `<span class="oauth-badge">${htmlEscape(oauthProviderLabel(p))}</span>`)
    .join('');
  return `
        <div class="oauth-section">
          <p style="margin: 0 0 8px 0; font-size: 14px; color: #6b7280;">
            <strong>${copy.htmlIntro}</strong>
          </p>
          <div>${providerBadges}</div>
        </div>
      `;
}

// -----------------------------------------------------------------------------
// Templates
// -----------------------------------------------------------------------------

/** Build invitation email content (subject, text, html). */
export function invitationTemplate(data: InvitationEmailData): EmailContent {
  const inviteUrl = `${config.app.frontendUrl}/invite/accept?token=${data.invitationToken}`;
  // Locale is currently always 'en-US' in production — we accept a per-call
  // override on InvitationEmailData for future i18n, but no caller passes
  // one today. Keep the default hard-coded here until the platform learns
  // recipient locale (e.g., from User.preferences).
  const locale = data.locale ?? 'en-US';
  const expiresFormatted = data.expiresAt.toLocaleDateString(locale, {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
  const oauthText = buildOAuthText(data);
  const oauthHtml = buildOAuthHtml(data);

  const subject = `You've been invited to join ${data.organizationName}`;
  const text = `
Hello,

${data.inviterName} has invited you to join ${data.organizationName} as a ${data.role}.

Click the link below to accept the invitation:
${inviteUrl}
${oauthText}
This invitation will expire on ${expiresFormatted}.

If you didn't expect this invitation, you can safely ignore this email.

Best regards,
The ${config.email.fromName} Team
  `.trim();

  const html = renderTemplate('invitation', {
    title: 'Organization Invitation',
    inviterName: data.inviterName,
    organizationName: data.organizationName,
    role: data.role,
    inviteUrl,
    oauthHtml,
    expiresFormatted,
    fromName: config.email.fromName,
  });

  return { subject, text, html };
}

/** Build invitation-accepted notification email content. */
export function invitationAcceptedTemplate(
  inviterName: string,
  acceptedByName: string,
  organizationName: string,
): EmailContent {
  const subject = `${acceptedByName} has joined ${organizationName}`;
  const text = `
Hello ${inviterName},

Great news! ${acceptedByName} has accepted your invitation and joined ${organizationName}.

Best regards,
The ${config.email.fromName} Team
  `.trim();

  const html = renderTemplate('invitation-accepted', {
    title: 'Invitation Accepted',
    inviterName,
    acceptedByName,
    organizationName,
    fromName: config.email.fromName,
  });

  return { subject, text, html };
}

/**
 * Someone was added to an org DIRECTLY (no invitation to accept).
 *
 * The invite path tells the person something happened; the direct add did not,
 * so membership could appear in their org switcher with no signal at all. That
 * matters beyond courtesy: being added is what grants access to another
 * tenant's pipelines and secrets, and the person who gained it is the one best
 * placed to notice it was a mistake.
 */
export function addedToOrganizationTemplate(
  recipientName: string,
  addedByName: string,
  organizationName: string,
  role: string,
): EmailContent {
  const roleLabel = role === 'member' ? 'a member' : `an ${role}`;
  const subject = `You've been added to ${organizationName}`;
  const text = `
Hello ${recipientName},

${addedByName} added you to ${organizationName} as ${roleLabel}.

It is already available in your organization switcher — you did not need to
accept anything.

If you were not expecting this, contact an administrator of ${organizationName}.

Best regards,
The ${config.email.fromName} Team
  `.trim();

  const html = renderTemplate('added-to-organization', {
    title: 'Added to an organization',
    recipientName,
    addedByName,
    organizationName,
    roleLabel,
    fromName: config.email.fromName,
  });

  return { subject, text, html };
}

/**
 * Build email-verification email content (subject, text, html). Consumed by
 * `controllers/auth.ts` (via dynamic import) when sending the verification email.
 */
export function verifyEmailTemplate(verifyUrl: string): EmailContent {
  const subject = `Verify your email for ${config.email.fromName}`;
  const text = renderTextTemplate('verify-email', {
    verifyUrl,
    fromName: config.email.fromName,
  });
  const html = renderTemplate('verify-email', {
    title: 'Verify Your Email',
    verifyUrl,
    fromName: config.email.fromName,
  });
  return { subject, text, html };
}

/**
 * Build forgot-password email content (subject, text, html). Consumed by
 * `controllers/auth.ts` (via dynamic import) for `POST /auth/password/reset-request`.
 */
export function passwordResetTemplate(resetUrl: string, ttlMinutes: number): EmailContent {
  const subject = `Reset your ${config.email.fromName} password`;
  const vars = { resetUrl, ttlMinutes: String(ttlMinutes), fromName: config.email.fromName };
  const text = renderTextTemplate('password-reset', vars);
  const html = renderTemplate('password-reset', { title: 'Reset Your Password', ...vars });
  return { subject, text, html };
}
