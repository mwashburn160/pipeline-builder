// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { GitBranch, Inbox, Puzzle, Search } from 'lucide-react';
import { fn } from 'storybook/test';
import { EmptyState, TextEmptyState } from '@/components/ui/EmptyState';
import { LinkButton } from '@/components/ui/LinkButton';
import { DARK, MOBILE } from '../catalog';

const meta = {
  title: 'Primitives/EmptyState',
  component: EmptyState,
  args: {
    icon: GitBranch,
    illustration: 'pipelines',
    title: 'No pipelines yet',
    description: 'Create a pipeline to build and deploy from a repository.',
    actionLabel: 'New pipeline',
    onAction: fn(),
  },
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dark: Story = { ...DARK };

/** For an empty panel inside a card or tab. */
export const Compact: Story = { args: { compact: true } };

export const WithCustomAction: Story = {
  args: { action: <LinkButton href="/dashboard/plugins" variant="secondary">Browse plugins</LinkButton>, actionLabel: undefined },
};

function Illustrations() {
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <EmptyState icon={Inbox} illustration="default" title="Nothing here" description="The default illustration." />
      <EmptyState icon={GitBranch} illustration="pipelines" title="No pipelines" description="Pipelines." />
      <EmptyState icon={Puzzle} illustration="plugins" title="No plugins" description="Plugins." />
      <EmptyState icon={Inbox} illustration="messages" title="Inbox zero" description="Messages." />
      <EmptyState icon={Search} illustration="search" title="No matches" description="Search." />
    </div>
  );
}

export const AllIllustrations: Story = { render: () => <Illustrations /> };

export const AllIllustrationsDark: Story = { ...DARK, render: () => <Illustrations /> };

export const TextOnly: Story = { render: () => <TextEmptyState>No findings for this scan.</TextEmptyState> };

export const Mobile: Story = { ...MOBILE };
