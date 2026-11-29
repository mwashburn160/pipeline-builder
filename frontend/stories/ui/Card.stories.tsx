// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { Activity, Settings } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DescriptionList } from '@/components/ui/DescriptionList';
import { Disclosure } from '@/components/ui/Disclosure';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { DARK } from '../catalog';

const meta = {
  title: 'Primitives/Card',
  component: Card,
  args: {
    children: (
      <>
        <h3 className="h3">checkout-service</h3>
        <p className="mt-1 text-sm text-fg-muted">Builds and deploys the checkout API on every push to main.</p>
      </>
    ),
    className: 'max-w-md',
  },
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Dark: Story = { ...DARK };

/** `as` renders the card as any element — here a landmark section. */
export const AsSection: Story = {
  render: () => (
    <Card as="section" aria-label="Pipeline summary" className="max-w-md">
      <h3 className="h3">Rendered as a section</h3>
      <p className="mt-1 text-sm text-fg-muted">Extra props pass through to the element.</p>
    </Card>
  ),
};

function SectionCardDemo() {
  return (
    <div className="max-w-2xl space-y-4">
      <SectionCard
        title="General"
        description="Name and default branch."
        icon={Settings}
        actions={<Button size="sm" variant="secondary">Edit</Button>}
        footer={<Button size="sm">Save</Button>}
      >
        <DescriptionList
          items={[
            { label: 'Name', value: 'checkout-service' },
            { label: 'Default branch', value: 'main' },
            { label: 'Runner', value: 'CodeBuild (arm64)' },
          ]}
        />
      </SectionCard>
      <Disclosure title="Advanced options">
        <p className="pt-3 text-sm text-fg-muted">Collapsed by default; a native details/summary underneath.</p>
      </Disclosure>
    </div>
  );
}

export const Sections: Story = { render: () => <SectionCardDemo /> };

export const SectionsDark: Story = { ...DARK, render: () => <SectionCardDemo /> };

export const Stat: StoryObj<typeof StatCard> = {
  render: () => (
    <div className="grid max-w-2xl grid-cols-1 gap-4 sm:grid-cols-3">
      <StatCard label="Builds today" value={128} />
      <StatCard variant="detailed" label="Success rate" value="97.6%" sub="last 7 days" />
      <StatCard variant="nav" label="Pipelines" value={14} icon={Activity} href="/dashboard/pipelines" sub="3 failing" />
    </div>
  ),
};
