// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { Lock } from 'lucide-react';
import { fn } from 'storybook/test';
import { Callout, type CalloutVariant } from '@/components/ui/Callout';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { DARK } from '../catalog';

const VARIANTS: readonly CalloutVariant[] = ['info', 'warning', 'success', 'danger', 'neutral'];

const meta = {
  title: 'Primitives/Callout',
  component: Callout,
  args: {
    variant: 'info',
    title: 'Seats are almost full',
    children: '18 of 20 seats are taken. Invitations past the limit wait until a seat frees up.',
  },
  argTypes: { variant: { control: 'inline-radio', options: VARIANTS } },
} satisfies Meta<typeof Callout>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

function AllVariants() {
  return (
    <div className="space-y-3 max-w-xl">
      {VARIANTS.map((variant) => (
        <Callout key={variant} variant={variant} title={`${variant[0]?.toUpperCase() ?? ''}${variant.slice(1)}`}>
          The tinted surface, text and icon come from the `--pb-*` status tokens.
        </Callout>
      ))}
    </div>
  );
}

export const Variants: Story = { render: () => <AllVariants /> };

export const VariantsDark: Story = { ...DARK, render: () => <AllVariants /> };

export const BodyOnly: Story = { args: { title: undefined } };

export const Dismissible: Story = { args: { onDismiss: fn() } };

export const CustomIcon: Story = { args: { variant: 'neutral', icon: Lock, title: 'Locked while a deploy runs' } };

export const NoIcon: Story = { args: { icon: null } };

/** The message-only banners (BaseAlert family). */
export const Alerts: Story = {
  render: () => (
    <div className="space-y-3 max-w-xl">
      <ErrorAlert message="Couldn't save the pipeline." onRetry={fn()} onDismiss={fn()} />
      <WarningAlert message="This plugin version is deprecated." onDismiss={fn()} />
      <InfoAlert message="Changes apply to the next run." />
      <SuccessAlert message="Pipeline saved." onDismiss={fn()} />
    </div>
  ),
};
