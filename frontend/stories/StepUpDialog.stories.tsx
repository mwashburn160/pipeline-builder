// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { fn, spyOn } from 'storybook/test';
import { StepUpDialog } from '@/components/admin/StepUpDialog';
import api from '@/lib/api';
import type { AuthFactors, User } from '@/types';
import { DARK, MOBILE } from './catalog';

/**
 * The dialog reads the account's factors from `api.getProfile()`. Each story
 * stubs that one call with a fixed profile — the other calls (verify, passkey,
 * provider popups) only fire on a confirm, and the catalogue's network guard
 * rejects them if one is pressed.
 */
function withFactors(authFactors: AuthFactors | 'pending') {
  return () => {
    const spy = spyOn(api, 'getProfile');
    if (authFactors === 'pending') {
      spy.mockReturnValue(new Promise(() => {}));
    } else {
      const user: User = {
        id: 'u_1', username: 'mwashburn', email: 'user@example.com', role: 'admin', isEmailVerified: true, authFactors,
      };
      spy.mockResolvedValue({ success: true, statusCode: 200, data: { user } });
    }
    return () => spy.mockRestore();
  };
}

const PASSWORD_ONLY: AuthFactors = { hasPassword: true, passkeyCount: 0, hasTotp: false, providers: [] };

const meta = {
  title: 'Shell/StepUpDialog',
  component: StepUpDialog,
  parameters: { layout: 'fullscreen' },
  args: { action: 'Delete organization “acme”', onConfirmed: fn(), onClose: fn() },
  beforeEach: withFactors(PASSWORD_ONLY),
} satisfies Meta<typeof StepUpDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Before the profile arrives. */
export const CheckingFactors: Story = { beforeEach: withFactors('pending') };

export const PasswordOnly: Story = {};

export const PasskeyTotpAndPassword: Story = {
  beforeEach: withFactors({ hasPassword: true, passkeyCount: 2, hasTotp: true, providers: [] }),
};

/** A Google/SSO account with no password: re-sign-in buttons only. */
export const ProvidersOnly: Story = {
  beforeEach: withFactors({
    hasPassword: false, passkeyCount: 0, hasTotp: false,
    providers: [{ type: 'oauth', provider: 'google' }, { type: 'sso', provider: 'saml', orgId: 'org_1', orgName: 'Acme' }],
  }),
};

/** A strong-factor route on an account that holds neither a passkey nor an authenticator app. */
export const StrongFactorRequiredNoFactor: Story = { args: { requireStrongFactor: true, action: 'Change identity provider settings' } };

export const StrongFactorTotp: Story = {
  args: { requireStrongFactor: true, action: 'Start impersonating a user' },
  beforeEach: withFactors({ hasPassword: true, passkeyCount: 0, hasTotp: true, providers: [] }),
};

/** The dialog is also the confirmation: title + what the action costs. */
export const AsConfirmation: Story = {
  args: {
    title: 'Sign this device out?',
    action: 'Revoke the session on “MacBook Pro”',
    details: <p>The device is signed out everywhere within a minute.</p>,
  },
};

export const BlockedByCaller: Story = { args: { confirmDisabledReason: 'Enter a reason for the audit log first.' } };

export const NoFactors: Story = { beforeEach: withFactors({ hasPassword: false, passkeyCount: 0, hasTotp: false, providers: [] }) };

export const Dark: Story = { ...DARK, beforeEach: withFactors({ hasPassword: true, passkeyCount: 1, hasTotp: true, providers: [] }) };

export const Mobile: Story = { ...MOBILE, beforeEach: withFactors({ hasPassword: true, passkeyCount: 1, hasTotp: true, providers: [] }) };
