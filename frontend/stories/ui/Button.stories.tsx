// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { Plus, Trash2 } from 'lucide-react';
import { fn } from 'storybook/test';
import { Button, type ButtonSize, type ButtonVariant } from '@/components/ui/Button';
import { IconButton, type IconButtonTone } from '@/components/ui/IconButton';
import { LinkButton } from '@/components/ui/LinkButton';
import { DARK } from '../catalog';

const VARIANTS: readonly ButtonVariant[] = [
  'primary', 'secondary', 'danger', 'success', 'ghost', 'danger-outline', 'outline', 'indigo', 'purple', 'orange', 'link',
];
const SIZES: readonly ButtonSize[] = ['xs', 'sm', 'md', 'lg'];
const TONES: readonly IconButtonTone[] = ['default', 'primary', 'indigo', 'purple', 'danger', 'warn', 'orange', 'success'];

const meta = {
  title: 'Primitives/Button',
  component: Button,
  args: { children: 'Save changes', onClick: fn() },
  argTypes: {
    variant: { control: 'select', options: VARIANTS },
    size: { control: 'inline-radio', options: SIZES },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

function VariantGrid() {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {VARIANTS.map((variant) => (
        <Button key={variant} variant={variant}>{variant}</Button>
      ))}
    </div>
  );
}

export const Variants: Story = { render: () => <VariantGrid /> };

export const VariantsDark: Story = { ...DARK, render: () => <VariantGrid /> };

export const Sizes: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-center gap-3">
      {SIZES.map((size) => <Button key={size} {...args} size={size}>Size {size}</Button>)}
    </div>
  ),
};

export const Loading: Story = { args: { loading: true, children: 'Saving…' } };

export const Disabled: Story = { args: { disabled: true } };

/** Focusable, inert and explained: the reason is the accessible description and the tooltip. */
export const DisabledWithReason: Story = {
  args: { disabledReason: 'You need the pipelines:write permission to do this.' },
};

/** An impersonation (read-only) session. */
export const ReadOnly: Story = { args: { readOnly: true } };

export const FullWidth: Story = { args: { fullWidth: true } };

export const IconButtons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      {TONES.map((tone) => (
        <IconButton key={tone} tone={tone} aria-label={`Delete (${tone})`}>
          <Trash2 className="h-4 w-4" />
        </IconButton>
      ))}
      <IconButton restTone="success" aria-label="Active toggle">
        <Plus className="h-4 w-4" />
      </IconButton>
    </div>
  ),
};

/** The `.btn` vocabulary on a Next `<Link>` (navigation, not an action). */
export const AsLink: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <LinkButton href="/dashboard/pipelines">Open pipelines</LinkButton>
      <LinkButton href="/dashboard/plugins" variant="secondary" size="sm">Browse plugins</LinkButton>
    </div>
  ),
};
