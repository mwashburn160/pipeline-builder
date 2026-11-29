// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { BookOpen, HelpCircle, Keyboard, LogOut, Settings, User } from 'lucide-react';
import { fn } from 'storybook/test';
import { TopBarMenu, TopBarMenuButton, TopBarMenuDivider, TopBarMenuLink } from '@/components/ui/TopBarMenu';
import { DARK, MOBILE } from '../catalog';

const onSignOut = fn();

const meta = {
  title: 'Primitives/TopBarMenu',
  component: TopBarMenu,
  // Right-aligned like the top bar, so the panel opens down and to the left.
  decorators: [(Story) => <div className="flex min-h-80 justify-end"><Story /></div>],
  args: {
    label: 'Account',
    triggerLabel: 'Account menu for MW',
    trigger: <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-solid text-xs font-semibold text-white">MW</span>,
    triggerClassName: 'rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--pb-ring)]',
    children: (close) => (
      <>
        <TopBarMenuLink href="/dashboard/profile" icon={User} onSelect={close}>Profile</TopBarMenuLink>
        <TopBarMenuLink href="/dashboard/settings" icon={Settings} onSelect={close}>Settings</TopBarMenuLink>
        <TopBarMenuDivider />
        <TopBarMenuButton icon={LogOut} danger onSelect={() => { onSignOut(); close(); }}>Sign out</TopBarMenuButton>
      </>
    ),
  },
} satisfies Meta<typeof TopBarMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

/** Opened by the play step; focus lands on the first item, arrows move through it, Escape closes. */
export const Open: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Account menu for MW' }));
  },
};

export const OpenDark: Story = { ...DARK, play: Open.play };

/** 44px rows on a phone. */
export const OpenMobile: Story = { ...MOBILE, play: Open.play };

export const HelpMenu: Story = {
  args: {
    label: 'Help',
    triggerLabel: 'Help',
    trigger: <HelpCircle className="h-5 w-5 text-fg-muted" aria-hidden="true" />,
    triggerClassName: 'rounded-lg p-1.5 hover:bg-surface-muted',
    children: (close) => (
      <>
        <TopBarMenuLink href="/help" icon={BookOpen} onSelect={close}>Documentation</TopBarMenuLink>
        <TopBarMenuButton icon={Keyboard} onSelect={close}>Keyboard shortcuts</TopBarMenuButton>
      </>
    ),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Help' }));
  },
};
