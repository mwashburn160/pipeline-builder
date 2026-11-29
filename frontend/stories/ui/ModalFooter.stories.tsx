// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { fn } from 'storybook/test';
import { ModalFooter } from '@/components/ui/ModalFooter';
import { DARK, MOBILE } from '../catalog';

const meta = {
  title: 'Primitives/ModalFooter',
  component: ModalFooter,
  args: { onCancel: fn(), onConfirm: fn() },
  // The footer region Modal gives it: hairline on top, muted surface.
  decorators: [(Story) => <div className="max-w-md border-t border-default bg-surface-muted px-6 py-4"><Story /></div>],
} satisfies Meta<typeof ModalFooter>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Danger: Story = { args: { confirmLabel: 'Delete', confirmVariant: 'danger' } };

export const Success: Story = { args: { confirmLabel: 'Approve', confirmVariant: 'success' } };

export const Loading: Story = { args: { loading: true, confirmLabel: 'Saving…' } };

export const ConfirmDisabled: Story = { args: { confirmDisabled: true } };

export const WithNote: Story = {
  args: { children: <span className="text-xs text-fg-muted">Changes apply to the next run.</span> },
};

export const Dark: Story = { ...DARK, args: { children: <span className="text-xs text-fg-muted">Changes apply to the next run.</span> } };

/** On a phone the two actions split the footer as 44px targets, the note on its own row. */
export const Mobile: Story = { ...MOBILE, args: { children: <span className="text-xs text-fg-muted">Changes apply to the next run.</span> } };
